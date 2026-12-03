import type { kopaiQuery } from "@kopai/core";
import { M_MS, PAGE_LIMIT } from "./config.js";
import { isoOf, msToNs } from "./time.js";
import type { LatencyBasis, ServiceMapClient } from "./types.js";

/** One operation (span name) of a service with failed calls. */
export interface NodeOperation {
  /** Span name, e.g. "POST /orders". */
  name: string;
  /** Spans with this name in the window. */
  calls: number;
  /** Failed ones (whole number, >= 1). */
  errors: number;
}

/** Extra numbers about one node, fetched when its card is selected. */
export interface NodeDetails {
  /** 95th percentile duration (ms) of the node's recent calls; null when unknown. */
  p95Ms: number | null;
  /** Operations with at least one failed call, most failures first (max 5); null when not applicable/unknown. */
  operations: NodeOperation[] | null;
}

export interface NodeDetailsRequest {
  /** Service name (a service node's id is its service name). */
  service: string;
  /** What the node's timing measures; decides which span kinds count. */
  basis: LatencyBasis;
}

export interface NodeDetailsOptions {
  nowMs: number;
  /** Window of the operations query (default M, 60 min). */
  windowMs?: number;
  /** Window of the P95 (default 10 min, the span the map's average covers). */
  recentMs?: number;
  signal?: AbortSignal;
}

/** The answer when nothing is known. */
export const NO_DETAILS: NodeDetails = Object.freeze({
  p95Ms: null,
  operations: null,
});

/** Default recent window: the same 10 minutes the map's average covers. */
export const RECENT_MS = 600_000;
/** Operations kept. */
export const MAX_OPERATIONS = 5;
/** Row limit of the operations aggregate. */
const OPERATIONS_LIMIT = 1000;
const NS_PER_MS = 1_000_000;

const KINDS: Record<Exclude<LatencyBasis, "calls">, string[] | null> = {
  requests: ["Server", "Consumer"],
  outgoing: ["Client", "Producer"],
  spans: null,
};

type Filters = NonNullable<kopaiQuery.TraceAggregateQuery["filters"]>;

function filtersOf(service: string, kinds: string[] | null): Filters {
  const f: Filters = [{ column: "service.name", op: "eq", value: service }];
  if (kinds) f.push({ column: "SpanKind", op: "in", values: kinds });
  return f;
}

function timeOf(nowMs: number, spanMs: number) {
  return {
    type: "absolute" as const,
    startTime: isoOf(nowMs - spanMs),
    endTime: isoOf(nowMs),
  };
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Nearest-rank 95th percentile of values (ms); null when empty. */
function p95Of(values: number[]): number | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  return v[Math.max(0, Math.ceil(0.95 * v.length) - 1)] ?? null;
}

async function fetchOperations(
  client: ServiceMapClient,
  service: string,
  kinds: string[] | null,
  nowMs: number,
  windowMs: number,
  signal?: AbortSignal
): Promise<NodeOperation[] | null> {
  try {
    const res = await client.queryTracesAggregate(
      {
        signal: "traces",
        mode: "aggregate",
        timeDimension: timeOf(nowMs, windowMs),
        filters: filtersOf(service, kinds),
        dimensions: ["SpanName"],
        measures: [
          { op: "COUNT", as: "calls" },
          { op: "ERROR_RATE", as: "errRate" },
        ],
        orderBy: [{ type: "measure", alias: "calls", direction: "desc" }],
        output: { type: "summary" },
        limit: OPERATIONS_LIMIT,
      },
      { signal }
    );
    const ops: NodeOperation[] = [];
    for (const r of res.data) {
      const name = r.SpanName;
      if (name === null || name === undefined || name === "") continue;
      const calls = num(r.calls);
      const errors = Math.round(calls * Math.min(1, num(r.errRate)));
      if (errors >= 1) ops.push({ name: String(name), calls, errors });
    }
    ops.sort(
      (a, b) =>
        b.errors - a.errors ||
        b.calls - a.calls ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    );
    return ops.slice(0, MAX_OPERATIONS);
  } catch {
    return null;
  }
}

async function p95FromAggregate(
  client: ServiceMapClient,
  service: string,
  kinds: string[] | null,
  nowMs: number,
  recentMs: number,
  signal?: AbortSignal
): Promise<number | null> {
  try {
    const res = await client.queryTracesAggregate(
      {
        signal: "traces",
        mode: "aggregate",
        timeDimension: timeOf(nowMs, recentMs),
        filters: filtersOf(service, kinds),
        measures: [{ op: "P95", column: "Duration", as: "p95Ns" }],
        output: { type: "summary" },
        limit: 1,
      },
      { signal }
    );
    const ns = num(res.data[0]?.p95Ns);
    return ns > 0 ? ns / NS_PER_MS : null;
  } catch {
    return null;
  }
}

/** Fallback for backends without percentiles: the newest spans' durations. */
async function p95FromSample(
  client: ServiceMapClient,
  service: string,
  kinds: string[] | null,
  nowMs: number,
  recentMs: number,
  signal?: AbortSignal
): Promise<number | null> {
  try {
    // The filter takes one span kind only: the kinds are filtered here.
    const page = await client.searchTracesPage(
      {
        serviceName: service,
        timestampMin: msToNs(nowMs - recentMs),
        timestampMax: msToNs(nowMs),
        sortOrder: "DESC",
        limit: PAGE_LIMIT,
      },
      { signal }
    );
    const durations: number[] = [];
    for (const r of page.data) {
      if (kinds && !kinds.includes(String(r.SpanKind))) continue;
      const ns = num(r.Duration);
      if (ns > 0) durations.push(ns / NS_PER_MS);
    }
    return p95Of(durations);
  } catch {
    return null;
  }
}

function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const e = new Error("aborted");
    e.name = "AbortError";
    throw e;
  }
}

/**
 * Extra numbers about one service: its failing operations over the window
 * and the P95 of its recent calls. A database, queue or external API has
 * none. A failed request leaves its part null; only an abort rejects.
 */
export async function fetchNodeDetails(
  client: ServiceMapClient,
  req: NodeDetailsRequest,
  opts: NodeDetailsOptions
): Promise<NodeDetails> {
  if (req.basis === "calls") return { p95Ms: null, operations: null };
  const { nowMs, signal } = opts;
  const windowMs = opts.windowMs ?? M_MS;
  const recentMs = opts.recentMs ?? RECENT_MS;
  const kinds = KINDS[req.basis];
  aborted(signal);
  const [operations, aggP95] = await Promise.all([
    fetchOperations(client, req.service, kinds, nowMs, windowMs, signal),
    p95FromAggregate(client, req.service, kinds, nowMs, recentMs, signal),
  ]);
  aborted(signal);
  const p95Ms =
    aggP95 ??
    (await p95FromSample(client, req.service, kinds, nowMs, recentMs, signal));
  aborted(signal);
  return { p95Ms, operations };
}
