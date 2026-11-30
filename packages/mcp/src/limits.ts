import { kopaiQuery } from "@kopai/core";

/**
 * Row caps, per mode.
 *
 * WHY per mode rather than one number: measured serialized row sizes differ by
 * an order of magnitude. A raw trace row is ~703 characters, a raw log row
 * ~418, a raw metric row 408-653 (OTel repeats the metric name, description
 * and unit on every data point), against ~96 for an aggregate summary row and
 * ~134 for a `timeSeries` row. Against the character ceiling below, a uniform
 * cap of 500 would let every raw shape overrun — traces by 134%, logs by 39%,
 * metrics by 36-118% — so a raw query that used its own cap would pay for a
 * full round trip and then have the result refused.
 *
 * At 200 they all fit, though traces land at ~94% of budget, which is why the
 * post-serialization check stays load-bearing rather than being a formality.
 * Treat these figures as optimistic: they come from fixtures, and production
 * attribute maps are heavier.
 *
 * The consequence for callers, worth stating in the tool description: the
 * aggregate shape is the efficient one and raw is for inspecting individual
 * records. One hour of one gauge costs roughly 116,400 characters as raw rows
 * against 8,040 as a `timeSeries` aggregate at `1m` — fourteen times less, for
 * the same chart, with the bucketing done in the database.
 */
export const LIMITS = {
  raw: {
    /** Applied when the caller sends no `limit`; matches the backend default. */
    fallback: 100,
    max: 200,
  },
  aggregate: {
    /**
     * Applied when the caller sends no `limit`. Unlike raw, this is not a
     * backend default being restated: both backends emit `LIMIT` for an
     * aggregate query only when one is explicitly set, so an aggregate query
     * with no limit runs unbounded.
     */
    fallback: 500,
    max: 500,
  },
} as const;

/**
 * The serialized size past which a result is refused rather than returned.
 *
 * Measured after serialization, on one copy of the payload — the result
 * carries the same JSON in two channels, but a client forwards one or the
 * other, so the model only ever ingests it once.
 */
export const MAX_RESULT_CHARACTERS = 150_000;

/**
 * Caps on `metrics_discover`'s string arguments, in Unicode code points: the
 * unit JSON Schema's `maxLength` counts, so the advertised schema and the
 * handler agree on what is too long. A UTF-16 count would refuse a 200-emoji
 * `service` the schema had just accepted.
 *
 * The cursor cap leaves room for both filters at their caps, each character
 * escaped at its longest, and a metric name of several thousand characters.
 */
export const DISCOVER_ARGUMENT_LIMITS = {
  service: 256,
  nameContains: 255,
  cursor: 16_384,
} as const;

/**
 * Remedies for a discovery answer that cannot be cut to fit: one overview row,
 * or one metric with its description already dropped, is above
 * {@link MAX_RESULT_CHARACTERS} on its own, or a page's cursor would be above
 * the `cursor` cap in {@link DISCOVER_ARGUMENT_LIMITS}. Neither happens with
 * real metric names; this is a guard, not a step.
 *
 * WHY its own list: every line in `SIZE_REMEDIES` names a field this tool does
 * not have — a `limit`, a window, a `granularity`. Offering those turned an
 * over-size listing into a dead end dressed up as advice. Its filters are the
 * one thing a caller can change, and while paging they are also the only way
 * past the entry that does not fit, which the caller is owed being told.
 */
export const DISCOVERY_SIZE_REMEDIES = [
  "Filter with `service`, `metricType` or `nameContains` to leave out the entry that does not fit. While paging, the metrics after it can be reached only that way: following the cursor stops at it.",
  "Query a metric by name with the `query` tool — discovery is not a prerequisite for it.",
  "Ask an operator to look at what this deployment ingests: a metric name, description or `service.name` this large is not expected.",
] as const;

/**
 * ClickHouse error codes for a query stopped at a resource limit: 158
 * TOO_MANY_ROWS, 159 TIMEOUT_EXCEEDED, 160 TOO_SLOW (the estimated time
 * already exceeds `max_execution_time`), 241 MEMORY_LIMIT_EXCEEDED, 307
 * TOO_MANY_BYTES, 396 TOO_MANY_ROWS_OR_BYTES.
 *
 * WHY ClickHouse codes in a package that knows no backend: the datasource
 * rethrows `@clickhouse/client`'s error as it is, so its `code` is the only
 * signal that reaches this layer. The SQLite datasource sets no such limits.
 * Mirrored in `@kopai/api`'s error handler, which cannot import from here.
 *
 * WHY not `@clickhouse/client`'s own "Timeout error.": it is a socket timeout,
 * and fires as readily for a server that stopped answering as for a heavy
 * query. A heavy query is expected to meet the server's `max_execution_time`
 * first, set by the host below the client's `request_timeout`, and fail with
 * 159; a client timeout is then an outage, and stays one.
 */
const RESOURCE_LIMIT_CODES: ReadonlySet<string> = new Set([
  "158",
  "159",
  "160",
  "241",
  "307",
  "396",
]);

/**
 * Whether a throw is a query stopped at a resource limit, which the caller
 * can get past by asking for less. Anything else stays an upstream error.
 *
 * A 241 for the server as a whole ("(total) memory limit exceeded") is
 * excluded: other queries or ingest used the memory, so asking for less does
 * not help.
 */
export function isResourceLimitError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code } = error as { code?: unknown };
  if (typeof code !== "string" || !RESOURCE_LIMIT_CODES.has(code)) {
    return false;
  }
  return !(code === "241" && error.message.includes("(total)"));
}

/** Remedies for a query stopped at a resource limit. */
export const RESOURCE_LIMIT_REMEDIES = [
  "Narrow the time window.",
  "Add filters so fewer rows are read: `service.name` or another attribute, and for metrics a single `MetricName`.",
  "For metrics, INCREASE, RATE and HISTOGRAM_QUANTILE read every data point in the window. When an exact increase or quantile is not needed, SUM, COUNT or MAX cost far less: on `Value` for Gauge and Sum metrics, on `Count` or `Sum` for Histogram metrics.",
] as const;

/**
 * Remedies for a discovery listing stopped at a resource limit.
 *
 * WHY no filters here, though the tool has them: `metrics_discover` reads the
 * whole listing on every call and filters it afterwards, in this package, so a
 * filter makes the answer smaller but not the read. Suggesting one would send
 * the caller round to the same failure. There is no window to narrow either.
 */
export const DISCOVERY_RESOURCE_LIMIT_REMEDIES = [
  "Query a metric by name with the `query` tool — discovery is not a prerequisite for it.",
  "Try again shortly: the listing may have run while this deployment was busy.",
] as const;

/** Remedies offered when a result is too large once serialized. */
export const SIZE_REMEDIES = [
  "Lower `limit`.",
  "Narrow the time window.",
  "Use a coarser `granularity`, or `output: {type: 'summary'}` instead of a time series.",
] as const;

/**
 * How many time buckets the window will be cut into, or 1 for a summary.
 *
 * WHY this is worth computing: an aggregate's row count is groups times
 * buckets, and the two need opposite advice. Buckets are exactly derivable
 * from the window and the granularity, which is enough to tell the two causes
 * apart — if the buckets alone exceed the cap then no amount of regrouping
 * will help, and if they do not then the group cardinality is what overran.
 *
 * WHY boundaries rather than whole spans: neither backend cuts the window into
 * granularity-sized pieces starting at its own start. Both snap each timestamp
 * to a fixed boundary measured from the epoch — `(ts / g) * g` in SQLite,
 * `toStartOfInterval(ts, INTERVAL n SECOND)` in ClickHouse — so a window that
 * does not begin on a boundary straddles one more bucket than it has whole
 * granularities. Measured against a real SQLite datasource: an hour at `5m`
 * starting at :02:30 produces thirteen distinct `bucket_start` values, not
 * twelve. Counting whole spans understated every unaligned window by one.
 */
function bucketCount(query: kopaiQuery.KopaiQuery): number {
  if (query.mode !== "aggregate" || query.output.type !== "timeSeries")
    return 1;

  const granularityNs = kopaiQuery.durationStringToNanos(
    query.output.granularity
  );
  if (typeof granularityNs !== "number" || granularityNs <= 0) return 1;

  const window = query.timeDimension;

  if (window.type === "relative") {
    const lookbackNs = kopaiQuery.durationStringToNanos(window.lookback);
    if (typeof lookbackNs !== "number" || lookbackNs <= 0) return 1;
    // A relative window ends at the clock reading taken when the query runs,
    // so where it falls against the boundaries is not knowable from the query
    // alone. One extra bucket is the bound that holds for every alignment.
    return Math.ceil(lookbackNs / granularityNs) + 1;
  }

  // An absolute window is exact. Work in milliseconds: a granularity is a
  // whole number of seconds, and epoch nanoseconds are past the range a
  // double represents exactly.
  const startMs = Date.parse(window.startTime);
  const endMs = Date.parse(window.endTime);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs)
    return 1;
  const granularityMs = granularityNs / 1e6;

  // The window is half-open (`>= start AND < end` in both backends), so the
  // last bucket is the last boundary strictly below `endTime`.
  const firstBoundary = Math.floor(startMs / granularityMs);
  const lastBoundary = Math.ceil(endMs / granularityMs) - 1;
  return Math.max(1, lastBoundary - firstBoundary + 1);
}

/**
 * Remedies for an aggregate query that overran its cap, ordered by whichever
 * factor actually caused it.
 *
 * WHY ordered rather than a fixed list: an aggregate returns groups times
 * buckets rows, and advice for one is useless for the other. Telling someone
 * grouping by a high-cardinality column in a `summary` query to use a coarser
 * granularity names a field their query does not have; telling someone whose
 * window is cut into more buckets than the cap allows to group by less will
 * not help them either.
 *
 * WHY there is no "add an `orderBy`" line: an ordering does not change the
 * outcome. An overflow is refused whether or not the query is ordered, because
 * a live page cannot act on a remedy — its query was fixed at authoring time
 * and its viewer did not write it — so a truncated result would be drawn as
 * though it were the whole set.
 */
export function overflowRemedies(
  query: kopaiQuery.KopaiQuery,
  limit: number,
  max: number
): string[] {
  // Read off the query rather than inferred from the bucket count: a window
  // that happens to span one bucket is still a time series, and classifying it
  // as a summary dropped the one remedy that always works on it — asking for a
  // summary instead — while offering advice about a `granularity` the caller
  // was told the query does not have. `output.type` is the authoritative
  // discriminator; the bucket count only orders the advice.
  const isTimeSeries =
    query.mode === "aggregate" && query.output.type === "timeSeries";
  const buckets = bucketCount(query);
  const grouped =
    query.mode === "aggregate" && (query.dimensions?.length ?? 0) > 0;

  const raiseLimit = limit < max ? [`Raise \`limit\`, up to ${max}.`] : [];
  // States what the declared window spans, not how many rows came back: a
  // bucket only materialises where there is data, so this is an upper bound.
  // It is still the useful number, because it is the one the caller chose.
  const coarser = `Use a coarser \`granularity\`: at this granularity the window spans up to ${buckets.toLocaleString("en-US")} buckets, and every group is counted once per bucket.`;
  const fewerGroups =
    "Group by fewer dimensions, or filter to the groups you care about — a high-cardinality column such as a span name or a route produces a row per distinct value.";
  const narrower = "Narrow the time window.";
  const summarise_ =
    'Use `output: { type: "summary" }` if the trend over time is not what you need.';

  // The buckets alone exceed the cap, so this cannot be regrouped out of.
  if (isTimeSeries && buckets > limit) {
    return [...raiseLimit, coarser, narrower, summarise_];
  }

  if (isTimeSeries) {
    // Rows are groups times buckets and the buckets fit, so the groups are
    // what overran — but a coarser granularity still divides the total, so it
    // stays on the list, second. Not where the window spans a single bucket,
    // though: there is nothing for a coarser one to merge, and the line would
    // read "spans up to 1 buckets".
    const coarserIfItHelps = buckets > 1 ? [coarser] : [];
    return grouped
      ? [...raiseLimit, fewerGroups, ...coarserIfItHelps, narrower, summarise_]
      : [...raiseLimit, ...coarserIfItHelps, narrower, summarise_];
  }

  // A summary query has no granularity at all; naming one would be noise.
  return [...raiseLimit, fewerGroups, narrower];
}
