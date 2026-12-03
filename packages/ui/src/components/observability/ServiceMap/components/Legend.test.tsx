// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { discover, shop } from "../layout/fixtures.js";
import { fixtureSnapshot } from "../test-utils/fixture-snapshot.js";
import { HELP_SECTIONS, Legend, legendContent } from "./Legend.js";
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
