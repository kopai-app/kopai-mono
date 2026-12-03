import { describe, expect, it } from "vitest";
import type { NodeLatency } from "../engine/types.js";
import {
  AVG_LABEL,
  ERRORS_LABEL,
  RATE_LABEL,
  RECENT,
  cardStatus,
  cardSummary,
  cardText,
  statusLine,
} from "./card-text.js";
import {
  edgeLabel,
  edgeStrokeWidth,
  formatCount,
  formatDuration,
  formatPercent,
  formatRate,
} from "./edge-style.js";
import { baselineSegment, sparklinePath } from "./Sparkline.js";

function lat(p: Partial<NodeLatency>): NodeLatency {
  return {
    basis: "requests",
    points: [],
    currentMs: 200,
    usualMs: 200,
    currentErrorRate: 0,
    currentCalls: 100,
    currentCallsPerSec: 100 / 600,
    currentErrors: 0,
    errorRates: [],
    health: "ok",
    ...p,
  };
}

describe("formatDuration", () => {
  it("picks a short unit", () => {
    expect(formatDuration(0.42)).toBe("0.4 ms");
    // Never "0 ms": a call that short still took some time.
    expect(formatDuration(0.02)).toBe("< 0.1 ms");
    expect(formatDuration(0)).toBe("< 0.1 ms");
    expect(formatDuration(0.05)).toBe("0.1 ms");
    expect(formatDuration(12.4)).toBe("12 ms");
    expect(formatDuration(999)).toBe("999 ms");
    expect(formatDuration(2400)).toBe("2.4 s");
    expect(formatDuration(2000)).toBe("2 s");
    expect(formatDuration(12_400)).toBe("12 s");
    expect(formatDuration(186_000)).toBe("3.1 min");
    expect(formatDuration(Number.NaN)).toBe("—");
  });
});

describe("formatRate", () => {
  it("is always per minute", () => {
    expect(formatRate(1 / 600)).toBe("0.1/min");
    expect(formatRate(0.04)).toBe("2.4/min");
    expect(formatRate(0.4)).toBe("24/min");
    expect(formatRate(1.24)).toBe("74/min");
    expect(formatRate(340 / 60)).toBe("340/min");
    expect(formatRate(1240)).toBe("74k/min");
    expect(formatRate(48_200)).toBe("2.9M/min");
  });

  it("keeps one decimal under 10 a minute and rounds from there", () => {
    expect(formatRate(9.9 / 60)).toBe("9.9/min");
    expect(formatRate(9.96 / 60)).toBe("10/min");
    expect(formatRate(12.4 / 60)).toBe("12/min");
  });

  it("says '< 0.1/min' for a trace of traffic, never 0", () => {
    expect(formatRate(0.0001)).toBe("< 0.1/min");
    expect(formatRate(0.0008)).toBe("< 0.1/min");
    expect(formatRate(0.001)).toBe("0.1/min");
  });

  it("is '0/min' when there is nothing to count", () => {
    expect(formatRate(0)).toBe("0/min");
    expect(formatRate(-1)).toBe("0/min");
    expect(formatRate(Number.NaN)).toBe("0/min");
    expect(formatRate(Number.POSITIVE_INFINITY)).toBe("0/min");
  });
});

describe("formatCount", () => {
  it("shortens thousands and millions", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(7)).toBe("7");
    expect(formatCount(386)).toBe("386");
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1000)).toBe("1k");
    expect(formatCount(1240)).toBe("1.2k");
    expect(formatCount(14_200)).toBe("14k");
    expect(formatCount(3_100_000)).toBe("3.1M");
  });
});

describe("formatPercent", () => {
  it("keeps one decimal under 10 % and never rounds a trace of errors to 0", () => {
    expect(formatPercent(0.075)).toBe("7.5%");
    expect(formatPercent(0.12)).toBe("12%");
    expect(formatPercent(1)).toBe("100%");
    expect(formatPercent(0.0002)).toBe("< 0.1%");
    expect(formatPercent(0)).toBe("0%");
  });
});

describe("edgeLabel", () => {
  it("gives the calls, and the failed share only when calls failed", () => {
    expect(edgeLabel({ calls: 386, errors: 29 })).toEqual({
      calls: "386",
      errors: "7.5%",
    });
    expect(edgeLabel({ calls: 14_200, errors: 0 })).toEqual({
      calls: "14k",
      errors: null,
    });
    expect(edgeLabel({ calls: 50_000, errors: 1 })?.errors).toBe("< 0.1%");
  });

  it("is null for an edge with no calls", () => {
    expect(edgeLabel({ calls: 0, errors: 0 })).toBeNull();
  });
});

describe("edgeStrokeWidth", () => {
  it("steps by calls, never by a running maximum", () => {
    expect(edgeStrokeWidth(0)).toBe(1);
    expect(edgeStrokeWidth(9)).toBe(1);
    expect(edgeStrokeWidth(10)).toBe(1.5);
    expect(edgeStrokeWidth(99)).toBe(1.5);
    expect(edgeStrokeWidth(100)).toBe(2);
    expect(edgeStrokeWidth(999)).toBe(2);
    expect(edgeStrokeWidth(1000)).toBe(3);
    expect(edgeStrokeWidth(Number.NaN)).toBe(1);
  });
});

const idle = () =>
  lat({ currentMs: null, currentCallsPerSec: 0, health: "idle" });
const failingLat = () =>
  lat({
    currentErrorRate: 0.33,
    currentErrors: 4,
    currentCalls: 12,
    health: "failing",
  });
const warnLat = (calls = 2) =>
  lat({ currentErrorRate: 1 / calls, currentErrors: 1, currentCalls: calls });

describe("cardStatus", () => {
  it("is unknown before the first latency answer", () => {
    expect(cardStatus(null)).toBe("unknown");
  });

  it("is idle without recent calls", () => {
    expect(cardStatus(idle())).toBe("idle");
    expect(cardStatus(lat({ currentMs: null }))).toBe("idle");
    expect(cardStatus(lat({ health: "idle" }))).toBe("idle");
  });

  it("is failing when the engine says so", () => {
    expect(cardStatus(failingLat())).toBe("failing");
  });

  it("is warn at 5 % failed with fewer than 3 calls (engine health stays ok)", () => {
    expect(cardStatus(warnLat(2))).toBe("warn");
    expect(
      cardStatus(
        lat({ currentErrorRate: 0.05, currentErrors: 1, currentCalls: 20 })
      )
    ).toBe("warn");
  });

  it("is ok below 5 % or without failed calls, slow or not", () => {
    expect(cardStatus(lat({}))).toBe("ok");
    expect(
      cardStatus(
        lat({ currentErrorRate: 0.004, currentErrors: 2, currentCalls: 500 })
      )
    ).toBe("ok");
    expect(cardStatus(lat({ health: "slow" }))).toBe("ok");
  });
});

describe("cardText", () => {
  it("says there is no timing yet before the first latency answer", () => {
    expect(cardText(null, true)).toEqual({
      status: "unknown",
      slow: false,
      rate: { label: "REQ", value: "—", spoken: "" },
      avg: "—",
      usual: null,
      errors: "—",
      errorsTone: "dim",
      note: "no timing yet",
    });
    expect(cardText(null, false).note).toBe("no traffic");
  });

  it("labels the rate of an untimed node by its kind", () => {
    expect(cardText(null, true, "service").rate.label).toBe("REQ");
    expect(cardText(null, true, "database").rate.label).toBe("CALLS");
    expect(cardText(null, true, "messaging").rate.label).toBe("CALLS");
    expect(cardText(null, true, "external").rate.label).toBe("CALLS");
  });

  it("says when there were no recent calls, keeping the usual figure", () => {
    const t = cardText(idle(), true);
    expect(t).toEqual({
      status: "idle",
      slow: false,
      rate: { label: "REQ", value: "0/min", spoken: "" },
      avg: "—",
      usual: "200 ms",
      errors: "—",
      errorsTone: "dim",
      note: "no recent calls",
    });
    expect(cardText(lat({ health: "idle" }), true).status).toBe("idle");
  });

  it("labels the rate by what the figures measure", () => {
    expect(cardText(lat({ basis: "requests" }), true).rate.label).toBe("REQ");
    expect(cardText(lat({ basis: "outgoing" }), true).rate.label).toBe("CALLS");
    expect(cardText(lat({ basis: "spans" }), true).rate.label).toBe("SPANS");
    expect(cardText(lat({ basis: "calls" }), true).rate.label).toBe("CALLS");
    expect(RATE_LABEL.requests).toBe("REQ");
    expect(AVG_LABEL).toBe("AVG");
    expect(ERRORS_LABEL).toBe("ERRORS");
    expect(RECENT).toBe("last 10 min");
  });

  it("gives the rate per minute with a spoken form that names what is counted", () => {
    expect(cardText(lat({ currentCallsPerSec: 9.8 / 60 }), true).rate).toEqual({
      label: "REQ",
      value: "9.8/min",
      spoken: "9.8 requests per minute",
    });
    expect(
      cardText(lat({ basis: "calls", currentCallsPerSec: 0.4 }), true).rate
    ).toEqual({
      label: "CALLS",
      value: "24/min",
      spoken: "24 calls per minute",
    });
    expect(
      cardText(lat({ basis: "outgoing", currentCallsPerSec: 2 }), true).rate
        .spoken
    ).toBe("120 outgoing calls per minute");
    expect(
      cardText(lat({ basis: "spans", currentCallsPerSec: 2 }), true).rate.spoken
    ).toBe("120 spans per minute");
  });

  it("reads exactly one a minute in the singular", () => {
    expect(
      cardText(lat({ currentCallsPerSec: 1 / 60 }), true).rate.spoken
    ).toBe("1 request per minute");
    expect(
      cardText(lat({ basis: "outgoing", currentCallsPerSec: 1 / 60 }), true)
        .rate.spoken
    ).toBe("1 outgoing call per minute");
    expect(
      cardText(lat({ currentCallsPerSec: 1.2 / 60 }), true).rate.spoken
    ).toBe("1.2 requests per minute");
  });

  it("shows the average and the usual, and flags a slow node", () => {
    const t = cardText(
      lat({ currentMs: 2400, usualMs: 200, health: "slow" }),
      true
    );
    expect(t.slow).toBe(true);
    expect(t.avg).toBe("2.4 s");
    expect(t.usual).toBe("200 ms");
    expect(t.status).toBe("ok");
    expect(t.note).toBeNull();
  });

  it("is not slow when the engine health is ok, and has no usual without a baseline", () => {
    const t = cardText(lat({ currentMs: 210, usualMs: null }), true);
    expect(t.slow).toBe(false);
    expect(t.usual).toBeNull();
    expect(t.avg).toBe("210 ms");
  });

  it("shows failed calls as a share, red when failing", () => {
    const t = cardText(failingLat(), true);
    expect(t.errors).toBe("33%");
    expect(t.errorsTone).toBe("danger");
    expect(t.status).toBe("failing");
  });

  it("shows a few failures amber, as a share of the calls", () => {
    const t = cardText(warnLat(2), true);
    expect(t.errors).toBe("50%");
    expect(t.errorsTone).toBe("warning");
    expect(t.status).toBe("warn");
  });

  it("keeps errors plain below the threshold and greys them at 0 %", () => {
    const some = cardText(
      lat({ currentErrorRate: 0.004, currentErrors: 2, currentCalls: 500 }),
      true
    );
    expect(some.errors).toBe("0.4%");
    expect(some.errorsTone).toBe("default");
    const none = cardText(lat({}), true);
    expect(none.errors).toBe("0%");
    expect(none.errorsTone).toBe("dim");
  });
});

describe("statusLine", () => {
  it("has no data before the first latency answer", () => {
    expect(statusLine(null, true)).toEqual({
      state: "No data yet",
      tone: "dim",
      detail: "waiting for its first timing",
    });
    expect(statusLine(null, false)).toEqual({
      state: "No data yet",
      tone: "dim",
      detail: "no traffic in the past 60 min",
    });
  });

  it("is idle without recent calls", () => {
    expect(statusLine(idle(), true)).toEqual({
      state: "Idle",
      tone: "dim",
      detail: "no calls in the last 10 min",
    });
  });

  it("is failing with the failed share", () => {
    expect(statusLine(failingLat(), true)).toEqual({
      state: "Failing",
      tone: "danger",
      detail: "33% of calls failed in the last 10 min",
    });
  });

  it("is 'Errors' with the failed count out of the calls when few failed", () => {
    expect(statusLine(warnLat(2), true)).toEqual({
      state: "Errors",
      tone: "warning",
      detail: "1 of 2 calls failed in the last 10 min",
    });
    expect(statusLine(warnLat(1), true).detail).toBe(
      "1 of 1 call failed in the last 10 min"
    );
  });

  it("is 'Slower than usual' with the average against the usual one", () => {
    expect(
      statusLine(lat({ currentMs: 2400, usualMs: 200, health: "slow" }), true)
    ).toEqual({
      state: "Slower than usual",
      tone: "warning",
      detail: "2.4 s on average, usually 200 ms",
    });
  });

  it("is healthy when slow but with no baseline to compare with", () => {
    expect(statusLine(lat({ usualMs: null, health: "slow" }), true).state).toBe(
      "Healthy"
    );
  });

  it("is healthy without failures", () => {
    expect(statusLine(lat({}), true)).toEqual({
      state: "Healthy",
      tone: "success",
      detail: "no failed calls in the last 10 min",
    });
  });

  it("is healthy with a small share of failures, and says so", () => {
    expect(
      statusLine(
        lat({ currentErrorRate: 0.004, currentErrors: 2, currentCalls: 500 }),
        true
      )
    ).toEqual({
      state: "Healthy",
      tone: "success",
      detail: "0.4% of calls failed in the last 10 min",
    });
  });
});

describe("cardSummary", () => {
  it("reads the card as one sentence", () => {
    expect(
      cardSummary({
        label: "postgres · orders",
        kind: "database",
        active: true,
        latency: lat({
          basis: "calls",
          currentMs: 2200,
          usualMs: 12,
          health: "slow",
        }),
      })
    ).toBe(
      "postgres · orders, database, healthy, slower than usual, 10 calls per minute, average time its callers wait for the response 2.2 s, usually 12 ms, 0% of calls failed, over the last 10 min"
    );
    expect(
      cardSummary({
        label: "pay",
        kind: "service",
        active: true,
        latency: failingLat(),
      })
    ).toBe(
      "pay, service, failing, 10 requests per minute, average time from receiving a request to sending the response 200 ms, 33% of calls failed, over the last 10 min"
    );
  });

  it("gives only the reason when there are no numbers", () => {
    expect(
      cardSummary({
        label: "web",
        kind: "service",
        active: true,
        latency: null,
      })
    ).toBe("web, service, no timing yet");
    expect(
      cardSummary({
        label: "web",
        kind: "service",
        active: false,
        latency: null,
      })
    ).toBe("web, service, no traffic");
    expect(
      cardSummary({
        label: "cache",
        kind: "messaging",
        active: true,
        latency: idle(),
      })
    ).toBe("cache, queue, no recent calls");
  });
});

describe("sparklinePath", () => {
  /** Every y of a path's end points and control points. */
  const ys = (d: string) =>
    (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter((_, i) => i % 2);

  it("draws one run per stretch without gaps, scaled from zero", () => {
    const d = sparklinePath([10, 10, null, 20, 20], 40, 10);
    expect(d.match(/M/g)).toHaveLength(2);
    // 20 is the max: drawn near the top; 10 lower down.
    expect(d).toMatch(/^M0 /);
    expect(d).toContain("L40 ");
  });

  it("smooths a run of three or more through every point", () => {
    const d = sparklinePath([10, 12, 9, 11], 30, 10);
    expect(d.match(/M/g)).toHaveLength(1);
    expect(d.match(/C/g)).toHaveLength(3);
    for (const x of ["10 ", "20 ", "30 "]) expect(d).toContain(` ${x}`);
  });

  it("never overshoots: a step has no bump above or below its two levels", () => {
    const d = sparklinePath([10, 10, 10, 100, 100, 100], 50, 20);
    const all = ys(d);
    const low = all[0] as number; // y of the first point (level 10)
    const high = all.at(-1) as number; // y of the last point (level 100)
    expect(high).toBeLessThan(low);
    for (const y of all) {
      expect(y).toBeLessThanOrEqual(low + 0.01);
      expect(y).toBeGreaterThanOrEqual(high - 0.01);
    }
  });

  it("draws a lone point as a dot and nothing for an empty series", () => {
    expect(sparklinePath([null, 5, null], 20, 10)).toContain("h0.01");
    expect(sparklinePath([], 20, 10)).toBe("");
    expect(sparklinePath([null, null], 20, 10)).toBe("");
  });
});

describe("baselineSegment (the dotted usual level of a slow node)", () => {
  const step = [10, 10, 10, 10, 100, 100];

  it("runs from the given point to the right edge, at the usual level", () => {
    const seg = baselineSegment(step, { value: 10, from: 3 }, 50, 20);
    expect(seg).not.toBeNull();
    const [x1, x2, y] = seg!;
    expect(x1).toBe(30); // point 3 of 6 across 50 px
    expect(x2).toBe(50);
    // Level 10 on a 0–110 scale: near the bottom, where the flat part runs.
    const flatY = Number(/^M0 ([\d.]+)/.exec(sparklinePath(step, 50, 20))![1]);
    expect(y).toBeCloseTo(flatY, 1);
  });

  it("is absent without a baseline, or when it would have no length", () => {
    expect(baselineSegment(step, null, 50, 20)).toBeNull();
    expect(baselineSegment(step, { value: 10, from: 5 }, 50, 20)).toBeNull();
    expect(baselineSegment([5], { value: 5, from: 0 }, 50, 20)).toBeNull();
  });
});
