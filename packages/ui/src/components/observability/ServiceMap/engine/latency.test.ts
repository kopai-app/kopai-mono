import { describe, it, expect } from "vitest";
import { kopaiQuery, kopaiQueryCompiler } from "@kopai/core";
import {
  buildLatencyQueries,
  latencyTruncated,
  parseLatency,
  summarizeLatency,
  type LatencySeries,
} from "./latency.js";
import { LATENCY_BUCKET_MS, LATENCY_LIMIT, M_MS } from "./config.js";
import { seedPeerRow } from "./test-utils.js";

const B = LATENCY_BUCKET_MS;
// 12:03:20 → slots 11:00 … 12:00 (13 slots)
const NOW = Date.UTC(2026, 10, 6, 12, 3, 20);
const FIRST = Date.UTC(2026, 10, 6, 11, 0, 0);
const iso = (slot: number) => new Date(FIRST + slot * B).toISOString();
const MS = 1_000_000;

function svcRow(
  svc: string,
  kind: string,
  slot: number | null,
  calls: number,
  avgMs: number,
  errRate = 0
) {
  return {
    "service.name": svc,
    SpanKind: kind,
    ...(slot === null ? {} : { bucket_start: iso(slot) }),
    calls,
    avgNs: avgMs * MS,
    errRate,
  };
}

describe("buildLatencyQueries", () => {
  const q = buildLatencyQueries(NOW);
  it("both queries validate against the core zod schema and compiler", () => {
    for (const body of [q.services, q.virtual]) {
      const parsed = kopaiQuery.TraceAggregateQuerySchema.parse(body);
      expect(() => kopaiQueryCompiler.validateKopaiQuery(parsed)).not.toThrow();
    }
  });

  it("services: service.name + SpanKind, 5m time series, newest bucket first", () => {
    expect(q.services.dimensions).toEqual(["service.name", "SpanKind"]);
    expect(q.services.filters).toBeUndefined();
    expect(q.services.measures).toEqual([
      { op: "COUNT", as: "calls" },
      { op: "AVG", column: "Duration", as: "avgNs" },
      { op: "ERROR_RATE", as: "errRate" },
      { op: "MAX", column: "Timestamp", as: "lastStart" },
    ]);
    expect(q.services.output).toEqual({
      type: "timeSeries",
      granularity: "5m",
    });
    // A full answer loses the oldest buckets, not the recent ones.
    expect(q.services.orderBy).toEqual([
      { type: "measure", alias: "lastStart", direction: "desc" },
    ]);
    expect(q.services.limit).toBe(LATENCY_LIMIT);
    expect(q.services.timeDimension).toEqual({
      type: "absolute",
      startTime: new Date(NOW - M_MS).toISOString(),
      endTime: new Date(NOW).toISOString(),
    });
  });
  it("virtual: Client/Producer filter and the seed's peer dimensions", () => {
    expect(q.virtual.filters).toEqual([
      { column: "SpanKind", op: "in", values: ["Client", "Producer"] },
    ]);
    expect(q.virtual.dimensions).toHaveLength(9);
    expect(q.virtual.dimensions?.[0]).toBe("service.name");
    expect(q.virtual.measures).toEqual(q.services.measures);
    expect(q.virtual.output).toEqual({ type: "timeSeries", granularity: "5m" });
    expect(q.virtual.orderBy).toEqual(q.services.orderBy);
    expect(q.virtual.limit).toBe(LATENCY_LIMIT);
  });
});

describe("latencyTruncated", () => {
  const rows = (n: number) => Array.from({ length: n }, () => ({ calls: 1 }));
  it("is true when either answer is full", () => {
    expect(latencyTruncated(rows(3), rows(2))).toBe(false);
    expect(latencyTruncated(rows(LATENCY_LIMIT - 1), rows(0))).toBe(false);
    expect(latencyTruncated(rows(LATENCY_LIMIT), rows(0))).toBe(true);
    expect(latencyTruncated(rows(0), rows(LATENCY_LIMIT))).toBe(true);
  });
});

describe("parseLatency", () => {
  const parse = (s: object[], v: object[] = []) =>
    parseLatency(s as never, v as never, { nowMs: NOW });

  it("has 13 epoch-aligned slots for a 60 min window", () => {
    const m = parse([svcRow("a", "Server", 0, 1, 10)]);
    expect(m.get("a")).toHaveLength(13);
  });

  it("says how much time the recent slots cover: the latest one is still filling", () => {
    // Now is 12:03:20: the recent slots (11:55 and 12:00) cover 8 min 20 s.
    const m = parse([
      svcRow("a", "Server", 11, 300, 10),
      svcRow("a", "Server", 12, 200, 10),
    ]);
    expect(m.get("a")!.recentMs).toBe(500_000);
    expect(summarizeLatency(m.get("a")!).currentCallsPerSec).toBeCloseTo(1);
  });

  it("weights rows of one slot by calls", () => {
    const m = parse([
      svcRow("a", "Server", 3, 1, 100, 1),
      svcRow("a", "Consumer", 3, 3, 20, 0),
    ]);
    const s = m.get("a")![3]!;
    expect(s.calls).toBe(4);
    expect(s.durMs / s.calls).toBeCloseTo(40);
    expect(s.errors).toBeCloseTo(1);
  });

  it("prefers Server/Consumer rows, then Client/Producer, then all", () => {
    const m = parse([
      svcRow("a", "Server", 1, 1, 10),
      svcRow("a", "Client", 1, 9, 500),
      svcRow("b", "Client", 1, 2, 50),
      svcRow("b", "Internal", 1, 8, 900),
      svcRow("c", "Internal", 1, 4, 7),
    ]);
    expect(m.get("a")![1]).toMatchObject({ calls: 1, durMs: 10 });
    expect(m.get("b")![1]).toMatchObject({ calls: 2, durMs: 100 });
    expect(m.get("c")![1]).toMatchObject({ calls: 4, durMs: 28 });
    // Each series says what it measured.
    expect(m.get("a")!.basis).toBe("requests");
    expect(m.get("b")!.basis).toBe("outgoing");
    expect(m.get("c")!.basis).toBe("spans");
    expect(summarizeLatency(m.get("b")!).basis).toBe("outgoing");
  });

  it("puts rows without bucket_start in the latest slot and clamps late ones", () => {
    const m = parse([
      svcRow("a", "Server", null, 2, 10),
      {
        ...svcRow("a", "Server", 0, 1, 30),
        bucket_start: new Date(NOW + B).toISOString(),
      },
      { ...svcRow("a", "Server", 0, 5, 5), bucket_start: "garbage" },
      {
        ...svcRow("a", "Server", 0, 5, 5),
        bucket_start: new Date(FIRST - B).toISOString(),
      },
    ]);
    const s = m.get("a")!;
    expect(s[12]!.calls).toBe(8);
    expect(s.slice(0, 12).every((x) => x.calls === 0)).toBe(true);
  });

  it("virtual targets: calls TO the target, combined across sources", () => {
    const m = parse(
      [svcRow("a", "Server", 0, 1, 1), svcRow("b", "Server", 0, 1, 1)],
      [
        {
          ...seedPeerRow("a", 2, {
            "db.system.name": "postgresql",
            "db.namespace": "shop",
          }),
          bucket_start: iso(5),
          avgNs: 10 * MS,
        },
        {
          ...seedPeerRow("b", 2, {
            "db.system.name": "postgresql",
            "db.namespace": "shop",
          }),
          bucket_start: iso(5),
          avgNs: 30 * MS,
        },
      ]
    );
    const id = [...m.keys()].find((k) => k.startsWith("db:"))!;
    expect(id).toBeDefined();
    const s = m.get(id)![5]!;
    expect(s.calls).toBe(4);
    expect(s.durMs / s.calls).toBeCloseTo(20);
    expect(m.get(id)!.basis).toBe("calls");
  });

  it("ignores known-service peers, no-peer rows and inbound (receive) rows", () => {
    const m = parse(
      [svcRow("a", "Server", 0, 1, 1), svcRow("b", "Server", 0, 1, 1)],
      [
        {
          ...seedPeerRow("a", 2, { [`SpanAttributes.peer.service`]: "b" }),
          avgNs: MS,
        },
        { ...seedPeerRow("a", 2, {}), avgNs: MS },
        {
          ...seedPeerRow("b", 2, {
            "messaging.system": "kafka",
            "messaging.destination.name": "orders",
            "messaging.operation.type": "receive",
          }),
          avgNs: MS,
        },
      ]
    );
    expect([...m.keys()].sort()).toEqual(["a", "b"]);
  });
});

function series(slots: ([number, number, number?] | null)[]): LatencySeries {
  // [calls, avgMs, errRate]
  return slots.map((s) =>
    s
      ? { calls: s[0], durMs: s[0] * s[1], errors: s[0] * (s[2] ?? 0) }
      : { calls: 0, durMs: 0, errors: 0 }
  );
}

describe("summarizeLatency", () => {
  const steady = (n: number, avg: number) =>
    Array.from({ length: n }, () => [10, avg] as [number, number]);

  it("points are avg ms per slot, null when empty", () => {
    const l = summarizeLatency(series([[2, 10], null, [4, 30]]));
    expect(l.points).toEqual([10, null, 30]);
  });

  it("current is the calls-weighted average of the last 2 slots", () => {
    const l = summarizeLatency(series([...steady(10, 20), [1, 100], [3, 20]]));
    expect(l.currentCalls).toBe(4);
    expect(l.currentMs).toBeCloseTo(40);
  });

  it("rate is the recent calls over the time the recent slots cover", () => {
    const s = series([...steady(10, 20), [100, 20], [50, 20]]);
    // Without a covered time: the full width of the two recent slots.
    expect(summarizeLatency(s).currentCallsPerSec).toBeCloseTo(150 / 600);
    s.recentMs = 300_000;
    expect(summarizeLatency(s).currentCallsPerSec).toBeCloseTo(0.5);
    const idle = summarizeLatency(series([...steady(10, 20), null, null]));
    expect(idle.currentCallsPerSec).toBe(0);
  });

  it("usual is the median of non-null older slots", () => {
    const l = summarizeLatency(
      series([[1, 10], null, [1, 30], [1, 20], [1, 1000], [5, 5], [5, 5]])
    );
    // older: 10, 30, 20, 1000 → median 25
    expect(l.usualMs).toBeCloseTo(25);
  });

  it("usual is null with fewer than 3 older slots", () => {
    const l = summarizeLatency(
      series([[1, 10], [1, 10], null, [5, 5], [5, 5]])
    );
    expect(l.usualMs).toBeNull();
    expect(l.health).toBe("ok");
  });

  it("idle when there are no recent calls", () => {
    const l = summarizeLatency(series([...steady(10, 20), null, null]));
    expect(l.currentMs).toBeNull();
    expect(l.currentErrorRate).toBe(0);
    expect(l.health).toBe("idle");
  });

  it("failing at >= 5% recent errors and at least 3 of them, even when slow", () => {
    const l = summarizeLatency(
      series([...steady(10, 20), [40, 500, 0.05], [40, 500, 0.05]])
    );
    expect(l.currentErrorRate).toBeCloseTo(0.05);
    expect(l.currentErrors).toBe(4);
    expect(l.health).toBe("failing");
    const ok = summarizeLatency(
      series([...steady(10, 20), [100, 20, 0.04], [100, 20, 0.04]])
    );
    expect(ok.health).toBe("ok");
  });

  it("a tiny sample is not failing: 1 failure out of 2 calls stays ok", () => {
    const l = summarizeLatency(
      series([...steady(10, 20), [1, 20, 1], [1, 20, 0]])
    );
    expect(l.currentErrorRate).toBeCloseTo(0.5);
    expect(l.currentErrors).toBe(1);
    expect(l.currentCalls).toBe(2);
    expect(l.health).toBe("ok");
    // 3 failures out of 4 is enough.
    expect(
      summarizeLatency(series([...steady(10, 20), [2, 20, 1], [2, 20, 0.5]]))
        .health
    ).toBe("failing");
  });

  it("slow needs both 1.5x the usual and +25 ms", () => {
    const run = (avg: number, base: number) =>
      summarizeLatency(series([...steady(10, base), [5, avg], [5, avg]]));
    expect(run(100, 50).health).toBe("slow");
    expect(run(100, 50).slow).toBe(true);
    expect(run(70, 50).health).toBe("ok"); // < 1.5x
    expect(run(70, 50).slow).toBe(false);
    expect(run(30, 10).health).toBe("ok"); // 3x but only +20 ms
    expect(run(35, 10).health).toBe("slow"); // +25 ms exactly
  });

  it("a failing node that is also slow: health says failing, slow stays true", () => {
    const l = summarizeLatency(
      series([...steady(10, 100), [50, 800, 0.12], [50, 800, 0.12]])
    );
    expect(l.health).toBe("failing");
    expect(l.slow).toBe(true);
    expect(l.currentMs).toBeCloseTo(800);
    expect(l.usualMs).toBeCloseTo(100);
  });

  it("is never slow without recent calls or without a usual level", () => {
    expect(summarizeLatency(series([...steady(10, 20), null, null])).slow).toBe(
      false
    );
    expect(
      summarizeLatency(series([[1, 10], [1, 10], null, [5, 500], [5, 500]]))
        .slow
    ).toBe(false);
  });
});
