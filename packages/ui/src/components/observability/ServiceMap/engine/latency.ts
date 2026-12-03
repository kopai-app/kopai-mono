import type { kopaiQuery } from "@kopai/core";
import {
  EDGE_DIMENSIONS,
  EDGE_FILTERS,
  peerAttrsOf,
} from "./aggregate-seed.js";
import {
  FAILING_ERROR_RATE,
  FAILING_MIN_ERRORS,
  LATENCY_BUCKET_MS,
  LATENCY_LIMIT,
  M_MS,
  SLOW_MIN_DELTA_MS,
  SLOW_RATIO,
} from "./config.js";
import { classifyPeer, KnownServices } from "./peer-keys.js";
import { isoOf } from "./time.js";
import type { LatencyBasis, NodeHealth, NodeLatency } from "./types.js";

type AggregateRow = kopaiQuery.KopaiAggregateRow;

/** Latest buckets that count as "recent". */
const RECENT_SLOTS = 2;
/** Fewest older non-empty buckets needed to call a baseline "usual". */
const MIN_BASELINE_SLOTS = 3;
const NS_PER_MS = 1_000_000;

export interface LatencyQueries {
  services: kopaiQuery.TraceAggregateQuery;
  virtual: kopaiQuery.TraceAggregateQuery;
}

/** One 5-minute slot of a node's series. */
export interface LatencySlot {
  calls: number;
  /** Sum of call durations in ms (average × calls). */
  durMs: number;
  /** Errored calls (fractional: calls × error rate). */
  errors: number;
}

/**
 * Slots oldest first, epoch-aligned, `LATENCY_BUCKET_MS` wide, plus what
 * they measure (`requests` when unset) and how much time the recent slots
 * cover (`recentMs`: the latest slot is still filling, so it is less than
 * their full width; the full width when unset).
 */
export type LatencySeries = LatencySlot[] & {
  basis?: LatencyBasis;
  recentMs?: number;
};

const MEASURES: kopaiQuery.TraceAggregateQuery["measures"] = [
  { op: "COUNT", as: "calls" },
  { op: "AVG", column: "Duration", as: "avgNs" },
  { op: "ERROR_RATE", as: "errRate" },
  // Start of the bucket's latest span: only used to sort newest bucket first.
  { op: "MAX", column: "Timestamp", as: "lastStart" },
];

/**
 * Newest bucket first: a row's latest span lies inside its bucket, so a
 * result cut at the row limit loses the oldest buckets.
 */
const NEWEST_FIRST: kopaiQuery.TraceAggregateQuery["orderBy"] = [
  { type: "measure", alias: "lastStart", direction: "desc" },
];

/**
 * Two 5-minute time-series aggregates over `[now − M, now]`: services by
 * `service.name` + `SpanKind`, and Client/Producer spans by the peer
 * attributes (the same grouping as the seed's virtual-edge aggregate).
 * Rows come newest bucket first, at most `LATENCY_LIMIT` per query.
 */
export function buildLatencyQueries(
  nowMs: number,
  windowMs: number = M_MS
): LatencyQueries {
  const timeDimension = {
    type: "absolute" as const,
    startTime: isoOf(nowMs - windowMs),
    endTime: isoOf(nowMs),
  };
  const output = {
    type: "timeSeries" as const,
    granularity: "5m" as const,
  };
  return {
    services: {
      signal: "traces",
      mode: "aggregate",
      timeDimension,
      dimensions: ["service.name", "SpanKind"],
      measures: MEASURES,
      output,
      orderBy: NEWEST_FIRST,
      limit: LATENCY_LIMIT,
    },
    virtual: {
      signal: "traces",
      mode: "aggregate",
      timeDimension,
      filters: EDGE_FILTERS,
      dimensions: EDGE_DIMENSIONS,
      measures: MEASURES,
      output,
      orderBy: NEWEST_FIRST,
      limit: LATENCY_LIMIT,
    },
  };
}

/** True when either answer is full: rows past the limit were left out. */
export function latencyTruncated(
  serviceRows: readonly AggregateRow[],
  virtualRows: readonly AggregateRow[]
): boolean {
  return (
    serviceRows.length >= LATENCY_LIMIT || virtualRows.length >= LATENCY_LIMIT
  );
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function str(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

interface SlotGrid {
  firstMs: number;
  count: number;
  /** Time the recent slots cover: from the start of the first one to now. */
  recentMs: number;
}

function gridOf(nowMs: number, windowMs: number): SlotGrid {
  const b = LATENCY_BUCKET_MS;
  const firstMs = Math.floor((nowMs - windowMs) / b) * b;
  const lastMs = Math.floor(nowMs / b) * b;
  const count = Math.round((lastMs - firstMs) / b) + 1;
  // The queries start at `now − window`, so a recent slot never reaches
  // further back than that.
  const recentFromMs = Math.max(
    nowMs - windowMs,
    firstMs + Math.max(0, count - RECENT_SLOTS) * b
  );
  return { firstMs, count, recentMs: Math.max(1000, nowMs - recentFromMs) };
}

/** Slot index of a row; the latest slot when it has no parseable bucket. -1 = out of range. */
function slotOf(row: AggregateRow, grid: SlotGrid): number {
  const raw = row.bucket_start;
  const ms = typeof raw === "string" ? Date.parse(raw) : Number.NaN;
  if (!Number.isFinite(ms)) return grid.count - 1;
  const i = Math.floor((ms - grid.firstMs) / LATENCY_BUCKET_MS);
  if (i < 0) return -1;
  return Math.min(i, grid.count - 1);
}

function emptySeries(grid: SlotGrid, basis: LatencyBasis): LatencySeries {
  const series: LatencySeries = Array.from({ length: grid.count }, () => ({
    calls: 0,
    durMs: 0,
    errors: 0,
  }));
  series.basis = basis;
  series.recentMs = grid.recentMs;
  return series;
}

function addRow(series: LatencySeries, slot: number, row: AggregateRow): void {
  const s = series[slot];
  if (!s) return;
  const calls = num(row.calls);
  if (calls === 0) return;
  const err = Math.min(1, num(row.errRate));
  s.calls += calls;
  s.durMs += (num(row.avgNs) / NS_PER_MS) * calls;
  s.errors += calls * err;
}

const SERVING = new Set(["Server", "Consumer"]);
const CALLING = new Set(["Client", "Producer"]);

/**
 * Per-node bucket series. A service is timed by its Server/Consumer rows,
 * else its Client/Producer rows, else all of them. A virtual node is timed
 * by the calls services make TO it (peer classification as in `parseSeed`).
 * Combined rows are weighted by calls.
 */
export function parseLatency(
  serviceRows: readonly AggregateRow[],
  virtualRows: readonly AggregateRow[],
  opts: { nowMs: number; windowMs?: number }
): Map<string, LatencySeries> {
  const grid = gridOf(opts.nowMs, opts.windowMs ?? M_MS);
  const out = new Map<string, LatencySeries>();

  const byService = new Map<string, AggregateRow[]>();
  for (const row of serviceRows) {
    const name = str(row["service.name"]);
    if (!name || num(row.calls) === 0) continue;
    const list = byService.get(name);
    if (list) list.push(row);
    else byService.set(name, [row]);
  }
  for (const row of serviceRows) {
    const name = str(row["service.name"]);
    if (name && !byService.has(name)) byService.set(name, []);
  }
  for (const [name, rows] of byService) {
    const kindOf = (r: AggregateRow) => str(r.SpanKind) ?? "";
    const serving = rows.filter((r) => SERVING.has(kindOf(r)));
    const calling = rows.filter((r) => CALLING.has(kindOf(r)));
    const [use, basis]: [AggregateRow[], LatencyBasis] =
      serving.length > 0
        ? [serving, "requests"]
        : calling.length > 0
          ? [calling, "outgoing"]
          : [rows, "spans"];
    const series = emptySeries(grid, basis);
    for (const r of use) {
      const i = slotOf(r, grid);
      if (i >= 0) addRow(series, i, r);
    }
    out.set(name, series);
  }

  const known = new KnownServices(byService.keys());
  for (const row of virtualRows) {
    const service = str(row["service.name"]);
    if (!service) continue;
    const r = classifyPeer(peerAttrsOf(row), known);
    if (r.type !== "target" || r.target.direction !== "out") continue;
    const i = slotOf(row, grid);
    if (i < 0) continue;
    let series = out.get(r.target.id);
    if (!series) out.set(r.target.id, (series = emptySeries(grid, "calls")));
    addRow(series, i, row);
  }
  return out;
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  const hi = v[mid] ?? 0;
  return v.length % 2 === 1 ? hi : ((v[mid - 1] ?? hi) + hi) / 2;
}

/**
 * Points, recent average and rate, usual (median) baseline, slowness and
 * health of one series.
 */
export function summarizeLatency(series: LatencySeries): NodeLatency {
  const points = series.map((s) => (s.calls > 0 ? s.durMs / s.calls : null));
  const errorRates = series.map((s) =>
    s.calls > 0 ? Math.min(1, s.errors / s.calls) : null
  );
  const split = Math.max(0, series.length - RECENT_SLOTS);
  const recent = series.slice(split);
  const currentCalls = recent.reduce((n, s) => n + s.calls, 0);
  const currentMs =
    currentCalls > 0
      ? recent.reduce((n, s) => n + s.durMs, 0) / currentCalls
      : null;
  const recentErrors = recent.reduce((n, s) => n + s.errors, 0);
  const currentErrorRate = currentCalls > 0 ? recentErrors / currentCalls : 0;
  const currentErrors = Math.round(recentErrors);
  const recentMs = series.recentMs ?? recent.length * LATENCY_BUCKET_MS;
  const currentCallsPerSec =
    currentCalls > 0 && recentMs > 0 ? currentCalls / (recentMs / 1000) : 0;
  const baseline = points
    .slice(0, split)
    .filter((p): p is number => p !== null);
  const usualMs =
    baseline.length >= MIN_BASELINE_SLOTS ? median(baseline) : null;

  const slow =
    usualMs !== null &&
    currentMs !== null &&
    currentMs >= SLOW_RATIO * usualMs &&
    currentMs - usualMs >= SLOW_MIN_DELTA_MS;

  let health: NodeHealth = "ok";
  if (currentCalls === 0) health = "idle";
  else if (
    currentErrorRate >= FAILING_ERROR_RATE &&
    currentErrors >= FAILING_MIN_ERRORS
  ) {
    health = "failing";
  } else if (slow) {
    health = "slow";
  }
  return {
    basis: series.basis ?? "requests",
    points,
    errorRates,
    currentMs,
    usualMs,
    currentErrorRate,
    currentCalls,
    currentCallsPerSec,
    currentErrors,
    slow,
    health,
  };
}
