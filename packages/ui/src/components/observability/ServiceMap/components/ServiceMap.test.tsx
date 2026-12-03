/**
 * @vitest-environment jsdom
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import type { ServiceMapSnapshot } from "../engine/types.js";
import {
  fixtureFrames,
  shop,
  discover,
  splitShop,
} from "../layout/fixtures.js";
import { updateLayout } from "../layout/layout-d.js";
import { installReactFlowJsdom } from "../test-utils/react-flow-jsdom.js";
import {
  fixtureSnapshot,
  fixtureSnapshots,
  perfFixture,
} from "../test-utils/fixture-snapshot.js";
import {
  EMPTY_TEXT,
  LOADING_TEXT,
  NO_CALLS_HINT,
  noCallsHint,
  ServiceMapView,
  graphSignature,
  useMapLayout,
  useNodeDetails,
  DETAILS_REFRESH_MS,
  type LoadNodeDetails,
} from "./ServiceMap.js";
import {
  SHIFT_TWEEN_MS,
  allPositions,
  errorsServices,
  prefersReducedMotion,
  renderableEdges,
  useTweenedPositions,
} from "./ServiceMapCanvas.js";
import {
  COLOR,
  EDGE_DIM_OPACITY,
  EDGE_MAX_WIDTH,
  EDGE_MIN_WIDTH,
  REAL_DASH,
  VIRTUAL_DASH,
  edgeStrokeWidth,
  edgeTone,
  edgeVisual,
} from "./edge-style.js";

let restore: () => void;
let warn: MockInstance;
let error: MockInstance;

beforeAll(() => {
  restore = installReactFlowJsdom();
});
afterAll(() => restore());
beforeEach(() => {
  warn = vi.spyOn(console, "warn");
  error = vi.spyOn(console, "error");
});
afterEach(() => {
  warn.mockRestore();
  error.mockRestore();
});

/** shop20 frame 1, with two services that had no traffic in the past 60 min. */
function shopFrame1(): ServiceMapSnapshot {
  return fixtureSnapshot(fixtureFrames("shop20")[0]!, {
    inactive: ["report-cron", "recommendations"],
  });
}

const flowWarnings = (spy: MockInstance) =>
  spy.mock.calls
    .map((c) => String(c[0]))
    .filter((m) => /width and a height|\[React Flow\]/i.test(m));

describe("ServiceMapView (shop20)", () => {
  it("renders the map: hub label, tray count, dimmed inactive nodes", async () => {
    const snapshot = shopFrame1();
    render(<ServiceMapView snapshot={snapshot} />);
    await act(async () => {});

    // Hub: a card with its name, kind and a brighter rim.
    const hub = screen.getByTestId("sm-node-api-gateway");
    expect(hub.classList.contains("sm-hub")).toBe(true);
    expect(hub.querySelector(".sm-label")?.textContent).toBe("api-gateway");
    expect(hub.textContent).toContain("service");

    // Tray: the 7 services not yet linked to the hub's component on frame 1.
    const expectedTray = updateLayout(null, discover(shop())[0]!).tray.count;
    expect(expectedTray).toBe(7);
    expect(screen.getByText("Not connected to the map yet · 7")).toBeTruthy();

    // Inactive nodes carry the dim class; active ones do not.
    const cron = screen.getByTestId("sm-node-report-cron");
    expect(cron.classList.contains("sm-dim")).toBe(true);
    expect(cron.getAttribute("data-active")).toBe("false");
    expect(screen.getByTestId("sm-node-recommendations").classList).toContain(
      "sm-dim"
    );
    expect(screen.getByTestId("sm-node-catalog").classList).not.toContain(
      "sm-dim"
    );

    // Virtual node kinds; no error badge and no tooltip.
    expect(screen.getByTestId("sm-node-postgres · orders").classList).toContain(
      "sm-kind-database"
    );
    expect(
      screen.getByTestId("sm-node-kafka · order-events").classList
    ).toContain("sm-kind-messaging");
    const payments = screen.getByTestId("sm-node-payments");
    expect(payments.className).not.toMatch(/sm-err/);
    expect(payments.querySelector(".sm-err-glyph")).toBeNull();
    expect(payments.getAttribute("title")).toBeNull();

    expect(flowWarnings(warn)).toEqual([]);
    expect(flowWarnings(error)).toEqual([]);
  });

  it("renders only edges whose endpoints both exist, dashed when virtual, dimmed when inactive", async () => {
    const snapshot = shopFrame1();
    const ghost: ServiceMapSnapshot = {
      ...snapshot,
      edges: [
        ...snapshot.edges,
        {
          id: "catalog->ghost",
          source: "catalog",
          target: "ghost",
          calls: 10,
          errors: 0,
          active: true,
          virtual: false,
        },
      ],
    };
    const layout = updateLayout(null, discover(shop())[0]!);
    const kept = renderableEdges(ghost, allPositions(layout));
    expect(kept.map((e) => e.id)).not.toContain("catalog->ghost");
    expect(kept).toHaveLength(snapshot.edges.length);

    const { container } = render(<ServiceMapView snapshot={ghost} />);
    await act(async () => {});
    const rendered = [...container.querySelectorAll(".react-flow__edge")];
    expect(rendered.length).toBe(snapshot.edges.length);
    const ids = rendered.map((e) => e.getAttribute("data-id"));
    expect(ids).not.toContain("catalog->ghost");

    const path = (id: string) =>
      container.querySelector<SVGPathElement>(
        `.react-flow__edge[data-id="${id}"] path.react-flow__edge-path`
      )!;
    const virt = path("catalog->postgres");
    expect(virt.style.strokeDasharray).toBe(VIRTUAL_DASH);
    expect(Number(virt.style.strokeWidth)).toBeCloseTo(edgeStrokeWidth(14200));
    const real = path("web-frontend->api-gateway");
    expect(real.style.strokeDasharray).toBe(REAL_DASH);
    // report-cron is inactive, so its edge to postgres is dimmed.
    expect(
      container
        .querySelector('.react-flow__edge[data-id="report-cron->postgres"]')!
        .classList.contains("sm-edge-dim")
    ).toBe(true);
  });

  it("an edge carries no numbers on the map; they are read out with it instead", async () => {
    const snapshot = fixtureSnapshot(discover(splitShop()).at(-1)!, {
      inactive: ["mq:shop.events"],
      latency: { failing: ["ext:localhost:8081"] },
    });
    const { container } = render(<ServiceMapView snapshot={snapshot} />);
    await act(async () => {});
    const edge = (id: string) =>
      container.querySelector(`.react-flow__edge[data-id="${id}"]`)!;
    const calls = (id: string) =>
      snapshot.edges.find((e) => e.id === id)!.calls;

    // No edge has text, whatever its calls or failures, on a tray edge too.
    expect(container.querySelectorAll(".react-flow__edge").length).toBe(
      snapshot.edges.length
    );
    expect(container.querySelector(".react-flow__edge-text")).toBeNull();
    expect(container.querySelector(".react-flow__edge-textbg")).toBeNull();
    expect(container.querySelector(".react-flow__edge tspan")).toBeNull();

    // 7 calls to a failing target, 1 of them failed: the line is red, and
    // its numbers are in its label for screen readers.
    const failing = "web-ui->ext:localhost:8081";
    expect(edge(failing).classList.contains("sm-edge-failing")).toBe(true);
    expect(edge(failing).getAttribute("aria-label")).toBe(
      "web-ui to ext:localhost:8081: 7 calls in the past 60 min, 14% failed"
    );
    // No failed calls: the count alone.
    const quiet = "payment-service->mq:rabbitmq";
    expect(edge(quiet).classList.contains("react-flow__edge-tray")).toBe(true);
    expect(edge(quiet).getAttribute("aria-label")).toBe(
      `payment-service to mq:rabbitmq: ${calls(quiet).toLocaleString("en-US")} calls in the past 60 min`
    );
  });

  it("the detail of the cards is hidden when zoomed out; the edges stay", async () => {
    const snapshot = fixtureSnapshot(discover(splitShop()).at(-1)!, {
      latency: {},
    });
    const { container, getByRole } = render(
      <ServiceMapView snapshot={snapshot} />
    );
    await act(async () => {});
    const stats = () => container.querySelectorAll(".sm-rate").length;
    const level = () =>
      Number(
        container.querySelector(".sm-zoom-level")!.textContent!.replace("%", "")
      );
    expect(level()).toBeGreaterThanOrEqual(55);
    expect(stats()).toBeGreaterThan(0);

    // Zoom out below 55 %: cards keep only dot and name.
    for (let i = 0; i < 12 && level() >= 55; i++) {
      fireEvent.click(getByRole("button", { name: "Zoom out" }));
      await act(async () => new Promise((r) => setTimeout(r, 350)));
    }
    expect(level()).toBeLessThan(55);
    expect(container.querySelectorAll(".react-flow__edge").length).toBe(
      snapshot.edges.length
    );
    expect(stats()).toBe(0);
    expect(container.querySelector(".sm-stat-label")).toBeNull();
    // The name stays.
    expect(
      screen.getByTestId("sm-node-web-ui").querySelector(".sm-label")
        ?.textContent
    ).toBe("web-ui");
  });

  it("tray edges go around the cards between caller and callee, and every edge has an arrowhead", async () => {
    const snapshot = fixtureSnapshot(discover(splitShop()).at(-1)!);
    const { container } = render(<ServiceMapView snapshot={snapshot} />);
    await act(async () => {});
    const layout = updateLayout(null, discover(splitShop()).at(-1)!);
    // payment-service and its three targets wait in the tray, in slot order.
    expect(layout.tray.ids).toEqual([
      "payment-service",
      "ext:api.frankfurter.dev",
      "mq:rabbitmq",
      "mq:shop.events",
    ]);
    const edge = (id: string) =>
      container.querySelector(`.react-flow__edge[data-id="${id}"]`)!;
    // The callee in the next slot: a normal, straight edge.
    expect(
      edge("payment-service->ext:api.frankfurter.dev").classList.contains(
        "react-flow__edge-tray"
      )
    ).toBe(false);
    // Callees further along: routed under the cards in between.
    for (const id of ["mq:rabbitmq", "mq:shop.events"]) {
      expect(
        edge(`payment-service->${id}`).classList.contains(
          "react-flow__edge-tray"
        )
      ).toBe(true);
    }
    // An edge on the map itself is never a tray edge.
    expect(
      edge("web-ui->ext:localhost:8081").classList.contains(
        "react-flow__edge-tray"
      )
    ).toBe(false);
    for (const p of container.querySelectorAll("path.react-flow__edge-path")) {
      expect(p.getAttribute("marker-end")).toMatch(/^url\(/);
    }
  });

  it("a card shows name, kind and three labelled numbers; a slow one has its average in amber", async () => {
    const snapshot = fixtureSnapshot(discover(splitShop()).at(-1)!, {
      latency: { slow: ["ext:api.frankfurter.dev"] },
    });
    const nodes = snapshot.nodes.map((n) =>
      n.id === "payment-service" && n.latency
        ? { ...n, latency: { ...n.latency, basis: "outgoing" as const } }
        : n
    );
    render(<ServiceMapView snapshot={{ ...snapshot, nodes }} />);
    await act(async () => {});
    const card = (name: string) => screen.getByTestId(`sm-node-${name}`);
    const text = (name: string, cls: string) =>
      card(name).querySelector(`.${cls}`)?.textContent;
    const labels = (name: string) =>
      [...card(name).querySelectorAll(".sm-stat-label")].map(
        (l) => l.textContent
      );

    expect(text("web-ui", "sm-label")).toBe("web-ui");
    expect(text("web-ui", "sm-kind")).toBe("service");
    // A service counts requests; a database, queue or external API counts
    // calls; a service that only calls out counts those calls.
    expect(labels("web-ui")).toEqual(["REQ", "AVG", "ERRORS"]);
    expect(labels("localhost:8081")).toEqual(["CALLS", "AVG", "ERRORS"]);
    expect(labels("payment-service")).toEqual(["CALLS", "AVG", "ERRORS"]);
    expect(text("localhost:8081", "sm-kind")).toBe("external");
    expect(text("rabbitmq", "sm-kind")).toBe("queue");

    // 200 calls in the recent 10 min: 20 per minute.
    expect(text("web-ui", "sm-rate")).toBe("20/min");
    expect(text("web-ui", "sm-avg")).toMatch(/^\d+ ms$/);
    // Nothing failed: a plain 0%, greyed.
    expect(text("web-ui", "sm-errors")).toBe("0%");
    expect(
      card("web-ui").querySelector<HTMLElement>(".sm-errors")!.style.color
    ).toBe(COLOR.dim);
    expect(card("web-ui").getAttribute("data-status")).toBe("ok");
    // The stat says what it counts.
    const statOf = (name: string, cls: string) =>
      card(name).querySelector(`.${cls}`)!.closest(".sm-stat")!;
    expect(statOf("payment-service", "sm-rate").getAttribute("title")).toBe(
      "outgoing calls per minute, last 10 min"
    );
    expect(statOf("web-ui", "sm-rate").getAttribute("title")).toBe(
      "requests per minute, last 10 min"
    );

    // Slow: still green (slow is not an error), average in amber.
    const slow = card("api.frankfurter.dev");
    expect(slow.getAttribute("data-status")).toBe("ok");
    expect(slow.querySelector<HTMLElement>(".sm-avg")!.style.color).toBe(
      COLOR.warning
    );
    expect(
      statOf("api.frankfurter.dev", "sm-avg").getAttribute("title")
    ).toMatch(/^slower than usual \(\d+ ms\): /);
    // There is no sparkline, error bar or usual column any more.
    expect(card("web-ui").querySelector("svg")).toBeNull();
    expect(
      card("web-ui").parentElement!.querySelector(".sm-errors-failing")
    ).toBeNull();
    expect(slow.querySelector(".sm-usual, .sm-spark-usual")).toBeNull();
  });

  it("a failing card has a red dot status and its errors in red; a node without timing is unknown, one without calls idle", async () => {
    const snapshot = fixtureSnapshot(discover(splitShop()).at(-1)!, {
      inactive: ["web-ui"],
      latency: { failing: ["payment-service"] },
    });
    render(<ServiceMapView snapshot={snapshot} />);
    await act(async () => {});
    const failing = screen.getByTestId("sm-node-payment-service");
    expect(failing.getAttribute("data-status")).toBe("failing");
    expect(failing.querySelector(".sm-errors")!.textContent).toBe("12%");
    expect(failing.querySelector<HTMLElement>(".sm-errors")!.style.color).toBe(
      COLOR.danger
    );
    expect(failing.classList.contains("sm-status-failing")).toBe(true);

    // web-ui has no latency (inactive): no timing yet.
    const quiet = screen.getByTestId("sm-node-web-ui");
    expect(quiet.getAttribute("data-status")).toBe("unknown");
    expect(quiet.querySelector(".sm-rate")!.textContent).toBe("—");
    expect(quiet.querySelector(".sm-errors")!.textContent).toBe("—");
  });

  it("errorsServices: a service is its own; a virtual node takes its busiest caller", () => {
    const snapshot = fixtureSnapshot(discover(shop()).at(-1)!);
    const m = errorsServices(snapshot);
    expect(m.get("checkout")).toBe("checkout");
    // postgres is called by catalog (14,200), inventory (6,800), payments…
    expect(m.get("postgres")).toBe("catalog");
    // kafka: checkout produces (3,600), notifications-worker consumes (3,500).
    expect(m.get("kafka")).toBe("checkout");
  });

  it("clicking a card opens its details instead of its traces", async () => {
    const opened: string[] = [];
    const { container } = render(
      <ServiceMapView
        snapshot={shopFrame1()}
        onServiceClick={(s) => opened.push(s)}
      />
    );
    await act(async () => {});
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();
    fireEvent.click(screen.getByTestId("sm-node-api-gateway"));
    expect(opened).toEqual([]);
    const panel = screen.getByTestId("sm-details-panel");
    expect(panel.getAttribute("aria-label")).toBe("Details of api-gateway");
    expect(panel.querySelector("h3")!.textContent).toBe("api-gateway");
    expect(
      screen.getByTestId("sm-node-api-gateway").getAttribute("aria-pressed")
    ).toBe("true");
    expect(container.querySelector(".sm-panel")).not.toBeNull();

    // The traces button of the panel opens the traces.
    fireEvent.click(screen.getByRole("button", { name: "Traces" }));
    expect(opened).toEqual(["api-gateway"]);
  });

  it("Enter or Space on a card opens its details like a click", async () => {
    render(<ServiceMapView snapshot={shopFrame1()} />);
    await act(async () => {});
    fireEvent.keyDown(screen.getByTestId("sm-node-api-gateway"), {
      key: "Enter",
    });
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();
    // The same key on the open card closes it again.
    fireEvent.keyDown(screen.getByTestId("sm-node-api-gateway"), { key: " " });
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();
  });

  it("the panel's buttons reach the handlers: failing traces, traces, logs, metrics", async () => {
    const snapshot = fixtureSnapshot(discover(splitShop()).at(-1)!, {
      latency: { failing: ["payment-service", "ext:api.frankfurter.dev"] },
    });
    const calls: string[] = [];
    const handlers = {
      onServiceClick: (s: string) => calls.push(`traces ${s}`),
      onServiceErrorsClick: (s: string) => calls.push(`errors ${s}`),
      onServiceLogsClick: (s: string) => calls.push(`logs ${s}`),
      onServiceMetricsClick: (s: string) => calls.push(`metrics ${s}`),
    };
    render(<ServiceMapView snapshot={snapshot} {...handlers} />);
    await act(async () => {});
    const open = (name: string) =>
      fireEvent.click(screen.getByTestId(`sm-node-${name}`));
    const button = (name: string) => screen.queryByRole("button", { name });

    // A healthy service: its traces, logs, metrics.
    open("web-ui");
    expect(button("Failing traces")).toBeNull();
    fireEvent.click(button("Traces")!);
    fireEvent.click(button("Logs")!);
    fireEvent.click(button("Metrics")!);
    expect(calls).toEqual(["traces web-ui", "logs web-ui", "metrics web-ui"]);

    // A failing service: its failing traces take the place of its traces.
    calls.length = 0;
    open("payment-service");
    expect(button("Traces")).toBeNull();
    fireEvent.click(button("Failing traces")!);
    fireEvent.click(button("Logs")!);
    expect(calls).toEqual(["errors payment-service", "logs payment-service"]);

    // An external API has no traces, logs or metrics of its own: its failing
    // traces are those of the service that calls it.
    calls.length = 0;
    open("api.frankfurter.dev");
    expect(button("Traces")).toBeNull();
    expect(button("Logs")).toBeNull();
    expect(button("Metrics")).toBeNull();
    fireEvent.click(button("Failing traces")!);
    expect(calls).toEqual(["errors payment-service"]);
  });

  it("without handlers the panel has no action buttons (dashboards)", async () => {
    const snapshot = fixtureSnapshot(discover(splitShop()).at(-1)!, {
      latency: { failing: ["payment-service"] },
    });
    render(<ServiceMapView snapshot={snapshot} />);
    await act(async () => {});
    fireEvent.click(screen.getByTestId("sm-node-payment-service"));
    const panel = screen.getByTestId("sm-details-panel");
    for (const name of ["Traces", "Failing traces", "Logs", "Metrics"]) {
      expect(within(panel).queryByRole("button", { name })).toBeNull();
    }
    // Close and the neighbour rows are still there.
    expect(
      within(panel).getByRole("button", { name: "Close details" })
    ).toBeTruthy();
  });

  it("Escape and the close button close the details; Escape typed in Find does not", async () => {
    const { container } = render(<ServiceMapView snapshot={shopFrame1()} />);
    await act(async () => {});
    const card = () => screen.getByTestId("sm-node-api-gateway");
    const open = () => fireEvent.click(card());

    // Escape on the card.
    open();
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();
    expect(fireEvent.keyDown(card(), { key: "Escape" })).toBe(false);
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();
    expect(
      screen.getByTestId("sm-node-api-gateway").getAttribute("aria-pressed")
    ).toBe("false");
    // Nothing is dimmed any more.
    expect(container.querySelectorAll(".sm-out-of-focus")).toHaveLength(0);

    // Escape inside the panel.
    open();
    fireEvent.keyDown(
      within(screen.getByTestId("sm-details-panel")).getByRole("button", {
        name: "Close details",
      }),
      { key: "Escape" }
    );
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();

    open();
    fireEvent.click(screen.getByRole("button", { name: "Close details" }));
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();

    // Escape in the Find box closes its list, not the details.
    open();
    const input = container.querySelector<HTMLInputElement>(".sm-find input")!;
    input.focus();
    fireEvent.change(input, { target: { value: "cat" } });
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();
    // With the list closed, Escape in the box still leaves the details.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();
    // Other keys do nothing, and an Escape outside the map is not its own.
    fireEvent.keyDown(card(), { key: "a" });
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();
  });

  it("one Escape with the legend's help open closes only the help", async () => {
    render(<ServiceMapView snapshot={shopFrame1()} />);
    await act(async () => {});
    fireEvent.click(screen.getByTestId("sm-node-api-gateway"));
    const toggle = screen.getByTestId("sm-details-toggle");
    fireEvent.click(toggle);
    expect(screen.getByTestId("sm-details")).toBeTruthy();

    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(screen.queryByTestId("sm-details")).toBeNull();
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();

    // The same holds with the focus on a card.
    fireEvent.click(toggle);
    fireEvent.keyDown(screen.getByTestId("sm-node-api-gateway"), {
      key: "Escape",
    });
    expect(screen.queryByTestId("sm-details")).toBeNull();
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();

    // The next Escape closes the details.
    fireEvent.keyDown(screen.getByTestId("sm-node-api-gateway"), {
      key: "Escape",
    });
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();
  });

  it("with two maps on a page, Escape closes only the details of the map it was pressed in", async () => {
    render(
      <>
        <ServiceMapView snapshot={shopFrame1()} initialSelectedId="catalog" />
        <ServiceMapView snapshot={shopFrame1()} initialSelectedId="catalog" />
      </>
    );
    await act(async () => {});
    const [first, second] = screen.getAllByRole("region", {
      name: "Service map",
    });
    expect(screen.getAllByTestId("sm-details-panel")).toHaveLength(2);
    fireEvent.keyDown(within(first!).getByTestId("sm-node-catalog"), {
      key: "Escape",
    });
    expect(within(first!).queryByTestId("sm-details-panel")).toBeNull();
    expect(within(second!).getByTestId("sm-details-panel")).toBeTruthy();
  });

  it("clicking a neighbour row in the panel selects that node", async () => {
    render(<ServiceMapView snapshot={shopFrame1()} />);
    await act(async () => {});
    fireEvent.click(screen.getByTestId("sm-node-api-gateway"));
    let panel = screen.getByTestId("sm-details-panel");
    // api-gateway calls catalog.
    fireEvent.click(within(panel).getByRole("button", { name: /^catalog/ }));
    panel = screen.getByTestId("sm-details-panel");
    expect(panel.getAttribute("aria-label")).toBe("Details of catalog");
    expect(
      screen.getByTestId("sm-node-catalog").getAttribute("aria-pressed")
    ).toBe("true");
    expect(
      screen.getByTestId("sm-node-api-gateway").getAttribute("aria-pressed")
    ).toBe("false");
    // And its caller leads back.
    fireEvent.click(
      within(
        within(panel)
          .getAllByRole("button", { name: /^api-gateway/ })[0]!
          .closest("section")!
      ).getByRole("button", { name: /^api-gateway/ })
    );
    expect(
      screen.getByTestId("sm-details-panel").getAttribute("aria-label")
    ).toBe("Details of api-gateway");
  });

  it("initialSelectedId opens the details at once; an id that is not on the map opens nothing", async () => {
    const first = render(
      <ServiceMapView snapshot={shopFrame1()} initialSelectedId="catalog" />
    );
    await act(async () => {});
    expect(
      screen.getByTestId("sm-details-panel").getAttribute("aria-label")
    ).toBe("Details of catalog");
    expect(
      screen.getByTestId("sm-node-catalog").getAttribute("data-selected")
    ).toBe("true");
    first.unmount();

    render(
      <ServiceMapView snapshot={shopFrame1()} initialSelectedId="ghost" />
    );
    await act(async () => {});
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();
    expect(document.querySelectorAll(".sm-out-of-focus")).toHaveLength(0);
  });

  it("the details close by themselves when the selected node leaves the map", async () => {
    const frame = shopFrame1();
    const { rerender } = render(
      <ServiceMapView snapshot={frame} initialSelectedId="catalog" />
    );
    await act(async () => {});
    expect(screen.getByTestId("sm-details-panel")).toBeTruthy();
    rerender(
      <ServiceMapView
        snapshot={{
          ...frame,
          nodes: frame.nodes.filter((n) => n.id !== "catalog"),
          edges: frame.edges.filter(
            (e) => e.source !== "catalog" && e.target !== "catalog"
          ),
        }}
      />
    );
    await act(async () => {});
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();

    // The node comes back: the details stay closed until it is selected.
    rerender(<ServiceMapView snapshot={{ ...frame }} />);
    await act(async () => {});
    expect(screen.getByTestId("sm-node-catalog")).toBeTruthy();
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();
    expect(
      screen.getByTestId("sm-node-catalog").getAttribute("aria-pressed")
    ).toBe("false");
  });

  it("keeps the initial selection until the first snapshot arrives", async () => {
    const { rerender } = render(
      <ServiceMapView snapshot={null} initialSelectedId="catalog" />
    );
    await act(async () => {});
    expect(screen.queryByTestId("sm-details-panel")).toBeNull();
    rerender(
      <ServiceMapView snapshot={shopFrame1()} initialSelectedId="catalog" />
    );
    await act(async () => {});
    expect(
      screen.getByTestId("sm-details-panel").getAttribute("aria-label")
    ).toBe("Details of catalog");
  });

  it("Ctrl+K (⌘K on Apple devices) focuses the Find box from anywhere", async () => {
    const platform = vi.spyOn(navigator, "platform", "get");
    try {
      platform.mockReturnValue("Win32");
      const { container, unmount } = render(
        <ServiceMapView snapshot={shopFrame1()} />
      );
      await act(async () => {});
      let input = container.querySelector<HTMLInputElement>(".sm-find input")!;
      expect(document.activeElement).not.toBe(input);
      fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
      expect(document.activeElement).toBe(input);
      unmount();

      platform.mockReturnValue("MacIntel");
      const mac = render(<ServiceMapView snapshot={shopFrame1()} />);
      await act(async () => {});
      input = mac.container.querySelector<HTMLInputElement>(".sm-find input")!;
      fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
      expect(document.activeElement).not.toBe(input);
      fireEvent.keyDown(document.body, { key: "K", metaKey: true });
      expect(document.activeElement).toBe(input);
    } finally {
      platform.mockRestore();
    }
  });

  it("with two maps on a page, the shortcut focuses the first one's Find box only", async () => {
    const platform = vi.spyOn(navigator, "platform", "get");
    platform.mockReturnValue("Win32");
    try {
      render(
        <>
          <ServiceMapView snapshot={shopFrame1()} />
          <ServiceMapView snapshot={shopFrame1()} />
        </>
      );
      await act(async () => {});
      const [first, second] = [
        ...document.querySelectorAll<HTMLInputElement>(".sm-find input"),
      ];
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      try {
        fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
        expect(document.activeElement).toBe(first);
        expect(focus.mock.contexts).toEqual([first]);
        expect(second).toBeTruthy();
      } finally {
        focus.mockRestore();
      }
    } finally {
      platform.mockRestore();
    }
  });

  it("the details panel loads the selected service's extras and shows them", async () => {
    const load = vi.fn(async () => ({
      p95Ms: 1234,
      operations: [{ name: "POST /orders", calls: 40, errors: 10 }],
    }));
    render(
      <ServiceMapView
        snapshot={shopFrame1()}
        loadDetails={load}
        initialSelectedId="catalog"
      />
    );
    await act(async () => {});
    expect(load).toHaveBeenCalledWith({
      service: "catalog",
      basis: "requests",
    });
    const panel = screen.getByTestId("sm-details-panel");
    expect(panel.querySelector(".sm-p95")!.textContent).toBe("1.2 s");
    const ops = panel.querySelector(".sm-operations")!;
    expect(ops.textContent).toContain("POST /orders");
    expect(ops.textContent).toContain("40 calls");
    expect(ops.textContent).toContain("25%");
  });

  it("without loadDetails the extras read '—' and 'Not available'", async () => {
    render(
      <ServiceMapView snapshot={shopFrame1()} initialSelectedId="catalog" />
    );
    await act(async () => {});
    const panel = screen.getByTestId("sm-details-panel");
    expect(panel.querySelector(".sm-p95")!.textContent).toBe("—");
    expect(panel.querySelector(".sm-operations")!.textContent).toContain(
      "Not available"
    );
  });

  it("shows the no-calls hint for a single service, plus loading and empty states", async () => {
    const one = fixtureSnapshots({
      nodes: [{ id: "my-app", kind: "service", spans: 4200 }],
      edges: [],
    }).at(-1)!;
    const { rerender } = render(<ServiceMapView snapshot={one} />);
    await act(async () => {});
    expect(screen.getByText(NO_CALLS_HINT)).toBeTruthy();
    expect(screen.getByTestId("sm-node-my-app").classList).toContain("sm-hub");

    rerender(<ServiceMapView snapshot={null} />);
    expect(screen.getAllByText(LOADING_TEXT).length).toBeGreaterThan(0);

    const empty = fixtureSnapshot({ nodes: [], edges: [], hub: null });
    rerender(<ServiceMapView snapshot={empty} />);
    expect(screen.getByText(EMPTY_TEXT)).toBeTruthy();

    // Connected services: no hint.
    rerender(<ServiceMapView snapshot={shopFrame1()} />);
    await act(async () => {});
    expect(screen.queryByText(NO_CALLS_HINT)).toBeNull();
  });

  it("noCallsHint covers no edges, unconnected services and drawn lines", () => {
    const svc = (id: string) => ({ id, kind: "service" as const, spans: 1 });
    const mq = { id: "queue", kind: "mq" as const, spans: 1 };
    const edge = (source: string, target: string, virtual: boolean) => ({
      source,
      target,
      virtual,
      calls: 1,
      errors: 0,
    });
    const make = (nodes: unknown[], edges: unknown[]) =>
      fixtureSnapshot({ nodes, edges } as never);
    expect(noCallsHint(make([], []))).toBeNull();
    expect(noCallsHint(make([svc("a")], []))).toBe(NO_CALLS_HINT);
    expect(noCallsHint(make([svc("a")], [edge("a", "a", false)]))).toBe(
      NO_CALLS_HINT
    );
    expect(
      noCallsHint(
        make(
          [svc("web-ui"), svc("payment-service"), mq],
          [edge("web-ui", "queue", true)]
        )
      )
    ).toBe(
      "No calls between your services found yet (payment-service, web-ui). A line appears once one traced request passes through both."
    );
    expect(
      noCallsHint(
        make(["e", "d", "c", "b", "a"].map(svc), [edge("a", "queue", true)])
      )
    ).toContain("(a, b, c and 2 more)");
    expect(
      noCallsHint(make([svc("a"), svc("b")], [edge("a", "b", false)]))
    ).toBeNull();
    // Lines to a queue only, one service: lines are drawn, nothing to warn about.
    expect(
      noCallsHint(make([svc("a"), mq], [edge("a", "queue", true)]))
    ).toBeNull();
  });

  it("keeps the placeholder, not a blank canvas, while services are known but no hub is chosen yet", async () => {
    const frame = shopFrame1();
    const noHub: ServiceMapSnapshot = {
      ...frame,
      hub: null,
      scan: { ...frame.scan, state: "scanning" },
    };
    const { container, rerender } = render(<ServiceMapView snapshot={noHub} />);
    await act(async () => {});
    expect(container.querySelector(".react-flow")).toBeNull();
    expect(container.querySelector(".sm-loading")?.textContent).toBe(
      LOADING_TEXT
    );

    rerender(<ServiceMapView snapshot={frame} />);
    await act(async () => {});
    expect(container.querySelector(".sm-loading")).toBeNull();
    expect(screen.getByTestId("sm-node-api-gateway").classList).toContain(
      "sm-hub"
    );
  });
});

describe("useMapLayout", () => {
  it("re-runs layout only when the node/edge id signature changes", () => {
    const frames = fixtureSnapshots(shop());
    const first = frames[0]!;
    const { result, rerender } = renderHook(
      ({ s }: { s: ServiceMapSnapshot }) => useMapLayout(s),
      { initialProps: { s: first } }
    );
    const a = result.current;
    expect(a.positions.get("api-gateway")).toEqual({ x: 0, y: 0 });

    // Same ids, different counts (and reversed order): same layout object.
    const recounted: ServiceMapSnapshot = {
      ...first,
      seq: 2,
      nodes: [...first.nodes]
        .reverse()
        .map((n) => ({ ...n, spans: n.spans * 3 + 1 })),
      edges: first.edges.map((e) => ({ ...e, calls: 1 })),
    };
    expect(graphSignature(recounted)).toBe(graphSignature(first));
    rerender({ s: recounted });
    expect(result.current).toBe(a);

    // A new edge: new layout, already-placed nodes keep their positions.
    rerender({ s: frames[1]! });
    const b = result.current;
    expect(b).not.toBe(a);
    for (const [id, p] of a.positions) {
      expect(b.positions.get(id)).toEqual(p);
    }
    expect(b.tray.count).toBeLessThan(a.tray.count);
  });

  it("lays the graph out again around a new hub (a restarted engine), keeping the slot", () => {
    const frame = fixtureSnapshots(shop()).at(-1)!;
    const slot = { current: null };
    const { result, rerender } = renderHook(
      ({ s }: { s: ServiceMapSnapshot }) => useMapLayout(s, undefined, slot),
      { initialProps: { s: frame } }
    );
    expect(result.current.state?.hub).toBe("api-gateway");
    // The restarted run has no hub yet: the old layout stays meanwhile.
    rerender({ s: { ...frame, seq: 2, hub: null } });
    expect(result.current.state?.hub).toBe("api-gateway");
    rerender({ s: { ...frame, seq: 3, hub: "checkout" } });
    expect(result.current.state?.hub).toBe("checkout");
    expect(result.current.positions.get("checkout")).toEqual({ x: 0, y: 0 });
  });

  it("with layoutFrames, gives the same layout as seeing every frame in turn", () => {
    const frames = fixtureSnapshots(shop());
    const live = renderHook(
      ({ s }: { s: ServiceMapSnapshot }) => useMapLayout(s),
      { initialProps: { s: frames[0]! } }
    );
    for (const f of frames.slice(1)) live.rerender({ s: f });
    const replay = renderHook(() =>
      useMapLayout(frames.at(-1)!, frames.slice(0, -1))
    );
    expect([...replay.result.current.positions]).toEqual([
      ...live.result.current.positions,
    ]);
  });
});

describe("edge and node style scales", () => {
  it("edge width is a step scale of calls, never normalised to a running max", () => {
    expect(edgeStrokeWidth(0)).toBe(EDGE_MIN_WIDTH);
    expect(edgeStrokeWidth(1)).toBe(1);
    expect(edgeStrokeWidth(9)).toBe(1);
    expect(edgeStrokeWidth(10)).toBe(1.5);
    expect(edgeStrokeWidth(99)).toBe(1.5);
    expect(edgeStrokeWidth(100)).toBe(2);
    expect(edgeStrokeWidth(999)).toBe(2);
    expect(edgeStrokeWidth(1000)).toBe(3);
    expect(edgeStrokeWidth(1e9)).toBe(EDGE_MAX_WIDTH);
    expect(edgeStrokeWidth(Number.NaN)).toBe(EDGE_MIN_WIDTH);
    expect(edgeStrokeWidth(Number.POSITIVE_INFINITY)).toBe(EDGE_MIN_WIDTH);
    // The same edge keeps its width whatever else is on the map.
    const w = edgeVisual({
      calls: 500,
      active: true,
      virtual: false,
    }).strokeWidth;
    expect(w).toBe(2);
  });

  it("dims inactive edges and dashes virtual ones; real edges are solid", () => {
    const on = edgeVisual({ calls: 10, active: true, virtual: false });
    const off = edgeVisual({ calls: 10, active: false, virtual: true });
    expect(off.opacity).toBeLessThan(on.opacity);
    expect(off.opacity).toBe(EDGE_DIM_OPACITY);
    expect(on.strokeDasharray).toBe(REAL_DASH);
    expect(off.strokeDasharray).toBe(VIRTUAL_DASH);
    expect(VIRTUAL_DASH).toBe("6 5");
    expect(off.strokeWidth).toBe(on.strokeWidth);
  });

  it("an edge out of focus is dimmed like an inactive one; a coloured edge is a little stronger than a neutral one", () => {
    const e = { calls: 10, active: true, virtual: false };
    const neutral = edgeVisual(e, "neutral");
    const warn = edgeVisual(e, "warn");
    const failing = edgeVisual(e, "failing");
    expect(neutral.opacity).toBeLessThan(warn.opacity);
    expect(failing.opacity).toBe(warn.opacity);
    expect(neutral.opacity).toBeGreaterThan(EDGE_DIM_OPACITY);
    for (const tone of ["neutral", "warn", "failing"] as const) {
      expect(edgeVisual(e, tone, true).opacity).toBe(EDGE_DIM_OPACITY);
    }
  });

  it("edgeTone follows the target's status", () => {
    const ok = { calls: 100, errors: 0 };
    expect(edgeTone(ok, "ok")).toBe("neutral");
    expect(edgeTone(ok, null)).toBe("neutral");
    expect(edgeTone(ok, "idle")).toBe("neutral");
    expect(edgeTone(ok, "unknown")).toBe("neutral");
    expect(edgeTone(ok, "warn")).toBe("warn");
    expect(edgeTone(ok, "failing")).toBe("failing");
    // The target's state wins over a clean edge, and failing over warn.
    expect(edgeTone({ calls: 100, errors: 1 }, "failing")).toBe("failing");
  });

  it("edgeTone follows the edge's own failures: 5 % and at least 3 is red, 5 % and fewer is amber", () => {
    // 5 failures out of 100: 5 % and at least 3 → red, whatever the target.
    expect(edgeTone({ calls: 100, errors: 5 }, "ok")).toBe("failing");
    expect(edgeTone({ calls: 60, errors: 3 }, null)).toBe("failing");
    expect(edgeTone({ calls: 4, errors: 3 }, "ok")).toBe("failing");
    // Under 5 %: not a failing edge.
    expect(edgeTone({ calls: 100, errors: 4 }, "ok")).toBe("neutral");
    expect(edgeTone({ calls: 1000, errors: 49 }, null)).toBe("neutral");
    // 1 failure out of 2 calls is not a failing connection: amber.
    expect(edgeTone({ calls: 2, errors: 1 }, "ok")).toBe("warn");
    expect(edgeTone({ calls: 7, errors: 1 }, null)).toBe("warn");
    expect(edgeTone({ calls: 40, errors: 2 }, null)).toBe("warn");
    // No calls, no failures.
    expect(edgeTone({ calls: 0, errors: 0 }, null)).toBe("neutral");
  });
});

describe("block-shift tween", () => {
  const A = new Map([
    ["hub", { x: 0, y: 0 }],
    ["far", { x: 440, y: 64 }],
  ]);
  const B = new Map([
    ["hub", { x: 0, y: 0 }],
    ["far", { x: 610, y: 64 }],
    ["new", { x: 220, y: 0 }],
  ]);

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("tweens moved nodes over 300 ms with requestAnimationFrame; new nodes appear in place", () => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
    const { result, rerender } = renderHook(
      ({ t }: { t: ReadonlyMap<string, { x: number; y: number }> }) =>
        useTweenedPositions(t),
      {
        initialProps: { t: A as ReadonlyMap<string, { x: number; y: number }> },
      }
    );
    expect(result.current.get("far")).toEqual({ x: 440, y: 64 });
    rerender({ t: B });
    act(() => {
      vi.advanceTimersByTime(16 * 5);
    });
    const mid = result.current.get("far")!;
    expect(mid.x).toBeGreaterThan(440);
    expect(mid.x).toBeLessThan(610);
    expect(mid.y).toBe(64);
    expect(result.current.get("new")).toEqual({ x: 220, y: 0 });
    expect(result.current.get("hub")).toEqual({ x: 0, y: 0 });
    act(() => {
      vi.advanceTimersByTime(SHIFT_TWEEN_MS + 50);
    });
    expect(result.current.get("far")).toEqual({ x: 610, y: 64 });
  });

  it("jumps straight to the new positions under prefers-reduced-motion", () => {
    vi.stubGlobal(
      "matchMedia",
      (q: string) =>
        ({ matches: q.includes("reduce"), media: q }) as MediaQueryList
    );
    expect(prefersReducedMotion()).toBe(true);
    const { result, rerender } = renderHook(
      ({ t }: { t: ReadonlyMap<string, { x: number; y: number }> }) =>
        useTweenedPositions(t),
      {
        initialProps: { t: A as ReadonlyMap<string, { x: number; y: number }> },
      }
    );
    rerender({ t: B });
    expect(result.current.get("far")).toEqual({ x: 610, y: 64 });
  });
});

describe("perf fixture", () => {
  it("has 500 nodes and 900 distinct edges, all laid out without NaN", () => {
    const f = perfFixture(500, 900);
    expect(f.nodes).toHaveLength(500);
    expect(f.edges).toHaveLength(900);
    expect(new Set(f.edges.map((e) => `${e.source}>${e.target}`)).size).toBe(
      900
    );
    const last = discover(f).at(-1)!;
    const layout = updateLayout(null, last);
    const all = allPositions(layout);
    expect(all.size).toBe(500);
    for (const p of all.values()) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  });
});

describe("useNodeDetails", () => {
  const snapshot = fixtureSnapshot(discover(shop()).at(-1)!, {
    latency: {},
  });
  const node = (id: string) => snapshot.nodes.find((n) => n.id === id)!;
  const details = (p95Ms: number) => ({ p95Ms, operations: [] });

  /** A promise the test settles by hand. */
  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads when a service is selected: loading first, then the answer", async () => {
    const d = deferred<ReturnType<typeof details>>();
    const load = vi.fn<LoadNodeDetails>(() => d.promise);
    const { result } = renderHook(() => useNodeDetails(load, node("checkout")));
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({
      service: "checkout",
      basis: "requests",
    });
    expect(result.current).toEqual({ details: null, loading: true });
    await act(async () => d.resolve(details(120)));
    expect(result.current).toEqual({ details: details(120), loading: false });
  });

  it("asks with the basis of the node's timing", () => {
    const n = node("checkout");
    const outgoing = {
      ...n,
      latency: { ...n.latency!, basis: "outgoing" as const },
    };
    const load = vi.fn<LoadNodeDetails>(async () => details(1));
    renderHook(() => useNodeDetails(load, outgoing));
    expect(load).toHaveBeenCalledWith({
      service: "checkout",
      basis: "outgoing",
    });
  });

  it("does nothing without a loader, without a node, or for a database, queue or external API", () => {
    const load = vi.fn<LoadNodeDetails>(async () => details(1));
    const none = renderHook(() => useNodeDetails(undefined, node("checkout")));
    expect(none.result.current).toEqual({ details: null, loading: false });
    const nobody = renderHook(() => useNodeDetails(load, null));
    expect(nobody.result.current).toEqual({ details: null, loading: false });
    for (const id of ["postgres", "kafka", "stripe"]) {
      const r = renderHook(() => useNodeDetails(load, node(id)));
      expect(r.result.current).toEqual({ details: null, loading: false });
    }
    expect(load).not.toHaveBeenCalled();
  });

  it("loads again every DETAILS_REFRESH_MS, keeping the last answer meanwhile", async () => {
    vi.useFakeTimers();
    const answers = [details(100), details(200)];
    const load = vi.fn<LoadNodeDetails>(async () => answers.shift()!);
    const { result } = renderHook(() => useNodeDetails(load, node("checkout")));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toEqual({ details: details(100), loading: false });
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DETAILS_REFRESH_MS - 1);
    });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual({ details: details(200), loading: false });
  });

  it("keeps showing the last answer while a refresh is under way, and when it fails", async () => {
    vi.useFakeTimers();
    const second = deferred<ReturnType<typeof details>>();
    let n = 0;
    const load = vi.fn<LoadNodeDetails>(() =>
      ++n === 1 ? Promise.resolve(details(100)) : second.promise
    );
    const { result } = renderHook(() => useNodeDetails(load, node("checkout")));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DETAILS_REFRESH_MS);
    });
    // The refresh is pending: the old answer stays, nothing says "loading".
    expect(result.current).toEqual({ details: details(100), loading: false });
    await act(async () => second.reject(new Error("backend down")));
    expect(result.current).toEqual({ details: details(100), loading: false });
  });

  it("a failed first load ends loading with no details", async () => {
    const load = vi.fn<LoadNodeDetails>(() => Promise.reject(new Error("x")));
    const { result } = renderHook(() => useNodeDetails(load, node("checkout")));
    expect(result.current.loading).toBe(true);
    await act(async () => {});
    expect(result.current).toEqual({ details: null, loading: false });
  });

  it("ignores a late answer for the node that was selected before", async () => {
    const first = deferred<ReturnType<typeof details>>();
    const second = deferred<ReturnType<typeof details>>();
    const load = vi.fn<LoadNodeDetails>(({ service }) =>
      service === "checkout" ? first.promise : second.promise
    );
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useNodeDetails(load, node(id)),
      { initialProps: { id: "checkout" } }
    );
    rerender({ id: "catalog" });
    // The new node never shows the old node's answer, not even while loading.
    expect(result.current).toEqual({ details: null, loading: true });

    await act(async () => first.resolve(details(111)));
    expect(result.current).toEqual({ details: null, loading: true });

    await act(async () => second.resolve(details(222)));
    expect(result.current).toEqual({ details: details(222), loading: false });
  });

  it("stops asking when the node is deselected or the component goes away", async () => {
    vi.useFakeTimers();
    const load = vi.fn<LoadNodeDetails>(async () => details(1));
    const { rerender, unmount } = renderHook(
      ({ n }: { n: ReturnType<typeof node> | null }) => useNodeDetails(load, n),
      {
        initialProps: { n: node("checkout") as ReturnType<typeof node> | null },
      }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(load).toHaveBeenCalledTimes(1);
    rerender({ n: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DETAILS_REFRESH_MS * 3);
    });
    expect(load).toHaveBeenCalledTimes(1);

    rerender({ n: node("checkout") });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(load).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DETAILS_REFRESH_MS * 3);
    });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
