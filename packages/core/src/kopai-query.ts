// TODO: simplify or split in many files
import { z } from "zod";
import {
  metricsBaseSchema,
  otelLogsSchema,
  otelMetricsSchema,
  otelTracesSchema,
  type OtelLogsRow,
  type OtelMetricsRow,
  type OtelTracesRow,
} from "./denormalized-signals-zod.js";

// Every object in the query language is a closed shape, so all of them are
// `z.strictObject` rather than `z.object`.
//
// WHY: `z.object` drops an unrecognized key silently. A caller that sent
// `filter` for `filters` got back the whole unfiltered window with no issue
// raised — the query ran, so it read as an answer rather than as a mistake,
// and that is the one failure mode a query language cannot afford. The MCP
// tool is written to be driven by a model, which makes a near-miss key the
// normal case rather than a rare one. `z.strictObject` reports the key
// instead, `explainIssues` names the one it was probably meant to be, and
// `z.toJSONSchema` renders it as `additionalProperties: false`, so the
// advertised schema states the same rule the parser enforces.

// ============================================================
// Primitives
// ============================================================

const DURATION_STRING_RE = /^[1-9]\d*[smhdw]$/;

const DurationString = z
  .string()
  .regex(DURATION_STRING_RE, {
    error:
      'Duration must be a positive integer > 0 + unit (s,m,h,d,w) — e.g. "30s", "2h", "7d".',
  })
  .describe(
    'Duration string: positive integer > 0 + unit suffix. Units: s=seconds, m=minutes, h=hours, d=days, w=weeks. Examples: "30s", "30m", "2h", "7d", "2w".'
  );

/**
 * Human-readable duration string, e.g. "30s", "2h", "7d": a positive-integer
 * magnitude + unit suffix (s,m,h,d,w). The template-literal type rejects
 * unit-less ("5") and wrong-unit ("250ms") strings at COMPILE time. It cannot
 * express the "positive, integer, no leading zero" constraint, so the runtime
 * schema / `isDurationString` still backstop edge cases ("0s", "1.5h").
 */
export type DurationString = `${number}${"s" | "m" | "h" | "d" | "w"}`;

// Nanosecond multiplier per duration unit. Kept local to avoid a circular
// import with kopai-query-compiler.ts (which imports this module).
const DURATION_UNIT_TO_NANOS: Record<string, number> = {
  s: 1_000_000_000,
  m: 60 * 1_000_000_000,
  h: 60 * 60 * 1_000_000_000,
  d: 24 * 60 * 60 * 1_000_000_000,
  w: 7 * 24 * 60 * 60 * 1_000_000_000,
};

/** True if `s` is a valid DurationString ("1s", "2h", …). */
export function isDurationString(s: string): boolean {
  return DURATION_STRING_RE.test(s);
}

/**
 * Parses a DurationString ("1s", "2h", …) into nanoseconds. Used by the SDK
 * builder to normalize human-readable duration comparison values.
 * Returns the input unchanged when it is not a valid duration string, so the
 * downstream numeric schema surfaces a clear validation error.
 */
export function durationStringToNanos(s: string): number | string {
  if (!DURATION_STRING_RE.test(s)) return s;
  const value = Number(s.slice(0, -1));
  const unit = s.slice(-1);
  return value * (DURATION_UNIT_TO_NANOS[unit] ?? 0);
}

const ISODateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, {
    error: 'Must be ISO 8601 UTC datetime — e.g. "2024-01-01T00:00:00.000Z".',
  })
  .describe(
    'ISO 8601 UTC datetime. Example: "2024-01-01T00:00:00.000Z". Millisecond precision is sufficient.'
  );

const Alias = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, {
    error:
      "Alias must start with a letter or underscore and contain only letters, digits, and underscores — e.g. p95_duration, error_count, requests_per_second.",
  })
  .describe(
    "Alias for the measure in result rows. Must be unique within the query and match /^[A-Za-z_][A-Za-z0-9_]*$/. Use snake_case — e.g. p95_duration, error_count, requests_per_second."
  );

export const Signal = z.enum(["traces", "logs", "metrics"]);
export type Signal = z.infer<typeof Signal>;

// ============================================================
// Per-signal attribute containers
// ============================================================
// OTel attributes are nested key/value maps on each row. To filter or
// group by a value inside a map, use a { container, key } ColumnRef.

const TraceAttrContainer = z
  .enum(["SpanAttributes", "ResourceAttributes"])
  .describe(
    "Attribute map on a trace row. SpanAttributes = span-specific; ResourceAttributes = process/host/service attrs."
  );

const LogAttrContainer = z
  .enum(["LogAttributes", "ResourceAttributes", "ScopeAttributes"])
  .describe(
    "Attribute map on a log row. LogAttributes = record-specific; ResourceAttributes = process/host/service attrs; ScopeAttributes = instrumentation scope."
  );

const MetricAttrContainer = z
  .enum(["Attributes", "ResourceAttributes", "ScopeAttributes"])
  .describe(
    "Attribute map on a metric data point. Attributes = data-point attrs; ResourceAttributes = process/host/service; ScopeAttributes = instrumentation scope."
  );

// ============================================================
// OTel semantic-convention attributes (latest spec, stable + RC)
// ============================================================
// Exposed alongside structural columns so the LLM can reference them
// directly by their canonical dotted name (the form it sees in OTel
// docs, Grafana, Honeycomb, etc.). The query→SQL layer maps each
// dotted name to the right storage location (top-level denormalized
// column where one exists, attribute-map lookup otherwise).
//
// Naming rule: PascalCase = structural OTel schema field (SpanId,
// TraceId, Duration). Dotted = semantic-convention attribute
// (service.name, http.request.method). The two shapes never collide.

const RESOURCE_SEMCONV = [
  // Service
  "service.name",
  "service.namespace",
  "service.version",
  "service.instance.id",
  // Deployment
  "deployment.environment.name",
  // Host
  "host.name",
  "host.id",
  "host.arch",
  "host.type",
  "host.ip",
  // Container
  "container.id",
  "container.name",
  "container.image.name",
  "container.image.tag",
  "container.runtime",
  // Kubernetes
  "k8s.cluster.name",
  "k8s.cluster.uid",
  "k8s.namespace.name",
  "k8s.node.name",
  "k8s.node.uid",
  "k8s.pod.name",
  "k8s.pod.uid",
  "k8s.container.name",
  "k8s.container.restart_count",
  "k8s.deployment.name",
  "k8s.deployment.uid",
  "k8s.statefulset.name",
  "k8s.statefulset.uid",
  "k8s.daemonset.name",
  "k8s.daemonset.uid",
  "k8s.job.name",
  "k8s.job.uid",
  "k8s.cronjob.name",
  "k8s.cronjob.uid",
  "k8s.replicaset.name",
  "k8s.replicaset.uid",
  // Cloud
  "cloud.provider",
  "cloud.region",
  "cloud.availability_zone",
  "cloud.account.id",
  "cloud.platform",
  "cloud.resource_id",
  // Process
  "process.pid",
  "process.executable.name",
  "process.command",
  "process.command_line",
  "process.runtime.name",
  "process.runtime.version",
  "process.runtime.description",
  // Telemetry SDK
  "telemetry.sdk.name",
  "telemetry.sdk.version",
  "telemetry.sdk.language",
  "telemetry.distro.name",
  "telemetry.distro.version",
  // OS
  "os.type",
  "os.name",
  "os.version",
  "os.description",
] as const;

const TRACE_SEMCONV = [
  // HTTP
  "http.request.method",
  "http.request.method_original",
  "http.response.status_code",
  "http.route",
  "http.request.resend_count",
  // URL
  "url.full",
  "url.path",
  "url.scheme",
  "url.query",
  "url.fragment",
  // Server / Client
  "server.address",
  "server.port",
  "client.address",
  "client.port",
  // Network
  "network.protocol.name",
  "network.protocol.version",
  "network.transport",
  "network.type",
  "network.peer.address",
  "network.peer.port",
  "network.local.address",
  "network.local.port",
  // User agent
  "user_agent.original",
  // Database
  "db.system.name",
  "db.namespace",
  "db.collection.name",
  "db.operation.name",
  "db.operation.batch.size",
  "db.query.text",
  "db.query.summary",
  "db.response.status_code",
  "db.stored_procedure.name",
  // RPC
  "rpc.system.name",
  "rpc.service",
  "rpc.method",
  "rpc.method_original",
  "rpc.response.status_code",
  "rpc.grpc.status_code",
  // Messaging
  "messaging.system",
  "messaging.destination.name",
  "messaging.operation.type",
  "messaging.message.id",
  "messaging.message.body.size",
  // GenAI
  "gen_ai.system",
  "gen_ai.operation.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  // Exception / Error
  "exception.type",
  "exception.message",
  "exception.stacktrace",
  "error.type",
  // Code
  "code.function.name",
  "code.namespace",
  "code.file.path",
  "code.line.number",
  "code.stacktrace",
  // Thread
  "thread.id",
  "thread.name",
  // End user
  "enduser.id",
  "enduser.role",
] as const;

const LOG_SEMCONV = [
  // Log
  "log.level",
  "log.file.name",
  "log.file.path",
  "log.iostream",
  "log.record.uid",
  // Exception / Error (common in error logs)
  "exception.type",
  "exception.message",
  "exception.stacktrace",
  "error.type",
  // Code (where the log was emitted)
  "code.function.name",
  "code.namespace",
  "code.file.path",
  "code.line.number",
  "code.stacktrace",
  // Thread
  "thread.id",
  "thread.name",
  // HTTP (request/access logs)
  "http.request.method",
  "http.response.status_code",
  "http.route",
  "url.full",
  "url.path",
  "client.address",
  "server.address",
  "user_agent.original",
  // GenAI
  "gen_ai.system",
  "gen_ai.operation.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  // End user
  "enduser.id",
  "enduser.role",
] as const;

const METRIC_SEMCONV = [
  // HTTP server/client metric attrs
  "http.request.method",
  "http.response.status_code",
  "http.route",
  "server.address",
  "server.port",
  "url.scheme",
  "network.protocol.name",
  "network.protocol.version",
  // Database metric attrs
  "db.system.name",
  "db.namespace",
  "db.collection.name",
  "db.operation.name",
  // RPC metric attrs
  "rpc.system.name",
  "rpc.service",
  "rpc.method",
  // Messaging
  "messaging.system",
  "messaging.destination.name",
  "messaging.operation.type",
  // Error
  "error.type",
] as const;

// ============================================================
// Per-signal top-level column enums
// ============================================================
// Structural OTel schema fields are hand-typed for full literal
// narrowing (LLM JSON Schema + SDK builder autocomplete). The
// _assertStructuralColumnsInSyncWithSchema() check below runs at
// module load and catches drift if denormalized-signals-zod.ts adds
// or removes fields that aren't reflected here.
//
// Excluded (intentionally not in the query API):
//   - Attribute-map containers (use { container, key } instead)
//   - ServiceName (exposed as the dotted "service.name" attribute)
//   - Array-typed structural fields (Events.*, Links.*, Exemplars.*) —
//     filtering on per-row arrays needs different semantics; revisit
//     when adding array support.
//   - ScopeDroppedAttrCount (internal SDK accounting, not queryable)

const TRACE_STRUCTURAL = [
  "SpanId",
  "TraceId",
  "ParentSpanId",
  "Timestamp",
  "Duration",
  "SpanKind",
  "SpanName",
  "StatusCode",
  "StatusMessage",
  "TraceState",
  "ScopeName",
  "ScopeVersion",
] as const;

const LOG_STRUCTURAL = [
  "Timestamp",
  "Body",
  "EventName",
  "SeverityNumber",
  "SeverityText",
  "SpanId",
  "TraceId",
  "TraceFlags",
  "ScopeName",
  "ScopeVersion",
  "ScopeSchemaUrl",
  "ResourceSchemaUrl",
] as const;

const METRIC_STRUCTURAL = [
  "TimeUnix",
  "StartTimeUnix",
  "MetricName",
  "MetricDescription",
  "MetricUnit",
  "MetricType",
  "ScopeName",
  "ScopeVersion",
  "ScopeSchemaUrl",
  "ResourceSchemaUrl",
  "Value",
  "Count",
  "Sum",
  "Min",
  "Max",
  "AggregationTemporality",
  "IsMonotonic",
  "Flags",
  "Scale",
  "ZeroCount",
  "BucketCounts",
  "ExplicitBounds",
  "PositiveBucketCounts",
  "PositiveOffset",
  "NegativeBucketCounts",
  "NegativeOffset",
  "ValueAtQuantiles.Quantile",
  "ValueAtQuantiles.Value",
] as const;

// Excluded from the query API. Anything in the storage schema but not
// in {STRUCTURAL ∪ EXCLUDED} is treated as drift.
const TRACE_EXCLUDED = new Set<string>([
  "SpanAttributes",
  "ResourceAttributes",
  "ServiceName",
  "Events.Attributes",
  "Events.Name",
  "Events.Timestamp",
  "Links.Attributes",
  "Links.SpanId",
  "Links.TraceId",
  "Links.TraceState",
]);

const LOG_EXCLUDED = new Set<string>([
  "LogAttributes",
  "ResourceAttributes",
  "ScopeAttributes",
  "ServiceName",
]);

const METRIC_EXCLUDED = new Set<string>([
  "Attributes",
  "ResourceAttributes",
  "ScopeAttributes",
  "ServiceName",
  "ScopeDroppedAttrCount",
  // ZeroThreshold lives in the SQLite storage schema but has no column in the
  // ClickHouse OTel-collector schema (the CH exp-histogram table omits it, and
  // ch-row-schemas coerces it to undefined). Excluding it from the query API
  // keeps the unified KopaiQuery surface backend-consistent — neither backend
  // can be filtered/grouped/projected on a column one of them doesn't store.
  "ZeroThreshold",
  "Exemplars.FilteredAttributes",
  "Exemplars.SpanId",
  "Exemplars.TimeUnix",
  "Exemplars.TraceId",
  "Exemplars.Value",
]);

/**
 * Module-load drift detector for per-signal STRUCTURAL column lists.
 *
 * Why this exists:
 *   STRUCTURAL lists are hand-typed (literal narrowing for SDK builder
 *   + JSON Schema), but the source of truth for storage shape lives in
 *   denormalized-signals-zod.ts. Without enforcement the two drift —
 *   a column added to the storage schema silently fails to appear in
 *   the query API, or a removed column becomes a dead literal.
 *
 * Contract (per signal):
 *   For every key K in the storage schema:
 *     K ∈ STRUCTURAL  XOR  K ∈ EXCLUDED
 *   For every key K in STRUCTURAL: K must exist in the storage schema.
 *
 * Failure modes & how to resolve:
 *   1. "unaccounted field(s)" — storage schema gained a field. Either
 *      add it to the STRUCTURAL list (expose in query API) or to the
 *      EXCLUDED set (intentionally hide). Forces a deliberate choice
 *      so new storage columns don't accidentally leak through.
 *   2. "stale field(s)" — STRUCTURAL references a name the storage
 *      schema no longer has (renamed or removed). Update STRUCTURAL.
 *   3. Stale EXCLUDED entries are tolerated silently — harmless
 *      cleanup, not a bug.
 *
 * Metric-specific:
 *   otelMetricsSchema is a discriminatedUnion. We union the keys of
 *   every variant before checking, then re-check metricsBaseSchema
 *   separately to guard against the union dropping the shared-base
 *   pattern in a future refactor.
 *
 * Runs once at module load. Throws on drift — fail fast over silent
 * misbehavior since the query API is API-shaped (downstream callers
 * read these enums via JSON Schema).
 */
/**
 * Per-signal partition check, extracted so it can be unit-tested with
 * crafted inputs. Enforces the documented XOR contract for one signal:
 *   - every storage key is in STRUCTURAL or EXCLUDED (not neither),
 *   - STRUCTURAL has no key absent from storage (not stale),
 *   - no key is in BOTH STRUCTURAL and EXCLUDED.
 * Throws Error on any violation. Stale EXCLUDED entries are tolerated.
 */
export function assertColumnPartition(
  name: string,
  schemaKeys: readonly string[],
  structural: readonly string[],
  excluded: ReadonlySet<string>
): void {
  const structuralSet = new Set<string>(structural);

  // Schema has a key not classified as structural or excluded.
  const unaccounted = schemaKeys.filter(
    (k) => !structuralSet.has(k) && !excluded.has(k)
  );
  if (unaccounted.length > 0) {
    throw new Error(
      `kopai-query: ${name} storage schema has unaccounted field(s) ${JSON.stringify(unaccounted)}. ` +
        `Add to STRUCTURAL or EXCLUDED list.`
    );
  }

  // Structural claims a key the schema no longer has.
  const schemaSet = new Set(schemaKeys);
  const stale = structural.filter((k) => !schemaSet.has(k));
  if (stale.length > 0) {
    throw new Error(
      `kopai-query: ${name} STRUCTURAL contains stale field(s) ${JSON.stringify(stale)} not in storage schema.`
    );
  }

  // Key listed in BOTH sets — violates the XOR (the column would appear in
  // the query API enum via STRUCTURAL while also being marked excluded).
  const both = structural.filter((k) => excluded.has(k));
  if (both.length > 0) {
    throw new Error(
      `kopai-query: ${name} field(s) ${JSON.stringify(both)} appear in BOTH STRUCTURAL and EXCLUDED (XOR violated). Remove from one list.`
    );
  }

  // Excluded claims a key the schema no longer has — kept silent; stale
  // exclusions are harmless and removing them is a no-op cleanup, not a bug.
}

function _assertStructuralColumnsInSyncWithSchema(): void {
  const cases: Array<{
    name: string;
    schemaKeys: string[];
    structural: readonly string[];
    excluded: Set<string>;
  }> = [
    {
      name: "traces",
      schemaKeys: Object.keys(otelTracesSchema.shape),
      structural: TRACE_STRUCTURAL,
      excluded: TRACE_EXCLUDED,
    },
    {
      name: "logs",
      schemaKeys: Object.keys(otelLogsSchema.shape),
      structural: LOG_STRUCTURAL,
      excluded: LOG_EXCLUDED,
    },
    {
      name: "metrics",
      schemaKeys: [
        ...new Set(
          otelMetricsSchema.options.flatMap((v) => Object.keys(v.shape))
        ),
      ],
      structural: METRIC_STRUCTURAL,
      excluded: METRIC_EXCLUDED,
    },
  ];

  for (const { name, schemaKeys, structural, excluded } of cases) {
    assertColumnPartition(name, schemaKeys, structural, excluded);
  }

  // metricsBaseSchema is the shared base of every metric variant; its
  // keys must all be in METRIC_STRUCTURAL (or excluded) too — separate
  // check because variant-merge above could miss a base-only field if
  // the discriminated-union shape is ever refactored.
  const baseKeys = Object.keys(metricsBaseSchema.shape);
  const structuralSet = new Set<string>(METRIC_STRUCTURAL);
  const missingFromBase = baseKeys.filter(
    (k) => !structuralSet.has(k) && !METRIC_EXCLUDED.has(k)
  );
  if (missingFromBase.length > 0) {
    throw new Error(
      `kopai-query: metricsBaseSchema has unaccounted field(s) ${JSON.stringify(missingFromBase)}.`
    );
  }
}

_assertStructuralColumnsInSyncWithSchema();

const TraceColumn = z
  .enum([...TRACE_STRUCTURAL, ...RESOURCE_SEMCONV, ...TRACE_SEMCONV])
  .describe(
    "Trace column. PascalCase = structural OTel schema field; dotted = OTel semantic-convention attribute. Use the { container, key } form for any non-semantic-convention attribute."
  );

const LogColumn = z
  .enum([...LOG_STRUCTURAL, ...RESOURCE_SEMCONV, ...LOG_SEMCONV])
  .describe(
    "Log column. PascalCase = structural OTel schema field; dotted = OTel semantic-convention attribute. Use the { container, key } form for any non-semantic-convention attribute."
  );

const MetricColumn = z
  .enum([...METRIC_STRUCTURAL, ...RESOURCE_SEMCONV, ...METRIC_SEMCONV])
  .describe(
    "Metric column. PascalCase = structural OTel schema field; dotted = OTel semantic-convention attribute. MetricType-specific structural columns (Sum/Count/Min/Max on Histogram, Value on Gauge/Sum) require an equivalent filter on MetricType. Use the { container, key } form for any non-semantic-convention attribute."
  );

// ============================================================
// Per-signal ColumnRef
// ============================================================
// A reference is either a top-level column (string from the enum) or
// a nested attribute { container, key }. The string-vs-object shape
// itself discriminates — no risk of confusing "service.name" the key
// with a dot-path navigation.

const buildAttrRef = <C extends z.ZodEnum>(container: C) =>
  z
    .strictObject({
      container,
      key: z
        .string()
        .min(1)
        .describe(
          'Attribute key inside the container, as stored in OTel. Example: "http.route", "service.version".'
        ),
    })
    .describe(
      "Reference to a value inside a nested OTel attribute map. Use this for any attribute not exposed as a top-level column."
    );

const TraceColumnRef = z
  .union([TraceColumn, buildAttrRef(TraceAttrContainer)])
  .describe(
    "Trace column reference. Either a top-level column name (string) or a nested attribute reference (object)."
  );

const LogColumnRef = z
  .union([LogColumn, buildAttrRef(LogAttrContainer)])
  .describe(
    "Log column reference. Either a top-level column name (string) or a nested attribute reference (object)."
  );

const MetricColumnRef = z
  .union([MetricColumn, buildAttrRef(MetricAttrContainer)])
  .describe(
    "Metric column reference. Either a top-level column name (string) or a nested attribute reference (object)."
  );

// ============================================================
// Numeric aggregation ops (used in MeasureExpr)
// ============================================================
// TODO: re-introduce HEATMAP once result-shape contract is defined
// (returns an array per group; cannot be used in HAVING/ORDER BY).

const NumericOp = z
  .enum([
    "SUM",
    "AVG",
    "MIN",
    "MAX",
    "P50",
    "P75",
    "P90",
    "P95",
    "P99",
    "P999",
    "RATE_AVG",
    "RATE_SUM",
    "RATE_MAX",
  ])
  .describe(
    "Aggregation that requires a numeric column. RATE_* divides the aggregate by the time-bucket width; for counters use RATE instead of RATE_SUM. The percentile ops (P50–P999) sample deterministically, so the same rows always give the same value; P999 is approximate on high-volume data. NOTE: the percentile ops are supported only on the ClickHouse backend; the SQLite backend rejects them with a validation error. On Histogram and Summary metrics use HISTOGRAM_QUANTILE, HISTOGRAM_AVG or SUMMARY_QUANTILE rather than P*/AVG on Sum or Count."
  );

// ============================================================
// Distribution and counter ops (metrics only)
// ============================================================
// Separate variants rather than NumericOp members, so they never match the
// generic numeric branch. Semantics, result keys and the reasons behind them:
// nibbler ADR-062 and spec-kopaiquery-distribution-ops.

export const DISTRIBUTION_OPS = [
  "HISTOGRAM_QUANTILE",
  "HISTOGRAM_AVG",
  "SUMMARY_QUANTILE",
  "INCREASE",
  "RATE",
] as const;

export type DistributionOp = (typeof DISTRIBUTION_OPS)[number];

/** Result-key suffixes each op adds next to its alias. Always present. */
export const DISTRIBUTION_OP_EXTRA_KEYS: Record<
  DistributionOp,
  readonly string[]
> = {
  HISTOGRAM_QUANTILE: ["_low", "_high", "_coarsened", "_error"],
  HISTOGRAM_AVG: ["_error"],
  SUMMARY_QUANTILE: [],
  INCREASE: [],
  RATE: [],
};

const Quantile = z
  .number()
  .gt(0)
  .lt(1)
  .describe("Quantile strictly between 0 and 1, e.g. 0.95 for p95.");

const HistogramQuantileMeasure = z
  .strictObject({
    op: z.literal("HISTOGRAM_QUANTILE"),
    quantile: Quantile,
    as: Alias,
  })
  .describe(
    "Quantile of an OTel Histogram metric (MetricType Histogram). Merges the buckets of every series in the group over the window (or bucket); handles delta and cumulative data, counter restarts and staleness markers. " +
      'Adds four keys next to the alias: `<as>_low` and `<as>_high` bound the true value (`_high` null means above `_low`; `_low` null means at or below `_high`, for layouts whose first bound is 0 or negative); `<as>_coarsened` is 1 when series used different bucket layouts and were merged onto the bounds they share; `<as>_error` is null or a code: "mixed_units" (series with different MetricUnit were observed; filter to one unit), "no_shared_bounds" (the bucket layouts share no bound, so they cannot be merged; group or filter by series) or "malformed_buckets" (a point has bucket counts that do not fit its bounds, an exporter bug; filter that series out). ' +
      "The value is null with a null error when nothing was observed. Errored groups are kept by havings, sort last, and count against limit. " +
      'When reporting to people, show only the value (e.g. "p95 ≈ 430 ms"): never the range, `_coarsened` or buckets. The range is context for you, so you do not claim more precision than the data has (e.g. a move within one range is not a change).'
  );

const HistogramAvgMeasure = z
  .strictObject({ op: z.literal("HISTOGRAM_AVG"), as: Alias })
  .describe(
    'Average observation of an OTel Histogram metric over the window (or bucket): increase of Sum ÷ increase of Count across the group\'s series. Use instead of AVG(Sum). Null when nothing was observed. Adds `<as>_error`: null, or "mixed_units" when series with different MetricUnit were observed (filter to one unit).'
  );

const SummaryQuantileMeasure = z
  .strictObject({
    op: z.literal("SUMMARY_QUANTILE"),
    quantile: Quantile,
    as: Alias,
  })
  .describe(
    "Quantile of an OTel Summary metric (MetricType Summary): the highest of the per-instance values, each taken from that instance's latest point in the window (or bucket). It is not a combined percentile; summaries cannot be merged. An instance whose latest point lacks the quantile is left out; null when none has it. Common values: 0.5, 0.9, 0.95, 0.99."
  );

const counterDescription = (what: string) =>
  `${what} For counters: MetricType Sum with a {column:'IsMonotonic', op:'eq', value:true} filter (column Value), or MetricType Histogram (column Count for request counts, or Sum). Use instead of RATE_SUM for counters. Handles delta and cumulative data, restarts and staleness markers; exact, not extrapolated. Series with different units are added as they are, so filter to one MetricUnit. Null when the group has no point in the window; 0 when it has points but no increase.`;

const IncreaseMeasure = z
  .strictObject({
    op: z.literal("INCREASE"),
    column: MetricColumnRef,
    as: Alias,
  })
  .describe(
    counterDescription(
      "How much a counter grew over the window (or bucket), summed over the group's series."
    )
  );

const RateMeasure = z
  .strictObject({ op: z.literal("RATE"), column: MetricColumnRef, as: Alias })
  .describe(
    counterDescription(
      "Per-second rate of a counter: INCREASE ÷ the bucket width (or the window for summary output). Under-reports in a partial first or last bucket, as RATE_SUM does."
    )
  );

// ============================================================
// Per-signal MeasureExpr
// ============================================================
// ERROR_RATE and THROUGHPUT are trace-only semantics:
//   ERROR_RATE = share of spans with StatusCode=ERROR
//   THROUGHPUT = spans per second over the time window
// COUNT is universal. COUNT_DISTINCT works on any column. NumericOp
// requires a numeric column — validated server-side against column
// type metadata since attribute-map values are dynamically typed.

const TraceMeasureExpr = z
  .union([
    z
      .strictObject({ op: z.literal("COUNT"), as: Alias })
      .describe("Row count over the matched span set."),
    z
      .strictObject({ op: z.literal("ERROR_RATE"), as: Alias })
      .describe(
        "Fraction of spans with StatusCode=ERROR. Result is in [0, 1]."
      ),
    z
      .strictObject({ op: z.literal("THROUGHPUT"), as: Alias })
      .describe(
        "Spans per second over the time bucket (or the full window if output=summary)."
      ),
    z
      .strictObject({
        op: z.literal("COUNT_DISTINCT"),
        column: TraceColumnRef,
        as: Alias,
      })
      .describe(
        "Approximate count of distinct non-null values of the column (HyperLogLog-style — backed by ClickHouse `uniq`). Use COUNT with a filter if exact deduplication is required."
      ),
    z
      .strictObject({ op: NumericOp, column: TraceColumnRef, as: Alias })
      .describe(
        "Numeric aggregation. Column must be numeric (e.g. Duration, or a numeric attribute)."
      ),
  ])
  .describe("Aggregation expression for the traces signal.");

const LogMeasureExpr = z
  .union([
    z
      .strictObject({ op: z.literal("COUNT"), as: Alias })
      .describe("Row count over the matched log set."),
    z
      .strictObject({
        op: z.literal("COUNT_DISTINCT"),
        column: LogColumnRef,
        as: Alias,
      })
      .describe(
        "Approximate count of distinct non-null values of the column (HyperLogLog-style — backed by ClickHouse `uniq`). Use COUNT with a filter if exact deduplication is required."
      ),
    z
      .strictObject({ op: NumericOp, column: LogColumnRef, as: Alias })
      .describe(
        "Numeric aggregation. Column must be numeric (e.g. SeverityNumber, or a numeric attribute)."
      ),
  ])
  .describe("Aggregation expression for the logs signal.");

const MetricMeasureExpr = z
  .union([
    z
      .strictObject({ op: z.literal("COUNT"), as: Alias })
      .describe("Row count over the matched metric data-point set."),
    z
      .strictObject({
        op: z.literal("COUNT_DISTINCT"),
        column: MetricColumnRef,
        as: Alias,
      })
      .describe(
        "Approximate count of distinct non-null values of the column (HyperLogLog-style — backed by ClickHouse `uniq`). Use COUNT with a filter if exact deduplication is required."
      ),
    z
      .strictObject({ op: NumericOp, column: MetricColumnRef, as: Alias })
      .describe(
        "Numeric aggregation. For heterogeneous MetricType, filter by MetricType so the chosen column exists for every matched row."
      ),
    HistogramQuantileMeasure,
    HistogramAvgMeasure,
    SummaryQuantileMeasure,
    IncreaseMeasure,
    RateMeasure,
  ])
  .describe("Aggregation expression for the metrics signal.");

// ============================================================
// FilterExpr (per signal, recursive)
// ============================================================
// Discriminator: `op` for leaf filters; `and`/`or` keys for logicals.
// Leaf variants:
//   eq/neq                                       — string|number|boolean value
//   contains/notContains/startsWith/endsWith     — string value
//   gt/gte/lt/lte                                — number value
//   in/notIn                                     — values: (string|number)[]
//   isNull/isNotNull                             — no value
// Logical variants:
//   { and: FilterExpr[] }                        — all children must match
//   { or:  FilterExpr[] }                        — any child matches
//
// Leaves use z.discriminatedUnion("op", …) so a mismatched value type
// produces a path-precise Zod issue at `filters[N].value` rather than
// a generic union-mismatch. The outer z.union mixes the discriminated
// leaf set with the and/or shapes (recursive via z.lazy).

type AnyColumnRef = z.infer<
  typeof TraceColumnRef | typeof LogColumnRef | typeof MetricColumnRef
>;

export type FilterExpr<C = AnyColumnRef> =
  | { column: C; op: "eq" | "neq"; value: string | number | boolean }
  | {
      column: C;
      op: "contains" | "notContains" | "startsWith" | "endsWith";
      value: string;
    }
  | { column: C; op: "gt" | "gte" | "lt" | "lte"; value: number }
  | { column: C; op: "in" | "notIn"; values: string[] | number[] }
  | { column: C; op: "isNull" | "isNotNull" }
  | { and: FilterExpr<C>[] }
  | { or: FilterExpr<C>[] };

const buildFilterExpr = <C extends z.ZodType>(
  columnRef: C
): z.ZodType<FilterExpr<z.infer<C>>> => {
  const Leaf = z
    .discriminatedUnion("op", [
      z.strictObject({
        column: columnRef,
        op: z.enum(["eq", "neq"]),
        value: z.union([z.string(), z.number(), z.boolean()]),
      }),
      z.strictObject({
        column: columnRef,
        op: z.enum(["contains", "notContains", "startsWith", "endsWith"]),
        value: z.string(),
      }),
      z.strictObject({
        column: columnRef,
        op: z.enum(["gt", "gte", "lt", "lte"]),
        value: z.number(),
      }),
      z.strictObject({
        column: columnRef,
        op: z.enum(["in", "notIn"]),
        // Homogeneous array — all strings OR all numbers. A mixed array is
        // rejected: the backends bind the whole list as one typed SQL
        // parameter (ClickHouse Array(String)/Array(Float64)), so a mixed
        // list either fails at execution (500) or behaves inconsistently
        // across backends. Keep the two element types as separate branches.
        values: z
          .union([z.array(z.string()).min(1), z.array(z.number()).min(1)])
          .describe(
            "Non-empty array of match values. All elements must be the same type — either all strings or all numbers."
          ),
      }),
      z.strictObject({
        column: columnRef,
        op: z.enum(["isNull", "isNotNull"]),
      }),
    ])
    .describe(
      'Leaf filter on a column. Discriminated on `op`: eq/neq accept string|number|boolean; contains/notContains/startsWith/endsWith require a string; gt/gte/lt/lte require a number; in/notIn take a non-empty `values` array whose elements are all strings or all numbers (mixed arrays are rejected); isNull/isNotNull take no value. A value has to suit the column: text for a text column, a number (or a string spelling one) for a numeric column. On a time column (Timestamp, TimeUnix, StartTimeUnix) values are nanoseconds since the Unix epoch, as result rows show it: gt/gte/lt/lte take them as a number (a JSON number rounds nanoseconds to the nearest 256), and eq/neq/in/notIn, which match to the nanosecond, take them as a digit string such as "1796083200137000000" or as an ISO 8601 date-time string such as "2026-12-01T00:00:00.137Z". A list column (BucketCounts, ExplicitBounds and the like) is compared whole, with eq/neq against a string such as "[10,50,100]".'
    );

  // `z.lazy(...)` returns `ZodLazy<...>` whose inferred type does not
  // line up with the recursive `FilterExpr<...>` Zod cannot reconstruct
  // through a self-reference — the cast is required interop and the
  // declared annotation above keeps the public type honest.
  const Expr: z.ZodType<FilterExpr<z.infer<C>>> = z.lazy(() =>
    z.union([
      Leaf,
      z
        .strictObject({ and: z.array(Expr).min(1) })
        .describe("All children must match (AND)."),
      z
        .strictObject({ or: z.array(Expr).min(1) })
        .describe("Any child matches (OR)."),
    ])
  ) as z.ZodType<FilterExpr<z.infer<C>>>;

  return Expr;
};

const TraceFilterExpr = buildFilterExpr(TraceColumnRef);
const LogFilterExpr = buildFilterExpr(LogColumnRef);
const MetricFilterExpr = buildFilterExpr(MetricColumnRef);

// ============================================================
// HavingExpr (aggregate-only)
// ============================================================
// Filter on a measure's aggregated value. References the measure by
// its `as` alias defined in the same query.

export const HavingExpr = z
  .strictObject({
    measure: z
      .string()
      .min(1)
      .describe("Alias of a measure defined in this query's `measures` array."),
    op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte"]),
    value: z.number(),
  })
  .describe(
    "Post-aggregation filter. Applied after grouping — equivalent to SQL HAVING. Use only when filtering on a measure's value (e.g. error_count > 100)."
  );

export type HavingExpr = z.infer<typeof HavingExpr>;

// ============================================================
// OrderExpr (per signal)
// ============================================================
// Discriminated on `type`. Dimension orders reference the same column
// shape used elsewhere; measure orders reference a measure alias.

const buildOrderExpr = (columnRef: z.ZodType) =>
  z
    .discriminatedUnion("type", [
      z.strictObject({
        type: z.literal("dimension"),
        column: columnRef,
        direction: z.enum(["asc", "desc"]),
      }),
      z.strictObject({
        type: z.literal("measure"),
        alias: z
          .string()
          .min(1)
          .describe(
            "Alias of a measure defined in this query's `measures` array."
          ),
        direction: z.enum(["asc", "desc"]),
      }),
    ])
    .describe(
      "Sort key. In aggregate mode a dimension column must also appear in `dimensions`, and a measure alias must match one declared in `measures`. In raw mode any structural column is sortable (the backend returns the full denormalized row regardless of `dimensions`); measure-typed sort is not allowed."
    );

const TraceOrderExpr = buildOrderExpr(TraceColumnRef);
const LogOrderExpr = buildOrderExpr(LogColumnRef);
const MetricOrderExpr = buildOrderExpr(MetricColumnRef);

// ============================================================
// TimeDimension
// ============================================================

const RelativeTimeDimension = z
  .strictObject({
    type: z.literal("relative"),
    lookback: DurationString.describe(
      'Window length ending now. Example: "2h" = the last 2 hours.'
    ),
  })
  .describe("Relative time window ending at query time.");

const AbsoluteTimeDimension = z
  .strictObject({
    type: z.literal("absolute"),
    startTime: ISODateString.describe("Window start (inclusive)."),
    endTime: ISODateString.describe("Window end (exclusive)."),
  })
  .describe("Absolute time window with fixed ISO datetimes.");

export const TimeDimension = z
  .discriminatedUnion("type", [RelativeTimeDimension, AbsoluteTimeDimension])
  .describe(
    "Time window for the query. Required on every query — bounds the rows scanned and (for time-series output) the bucketing range."
  );

export type TimeDimension = z.infer<typeof TimeDimension>;

// ============================================================
// Aggregate output
// ============================================================
// Required on aggregate queries — explicit is better than implicit.
// `summary` → one row of {dim..., measure_alias...} per group.
// `timeSeries` → one row per (group, time-bucket). Bucket boundary is
// added to result rows as `bucket_start` (ISO datetime).

const AggregateOutput = z
  .discriminatedUnion("type", [
    z
      .strictObject({ type: z.literal("summary") })
      .describe(
        "Single aggregated value per group, across the entire time window."
      ),
    z
      .strictObject({
        type: z.literal("timeSeries"),
        granularity: DurationString.describe(
          'Bucket width. Example: "5m" = 5-minute buckets across the time window.'
        ),
      })
      .describe(
        "Bucketed time-series. One row per (group, bucket). Adds a `bucket_start` ISO datetime to each result row."
      ),
  ])
  .describe(
    "Shape of the aggregate result. summary = one row per group; timeSeries = one row per (group, bucket)."
  );

// ============================================================
// Per-signal query bodies
// ============================================================
// Two-level discrimination: `signal` (traces/logs/metrics) and `mode`
// (aggregate/raw). Six leaf variants flat-unioned into KopaiQuery.
// The signal+mode literals let the LLM (and JSON-Schema-aware tooling)
// resolve oneOf branches cleanly.
//
// Server-side defaults:
//   - limit: server applies a sane default if absent (especially for
//     raw mode); explicit values are recommended for predictability.

const Limit = z
  .number()
  .int()
  .min(1)
  .max(10_000)
  .optional()
  .describe(
    "Maximum rows to return. Server applies a default if omitted. Hard cap = 10000."
  );

const Cursor = z
  .string()
  .optional()
  .describe(
    "Opaque pagination token for raw mode. Omit on the first page; pass the value returned by the previous response to fetch the next page. Cursor is bound to the original query parameters — do not mutate the query between pages."
  );

const TraceAggregateQuery = z
  .strictObject({
    signal: z.literal("traces"),
    mode: z.literal("aggregate"),
    measures: z
      .array(TraceMeasureExpr)
      .min(1)
      .describe("One or more aggregations to compute."),
    dimensions: z
      .array(TraceColumnRef)
      .optional()
      .describe(
        "GROUP BY columns. Omit for a single aggregated row across all matched spans."
      ),
    filters: z
      .array(TraceFilterExpr)
      .optional()
      .describe(
        "Pre-aggregation filters. Multiple entries are combined with AND. Use a logical filter to express OR."
      ),
    havings: z
      .array(HavingExpr)
      .optional()
      .describe(
        "Post-aggregation filters on measure aliases. Combined with AND."
      ),
    timeDimension: TimeDimension,
    orderBy: z
      .array(TraceOrderExpr)
      .optional()
      .describe("Sort keys applied in array order."),
    output: AggregateOutput,
    limit: Limit,
  })
  .describe("Aggregate query over traces (spans).");

const TraceRawQuery = z
  .strictObject({
    signal: z.literal("traces"),
    mode: z.literal("raw"),
    dimensions: z
      .array(TraceColumnRef)
      .optional()
      .describe(
        "Optional projection. Omit to return the full denormalized OTel row (structural columns + attribute maps). When provided, the server may narrow the SELECT — but result rows still match the denormalized OTel shape."
      ),
    filters: z.array(TraceFilterExpr).optional(),
    timeDimension: TimeDimension,
    orderBy: z.array(TraceOrderExpr).optional(),
    limit: Limit,
    cursor: Cursor,
  })
  .describe(
    "Raw span search. Returns denormalized OTel trace rows — no aggregation."
  );

const LogAggregateQuery = z
  .strictObject({
    signal: z.literal("logs"),
    mode: z.literal("aggregate"),
    measures: z.array(LogMeasureExpr).min(1),
    dimensions: z
      .array(LogColumnRef)
      .optional()
      .describe(
        "GROUP BY columns. Omit for a single aggregated row across all matched log records."
      ),
    filters: z.array(LogFilterExpr).optional(),
    havings: z.array(HavingExpr).optional(),
    timeDimension: TimeDimension,
    orderBy: z.array(LogOrderExpr).optional(),
    output: AggregateOutput,
    limit: Limit,
  })
  .describe("Aggregate query over logs.");

const LogRawQuery = z
  .strictObject({
    signal: z.literal("logs"),
    mode: z.literal("raw"),
    dimensions: z
      .array(LogColumnRef)
      .optional()
      .describe(
        "Optional projection. Omit to return the full denormalized OTel row (structural columns + attribute maps). When provided, the server may narrow the SELECT — but result rows still match the denormalized OTel shape."
      ),
    filters: z.array(LogFilterExpr).optional(),
    timeDimension: TimeDimension,
    orderBy: z.array(LogOrderExpr).optional(),
    limit: Limit,
    cursor: Cursor,
  })
  .describe(
    "Raw log search. Returns denormalized OTel log rows — no aggregation."
  );

const MetricAggregateQuery = z
  .strictObject({
    signal: z.literal("metrics"),
    mode: z.literal("aggregate"),
    measures: z.array(MetricMeasureExpr).min(1),
    dimensions: z
      .array(MetricColumnRef)
      .optional()
      .describe(
        "GROUP BY columns. Omit for a single aggregated row across all matched data points."
      ),
    filters: z.array(MetricFilterExpr).optional(),
    havings: z.array(HavingExpr).optional(),
    timeDimension: TimeDimension,
    orderBy: z.array(MetricOrderExpr).optional(),
    output: AggregateOutput,
    limit: Limit,
  })
  .describe("Aggregate query over metrics data points.");

const MetricRawQuery = z
  .strictObject({
    signal: z.literal("metrics"),
    mode: z.literal("raw"),
    dimensions: z
      .array(MetricColumnRef)
      .optional()
      .describe(
        "Optional projection. Omit to return the full denormalized OTel row (structural columns + attribute maps). When provided, the server may narrow the SELECT — but result rows still match the denormalized OTel shape."
      ),
    filters: z.array(MetricFilterExpr).optional(),
    timeDimension: TimeDimension,
    orderBy: z.array(MetricOrderExpr).optional(),
    limit: Limit,
    cursor: Cursor,
  })
  .describe(
    "Raw metric data-point search. Returns denormalized OTel metric rows — no aggregation."
  );

// ============================================================
// KopaiQuery
// ============================================================

export const KopaiQuery = z
  .union([
    TraceAggregateQuery,
    TraceRawQuery,
    LogAggregateQuery,
    LogRawQuery,
    MetricAggregateQuery,
    MetricRawQuery,
  ])
  .describe(
    "Telemetry query. Pick `signal` (traces/logs/metrics) and `mode` (aggregate/raw); the rest of the shape follows from that pair."
  );

export type KopaiQuery = z.infer<typeof KopaiQuery>;

export type TraceAggregateQuery = z.infer<typeof TraceAggregateQuery>;
export type TraceRawQuery = z.infer<typeof TraceRawQuery>;
export type LogAggregateQuery = z.infer<typeof LogAggregateQuery>;
export type LogRawQuery = z.infer<typeof LogRawQuery>;
export type MetricAggregateQuery = z.infer<typeof MetricAggregateQuery>;
export type MetricRawQuery = z.infer<typeof MetricRawQuery>;

// ============================================================
// Branch dispatch
// ============================================================

// The six branches of the `KopaiQuery` union, keyed by the `signal` x `mode`
// pair that selects one.
//
// WHY: parsing an input against the whole union makes zod report every
// branch's failures at once — six schemas' worth of issues for one wrong
// field, with the useful one buried. A caller that can read `signal` and
// `mode` off the input parses that single branch instead, and the issues it
// gets back name the field actually got wrong. The pair is the union's own
// discriminator in all but name; this table is the one place it is written
// down as data rather than as a chain of conditionals.
const BRANCH_SCHEMAS = {
  traces: { aggregate: TraceAggregateQuery, raw: TraceRawQuery },
  logs: { aggregate: LogAggregateQuery, raw: LogRawQuery },
  metrics: { aggregate: MetricAggregateQuery, raw: MetricRawQuery },
} as const;

/** Every accepted `signal`, for listing back to a caller that sent another. */
export const SIGNALS = Signal.options;

/** Every accepted `mode`, for listing back to a caller that sent another. */
export const MODES = ["aggregate", "raw"] as const;

export type QueryMode = (typeof MODES)[number];

export function isSignal(value: unknown): value is Signal {
  return (
    typeof value === "string" && (SIGNALS as readonly string[]).includes(value)
  );
}

export function isQueryMode(value: unknown): value is QueryMode {
  return (
    typeof value === "string" && (MODES as readonly string[]).includes(value)
  );
}

/**
 * The one branch of `KopaiQuery` a `signal` x `mode` pair selects, or
 * `undefined` when the pair names no branch.
 *
 * Callers that hold a validated pair can index the result directly; callers
 * holding unvalidated input should treat `undefined` as "report which field
 * is wrong", using `SIGNALS` and `MODES` for the accepted values.
 */
export function branchSchemaFor(
  signal: unknown,
  mode: unknown
): (typeof BRANCH_SCHEMAS)[Signal][QueryMode] | undefined {
  if (!isSignal(signal) || !isQueryMode(mode)) return undefined;
  return BRANCH_SCHEMAS[signal][mode];
}

// Per-signal narrow types — exposed so backends + tooling can consume
// them directly instead of redefining looser shapes locally.

export type TraceColumnRef = z.infer<typeof TraceColumnRef>;
export type LogColumnRef = z.infer<typeof LogColumnRef>;
export type MetricColumnRef = z.infer<typeof MetricColumnRef>;

export type TraceMeasureExpr = z.infer<typeof TraceMeasureExpr>;
export type LogMeasureExpr = z.infer<typeof LogMeasureExpr>;
export type MetricMeasureExpr = z.infer<typeof MetricMeasureExpr>;

export type TraceOrderExpr = z.infer<typeof TraceOrderExpr>;
export type LogOrderExpr = z.infer<typeof LogOrderExpr>;
export type MetricOrderExpr = z.infer<typeof MetricOrderExpr>;

export type TraceFilterExpr = FilterExpr<TraceColumnRef>;
export type LogFilterExpr = FilterExpr<LogColumnRef>;
export type MetricFilterExpr = FilterExpr<MetricColumnRef>;

// Numeric ops literal union — used by backends to discriminate
// percentile/rate from regular aggregations without re-typing.
export type NumericOp = z.infer<typeof NumericOp>;

// MetricType literal — must stay in sync with telemetry-datasource so
// backends can use either type as a single source of metric storage.
export type MetricType =
  "Gauge" | "Sum" | "Histogram" | "ExponentialHistogram" | "Summary";

export const METRIC_TYPES = [
  "Gauge",
  "Sum",
  "Histogram",
  "ExponentialHistogram",
  "Summary",
] as const satisfies readonly MetricType[];

// ============================================================
// Column metadata for server-side validation
// ============================================================

// Numeric scalar structural columns per signal. The validator uses this to
// reject numeric comparisons (gt/gte/lt/lte, or eq/neq/in with a numeric
// value) against non-numeric structural columns — the backends cannot
// coerce a String column to a number and would surface a 500. Attribute-map
// refs are intentionally absent: their values are dynamically typed and the
// SQL layer coerces them.
//
// Hand-maintained: storage types are not recoverable from
// denormalized-signals-zod.ts, which models the JSON wire shape (e.g.
// Duration / *Unix are nanosecond strings in JSON but numeric/temporal
// columns in storage). Time columns are deliberately excluded: the compiler
// keeps them in their own list and parses their filter values as instants
// (structuralColumnKind, parseTimeFilterValue).
export const NUMERIC_STRUCTURAL_COLUMNS: Record<Signal, ReadonlySet<string>> = {
  traces: new Set(["Duration"]),
  logs: new Set(["SeverityNumber", "TraceFlags"]),
  metrics: new Set([
    "Value",
    "Count",
    "Sum",
    "Min",
    "Max",
    "Scale",
    "ZeroCount",
    "PositiveOffset",
    "NegativeOffset",
    "IsMonotonic",
    "Flags",
  ]),
};

// Structural columns that exist on each MetricType's storage table. Each
// metric type lives in its own table holding only its variant's columns, so
// a query pinned to one type must not reference another type's columns.
// Derived from the discriminated-union variants ∩ METRIC_STRUCTURAL so it
// stays in sync with both the storage schema and the query-exposed column
// set (the drift detector guards METRIC_STRUCTURAL itself).
function _metricStructuralColumnsByType(): Record<
  MetricType,
  ReadonlySet<string>
> {
  const structuralSet = new Set<string>(METRIC_STRUCTURAL);
  // Fully initialized so the type is a complete Record (no `{} as Record` cast)
  // and `out[type]` indexing is checked. The loop below overwrites each entry.
  const out: Record<MetricType, Set<string>> = {
    Gauge: new Set(),
    Sum: new Set(),
    Histogram: new Set(),
    ExponentialHistogram: new Set(),
    Summary: new Set(),
  };
  for (const variant of otelMetricsSchema.options) {
    const type = variant.shape.MetricType.value;
    out[type] = new Set(
      Object.keys(variant.shape).filter((k) => structuralSet.has(k))
    );
  }
  return out;
}

export const METRIC_STRUCTURAL_COLUMNS_BY_TYPE: Record<
  MetricType,
  ReadonlySet<string>
> = _metricStructuralColumnsByType();

export {
  TraceAggregateQuery as TraceAggregateQuerySchema,
  TraceRawQuery as TraceRawQuerySchema,
  LogAggregateQuery as LogAggregateQuerySchema,
  LogRawQuery as LogRawQuerySchema,
  MetricAggregateQuery as MetricAggregateQuerySchema,
  MetricRawQuery as MetricRawQuerySchema,
  TraceColumn,
  LogColumn,
  MetricColumn,
  TraceAttrContainer,
  LogAttrContainer,
  MetricAttrContainer,
  NumericOp,
};

// ============================================================
// Result types
// ============================================================
// Raw-mode results match the legacy dedicated SDK methods 1:1 — same
// denormalized per-signal row types. The implementation may project
// only the requested `dimensions` at the SQL level but always returns
// the full denormalized shape so callers get the same row type they'd
// get from `getTraces`/`getLogs`/`getMetrics`.
//
// Aggregate-mode rows are dynamic: keys come from dimension column
// names (verbatim for top-level, "<container>.<key>" for attribute
// refs) and measure aliases (verbatim). timeSeries output adds a
// `bucket_start` ISO datetime key.

export type KopaiAggregateRow = Record<string, string | number | null>;

// Aggregate-mode result keyed off the query's `output.type`. A built
// aggregate query's `output` is itself the `summary | timeSeries` union,
// so the discrimination must happen *inside* an `extends { mode:
// "aggregate" }` guard — discriminating on `output.type` at the top level
// (as a sibling of the raw branches) makes a union `output` match neither
// literal and collapse to `never`. timeSeries rows carry an extra
// `bucket_start` ISO string; summary rows do not.
//
// Fully-typed aggregate rows. The SDK builder's `.build()` brands
// its return type with a TYPE-ONLY phantom `__aggRow` (never a runtime
// property): `{ [measureAlias]: number } & { [dimensionCol]: string|number
// |null }`. When present, the row type is that branded shape so consumers
// read `data[0].error_rate` as `number` with no cast. The branded shape is
// EXACT — no index signature — so only the listed aliases/dimensions are
// typed (a typo on an alias is a compile error); columns from attr-ref
// dimensions are not named on it. The branding lives entirely in the SDK's TS
// types — core only structurally reads `{ __aggRow?: infer R }`, so there is
// no runtime dependency on the SDK.
// A plain (un-branded) aggregate query — e.g. the general `KopaiQuery` or a
// `TraceAggregateQuery` without the phantom — has no usable `__aggRow`
// (inference yields `unknown`), so it falls back to the wide
// `KopaiAggregateRow`. Non-breaking: existing callers keep the wide row.
type AggRowFor<Q> = Q extends { __aggRow?: infer R }
  ? // An optional property is satisfied by absence, so an un-branded Q still
    // matches and infers R = unknown. The `extends object` guard rejects
    // that, falling back to the wide row; a real branded shape passes.
    [R] extends [object]
    ? R
    : KopaiAggregateRow
  : KopaiAggregateRow;

export type AggregateResultFor<Q extends { output: { type: string } }> =
  Q extends { output: { type: "timeSeries" } }
    ? { data: (AggRowFor<Q> & { bucket_start: string })[] }
    : { data: AggRowFor<Q>[] };

export type KopaiQueryResult<Q extends KopaiQuery = KopaiQuery> = Q extends {
  signal: "traces";
  mode: "raw";
}
  ? { data: OtelTracesRow[]; nextCursor: string | null }
  : Q extends { signal: "logs"; mode: "raw" }
    ? { data: OtelLogsRow[]; nextCursor: string | null }
    : Q extends { signal: "metrics"; mode: "raw" }
      ? { data: OtelMetricsRow[]; nextCursor: string | null }
      : Q extends { mode: "aggregate"; output: { type: string } }
        ? AggregateResultFor<Q>
        : never;

// Concrete, non-generic union of every KopaiQuery result shape. This is the
// "collapsed" form of KopaiQueryResult, for callers that handle a query
// response without a statically-known query type (e.g. a UI renderer wired to
// the polymorphic `query` method). Note: KopaiQueryResult<KopaiQuery> does NOT
// produce this union — an aggregate query's `output` is itself a
// summary|timeSeries union, so neither aggregate branch matches and those
// members collapse to `never`. Hence the explicit listing here.
export type KopaiQueryResponse =
  | { data: OtelTracesRow[]; nextCursor: string | null }
  | { data: OtelLogsRow[]; nextCursor: string | null }
  | { data: OtelMetricsRow[]; nextCursor: string | null }
  | { data: KopaiAggregateRow[] }
  | { data: (KopaiAggregateRow & { bucket_start: string })[] };
