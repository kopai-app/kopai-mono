// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FAILING_ERROR_RATE, FAILING_MIN_ERRORS } from "../engine/config.js";
import { discover, shop } from "../layout/fixtures.js";
import { fixtureSnapshot } from "../test-utils/fixture-snapshot.js";
import { HELP_SECTIONS, LEGEND_TEXT, Legend, legendContent } from "./Legend.js";
import { detailLines } from "./ServiceMapHeader.js";

afterEach(cleanup);

const last = () => discover(shop()).at(-1)!;
const shown = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-legend]")].map((li) =>
    li.getAttribute("data-legend")
  );

const ALWAYS = ["ok", "failing", "warn", "edges", "inferred", "help"];

describe("Legend", () => {
  it("lists the always-shown entries when it is given no map", () => {
    const { container } = render(<Legend />);
    expect(shown(container)).toEqual(ALWAYS);
  });

  it("lists only the always-shown entries when every card is as usual", () => {
    const calm = fixtureSnapshot(last(), { latency: {} });
    const { container } = render(<Legend snapshot={calm} />);
    expect(shown(container)).toEqual(ALWAYS);
  });

  it("adds 'slow' while a card is slower than usual", () => {
    const snap = fixtureSnapshot(last(), { latency: { slow: ["postgres"] } });
    const { container } = render(<Legend snapshot={snap} />);
    expect(shown(container)).toEqual([
      "ok",
      "failing",
      "warn",
      "slow",
      "edges",
      "inferred",
      "help",
    ]);
    expect(
      container.querySelector('[data-legend="slow"]')?.textContent
    ).toContain("Slower than usual");
  });

  it("adds 'quiet' while a card has a grey dot", () => {
    const snap = fixtureSnapshot(last(), {
      inactive: ["report-cron"],
      latency: {},
    });
    const { container } = render(<Legend snapshot={snap} />);
    expect(shown(container)).toEqual([
      "ok",
      "failing",
      "warn",
      "quiet",
      "edges",
      "inferred",
      "help",
    ]);
  });
});

describe("legendContent", () => {
  it("flags slow and quiet independently", () => {
    expect(
      legendContent(
        fixtureSnapshot(last(), {
          inactive: ["report-cron"],
          latency: { slow: ["postgres"], failing: ["sendgrid"] },
        })
      )
    ).toEqual({ slow: true, quiet: true });
    expect(
      legendContent(
        fixtureSnapshot(last(), { latency: { slow: ["postgres"] } })
      )
    ).toEqual({ slow: true, quiet: false });
  });

  it("is neither when every card is healthy or failing", () => {
    expect(
      legendContent(
        fixtureSnapshot(last(), { latency: { failing: ["sendgrid"] } })
      )
    ).toEqual({ slow: false, quiet: false });
  });

  it("counts cards without timing yet as quiet", () => {
    expect(legendContent(fixtureSnapshot(last()))).toEqual({
      slow: false,
      quiet: true,
    });
  });
});

describe("Legend help panel", () => {
  const snapshot = () => fixtureSnapshot(last(), { latency: {} });

  it("is closed until the toggle is clicked", () => {
    render(<Legend snapshot={snapshot()} />);
    const toggle = screen.getByTestId("sm-details-toggle");
    expect(toggle.textContent).toContain("How these numbers are calculated");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("sm-details")).toBeNull();
  });

  it("opens with the help sections and the lines of this map", () => {
    const snap = snapshot();
    render(<Legend snapshot={snap} />);
    const toggle = screen.getByTestId("sm-details-toggle");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const panel = screen.getByTestId("sm-details");
    expect(toggle.getAttribute("aria-controls")).toBe(panel.id);

    const titles = [...panel.querySelectorAll("h3")].map((h) => h.textContent);
    expect(titles).toEqual([...HELP_SECTIONS.map((s) => s.title), "This map"]);
    for (const sec of HELP_SECTIONS) {
      for (const line of sec.lines) expect(panel.textContent).toContain(line);
    }
    const lines = [...panel.querySelectorAll("li")].map((l) => l.textContent);
    expect(lines).toEqual(detailLines(snap));
    expect(lines).toHaveLength(7);
  });

  it("shows only the help sections when it has no map", () => {
    render(<Legend />);
    fireEvent.click(screen.getByTestId("sm-details-toggle"));
    const titles = [
      ...screen.getByTestId("sm-details").querySelectorAll("h3"),
    ].map((h) => h.textContent);
    expect(titles).toEqual(HELP_SECTIONS.map((s) => s.title));
  });

  it("toggles on a second click", () => {
    render(<Legend snapshot={snapshot()} />);
    const toggle = screen.getByTestId("sm-details-toggle");
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(screen.queryByTestId("sm-details")).toBeNull();
  });

  it("closes on Escape", () => {
    render(<Legend snapshot={snapshot()} />);
    fireEvent.click(screen.getByTestId("sm-details-toggle"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("sm-details")).toBeNull();
  });

  it("marks an Escape pressed inside its map as used, and leaves one from elsewhere alone", () => {
    render(
      <div>
        <button type="button">outside</button>
        <section className="sm-root">
          <button type="button">card</button>
          <Legend snapshot={snapshot()} />
        </section>
      </div>
    );
    const toggle = screen.getByTestId("sm-details-toggle");
    // fireEvent returns false when a listener called preventDefault.
    fireEvent.click(toggle);
    expect(fireEvent.keyDown(toggle, { key: "Escape" })).toBe(false);
    expect(screen.queryByTestId("sm-details")).toBeNull();

    fireEvent.click(toggle);
    expect(fireEvent.keyDown(screen.getByText("card"), { key: "Escape" })).toBe(
      false
    );
    expect(screen.queryByTestId("sm-details")).toBeNull();

    fireEvent.click(toggle);
    expect(
      fireEvent.keyDown(screen.getByText("outside"), { key: "Escape" })
    ).toBe(true);
    expect(screen.queryByTestId("sm-details")).toBeNull();

    // Closed, it takes no Escape at all.
    expect(fireEvent.keyDown(toggle, { key: "Escape" })).toBe(true);
  });

  it("leaves an Escape that something else already used", () => {
    render(<Legend snapshot={snapshot()} />);
    const toggle = screen.getByTestId("sm-details-toggle");
    fireEvent.click(toggle);
    const used = (e: KeyboardEvent) => e.preventDefault();
    window.addEventListener("keydown", used, true);
    try {
      fireEvent.keyDown(toggle, { key: "Escape" });
    } finally {
      window.removeEventListener("keydown", used, true);
    }
    expect(screen.getByTestId("sm-details")).toBeTruthy();
  });

  it("closes on a mousedown outside, but not inside the panel", () => {
    render(
      <div>
        <button type="button">outside</button>
        <Legend snapshot={snapshot()} />
      </div>
    );
    fireEvent.click(screen.getByTestId("sm-details-toggle"));
    fireEvent.mouseDown(screen.getByTestId("sm-details"));
    expect(screen.getByTestId("sm-details")).toBeTruthy();
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(screen.queryByTestId("sm-details")).toBeNull();
  });
});

describe("Legend wording", () => {
  const allText = (
    legend: Record<string, string>,
    help: readonly { title: string; lines: readonly string[] }[]
  ) =>
    [
      ...Object.values(legend),
      ...help.flatMap((sec) => [sec.title, ...sec.lines]),
    ].join("\n");

  it("names failed calls in the dot rules, never just calls", () => {
    const n = FAILING_MIN_ERRORS;
    const pct = `${Math.round(FAILING_ERROR_RATE * 100)}%`;
    expect(LEGEND_TEXT.warn).toContain(`fewer than ${n} failed calls`);
    const dots = HELP_SECTIONS[0]!.lines.find((l) => l.startsWith("Red dot"))!;
    expect(dots).toContain(
      `${pct} or more failed, and at least ${n} failed calls`
    );
    expect(dots).toContain(`but fewer than ${n} failed calls`);
    // A bare "3 calls" would read as all calls, not failed ones.
    expect(allText(LEGEND_TEXT, HELP_SECTIONS)).not.toMatch(/\b\d+ calls\b/);
  });

  it("takes every number from the constants the map uses", async () => {
    vi.resetModules();
    vi.doMock("../engine/config.js", async (original) => ({
      ...(await original<typeof import("../engine/config.js")>()),
      FAILING_ERROR_RATE: 0.12,
      FAILING_MIN_ERRORS: 7,
      SLOW_RATIO: 2.5,
      SLOW_MIN_DELTA_MS: 40,
      M_MS: 45 * 60_000,
    }));
    vi.doMock("./edge-style.js", async (original) => ({
      ...(await original<typeof import("./edge-style.js")>()),
      EDGE_FAILING_RATE: 0.08,
      EDGE_FAILING_MIN_ERRORS: 4,
    }));
    vi.doMock("./card-text.js", async (original) => ({
      ...(await original<typeof import("./card-text.js")>()),
      RECENT: "last 15 min",
    }));
    try {
      const mocked = await import("./Legend.js");
      const text = allText(mocked.LEGEND_TEXT, mocked.HELP_SECTIONS);
      for (const part of [
        "Failing · 12% or more of calls failed, at least 7",
        "fewer than 7 failed calls",
        "Cards · last 15 min",
        "at least 2.5 times the usual average of the past 45 min, and at least 40 ms slower",
        "12% or more failed, and at least 7 failed calls",
        "no calls in the last 15 min",
        "Lines · past 45 min",
        "8% or more of its calls failed and at least 4 failed",
        "8% or more failed but fewer than 4",
      ]) {
        expect(text).toContain(part);
      }
      // None of the real values is left typed in.
      for (const stale of ["5%", "1.5", " 3 ", "60 min", "10 min", "25 ms"]) {
        expect(text).not.toContain(stale);
      }
    } finally {
      vi.doUnmock("../engine/config.js");
      vi.doUnmock("./edge-style.js");
      vi.doUnmock("./card-text.js");
      vi.resetModules();
    }
  });
});
