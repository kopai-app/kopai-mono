/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ServiceMapSnapshot, SnapshotNode } from "../engine/types.js";
import type { NodeDetails } from "../engine/details.js";
import { FAILING_ERROR_RATE } from "../engine/config.js";
import { discover, type Fixture } from "../layout/fixtures.js";
import { fixtureSnapshot } from "../test-utils/fixture-snapshot.js";
import {
  calledBy,
  callsText,
  callsTo,
  DetailPanel,
  errorRateShape,
  PANEL_WIDTH,
  type DetailPanelProps,
} from "./DetailPanel.js";
import { COLOR, formatDuration } from "./edge-style.js";

afterEach(cleanup);

/**
 * "a" calls b (300), c (300), the database (50); b and c call a back, and the
 * queue calls nobody. With `failing: ["b"]`, b's recent calls fail on 12 %,
 * and so do the calls into it.
 */
const fixture: Fixture = {
  nodes: [
    { id: "a", kind: "service", spans: 1000 },
    { id: "b", kind: "service", spans: 800 },
    { id: "c", kind: "service", spans: 700 },
    { id: "d", kind: "service", spans: 10 },
    { id: "db:x", kind: "database", spans: 0, label: "postgres · x" },
    { id: "mq:q", kind: "messaging", spans: 0, label: "queue q" },
  ],
  edges: [
    { source: "a", target: "c", calls: 300, stage: 1 },
    { source: "a", target: "b", calls: 300, stage: 1 },
    { source: "a", target: "db:x", calls: 50, stage: 1 },
    { source: "b", target: "a", calls: 20, stage: 1 },
    { source: "c", target: "a", calls: 5, stage: 1 },
    { source: "d", target: "mq:q", calls: 1, stage: 1 },
  ],
};

function makeSnapshot(
  opts: { failing?: string[]; inactive?: string[] } = {}
): ServiceMapSnapshot {
  return fixtureSnapshot(discover(fixture).at(-1)!, {
    inactive: opts.inactive,
    latency: { failing: opts.failing ?? ["b"] },
  });
}

const snapshot = makeSnapshot();
const node = (id: string, s: ServiceMapSnapshot = snapshot): SnapshotNode =>
  s.nodes.find((n) => n.id === id)!;

function renderPanel(
  id: string,
  props: Partial<DetailPanelProps> = {},
  s: ServiceMapSnapshot = snapshot
) {
  cleanup();
  const onClose = vi.fn();
  const onSelect = vi.fn();
  const view = render(
    <DetailPanel
      snapshot={s}
      node={props.node ?? node(id, s)}
      details={null}
      onClose={onClose}
      onSelect={onSelect}
      {...props}
    />
  );
  const panel = view.getByTestId("sm-details-panel");
  return { ...view, panel, onClose, onSelect };
}

describe("callsText", () => {
  it("is singular for one call and short for many", () => {
    expect(callsText(1)).toBe("1 call");
    expect(callsText(0)).toBe("0 calls");
    expect(callsText(2)).toBe("2 calls");
    expect(callsText(241)).toBe("241 calls");
    expect(callsText(1600)).toBe("1.6k calls");
    expect(callsText(48000)).toBe("48k calls");
  });
});

describe("callsTo and calledBy", () => {
  it("callsTo lists what the node calls, most calls first, ties by name", () => {
    expect(callsTo(snapshot, "a").map((r) => [r.id, r.label, r.calls])).toEqual(
      [
        ["b", "b", 300],
        ["c", "c", 300],
        ["db:x", "postgres · x", 50],
      ]
    );
    expect(callsTo(snapshot, "mq:q")).toEqual([]);
    expect(callsTo(snapshot, "nobody")).toEqual([]);
  });

  it("calledBy lists what calls the node, most calls first", () => {
    expect(calledBy(snapshot, "a").map((r) => [r.id, r.calls])).toEqual([
      ["b", 20],
      ["c", 5],
    ]);
    expect(calledBy(snapshot, "b").map((r) => [r.id, r.calls])).toEqual([
      ["a", 300],
    ]);
    expect(calledBy(snapshot, "db:x").map((r) => r.label)).toEqual(["a"]);
    expect(calledBy(snapshot, "a").every((r) => r.id !== "a")).toBe(true);
  });

  it("leaves out self-calls on both sides", () => {
    const withSelf: ServiceMapSnapshot = {
      ...snapshot,
      edges: [
        ...snapshot.edges,
        {
          id: "a->a",
          source: "a",
          target: "a",
          calls: 999,
          errors: 0,
          active: true,
          virtual: false,
        },
      ],
    };
    expect(callsTo(withSelf, "a").map((r) => r.id)).toEqual(["b", "c", "db:x"]);
    expect(calledBy(withSelf, "a").map((r) => r.id)).toEqual(["b", "c"]);
  });

  it("a row carries the neighbour's average, its failed share and the edge's tone", () => {
    const [b, c] = callsTo(snapshot, "a");
    // 36 of 300 calls into the failing b failed.
    expect(b!.failed).toBe("12%");
    expect(b!.tone).toBe("failing");
    expect(b!.avgMs).toBe(node("b").latency!.currentMs);
    expect(c!.failed).toBeNull();
    expect(c!.tone).toBe("neutral");
    expect(c!.avgMs).toBe(node("c").latency!.currentMs);
  });

  it("an average is null for a neighbour without timing, and a failed share needs a call that failed", () => {
    const quiet = makeSnapshot({ failing: [], inactive: ["c"] });
    const row = callsTo(quiet, "a").find((r) => r.id === "c")!;
    expect(row.avgMs).toBeNull();
    expect(row.failed).toBeNull();
    // Half a failed call is not a failed call.
    const tiny: ServiceMapSnapshot = {
      ...quiet,
      edges: quiet.edges.map((e) =>
        e.id === "a->c" ? { ...e, calls: 300, errors: 0.4 } : e
      ),
    };
    expect(callsTo(tiny, "a").find((r) => r.id === "c")!.failed).toBeNull();
    // An id with no node falls back to the id as its name.
    const orphan: ServiceMapSnapshot = {
      ...quiet,
      nodes: quiet.nodes.filter((n) => n.id !== "c"),
    };
    expect(callsTo(orphan, "a").find((r) => r.id === "c")!.label).toBe("c");
  });
});

describe("errorRateShape", () => {
  const W = 296;
  const H = 48;

  it("has no line when no bucket had calls", () => {
    const s = errorRateShape([null, null, null], W, H);
    expect(s.path).toBe("");
    expect(s.last).toBeNull();
    expect(s.peak).toBe(0);
    expect(errorRateShape([], W, H).path).toBe("");
  });

  it("starts at 0, so a rate of 0 sits on the bottom edge and the newest point is marked", () => {
    const s = errorRateShape([0, 0, 0, 0], W, H);
    expect(s.last!.y).toBe(H);
    // Points spread over the width, the newest at its right end.
    expect(s.path.startsWith("M0 ")).toBe(true);
    expect(s.last!.x).toBe(W - 3);
    expect(s.path.match(/L/g)).toHaveLength(3);
  });

  it("puts the threshold in the lower half when nothing failed, and a failing rate above it", () => {
    const quiet = errorRateShape([0, 0, 0], W, H);
    expect(quiet.thresholdY).toBeGreaterThan(H / 2);
    expect(quiet.thresholdY).toBeLessThan(H);
    const failing = errorRateShape([0, 0.12, 0.12], W, H);
    expect(failing.last!.y).toBeLessThan(failing.thresholdY);
    expect(failing.peak).toBe(0.12);
    // On one scale, a higher rate is higher on screen (smaller y).
    expect(errorRateShape([0.3, 0.3], W, H).last!.y).toBeLessThan(
      errorRateShape([0.3, 0.1], W, H).last!.y
    );
  });

  it("never scales below twice the threshold: small rates do not fill the chart", () => {
    const a = errorRateShape([0.001], W, H);
    const b = errorRateShape([0.01], W, H);
    // Same scale for both (top is 2 × 5 %), so the threshold stays put.
    expect(a.thresholdY).toBe(b.thresholdY);
    expect(b.last!.y).toBeGreaterThan(b.thresholdY);
    // 5 % is exactly half-way up that scale.
    const at = errorRateShape([FAILING_ERROR_RATE], W, H);
    expect(at.last!.y).toBeCloseTo(at.thresholdY, 1);
  });

  it("grows its scale above a high peak, so the highest point stays inside the chart", () => {
    const s = errorRateShape([0.5, 1], W, H);
    expect(s.last!.y).toBeGreaterThanOrEqual(0);
    expect(s.last!.y).toBeLessThan(H / 2);
    expect(s.peak).toBe(1);
    // The 5 % line moves down when the scale grows.
    expect(s.thresholdY).toBeGreaterThan(errorRateShape([0], W, H).thresholdY);
  });

  it("joins the points across buckets without calls", () => {
    const s = errorRateShape([0.1, null, null, 0.1], W, H);
    expect(s.path.match(/M/g)).toHaveLength(1);
    expect(s.path.match(/L/g)).toHaveLength(1);
    expect(s.path.startsWith("M0 ")).toBe(true);
    expect(s.last!.x).toBe(W - 3);
  });

  it("a lone point is drawn as a dot, at the right end", () => {
    const s = errorRateShape([null, 0.2, null], W, H);
    expect(s.path).toMatch(/^M[\d.]+ [\d.]+h0\.01$/);
    expect(s.last).not.toBeNull();
    const one = errorRateShape([0.2], W, H);
    expect(one.last!.x).toBe(W - 3);
  });

  it("takes the threshold as a parameter", () => {
    const loose = errorRateShape([0.1], W, H, 0.5);
    const tight = errorRateShape([0.1], W, H, 0.05);
    // A higher threshold line lies higher (smaller y)... on a bigger scale.
    expect(loose.thresholdY).toBeLessThan(tight.thresholdY);
    expect(loose.last!.y).toBeGreaterThan(loose.thresholdY);
    expect(tight.last!.y).toBeLessThan(tight.thresholdY);
  });
});

describe("DetailPanel", () => {
  it("names the node, its kind and its state in one line", () => {
    const { panel } = renderPanel("b");
    expect(panel.getAttribute("aria-label")).toBe("Details of b");
    expect(panel.style.width).toBe(`${PANEL_WIDTH}px`);
    expect(PANEL_WIDTH).toBe(336);
    expect(panel.querySelector("h3")!.textContent).toBe("b");
    expect(panel.textContent).toContain("service");
    expect(panel.querySelector(".sm-status-line")!.textContent).toBe(
      "Failing · 12% of calls failed in the last 10 min"
    );
  });

  it("uses the node's label, not its id, and its kind", () => {
    const { panel } = renderPanel("db:x");
    expect(panel.getAttribute("aria-label")).toBe("Details of postgres · x");
    expect(panel.querySelector("h3")!.textContent).toBe("postgres · x");
    expect(panel.textContent).toContain("database");
    const q = renderPanel("mq:q");
    expect(q.panel.textContent).toContain("queue");
  });

  it("says what it knows about a healthy, an idle and an unmeasured node", () => {
    const ok = renderPanel("c");
    expect(ok.panel.querySelector(".sm-status-line")!.textContent).toBe(
      "Healthy · no failed calls in the last 10 min"
    );
    cleanup();

    const idle = makeSnapshot({ failing: [], inactive: ["c"] });
    const unmeasured = renderPanel("c", {}, idle);
    expect(unmeasured.panel.querySelector(".sm-status-line")!.textContent).toBe(
      "No data yet · no traffic in the past 60 min"
    );
    cleanup();

    const n = node("c");
    const noCalls = renderPanel("c", {
      node: {
        ...n,
        latency: {
          ...n.latency!,
          currentCalls: 0,
          currentCallsPerSec: 0,
          currentMs: null,
          health: "idle",
        },
      },
    });
    expect(noCalls.panel.querySelector(".sm-status-line")!.textContent).toBe(
      "Idle · no calls in the last 10 min"
    );
  });

  it("shows the card's numbers and the P95 under their labels", () => {
    const { panel } = renderPanel("b", {
      details: { p95Ms: 2400, operations: [] },
    });
    const stats = [
      ...panel.querySelector(".sm-p95")!.parentElement!.parentElement!.children,
    ].map((el) => el.querySelectorAll("span"));
    expect(stats.map((s) => s[0]!.textContent)).toEqual([
      "REQ",
      "AVG",
      "P95",
      "ERRORS",
    ]);
    const latency = node("b").latency!;
    expect(stats.map((s) => s[1]!.textContent)).toEqual([
      "20/min",
      formatDuration(latency.currentMs!),
      "2.4 s",
      "12%",
    ]);
    expect(stats[3]![1]!.style.color).toBe(COLOR.danger);
  });

  it("labels the rate CALLS for a database, queue or external API", () => {
    const { panel } = renderPanel("db:x");
    const stats = panel.querySelector(".sm-p95")!.parentElement!.parentElement!;
    expect(stats.children[0]!.querySelector("span")!.textContent).toBe("CALLS");
  });

  it("P95 reads '—' while loading, when there are no details and when the node has none", () => {
    const loading = renderPanel("b", { loading: true });
    expect(loading.panel.querySelector(".sm-p95")!.textContent).toBe("—");
    expect(
      loading.panel
        .querySelector(".sm-p95")!
        .parentElement!.getAttribute("title")
    ).toBe("95th percentile: loading…");
    cleanup();

    const none = renderPanel("b", { details: null });
    expect(none.panel.querySelector(".sm-p95")!.textContent).toBe("—");
    cleanup();

    const unknown = renderPanel("b", {
      details: { p95Ms: null, operations: [] },
    });
    expect(unknown.panel.querySelector(".sm-p95")!.textContent).toBe("—");
    expect(
      unknown.panel
        .querySelector(".sm-p95")!
        .parentElement!.getAttribute("title")
    ).toMatch(/^95th percentile response time, /);
    cleanup();

    // A P95 of 0 ms is a real value, not a missing one.
    const zero = renderPanel("b", { details: { p95Ms: 0, operations: [] } });
    expect(zero.panel.querySelector(".sm-p95")!.textContent).toBe("< 0.1 ms");
    cleanup();

    const db = renderPanel("db:x");
    expect(db.panel.querySelector(".sm-p95")!.textContent).toBe("—");
    expect(
      db.panel.querySelector(".sm-p95")!.parentElement!.getAttribute("title")
    ).toContain("not measured for a database, queue or external API");
  });

  describe("error rate", () => {
    it("draws the node's rates against the 5 % line", () => {
      const { panel } = renderPanel("b");
      const section = panel.querySelector(".sm-error-rate")!;
      expect(section.textContent).toContain("ERROR RATE");
      expect(section.textContent).toContain("past 60 min · 5% threshold");
      expect(section.textContent).toContain("60 min ago");
      expect(section.textContent).toContain("now");
      const chart = within(section as HTMLElement).getByRole("img");
      expect(chart.getAttribute("aria-label")).toBe(
        "Error rate over the past 60 min, highest 12%; the line marks 5%"
      );
      const path = chart.querySelector("svg path")!;
      expect(path.getAttribute("d")).toBe(
        errorRateShape(node("b").latency!.errorRates, 296, 48).path
      );
      expect(chart.querySelector("svg line")).not.toBeNull();
      expect(chart.querySelector("svg circle")).not.toBeNull();
    });

    it("says so when there were no calls", () => {
      const idle = makeSnapshot({ failing: [], inactive: ["c"] });
      const { panel } = renderPanel("c", {}, idle);
      const chart = within(
        panel.querySelector(".sm-error-rate") as HTMLElement
      ).getByRole("img");
      expect(chart.getAttribute("aria-label")).toBe(
        "No calls in the past 60 min"
      );
      expect(chart.textContent).toBe("No calls in the past 60 min");
      expect(chart.querySelector("svg")).toBeNull();
    });
  });

  describe("calls to and called by", () => {
    it("lists what a node calls with calls, the callee's average and the failed share", () => {
      const { panel } = renderPanel("a");
      const section = panel.querySelector<HTMLElement>(".sm-calls-to")!;
      expect(section.textContent).toContain("CALLS TO");
      expect(section.textContent).toContain("3 dependencies");
      const rows = within(section).getAllByRole("button");
      expect(rows.map((r) => r.querySelector("span")!.textContent)).toEqual([
        "b",
        "c",
        "postgres · x",
      ]);
      const bAvg = formatDuration(node("b").latency!.currentMs!);
      expect(rows[0]!.textContent).toBe(`b300 calls · ${bAvg}· 12%`);
      // No failures: no share.
      const cAvg = formatDuration(node("c").latency!.currentMs!);
      expect(rows[1]!.textContent).toBe(`c300 calls · ${cAvg}`);
      expect(rows[0]!.getAttribute("title")).toBe(
        `b: 300 calls from a in the past 60 min; its average response time is ${bAvg}`
      );
    });

    it("lists the callers with their calls", () => {
      const { panel } = renderPanel("a");
      const section = panel.querySelector<HTMLElement>(".sm-called-by")!;
      expect(section.textContent).toContain("CALLED BY");
      const rows = within(section).getAllByRole("button");
      expect(rows.map((r) => r.textContent)).toEqual(["b20 calls", "c5 calls"]);
      expect(rows[0]!.getAttribute("title")).toBe(
        "b: 20 calls to a in the past 60 min"
      );
      // The head of the section counts them.
      expect(section.querySelector("h4 + span")!.textContent).toBe("2");
    });

    it("colours a failed share by the edge's own failures", () => {
      const { panel } = renderPanel("a");
      const shares = [
        ...panel.querySelectorAll<HTMLElement>(
          ".sm-calls-to .sm-row span span"
        ),
      ].filter((s) => s.textContent === "· 12%");
      expect(shares).toHaveLength(1);
      expect(shares[0]!.style.color).toBe(COLOR.danger);
    });

    it("says so when there are no outgoing calls, no callers, and uses singular for one dependency", () => {
      const q = renderPanel("mq:q");
      expect(q.panel.querySelector(".sm-calls-to")!.textContent).toContain(
        "No outgoing calls in this window"
      );
      expect(q.panel.querySelector(".sm-calls-to")!.textContent).toContain(
        "0 dependencies"
      );
      cleanup();
      const d = renderPanel("d");
      expect(d.panel.querySelector(".sm-called-by")!.textContent).toContain(
        "No instrumented callers in this window"
      );
      expect(d.panel.querySelector(".sm-calls-to")!.textContent).toContain(
        "1 dependency"
      );
      expect(d.panel.querySelector(".sm-calls-to")!.textContent).not.toContain(
        "1 dependencies"
      );
    });

    it("clicking a row selects that neighbour by id", () => {
      const { panel, onSelect } = renderPanel("a");
      fireEvent.click(
        within(panel.querySelector<HTMLElement>(".sm-calls-to")!).getByRole(
          "button",
          { name: /^postgres · x/ }
        )
      );
      expect(onSelect).toHaveBeenLastCalledWith("db:x");
      fireEvent.click(
        within(panel.querySelector<HTMLElement>(".sm-called-by")!).getByRole(
          "button",
          { name: /^c/ }
        )
      );
      expect(onSelect).toHaveBeenLastCalledWith("c");
      expect(onSelect).toHaveBeenCalledTimes(2);
    });
  });

  describe("failing operations", () => {
    const ops = (p: Partial<DetailPanelProps>) =>
      renderPanel("b", p).panel.querySelector<HTMLElement>(".sm-operations")!;

    it("lists the operations with failed calls: name, calls and the failed share", () => {
      const section = ops({
        details: {
          p95Ms: 10,
          operations: [
            { name: "POST /orders", calls: 40, errors: 10 },
            { name: "GET /cart", calls: 1, errors: 1 },
          ],
        },
      });
      expect(section.textContent).toContain("FAILING OPERATIONS");
      expect(section.textContent).toContain("past 60 min");
      const rows = [...section.querySelectorAll<HTMLElement>(".sm-row")];
      expect(rows.map((r) => r.textContent)).toEqual([
        "POST /orders40 calls· 25%",
        "GET /cart1 call· 100%",
      ]);
      // Operations are information, not buttons.
      expect(within(section).queryAllByRole("button")).toHaveLength(0);
      const share = rows[0]!.querySelectorAll<HTMLElement>("span span")[1]!;
      expect(share.style.color).toBe(COLOR.danger);
    });

    it("says 'Loading…' while the first answer is on its way", () => {
      expect(ops({ details: null, loading: true }).textContent).toContain(
        "Loading…"
      );
    });

    it("says 'Not available' when there is no answer, and when the answer has no operations list", () => {
      expect(ops({ details: null, loading: false }).textContent).toContain(
        "Not available"
      );
      const noList: NodeDetails = { p95Ms: 1, operations: null };
      expect(ops({ details: noList }).textContent).toContain("Not available");
    });

    it("says so when no operation failed", () => {
      expect(
        ops({ details: { p95Ms: 1, operations: [] } }).textContent
      ).toContain("No failed operations in this window");
    });

    it("is left out for a database, queue or external API", () => {
      const { panel } = renderPanel("db:x");
      expect(panel.querySelector(".sm-operations")).toBeNull();
      expect(panel.textContent).not.toContain("FAILING OPERATIONS");
    });
  });

  describe("buttons", () => {
    const all = {
      onServiceClick: vi.fn(),
      onServiceErrorsClick: vi.fn(),
      onServiceLogsClick: vi.fn(),
      onServiceMetricsClick: vi.fn(),
    };
    afterEach(() => {
      for (const f of Object.values(all)) f.mockClear();
    });
    const names = (panel: HTMLElement) =>
      within(panel)
        .queryAllByRole("button")
        .map((b) => b.textContent)
        .filter((t) =>
          ["Failing traces", "Traces", "Logs", "Metrics"].includes(t ?? "")
        );

    it("a healthy service gets Traces, Logs and Metrics, each calling its handler with the service", () => {
      const { panel } = renderPanel("c", { ...all, errorsService: "c" });
      expect(names(panel)).toEqual(["Traces", "Logs", "Metrics"]);
      fireEvent.click(within(panel).getByRole("button", { name: "Traces" }));
      fireEvent.click(within(panel).getByRole("button", { name: "Logs" }));
      fireEvent.click(within(panel).getByRole("button", { name: "Metrics" }));
      expect(all.onServiceClick).toHaveBeenCalledWith("c");
      expect(all.onServiceLogsClick).toHaveBeenCalledWith("c");
      expect(all.onServiceMetricsClick).toHaveBeenCalledWith("c");
      expect(all.onServiceErrorsClick).not.toHaveBeenCalled();
    });

    it("a failing service gets Failing traces in place of Traces", () => {
      const { panel } = renderPanel("b", { ...all, errorsService: "b" });
      expect(names(panel)).toEqual(["Failing traces", "Logs", "Metrics"]);
      fireEvent.click(
        within(panel).getByRole("button", { name: "Failing traces" })
      );
      expect(all.onServiceErrorsClick).toHaveBeenCalledWith("b");
      expect(all.onServiceClick).not.toHaveBeenCalled();
    });

    it("a service with errors under the failing line also gets Failing traces", () => {
      const n = node("c");
      const warn: SnapshotNode = {
        ...n,
        latency: {
          ...n.latency!,
          health: "ok",
          currentErrorRate: 0.1,
          currentErrors: 1,
        },
      };
      const { panel } = renderPanel("c", {
        node: warn,
        ...all,
        errorsService: "c",
      });
      expect(panel.querySelector(".sm-status-line")!.textContent).toBe(
        "Errors · 1 of 200 calls failed in the last 10 min"
      );
      expect(names(panel)).toEqual(["Failing traces", "Logs", "Metrics"]);
    });

    it("a failing node without a service to look at falls back to Traces, or to nothing", () => {
      const noService = renderPanel("b", { ...all, errorsService: null });
      expect(names(noService.panel)).toEqual(["Traces", "Logs", "Metrics"]);
      cleanup();
      const onlyErrors = renderPanel("b", {
        onServiceErrorsClick: all.onServiceErrorsClick,
        errorsService: null,
      });
      expect(names(onlyErrors.panel)).toEqual([]);
    });

    it("a failing database gets Failing traces for the service that calls it, and nothing else", () => {
      const s = makeSnapshot({ failing: ["db:x"] });
      const { panel } = renderPanel("db:x", { ...all, errorsService: "a" }, s);
      expect(names(panel)).toEqual(["Failing traces"]);
      const button = within(panel).getByRole("button", {
        name: "Failing traces",
      });
      expect(button.getAttribute("title")).toBe(
        "Traces of a (its top caller) with a failed span, past 60 min"
      );
      fireEvent.click(button);
      expect(all.onServiceErrorsClick).toHaveBeenCalledWith("a");
    });

    it("a service's own failing traces say whose they are", () => {
      const { panel } = renderPanel("b", { ...all, errorsService: "b" });
      expect(
        within(panel)
          .getByRole("button", { name: "Failing traces" })
          .getAttribute("title")
      ).toBe("Traces of b with a failed span, past 60 min");
    });

    it("a healthy database, queue or external API has no buttons", () => {
      for (const id of ["db:x", "mq:q"]) {
        const { panel } = renderPanel(id, { ...all, errorsService: "a" });
        expect(names(panel)).toEqual([]);
        cleanup();
      }
    });

    it("a button is left out when its handler is not given", () => {
      const only = renderPanel("c", {
        onServiceLogsClick: all.onServiceLogsClick,
      });
      expect(names(only.panel)).toEqual(["Logs"]);
      cleanup();
      const none = renderPanel("c");
      expect(names(none.panel)).toEqual([]);
      cleanup();
      const failingNone = renderPanel("b", { errorsService: "b" });
      expect(names(failingNone.panel)).toEqual([]);
    });
  });

  it("the close button calls onClose, and only it", () => {
    const { panel, onClose, onSelect } = renderPanel("a");
    fireEvent.click(
      within(panel).getByRole("button", { name: "Close details" })
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
