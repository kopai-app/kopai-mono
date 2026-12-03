/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ServiceMapSnapshot } from "../engine/types.js";
import { fixtureSnapshot } from "../test-utils/fixture-snapshot.js";
import {
  ServiceMapHeader,
  ServiceMapNotice,
  agoText,
  detailLines,
  diagnosticsText,
  incompleteText,
  scanStatusText,
  spokenStatus,
  statusParts,
} from "./ServiceMapHeader.js";

afterEach(cleanup);

const one = { id: "api", kind: "service" as const, spans: 42_180 };

function snap(
  over: Parameters<typeof fixtureSnapshot>[1] = {}
): ServiceMapSnapshot {
  return fixtureSnapshot({ nodes: [one], edges: [], hub: "api" }, over);
}

function summary() {
  return screen.getByTestId("sm-summary").textContent ?? "";
}

describe("agoText", () => {
  it("is seconds under a minute, then whole minutes, rounded down", () => {
    expect(agoText(0)).toBe("0 s");
    expect(agoText(999)).toBe("0 s");
    expect(agoText(4_900)).toBe("4 s");
    expect(agoText(59_999)).toBe("59 s");
    expect(agoText(60_000)).toBe("1 min");
    expect(agoText(179_000)).toBe("2 min");
    expect(agoText(-5_000)).toBe("0 s");
  });
});

describe("statusParts", () => {
  it("lists the pieces per scan state", () => {
    const cases: [Parameters<typeof snap>[0], string[]][] = [
      [
        { scan: { state: "idle", stopReason: null } },
        ["Looking for spans…", "1 service"],
      ],
      [
        { coveredMin: 0, scan: { state: "seeding", stopReason: null } },
        ["Looking for spans…", "1 service"],
      ],
      [
        { coveredMin: 6, scan: { state: "scanning", stopReason: null } },
        ["Reading older spans…", "covers 6 of 60 min", "1 service"],
      ],
      [
        { coveredMin: 6, scan: { state: "probing", stopReason: "budget" } },
        ["Checking unconnected services…", "1 service"],
      ],
      [{}, ["Live", "1 service", "refreshes every 10 s"]],
      [
        { scan: { state: "live", stopReason: "no-more-data" } },
        ["Live", "1 service", "refreshes every 10 s"],
      ],
      [
        { coveredMin: 6, scan: { state: "live", stopReason: "budget" } },
        [
          "Live",
          "1 service",
          "covers 6 of 60 min (request limit reached)",
          "refreshes every 10 s",
        ],
      ],
      [
        { coveredMin: 6, scan: { state: "live", stopReason: "error" } },
        [
          "Live",
          "1 service",
          "covers 6 of 60 min (a request failed)",
          "refreshes every 10 s",
        ],
      ],
      [
        { scan: { behindMs: 42_400 } },
        ["Catching up", "42 s behind", "1 service"],
      ],
      [
        { scan: { state: "paused", stopReason: null } },
        ["Paused while the tab is hidden", "1 service"],
      ],
      [{ scan: { state: "error", stopReason: null }, error: "x" }, []],
    ];
    for (const [over, parts] of cases) {
      expect(statusParts(snap(over))).toEqual(parts);
    }
  });

  it("adds 'updated … ago' only to a live map that is not behind", () => {
    expect(statusParts(snap(), 4_900)).toEqual([
      "Live",
      "1 service",
      "updated 4 s ago",
      "refreshes every 10 s",
    ]);
    expect(statusParts(snap({ scan: { behindMs: 42_400 } }), 4_900)).toEqual([
      "Catching up",
      "42 s behind",
      "1 service",
    ]);
  });

  it("counts only services, singular and plural, and leaves the count out for an empty map", () => {
    const db = { id: "db", kind: "database" as const, spans: 0 };
    const queue = { id: "mq", kind: "messaging" as const, spans: 0 };
    const api = { id: "ext", kind: "external" as const, spans: 0 };
    const withDb = fixtureSnapshot({ nodes: [one, db], edges: [], hub: "api" });
    expect(statusParts(withDb)).toContain("1 service");
    const three = fixtureSnapshot({
      nodes: [
        one,
        { id: "web", kind: "service", spans: 10 },
        { id: "cart", kind: "service", spans: 10 },
        db,
        queue,
        api,
        { id: "mq2", kind: "messaging", spans: 0 },
      ],
      edges: [],
      hub: "api",
    });
    expect(statusParts(three)).toContain("3 services");
    // Only databases, queues and APIs: the part is still shown.
    const noServices = fixtureSnapshot({
      nodes: [db, queue],
      edges: [],
      hub: "db",
    });
    expect(statusParts(noServices)).toContain("0 services");
    const none = fixtureSnapshot({ nodes: [], edges: [], hub: "" });
    expect(statusParts(none)).toEqual(["Live", "refreshes every 10 s"]);
  });
});

describe("scanStatusText", () => {
  it("joins the pieces with ' · '", () => {
    expect(scanStatusText(snap(), 4_000)).toBe(
      "Live · 1 service · updated 4 s ago · refreshes every 10 s"
    );
  });

  it("is null when the scan failed", () => {
    expect(scanStatusText(snap({ scan: { state: "error" } }))).toBeNull();
  });
});

describe("spokenStatus", () => {
  it("is the state in words, plus why the scan stopped early", () => {
    const cases: [Parameters<typeof snap>[0], string][] = [
      [{ scan: { state: "idle", stopReason: null } }, "Looking for spans"],
      [{ scan: { state: "seeding", stopReason: null } }, "Looking for spans"],
      [
        { coveredMin: 6, scan: { state: "scanning", stopReason: null } },
        "Reading older spans",
      ],
      [
        { coveredMin: 6, scan: { state: "probing", stopReason: "budget" } },
        "Checking unconnected services · request limit reached",
      ],
      [{}, "Live"],
      [{ scan: { state: "live", stopReason: "no-more-data" } }, "Live"],
      [
        { coveredMin: 6, scan: { state: "live", stopReason: "budget" } },
        "Live · request limit reached",
      ],
      [
        { coveredMin: 6, scan: { state: "live", stopReason: "error" } },
        "Live · a request failed",
      ],
      [{ scan: { behindMs: 42_400 } }, "Catching up"],
      [
        { scan: { state: "paused", stopReason: null } },
        "Paused while the tab is hidden",
      ],
      [{ scan: { state: "error", stopReason: null }, error: "x" }, ""],
    ];
    for (const [over, text] of cases) {
      expect(spokenStatus(snap(over))).toBe(text);
    }
    expect(spokenStatus(null)).toBe("Looking for spans");
  });
});

describe("ServiceMapHeader", () => {
  it("shows the title and the status line per state", () => {
    const cases: [Parameters<typeof snap>[0], string][] = [
      [
        { coveredMin: 6, scan: { state: "scanning", stopReason: null } },
        "Reading older spans… · covers 6 of 60 min · 1 service",
      ],
      [
        { coveredMin: 6, scan: { state: "probing", stopReason: "budget" } },
        "Checking unconnected services… · 1 service",
      ],
      [
        { coveredMin: 0, scan: { state: "seeding", stopReason: null } },
        "Looking for spans… · 1 service",
      ],
      [{}, "Live · 1 service · refreshes every 10 s"],
      [
        { coveredMin: 6, scan: { state: "live", stopReason: "budget" } },
        "Live · 1 service · covers 6 of 60 min (request limit reached) · refreshes every 10 s",
      ],
      [{ scan: { behindMs: 42_400 } }, "Catching up · 42 s behind · 1 service"],
      [
        { scan: { state: "paused", stopReason: null } },
        "Paused while the tab is hidden · 1 service",
      ],
    ];
    for (const [over, text] of cases) {
      const { unmount } = render(<ServiceMapHeader snapshot={snap(over)} />);
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
        "Service map"
      );
      expect(summary()).toBe(text);
      unmount();
    }
  });

  it("shows no status line when the scan failed", () => {
    render(
      <ServiceMapHeader
        snapshot={snap({
          scan: { state: "error", stopReason: null },
          error: "x",
        })}
      />
    );
    expect(screen.queryByTestId("sm-summary")).toBeNull();
    expect(screen.getByTestId("sm-live-status").textContent).toBe("");
  });

  it("says 'Looking for spans…' before the first snapshot", () => {
    render(<ServiceMapHeader snapshot={null} />);
    expect(summary()).toBe("Looking for spans…");
    expect(screen.getByTestId("sm-live-status").textContent).toBe(
      "Looking for spans"
    );
  });

  it("shows how long ago the map changed, and keeps it out of the announcement", () => {
    render(
      <ServiceMapHeader snapshot={snap()} updatedAt={Date.now() - 4_000} />
    );
    expect(summary()).toMatch(
      /^Live · 1 service · updated [4-5] s ago · refreshes every 10 s$/
    );
    expect(screen.getByTestId("sm-live-status").textContent).toBe("Live");
  });

  it("omits 'updated … ago' without an update time", () => {
    render(<ServiceMapHeader snapshot={snap()} />);
    expect(summary()).not.toContain("updated");
  });

  it("announces the status in one polite live region", () => {
    const { container } = render(<ServiceMapHeader snapshot={snap()} />);
    const live = container.querySelectorAll("[aria-live]");
    expect(live).toHaveLength(1);
    expect(live[0]).toBe(screen.getByTestId("sm-live-status"));
    expect(live[0]!.getAttribute("aria-live")).toBe("polite");
    expect(live[0]!.classList).toContain("sr-only");
  });

  it("announces the same words while only the coverage, counts and delay change", () => {
    const spoken = () => screen.getByTestId("sm-live-status").textContent;
    const two = (over: Parameters<typeof snap>[0]) =>
      fixtureSnapshot(
        {
          nodes: [one, { id: "web", kind: "service", spans: 9 }],
          edges: [],
          hub: "api",
        },
        over
      );
    // Scanning: coverage and the number of services grow.
    const { rerender } = render(
      <ServiceMapHeader
        snapshot={snap({
          coveredMin: 6,
          scan: { state: "scanning", stopReason: null },
        })}
      />
    );
    const first = summary();
    expect(spoken()).toBe("Reading older spans");
    rerender(
      <ServiceMapHeader
        snapshot={two({
          coveredMin: 24,
          scan: { state: "scanning", stopReason: null },
        })}
      />
    );
    expect(summary()).not.toBe(first);
    expect(spoken()).toBe("Reading older spans");

    // Catching up: the delay shrinks.
    rerender(
      <ServiceMapHeader snapshot={snap({ scan: { behindMs: 42_400 } })} />
    );
    const behind = summary();
    expect(spoken()).toBe("Catching up");
    rerender(
      <ServiceMapHeader snapshot={two({ scan: { behindMs: 12_000 } })} />
    );
    expect(summary()).not.toBe(behind);
    expect(spoken()).toBe("Catching up");

    // Live after a partial scan: the reason stays, the coverage may change.
    rerender(
      <ServiceMapHeader
        snapshot={snap({
          coveredMin: 6,
          scan: { state: "live", stopReason: "budget" },
        })}
      />
    );
    expect(spoken()).toBe("Live · request limit reached");
    rerender(
      <ServiceMapHeader
        snapshot={two({
          coveredMin: 9,
          scan: { state: "live", stopReason: "budget" },
        })}
      />
    );
    expect(spoken()).toBe("Live · request limit reached");
  });

  it("has no Details toggle, error or diagnostics (they live in the legend and the notice)", () => {
    render(
      <ServiceMapHeader
        snapshot={snap({
          error: "HTTP 503",
          diagnostics: { dupes: 2, nodeCapHit: true },
          scan: { state: "error", stopReason: null },
        })}
      />
    );
    expect(screen.queryByTestId("sm-details-toggle")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/duplicate/)).toBeNull();
    expect(screen.queryByText(/incomplete/)).toBeNull();
  });

  it("keeps a fixed-height header, with the status truncating instead of wrapping", () => {
    const { container } = render(<ServiceMapHeader snapshot={snap()} />);
    expect(container.querySelector("header")!.className).toContain("h-[58px]");
    expect(screen.getByTestId("sm-summary").className).toContain("truncate");
  });
});

describe("detailLines", () => {
  it("lists the scan's figures in plain words", () => {
    const lines = detailLines(
      snap({
        coveredMin: 6,
        scan: { state: "live", stopReason: "budget" },
        diagnostics: { dupes: 2, lateUnpaired: 300, clientNoPeer: 12 },
      })
    );
    expect(lines).toHaveLength(7);
    expect(lines[0]).toBe("Built from 42,180 spans in the past 60 min");
    expect(lines[1]).toBe(
      "Covers 6 of 60 min (partial: request limit reached)"
    );
    expect(lines[2]).toBe(
      "New spans appear after a 30 s delay, checked every 10 s"
    );
    expect(lines[3]).toContain("312 calls could not be attributed");
    expect(lines[4]).toContain("2 duplicate spans skipped");
    expect(lines[5]).toContain("0 dropped");
    expect(lines[6]).toContain("0 bad timestamps");
  });

  it("has no 'partial' note when the whole window was read", () => {
    expect(detailLines(snap())[1]).not.toContain("partial");
  });
});

describe("diagnosticsText", () => {
  it("shows only the non-zero counters", () => {
    expect(
      diagnosticsText(
        snap({
          diagnostics: { lateUnpaired: 300, clientNoPeer: 12, dupes: 18 },
        })
      )
    ).toBe("312 calls could not be attributed · 18 duplicate spans skipped");
  });

  it("uses thousands separators, and is empty when every counter is zero", () => {
    expect(
      diagnosticsText(
        snap({ diagnostics: { dropped: 12_345, badTimestamp: 1_002 } })
      )
    ).toBe("12,345 dropped (buffer full) · 1,002 bad timestamps");
    expect(diagnosticsText(snap())).toBe("");
  });
});

describe("incompleteText", () => {
  it("names each cap that was hit", () => {
    expect(incompleteText(snap())).toEqual([]);
    expect(
      incompleteText(
        snap({
          diagnostics: {
            nodeCapHit: true,
            edgesDropped: 3,
            seedTruncated: true,
          },
        })
      )
    ).toEqual([
      "Map incomplete: more than 2,000 services",
      "Map incomplete: more than 2,500 connections",
      expect.stringMatching(
        /^Map incomplete: the overview query hit its row limit/
      ),
    ]);
    expect(
      incompleteText(snap({ diagnostics: { latencyTruncated: true } }))
    ).toEqual([
      "Timing incomplete: the timing query hit its row limit, so some cards may be missing numbers",
    ]);
  });
});

describe("ServiceMapNotice", () => {
  it("shows the error with a Retry button that calls onRetry", () => {
    const onRetry = vi.fn();
    render(
      <ServiceMapNotice
        snapshot={snap({
          error: "HTTP 503 Service Unavailable",
          scan: { state: "error", stopReason: null },
        })}
        onRetry={onRetry}
      />
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Couldn't load more spans");
    expect(alert.textContent).toContain("HTTP 503 Service Unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows an error set on a live scan too", () => {
    render(<ServiceMapNotice snapshot={snap({ error: "boom" })} />);
    expect(screen.getByRole("alert").textContent).toContain("boom");
  });

  it("warns that the map is incomplete when a cap is hit", () => {
    render(
      <ServiceMapNotice
        snapshot={snap({ diagnostics: { nodeCapHit: true } })}
      />
    );
    expect(
      screen.getAllByTestId("sm-incomplete").map((e) => e.textContent)
    ).toEqual(["Map incomplete: more than 2,000 services"]);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lists every incomplete reason", () => {
    render(
      <ServiceMapNotice
        snapshot={snap({
          diagnostics: { nodeCapHit: true, edgesDropped: 3 },
        })}
      />
    );
    expect(screen.getAllByTestId("sm-incomplete")).toHaveLength(2);
  });

  it("shows the hint when there is nothing worse", () => {
    render(
      <ServiceMapNotice
        snapshot={snap()}
        hint="No calls between services yet"
      />
    );
    expect(screen.getByRole("note").textContent).toBe(
      "No calls between services yet"
    );
  });

  it("puts the error before the incomplete warning, and that before the hint", () => {
    const { rerender } = render(
      <ServiceMapNotice
        snapshot={snap({
          error: "boom",
          diagnostics: { nodeCapHit: true },
        })}
        hint="a hint"
      />
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByText("a hint")).toBeNull();
    rerender(
      <ServiceMapNotice
        snapshot={snap({ diagnostics: { nodeCapHit: true } })}
        hint="a hint"
      />
    );
    expect(screen.queryByText("a hint")).toBeNull();
    expect(screen.getByTestId("sm-incomplete")).toBeTruthy();
  });

  it("leaves out the diagnostics counters", () => {
    render(
      <ServiceMapNotice
        snapshot={snap({
          error: "boom",
          diagnostics: { dupes: 18, lateUnpaired: 300 },
        })}
      />
    );
    expect(screen.getByRole("alert").textContent).not.toMatch(
      /duplicate|attributed/
    );
  });

  it("renders nothing when there is nothing to say", () => {
    const { container, rerender } = render(
      <ServiceMapNotice snapshot={snap()} />
    );
    expect(container.firstChild).toBeNull();
    rerender(<ServiceMapNotice snapshot={snap()} hint="" />);
    expect(container.firstChild).toBeNull();
    rerender(<ServiceMapNotice snapshot={snap()} hint={null} />);
    expect(container.firstChild).toBeNull();
    rerender(<ServiceMapNotice snapshot={null} hint="a hint" />);
    expect(container.firstChild).toBeNull();
  });
});
