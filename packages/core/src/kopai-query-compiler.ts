// Backend-agnostic helpers for compiling a KopaiQuery into SQL bits.
// Each datasource (sqlite, clickhouse) wraps these with its own dialect.

import {
  branchSchemaFor,
  DISTRIBUTION_OP_EXTRA_KEYS,
  DISTRIBUTION_OPS,
  type DistributionOp,
  isQueryMode,
  isSignal,
  LogColumn,
  METRIC_STRUCTURAL_COLUMNS_BY_TYPE,
  METRIC_TYPES,
  MetricColumn,
  MODES,
  NUMERIC_STRUCTURAL_COLUMNS,
  Signal,
  SIGNALS,
  TraceColumn,
  type FilterExpr,
  type KopaiQuery,
  type LogColumnRef,
  type MetricColumnRef,
  type MetricType,
  type TraceColumnRef,
} from "./kopai-query.js";
import { explainIssues } from "./kopai-query-issues.js";
export type { KopaiQueryIssue } from "./kopai-query-compiler-types.js";
import type { KopaiQueryIssue } from "./kopai-query-compiler-types.js";

// Union of every per-signal narrow column ref — used by internal
// walkers that need to introspect filter/order/measure column values.
export type AnyColumnRef = TraceColumnRef | LogColumnRef | MetricColumnRef;
export type AnyFilterExpr = FilterExpr<AnyColumnRef>;

// Structural shape of a column ref. Wider than AnyColumnRef so the
// public helpers (resolveColumn, columnRefProjectionKey) accept any
// caller's narrow union variant without a cast. Validation that the
// string is a known column/semconv name is performed at the zod layer.
export type ColumnRefStructural = string | { container: string; key: string };

// ============================================================
// KopaiQueryValidationError
// ============================================================

export class KopaiQueryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KopaiQueryValidationError";
  }
}

// ============================================================
// Time window resolution
// ============================================================

type DurationUnit = "s" | "m" | "h" | "d" | "w";

const DURATION_UNIT_NS: Record<DurationUnit, bigint> = {
  s: 1_000_000_000n,
  m: 60n * 1_000_000_000n,
  h: 60n * 60n * 1_000_000_000n,
  d: 24n * 60n * 60n * 1_000_000_000n,
  w: 7n * 24n * 60n * 60n * 1_000_000_000n,
};

const DURATION_UNIT_S: Record<DurationUnit, number> = {
  s: 1,
  m: 60,
  h: 3_600,
  d: 86_400,
  w: 604_800,
};

function isDurationUnit(s: string): s is DurationUnit {
  return s === "s" || s === "m" || s === "h" || s === "d" || s === "w";
}

function parseDurationParts(s: string): { value: bigint; unit: DurationUnit } {
  const m = /^(\d+)([smhdw])$/.exec(s);
  // Regex captures are typed as `string | undefined`, but a successful
  // match of /^(\d+)([smhdw])$/ guarantees both groups — narrow via
  // explicit checks instead of `!`.
  if (!m || m[1] === undefined || m[2] === undefined || !isDurationUnit(m[2])) {
    throw new KopaiQueryValidationError(
      `Invalid duration "${s}". Expected positive integer + unit (s,m,h,d,w).`
    );
  }
  const value = BigInt(m[1]);
  if (value === 0n) {
    throw new KopaiQueryValidationError(
      `Invalid duration "${s}". Expected positive integer + unit (s,m,h,d,w).`
    );
  }
  return { value, unit: m[2] };
}

export function durationToNanos(s: string): bigint {
  const { value, unit } = parseDurationParts(s);
  return value * DURATION_UNIT_NS[unit];
}

export function granularityToSeconds(s: string): number {
  const { value, unit } = parseDurationParts(s);
  return Number(value) * DURATION_UNIT_S[unit];
}

function isoToNanos(iso: string): bigint {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    throw new KopaiQueryValidationError(`Invalid ISO datetime "${iso}".`);
  }
  // Date.parse only gives ms precision; pad with zeros to ns.
  return BigInt(ms) * 1_000_000n;
}

export interface CompiledTimeWindow {
  startNs: bigint;
  endNs: bigint;
}

export function compileTimeWindow(
  td: KopaiQuery["timeDimension"],
  now: Date = new Date()
): CompiledTimeWindow {
  let startNs: bigint;
  let endNs: bigint;
  if (td.type === "relative") {
    endNs = BigInt(now.getTime()) * 1_000_000n;
    startNs = endNs - durationToNanos(td.lookback);
  } else {
    startNs = isoToNanos(td.startTime);
    endNs = isoToNanos(td.endTime);
    if (endNs <= startNs) {
      throw new KopaiQueryValidationError(
        `Time window endTime (${td.endTime}) must be after startTime (${td.startTime}).`
      );
    }
  }
  return { startNs, endNs };
}

// ============================================================
// Backend-shared SQL building blocks
// ============================================================
// Constants and helpers that both the sqlite and clickhouse executors
// need. Keeping them here means a literal (StatusCode value, table
// name, comparator map) lives in exactly one place.

// Canonical OTel string forms — the representation the OpenTelemetry
// ClickHouse exporter writes (Go's `status.Code().String()` /
// `span.Kind().String()`). This is the single source of truth for stored
// StatusCode / SpanKind values across ALL backends; the sqlite write path
// must emit these same forms so a KopaiQuery is portable across backends.
// Indexed by the OTLP proto enum number.
export const STATUS_CODE_NAMES = ["Unset", "Ok", "Error"] as const;
export const SPAN_KIND_NAMES = [
  "Unspecified",
  "Internal",
  "Server",
  "Client",
  "Producer",
  "Consumer",
] as const;

/** Canonical stored StatusCode string for an OTLP status code number. */
export function statusCodeName(code: number | undefined): string {
  return code === undefined ? "" : (STATUS_CODE_NAMES[code] ?? "");
}

/** Canonical stored SpanKind string for an OTLP span kind number. */
export function spanKindName(kind: number | undefined): string {
  return kind === undefined ? "" : (SPAN_KIND_NAMES[kind] ?? "");
}

export const STATUS_CODE_ERROR_LITERAL = "Error";

export function timeColumnForSignal(signal: Signal): "TimeUnix" | "Timestamp" {
  return signal === "metrics" ? "TimeUnix" : "Timestamp";
}

// Temporal structural columns per signal. A filter may compare one to a
// number, which is nanoseconds since the Unix epoch, or to a date-time string
// (parseTimeFilterValue); the numeric-op validation below therefore lets
// numbers through on them.
const TIME_STRUCTURAL_COLUMNS: Record<Signal, ReadonlySet<string>> = {
  traces: new Set(["Timestamp"]),
  logs: new Set(["Timestamp"]),
  metrics: new Set(["TimeUnix", "StartTimeUnix"]),
};

export const NUMBER_COMPARATOR_SQL = {
  eq: "=",
  neq: "<>",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
} as const;

export const METRIC_TYPE_TO_TABLE: Record<MetricType, string> = {
  Gauge: "otel_metrics_gauge",
  Sum: "otel_metrics_sum",
  Histogram: "otel_metrics_histogram",
  ExponentialHistogram: "otel_metrics_exponential_histogram",
  Summary: "otel_metrics_summary",
};

// ============================================================
// MetricType narrowing
// ============================================================
// Runtime-checked narrower so backends never `as MetricType`-cast a
// raw string into the typed union.

// Widened to ReadonlySet<string> so `.has(s)` accepts a plain string —
// the narrowed return type makes isMetricType a proper type guard
// without a cast inside the body.
const METRIC_TYPES_SET: ReadonlySet<string> = new Set<string>(METRIC_TYPES);

export function isMetricType(s: string): s is MetricType {
  return METRIC_TYPES_SET.has(s);
}

export function assertMetricType(s: string): MetricType {
  if (!isMetricType(s)) {
    throw new KopaiQueryValidationError(
      `Invalid MetricType "${s}". Expected one of: ${METRIC_TYPES.join(", ")}.`
    );
  }
  return s;
}

// ============================================================
// Column resolution
// ============================================================

export type ResolvedColumn =
  | { kind: "structural"; column: string }
  | { kind: "semconvAttr"; container: SemconvContainer; key: string }
  | { kind: "attribute"; container: string; key: string };

// Structural cols are PascalCase; semconv attrs are dotted-lowercase.
// Discriminate by case of the first character.
const STARTS_WITH_UPPER = /^[A-Z]/;
const structuralSet = (options: readonly string[]): Set<string> =>
  new Set(options.filter((v) => STARTS_WITH_UPPER.test(v)));

const TRACE_STRUCTURAL_SET = structuralSet(TraceColumn.options);
const LOG_STRUCTURAL_SET = structuralSet(LogColumn.options);
const METRIC_STRUCTURAL_SET = structuralSet(MetricColumn.options);

// Semconv → storage location.
// For now: every semconv attribute is stored inside ResourceAttributes
// (resource-scoped) or the signal-specific attribute container (record-
// scoped). The split mirrors the RESOURCE_SEMCONV vs *_SEMCONV lists in
// kopai-query.ts.
type SemconvContainer =
  | "SpanAttributes"
  | "ResourceAttributes"
  | "LogAttributes"
  | "ScopeAttributes"
  | "Attributes";

const RESOURCE_SEMCONV_KEYS = new Set<string>([
  "service.name",
  "service.namespace",
  "service.version",
  "service.instance.id",
  "deployment.environment.name",
  "host.name",
  "host.id",
  "host.arch",
  "host.type",
  "host.ip",
  "container.id",
  "container.name",
  "container.image.name",
  "container.image.tag",
  "container.runtime",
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
  "cloud.provider",
  "cloud.region",
  "cloud.availability_zone",
  "cloud.account.id",
  "cloud.platform",
  "cloud.resource_id",
  "process.pid",
  "process.executable.name",
  "process.command",
  "process.command_line",
  "process.runtime.name",
  "process.runtime.version",
  "process.runtime.description",
  "telemetry.sdk.name",
  "telemetry.sdk.version",
  "telemetry.sdk.language",
  "telemetry.distro.name",
  "telemetry.distro.version",
  "os.type",
  "os.name",
  "os.version",
  "os.description",
]);

function recordSemconvContainerForSignal(signal: Signal): SemconvContainer {
  switch (signal) {
    case "traces":
      return "SpanAttributes";
    case "logs":
      return "LogAttributes";
    case "metrics":
      return "Attributes";
  }
}

export function resolveColumn(
  signal: Signal,
  ref: ColumnRefStructural
): ResolvedColumn {
  if (typeof ref === "object") {
    return { kind: "attribute", container: ref.container, key: ref.key };
  }
  const structuralSet =
    signal === "traces"
      ? TRACE_STRUCTURAL_SET
      : signal === "logs"
        ? LOG_STRUCTURAL_SET
        : METRIC_STRUCTURAL_SET;
  if (structuralSet.has(ref)) {
    return { kind: "structural", column: ref };
  }
  // Must be a semconv attribute (validated by zod enum upstream).
  const container = RESOURCE_SEMCONV_KEYS.has(ref)
    ? ("ResourceAttributes" as const)
    : recordSemconvContainerForSignal(signal);
  return { kind: "semconvAttr", container, key: ref };
}

// Projection key emitted in result rows for a column ref. Mirrors the
// aggregate-mode key convention (verbatim for structural, dotted-with-
// container for attribute refs).
export function columnRefProjectionKey(ref: ColumnRefStructural): string {
  if (typeof ref === "string") return ref;
  return `${ref.container}.${ref.key}`;
}

// Runtime guard for the structural column-ref shape. `orderBy[i].column`
// is typed as `unknown` (the underlying zod builder uses an untyped
// `z.ZodType`), so the validator narrows it with this guard instead of
// casting.
function isColumnRefStructural(v: unknown): v is ColumnRefStructural {
  if (typeof v === "string") return true;
  if (typeof v !== "object" || v === null) return false;
  // `in` narrows v to an object carrying the key, so the property reads are
  // typed `unknown` without an intermediate `as {...}` cast.
  return (
    "container" in v &&
    typeof v.container === "string" &&
    "key" in v &&
    typeof v.key === "string"
  );
}

function projectionKeyOrThrow(v: unknown, context: string): string {
  if (!isColumnRefStructural(v)) {
    throw new KopaiQueryValidationError(
      `${context}: expected a column reference (string or {container, key}), got ${typeof v}.`
    );
  }
  return columnRefProjectionKey(v);
}

// ============================================================
// Structural-column helpers (test helper + validator support)
// ============================================================

// Returns every structural top-level column name for a signal. Use in
// raw-mode tests as `dimensions: allStructuralColumns('traces')` to
// mirror the legacy "return everything" SDK behavior without typing
// out 20+ literals per test.
export function allStructuralColumns(signal: Signal): string[] {
  if (signal === "traces") return [...TRACE_STRUCTURAL_SET];
  if (signal === "logs") return [...LOG_STRUCTURAL_SET];
  return [...METRIC_STRUCTURAL_SET];
}

// ============================================================
// Query validation
// ============================================================

export function collectFilterColumns(
  filters: AnyFilterExpr[] | undefined
): AnyColumnRef[] {
  const out: AnyColumnRef[] = [];
  if (!filters) return out;
  for (const f of filters) {
    if ("and" in f) {
      out.push(...collectFilterColumns(f.and));
    } else if ("or" in f) {
      out.push(...collectFilterColumns(f.or));
    } else {
      out.push(f.column);
    }
  }
  return out;
}

// A non-logical (leaf) filter — same shape as the FilterExpr leaf variants,
// retaining op + value so validators can inspect them. Logical and/or nodes
// are flattened out by collectFilterLeaves.
export type FilterLeaf =
  | { column: AnyColumnRef; op: "eq" | "neq"; value: string | number | boolean }
  | {
      column: AnyColumnRef;
      op: "contains" | "notContains" | "startsWith" | "endsWith";
      value: string;
    }
  | { column: AnyColumnRef; op: "gt" | "gte" | "lt" | "lte"; value: number }
  | { column: AnyColumnRef; op: "in" | "notIn"; values: string[] | number[] }
  | { column: AnyColumnRef; op: "isNull" | "isNotNull" };

// Flattens the filter tree to its leaf predicates (recursing through and/or),
// preserving op + value/values for type/existence checks in validateKopaiQuery.
export function collectFilterLeaves(
  filters: AnyFilterExpr[] | undefined
): FilterLeaf[] {
  const out: FilterLeaf[] = [];
  if (!filters) return out;
  for (const f of filters) {
    if ("and" in f) {
      out.push(...collectFilterLeaves(f.and));
    } else if ("or" in f) {
      out.push(...collectFilterLeaves(f.or));
    } else {
      out.push(f);
    }
  }
  return out;
}

// Gathers every column reference a query points at — dimensions, filter
// columns, measure columns, and dimension-typed orderBy keys — for
// cross-field validation. orderBy.column is typed `unknown` upstream, so it
// is narrowed with the structural guard before inclusion.
// Returns ColumnRefStructural (the wider shape) rather than AnyColumnRef: every
// narrow ref is assignable to it, and the isColumnRefStructural guard narrows
// the `unknown` orderBy column to exactly this type — so no cast is needed. The
// sole consumer only inspects `typeof ref` and passes refs to resolveColumn /
// Set.has, all of which accept ColumnRefStructural.
function collectColumnRefsForValidation(q: KopaiQuery): ColumnRefStructural[] {
  const refs: ColumnRefStructural[] = [];
  if (q.dimensions) refs.push(...q.dimensions);
  refs.push(...collectFilterColumns(q.filters));
  if (q.mode === "aggregate") {
    for (const m of q.measures) {
      if ("column" in m) refs.push(m.column);
    }
  }
  if (q.orderBy) {
    for (const o of q.orderBy) {
      if (o.type === "dimension" && isColumnRefStructural(o.column)) {
        refs.push(o.column);
      }
    }
  }
  return refs;
}

// Looks for MetricType references anywhere in the filter tree. Returns:
//   - `pinned`: an AND-only branch that uniquely identifies a single
//     MetricType — the compiler can use it to pick a table.
//   - `ambiguous`: MetricType appears inside an OR / multi-value list /
//     conflicting eq+stringIn — can't pin to one table.
//   - `none`: no MetricType reference at all.
type MetricTypePinResult =
  | { kind: "pinned"; value: string }
  | { kind: "ambiguous"; reason: string }
  | { kind: "none" };

export function findMetricTypePin(
  filters: AnyFilterExpr[] | undefined,
  inAndContext: boolean
): MetricTypePinResult {
  if (!filters || filters.length === 0) return { kind: "none" };
  let pinned: string | null = null;

  for (const f of filters) {
    if ("and" in f || "or" in f) {
      const isAnd = "and" in f;
      const children = "and" in f ? f.and : f.or;
      const nested = findMetricTypePin(children, inAndContext && isAnd);
      if (nested.kind === "ambiguous") return nested;
      if (nested.kind === "pinned") {
        // A MetricType reference inside an OR can't be relied on to
        // narrow the whole query — flag as ambiguous unless we're still
        // in pure-AND territory.
        if (!inAndContext || !isAnd) {
          return {
            kind: "ambiguous",
            reason:
              "MetricType filter inside an OR branch cannot pin the metric table. Place MetricType at the top level (AND).",
          };
        }
        if (pinned !== null && pinned !== nested.value) {
          return {
            kind: "ambiguous",
            reason: `Conflicting MetricType filters (${pinned} vs ${nested.value}).`,
          };
        }
        pinned = nested.value;
      }
      continue;
    }

    if (f.column !== "MetricType") continue;
    // We have a direct MetricType filter at this level.
    if (!inAndContext) {
      return {
        kind: "ambiguous",
        reason:
          "MetricType filter inside an OR branch cannot pin the metric table. Place MetricType at the top level (AND).",
      };
    }
    if (f.op === "eq" && typeof f.value === "string") {
      if (pinned !== null && pinned !== f.value) {
        return {
          kind: "ambiguous",
          reason: `Conflicting MetricType filters (${pinned} vs ${f.value}).`,
        };
      }
      pinned = f.value;
    } else if (f.op === "in") {
      if (f.values.length !== 1) {
        return {
          kind: "ambiguous",
          reason: `v1 supports only a single MetricType per query (got ${String(f.values.length)} values).`,
        };
      }
      const v = f.values[0]!;
      if (typeof v !== "string") {
        return {
          kind: "ambiguous",
          reason: `MetricType filter values must be strings (got ${typeof v}).`,
        };
      }
      if (pinned !== null && pinned !== v) {
        return {
          kind: "ambiguous",
          reason: `Conflicting MetricType filters (${pinned} vs ${v}).`,
        };
      }
      pinned = v;
    } else {
      return {
        kind: "ambiguous",
        reason: `MetricType filter must use op 'eq' (string value) or 'in' (single string value); got op '${f.op}'.`,
      };
    }
  }

  if (pinned !== null) return { kind: "pinned", value: pinned };
  return { kind: "none" };
}

// `orderBy` without its MetricType keys. Within a metric query MetricType is a
// constant (the filter pins one type), so a sort on it changes nothing; and it
// is not a stored column, so a backend that passed the key through would send
// SQL the database rejects. Both backends drop it with this before they
// compile ORDER BY. Other signals are returned as they are: their column
// enums have no MetricType.
export function orderByWithoutMetricType<
  O extends { type: "dimension" | "measure"; column?: unknown },
>(signal: Signal, orderBy: readonly O[] | undefined): O[] | undefined {
  if (!orderBy) return undefined;
  if (signal !== "metrics") return [...orderBy];
  return orderBy.filter(
    (o) => !(o.type === "dimension" && o.column === "MetricType")
  );
}

// Returns the MetricType that a (validated) metric query is pinned to.
// Throws if the query is non-metric or if no MetricType pin exists —
// callers are expected to run validateKopaiQuery first, but this is
// defensive in case they don't.
export function extractMetricType(q: KopaiQuery): MetricType {
  if (q.signal !== "metrics") {
    throw new KopaiQueryValidationError(
      "extractMetricType called for a non-metric query."
    );
  }
  const pin = findMetricTypePin(q.filters, true);
  if (pin.kind === "ambiguous") {
    throw new KopaiQueryValidationError(pin.reason);
  }
  if (pin.kind === "none") {
    throw new KopaiQueryValidationError(
      "Metric query missing MetricType filter."
    );
  }
  return assertMetricType(pin.value);
}

export function validateKopaiQuery(q: KopaiQuery): void {
  // An absolute window must run forwards. `endTime` is exclusive, so bounds
  // that are inverted — or equal — match nothing.
  //
  // WHY this is a validation error rather than an empty result: the two are
  // indistinguishable to the caller, and the wrong one is the one they assume.
  // A model handed `{ok, data: []}` concludes there is no telemetry in the
  // window and widens it, which returns empty again; nothing in the answer
  // ever points at the bounds. The schema cannot express this — it sees two
  // independently valid datetimes — so the shared gate is the place for it.
  if (q.timeDimension.type === "absolute") {
    const { startTime, endTime } = q.timeDimension;
    const startMs = Date.parse(startTime);
    const endMs = Date.parse(endTime);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      throw new KopaiQueryValidationError(
        `timeDimension.${Number.isNaN(startMs) ? "startTime" : "endTime"} "${
          Number.isNaN(startMs) ? startTime : endTime
        }" is not a valid ISO 8601 UTC datetime.`
      );
    }
    if (startMs >= endMs) {
      throw new KopaiQueryValidationError(
        `timeDimension.startTime "${startTime}" is not before endTime "${endTime}"; ` +
          `endTime is exclusive, so this window matches nothing. Swap the bounds if they are reversed.`
      );
    }
  }

  // Metric queries require a MetricType filter — both backends store
  // each metric type in a separate table, so the compiler needs an
  // unambiguous target.
  if (q.signal === "metrics") {
    const pin = findMetricTypePin(q.filters, true);
    if (pin.kind === "ambiguous") {
      throw new KopaiQueryValidationError(pin.reason);
    }
    if (pin.kind === "none") {
      throw new KopaiQueryValidationError(
        "Metric queries require a MetricType filter at the top level, e.g. {column:'MetricType', op:'eq', value:'Gauge'}."
      );
    }
    // Narrows the string into the typed union — throws a clear error if
    // the user passed an unrecognized type.
    const metricType = assertMetricType(pin.value);

    // MetricType is not stored: each type has its own table, and the filter
    // above pins one, so within a query it is a constant. A dimension can
    // carry a constant (the backends write the pinned type into each row) and
    // a sort on one changes nothing (orderByWithoutMetricType). A measure over
    // it says nothing, and the backend would send SQL that names a column no
    // metric table has: ClickHouse answers that with UNKNOWN_IDENTIFIER, which
    // reaches the caller as a server error it cannot repair from.
    if (q.mode === "aggregate") {
      for (const m of q.measures) {
        if ("column" in m && m.column === "MetricType") {
          throw new KopaiQueryValidationError(
            `${m.op} on MetricType: a metric query reads exactly one MetricType (here "${metricType}"), so the column is a constant and cannot be measured. ` +
              `Add MetricType to dimensions to label each row with it, and run one query per MetricType to compare types.`
          );
        }
      }
    }

    // Ahead of the column-existence check below, so a counter op aimed at
    // the wrong column hears which column to read, not just that this one
    // is missing.
    if (q.mode === "aggregate") validateMetricMeasures(q, metricType);

    // Each MetricType is stored in its own table holding only that variant's
    // structural columns. Reject any referenced structural column that does
    // not exist on the pinned type's table — otherwise the backend emits SQL
    // against a missing column and surfaces a 500 instead of a clean 400.
    const allowed = METRIC_STRUCTURAL_COLUMNS_BY_TYPE[metricType];
    for (const ref of collectColumnRefsForValidation(q)) {
      if (typeof ref !== "string") continue; // attribute refs exist on all tables
      if (ref === "MetricType") continue; // synthetic; routes table selection
      if (resolveColumn("metrics", ref).kind !== "structural") continue; // semconv attr
      if (!allowed.has(ref)) {
        throw new KopaiQueryValidationError(
          `Column "${ref}" does not exist on MetricType "${metricType}". ` +
            `Structural columns available for ${metricType}: ${[...allowed].sort().join(", ")}.`
        );
      }
    }
  }

  if (q.mode === "aggregate") validateNumericMeasureColumns(q);

  if (q.mode === "aggregate") {
    // Alias uniqueness across measures.
    const aliases = new Set<string>();
    for (const m of q.measures) {
      if (aliases.has(m.as)) {
        throw new KopaiQueryValidationError(
          `Duplicate measure alias "${m.as}".`
        );
      }
      aliases.add(m.as);
    }

    // A result row is one object: its keys are the dimensions, bucket_start
    // for a time series, and the measure aliases. An alias that repeats one
    // of the others leaves a single key for two values (and ClickHouse
    // refuses the SQL), so the measure has to be renamed.
    const dimensionKeys = new Set<string>();
    for (const d of q.dimensions ?? []) {
      dimensionKeys.add(columnRefProjectionKey(d));
    }
    for (const m of q.measures) {
      if (dimensionKeys.has(m.as)) {
        throw new KopaiQueryValidationError(
          `Measure alias "${m.as}" is also a dimension of this query, and a result row has one key per name; rename the measure.`
        );
      }
      if (q.output.type === "timeSeries" && m.as === "bucket_start") {
        throw new KopaiQueryValidationError(
          `Measure alias "bucket_start" is the key a time series gives each bucket's start; rename the measure.`
        );
      }
    }

    // HAVING references must point at known aliases.
    if (q.havings) {
      for (const h of q.havings) {
        if (!aliases.has(h.measure)) {
          throw new KopaiQueryValidationError(
            `having.measure "${h.measure}" does not match any measure alias.`
          );
        }
      }
    }

    // orderBy: dimension orders must reference a column that appears in
    // dimensions; measure orders must reference a known alias.
    if (q.orderBy) {
      const dimKeys = new Set<string>();
      for (const d of q.dimensions ?? []) {
        dimKeys.add(columnRefProjectionKey(d));
      }
      for (const o of q.orderBy) {
        if (o.type === "measure") {
          if (!aliases.has(o.alias)) {
            throw new KopaiQueryValidationError(
              `orderBy measure "${o.alias}" does not match any measure alias.`
            );
          }
        } else {
          const key = projectionKeyOrThrow(o.column, "orderBy column");
          if (!dimKeys.has(key)) {
            throw new KopaiQueryValidationError(
              `orderBy dimension "${key}" must appear in dimensions.`
            );
          }
        }
      }
    }
  } else {
    // raw mode: backends return the full denormalized row regardless of
    // `dimensions` (which is only a hint), so any structural column is a
    // valid orderBy key. Only the measure-typed branch is disallowed.
    if (q.orderBy) {
      for (const o of q.orderBy) {
        if (o.type === "measure") {
          throw new KopaiQueryValidationError(
            "orderBy measure is not allowed in raw mode."
          );
        }
      }
    }
  }

  // Surface-level reference: ensure no column ref accidentally points
  // at MetricType when signal != metrics, etc. (cheap sanity).
  if (q.signal !== "metrics") {
    const measureCols: AnyColumnRef[] =
      q.mode === "aggregate"
        ? q.measures.flatMap((m) => ("column" in m ? [m.column] : []))
        : [];
    const allCols: AnyColumnRef[] = [
      ...(q.dimensions ?? []),
      ...collectFilterColumns(q.filters),
      ...measureCols,
    ];
    for (const c of allCols) {
      if (typeof c === "string" && c === "MetricType") {
        throw new KopaiQueryValidationError(
          `Column "MetricType" is only valid on metric queries.`
        );
      }
    }
  }

  // Numeric comparisons require a numeric (or temporal) column. A structural
  // String column compared to a number cannot be coerced by the backends and
  // surfaces as a 500. Time columns are nanosecond integers and may be
  // compared numerically. Attribute / semconv refs are dynamically typed and
  // coerced at the SQL layer (toFloat64OrNull / CAST), so they are exempt.
  const numericComparable = new Set<string>([
    ...NUMERIC_STRUCTURAL_COLUMNS[q.signal],
    ...TIME_STRUCTURAL_COLUMNS[q.signal],
  ]);
  for (const leaf of collectFilterLeaves(q.filters)) {
    const col = leaf.column;
    if (typeof col !== "string") continue;
    if (col === "MetricType") continue;
    if (resolveColumn(q.signal, col).kind !== "structural") continue;
    let wantsNumeric: boolean;
    switch (leaf.op) {
      case "gt":
      case "gte":
      case "lt":
      case "lte":
        wantsNumeric = true;
        break;
      case "eq":
      case "neq":
        wantsNumeric = typeof leaf.value === "number";
        break;
      case "in":
      case "notIn":
        wantsNumeric = typeof leaf.values[0] === "number";
        break;
      default:
        wantsNumeric = false;
    }
    if (wantsNumeric && !numericComparable.has(col)) {
      throw new KopaiQueryValidationError(
        `Column "${col}" is not numeric; the "${leaf.op}" operator/value requires a numeric column. ` +
          `Use a string value, or choose a numeric column.`
      );
    }
  }

  validateFilterValueKinds(q);
}

// ============================================================
// Filter values and the kind of column they are compared to
// ============================================================
// A structural column holds one kind of value, and a filter that compares it
// to another kind has no answer: ClickHouse refuses the SQL (ILIKE on a
// number, a Bool against a String, "kop" parsed as a UInt64), which reaches
// the caller as a server error it cannot repair from, and SQLite quietly
// matches nothing. The check above stops a number aimed at a text column;
// this one stops the rest, and each message says what the column accepts.
// Attribute and semconv refs are exempt: their values are stored as text and
// the backends coerce them.

export type StructuralColumnKind =
  "text" | "number" | "boolean" | "time" | "list";

const BOOLEAN_STRUCTURAL_COLUMNS: ReadonlySet<string> = new Set([
  "IsMonotonic",
]);

/**
 * The kind of value a structural column holds, or undefined for an attribute
 * or semconv ref. AggregationTemporality is text: rows carry its OTLP name
 * (AGGREGATION_TEMPORALITY_DELTA), whatever a backend stores.
 */
export function structuralColumnKind(
  signal: Signal,
  column: string
): StructuralColumnKind | undefined {
  if (resolveColumn(signal, column).kind !== "structural") return undefined;
  if (TIME_STRUCTURAL_COLUMNS[signal].has(column)) return "time";
  if (signal !== "metrics") {
    return NUMERIC_STRUCTURAL_COLUMNS[signal].has(column) ? "number" : "text";
  }
  if (BOOLEAN_STRUCTURAL_COLUMNS.has(column)) return "boolean";
  if (Object.prototype.hasOwnProperty.call(ARRAY_COLUMN_FIX, column)) {
    return "list";
  }
  return NUMERIC_STRUCTURAL_COLUMNS.metrics.has(column) ? "number" : "text";
}

// `\d+(?:\.\d*)?`, not `\d+\.?\d*`: the latter can split one digit run in
// many ways and takes quadratic time to refuse a long one.
const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const INTEGER_TEXT = /^[+-]?\d+$/;

const NON_FINITE_TEXT = /^(?:([+-]?)(?:inf|infinity)|[+-]?nan)$/i;

/**
 * The number a string spells ("17", "-1.5", "1e3"), or undefined. "inf",
 * "-inf" and "nan" (in any case, "infinity" too) are the only way a JSON
 * request can name those values, so they count; a number too large for a
 * double reads as an infinity, as the databases read it.
 */
export function parseNumericText(value: string): number | undefined {
  if (NUMERIC_TEXT.test(value)) return Number(value);
  const nonFinite = NON_FINITE_TEXT.exec(value);
  if (nonFinite === null) return undefined;
  if (nonFinite[1] === undefined) return Number.NaN;
  return nonFinite[1] === "-" ? -Infinity : Infinity;
}

/**
 * The integer a string spells exactly ("17", "-5", "007"), or undefined for
 * anything else, "1.0" and "1e3" included. A JavaScript number holds integers
 * exactly only up to 2^53; a backend binds this instead where the column is a
 * 64-bit integer.
 */
export function parseIntegerText(value: string): bigint | undefined {
  return INTEGER_TEXT.test(value) ? BigInt(value) : undefined;
}

/** The boolean a string spells ("true", "false", "1", "0"), or undefined. */
export function parseBooleanText(value: string): boolean | undefined {
  const v = value.toLowerCase();
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  return undefined;
}

// What a list column holds. A filter compares one whole: eq or neq against a
// literal such as "[10,50,100]", which ClickHouse parses into the column's
// array type. It reads an array of unsigned integers from plain digits only
// (no sign, fraction, exponent or leading zero), so the literal is checked
// against the element type here.
const LIST_COLUMN_ELEMENT: Record<string, "integer" | "number"> = {
  BucketCounts: "integer",
  ExplicitBounds: "number",
  PositiveBucketCounts: "integer",
  NegativeBucketCounts: "integer",
  "ValueAtQuantiles.Value": "number",
  "ValueAtQuantiles.Quantile": "number",
};
const listLiteralPattern = (element: string): RegExp =>
  new RegExp(`^\\[ *(?:${element} *(?:, *${element} *)*)?\\]$`);
const LIST_LITERAL: Record<"integer" | "number", RegExp> = {
  integer: listLiteralPattern(String.raw`(?:0|[1-9]\d*)`),
  number: listLiteralPattern(
    String.raw`-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?`
  ),
};
const LIST_LITERAL_EXAMPLE: Record<"integer" | "number", string> = {
  integer: '"[19,29,10,4]"',
  number: '"[0.5,0.99]"',
};

/**
 * Whether `value` spells a whole list the list column can be compared to with
 * eq or neq: numbers separated by commas inside brackets ("[10,50,100]"), and
 * for a column of counts only whole numbers without a sign.
 */
export function isListFilterLiteral(column: string, value: string): boolean {
  const element = LIST_COLUMN_ELEMENT[column];
  return element !== undefined && LIST_LITERAL[element].test(value);
}

// The last nanosecond a ClickHouse DateTime64(9) or a signed 64-bit integer
// can hold: 2262-04-11T23:47:16.854775807Z.
const MAX_TIME_NS = (1n << 63n) - 1n;
// 1e17 ns is 1973-03-03T09:46:40Z. A smaller value is epoch seconds (1.8e9
// today), milliseconds (1.8e12) or microseconds (1.8e15) sent where
// nanoseconds (1.8e18) belong; read as nanoseconds it would match every row
// or none, and say nothing.
const MIN_PLAUSIBLE_TIME_NS = 100_000_000_000_000_000n;
const TIME_TEXT =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?(Z|[+-]\d{2}:\d{2})?$/;
const TIME_NANOSECONDS =
  "nanoseconds since the Unix epoch, as result rows show it";
const TIME_VALUE_FORMS =
  `${TIME_NANOSECONDS} (a number, or a digit string such as "1796083200137000000" to keep every digit), ` +
  `or an ISO 8601 date-time such as "2026-12-01T00:00:00.137Z"`;
// gt/gte/lt/lte take a number only (the schema), so their messages must not
// offer a date-time string: the caller would follow it into a schema error.
const TIME_RANGE_FORMS = `a number of ${TIME_NANOSECONDS}; to bound a query by ISO 8601 date-times, use timeDimension`;
const RANGE_OPS: ReadonlySet<string> = new Set(["gt", "gte", "lt", "lte"]);

function timeTextToNanos(value: string): bigint | undefined {
  const m = TIME_TEXT.exec(value);
  if (!m) return undefined;
  const [, y, mo, d, h = "00", mi = "00", s = "00", frac = "", zone] = m;
  const parts = [y, mo, d, h, mi, s].map(Number);
  const [year, month, day, hour, minute, second] = parts as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const back = new Date(ms);
  // Date.UTC rolls an impossible field over (month 13, day 31 of a 30-day
  // month, hour 24) instead of refusing it.
  if (
    Number.isNaN(ms) ||
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day ||
    back.getUTCHours() !== hour ||
    back.getUTCMinutes() !== minute ||
    back.getUTCSeconds() !== second
  ) {
    return undefined;
  }
  let offsetMs = 0;
  if (zone !== undefined && zone !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const oh = Number(zone.slice(1, 3));
    const om = Number(zone.slice(4, 6));
    if (oh > 23 || om > 59) return undefined;
    offsetMs = sign * (oh * 60 + om) * 60_000;
  }
  return (
    BigInt(ms - offsetMs) * 1_000_000n + BigInt(frac.padEnd(9, "0") || "0")
  );
}

/**
 * The instant a filter value on a time column names, in nanoseconds since the
 * Unix epoch. A number or digit string is nanoseconds, the unit result rows
 * carry; a date-time string is ISO 8601, read as UTC when it has no zone.
 * Throws KopaiQueryValidationError for anything else; `op` is the filter's
 * operator and only shapes that message. Both backends compile time filters
 * from this, so a value means the same instant on each.
 */
export function parseTimeFilterValue(
  column: string,
  value: string | number,
  op?: string
): bigint {
  const shown = JSON.stringify(value);
  const isRange = op !== undefined && RANGE_OPS.has(op);
  const forms = isRange ? TIME_RANGE_FORMS : TIME_VALUE_FORMS;
  const refuse = (problem: string): never => {
    throw new KopaiQueryValidationError(`Column "${column}" ${problem}`);
  };
  const tooSmall = () =>
    refuse(
      `is a time, compared in nanoseconds since the Unix epoch: ${shown} looks like seconds, milliseconds or microseconds. ` +
        `Convert it to nanoseconds (seconds × 1e9, milliseconds × 1e6, microseconds × 1e3)` +
        (isRange
          ? `; to bound a query by ISO 8601 date-times, use timeDimension.`
          : `, or pass an ISO 8601 date-time such as "2026-12-01T00:00:00.137Z".`)
    );

  if (typeof value === "string" && !/^\d+$/.test(value)) {
    const ns = timeTextToNanos(value);
    if (ns === undefined) {
      return refuse(`is a time: ${shown} is not a time value. Use ${forms}.`);
    }
    if (ns < 0n || ns > MAX_TIME_NS) {
      return refuse(
        `is a time: ${shown} is outside the range a time column holds (1970-01-01 to 2262-04-11).`
      );
    }
    return ns;
  }

  if (typeof value === "number" && !Number.isInteger(value)) {
    return Number.isFinite(value) && Math.abs(value) < 1e17
      ? tooSmall()
      : refuse(
          `is a time: ${shown} is not a whole number of nanoseconds. Use ${forms}.`
        );
  }
  const ns = BigInt(value);
  if (ns < 0n || ns > MAX_TIME_NS) {
    return refuse(
      `is a time: ${shown} nanoseconds is outside the range a time column holds (0 to ${String(MAX_TIME_NS)}, the year 2262).`
    );
  }
  if (ns !== 0n && ns < MIN_PLAUSIBLE_TIME_NS) return tooSmall();
  // A JSON number holds integers exactly only up to 2^53, and nanoseconds
  // since 1970 passed that in April 1970: the number arrives rounded to the
  // nearest 256. A range bound can live with that; an exact match would
  // silently miss, so it has to come as text.
  if (
    typeof value === "number" &&
    op !== undefined &&
    !isRange &&
    !Number.isSafeInteger(value)
  ) {
    const held = String(ns);
    return refuse(
      `is a time, and "${op}" matches it to the nanosecond, which a JSON number cannot carry` +
        (held === shown ? "" : ` (${shown} arrived as ${held})`) +
        `. Pass the digits as a string, such as "1796083200137000000", or an ISO 8601 date-time such as "2026-12-01T00:00:00.137Z".`
    );
  }
  return ns;
}

const KIND_HOLDS: Record<Exclude<StructuralColumnKind, "text">, string> = {
  number: "holds numbers",
  boolean: "holds true or false",
  time: "is a time",
  list: "holds a list of values",
};

function filterLeafValues(
  leaf: FilterLeaf
): readonly (string | number | boolean)[] {
  switch (leaf.op) {
    case "isNull":
    case "isNotNull":
      return [];
    case "in":
    case "notIn":
      return leaf.values;
    default:
      return [leaf.value];
  }
}

function validateFilterValueKinds(q: KopaiQuery): void {
  for (const leaf of collectFilterLeaves(q.filters)) {
    const col = leaf.column;
    if (typeof col !== "string") continue;
    if (col === "MetricType") continue; // checked by the MetricType pin
    const kind = structuralColumnKind(q.signal, col);
    if (kind === undefined) continue;
    if (leaf.op === "isNull" || leaf.op === "isNotNull") continue;

    if (kind === "list") {
      const element = LIST_COLUMN_ELEMENT[col] ?? "number";
      const example = LIST_LITERAL_EXAMPLE[element];
      if (leaf.op !== "eq" && leaf.op !== "neq") {
        throw new KopaiQueryValidationError(
          `Column "${col}" holds a list of values, and "${leaf.op}" compares single values; ` +
            `compare the whole list with eq or neq (a string such as ${example}), or use isNull / isNotNull.`
        );
      }
      if (
        typeof leaf.value !== "string" ||
        !isListFilterLiteral(col, leaf.value)
      ) {
        throw new KopaiQueryValidationError(
          `Column "${col}" holds a list of ${element === "integer" ? "whole numbers" : "numbers"}: ${JSON.stringify(leaf.value)} is not one. ` +
            `Write the whole list as a string, such as ${example}.`
        );
      }
      continue;
    }

    if (
      leaf.op === "contains" ||
      leaf.op === "notContains" ||
      leaf.op === "startsWith" ||
      leaf.op === "endsWith"
    ) {
      if (kind === "text") continue;
      throw new KopaiQueryValidationError(
        `Column "${col}" ${KIND_HOLDS[kind]}, and "${leaf.op}" matches text; ` +
          `compare it with eq, neq, gt, gte, lt, lte, in or notIn.`
      );
    }

    for (const v of filterLeafValues(leaf)) {
      const shown = JSON.stringify(v);
      if (kind === "text") {
        if (typeof v === "boolean") {
          throw new KopaiQueryValidationError(
            `Column "${col}" holds text and cannot be compared to the boolean ${shown}; use a string value.`
          );
        }
      } else if (kind === "number") {
        if (typeof v === "string" && parseNumericText(v) === undefined) {
          throw new KopaiQueryValidationError(
            `Column "${col}" holds numbers: ${shown} is not a number.`
          );
        }
      } else if (kind === "boolean") {
        if (typeof v === "string" && parseBooleanText(v) === undefined) {
          throw new KopaiQueryValidationError(
            `Column "${col}" holds true or false: ${shown} is neither. Use true or false.`
          );
        }
      } else {
        if (typeof v === "boolean") {
          throw new KopaiQueryValidationError(
            `Column "${col}" is a time and cannot be compared to the boolean ${shown}. Use ${TIME_VALUE_FORMS}.`
          );
        }
        parseTimeFilterValue(col, v, leaf.op);
      }
    }
  }
}

// ============================================================
// Distribution and counter ops (KOP-70)
// ============================================================
// Rules V1–V10 of nibbler spec-kopaiquery-distribution-ops section 3. Every
// message names the fix: the caller is usually a model, and a 400 it can
// repair from beats a number that means nothing.

type AggregateQuery = Extract<KopaiQuery, { mode: "aggregate" }>;
type AnyMeasure = AggregateQuery["measures"][number];

const DISTRIBUTION_OP_SET: ReadonlySet<string> = new Set(DISTRIBUTION_OPS);

export function isDistributionOp(op: string): op is DistributionOp {
  return DISTRIBUTION_OP_SET.has(op);
}

/** The new ops present in a query, in measure order. */
export function distributionMeasures(
  q: KopaiQuery
): (AnyMeasure & { op: DistributionOp })[] {
  if (q.mode !== "aggregate") return [];
  return q.measures.filter((m): m is AnyMeasure & { op: DistributionOp } =>
    isDistributionOp(m.op)
  );
}

const OP_METRIC_TYPES: Record<DistributionOp, readonly MetricType[]> = {
  HISTOGRAM_QUANTILE: ["Histogram"],
  HISTOGRAM_AVG: ["Histogram"],
  SUMMARY_QUANTILE: ["Summary"],
  INCREASE: ["Sum", "Histogram"],
  RATE: ["Sum", "Histogram"],
};

const COUNTER_COLUMNS: Partial<Record<MetricType, readonly string[]>> = {
  Sum: ["Value"],
  Histogram: ["Count", "Sum"],
};

// Columns that are constant along a series: the series-key columns, plus
// IsMonotonic, which the V3 pin needs. Filtering on anything else removes
// points from the per-series walk, which drops baselines and invents resets.
// MetricDescription, the schema URLs and AggregationTemporality are not in
// the series key and can change mid-series.
const SERIES_LEVEL_FILTER_COLUMNS: ReadonlySet<string> = new Set([
  "MetricType",
  "MetricName",
  "MetricUnit",
  "ScopeName",
  "ScopeVersion",
  "IsMonotonic",
]);

const TIME_DIMENSIONS: ReadonlySet<string> = new Set([
  "TimeUnix",
  "StartTimeUnix",
]);

// Array (and array-of-struct) columns a numeric measure is sometimes aimed
// at, and the op that reads them properly.
const ARRAY_COLUMN_FIX: Record<string, string> = {
  BucketCounts: "use HISTOGRAM_QUANTILE",
  ExplicitBounds: "use HISTOGRAM_QUANTILE",
  PositiveBucketCounts: "ExponentialHistogram buckets are not supported yet",
  NegativeBucketCounts: "ExponentialHistogram buckets are not supported yet",
  "ValueAtQuantiles.Value": "use SUMMARY_QUANTILE",
  "ValueAtQuantiles.Quantile": "use SUMMARY_QUANTILE",
};

const DISTRIBUTION_STAT_OPS: ReadonlySet<string> = new Set([
  "P50",
  "P75",
  "P90",
  "P95",
  "P99",
  "P999",
  "AVG",
  "RATE_AVG",
]);

const GENERATED_KEY_KIND: Record<string, string> = {
  _low: "range key",
  _high: "range key",
  _coarsened: "coarsened key",
  _error: "error key",
};

// True when `filters` holds {IsMonotonic eq true} where every enclosing node
// is an AND — the same walk findMetricTypePin uses. Under an OR the pin does
// not hold for every matched row.
function hasMonotonicPin(filters: AnyFilterExpr[] | undefined): boolean {
  for (const f of filters ?? []) {
    if ("and" in f) {
      if (hasMonotonicPin(f.and)) return true;
    } else if ("or" in f) {
      continue;
    } else if (
      f.column === "IsMonotonic" &&
      f.op === "eq" &&
      f.value === true
    ) {
      return true;
    }
  }
  return false;
}

// V4 (all signals): a numeric measure on a structural column needs a numeric
// one. Today a String or array column surfaces as a 500 or a meaningless
// number. Attribute and semconv refs are dynamically typed and exempt, as is
// COUNT_DISTINCT, which counts any column. MIN and MAX of a time column give
// the first or last point's time, so they stay.
function validateNumericMeasureColumns(q: AggregateQuery): void {
  const numeric = NUMERIC_STRUCTURAL_COLUMNS[q.signal];
  const time = TIME_STRUCTURAL_COLUMNS[q.signal];
  for (const m of q.measures) {
    if (!("column" in m) || m.op === "COUNT_DISTINCT") continue;
    const col = m.column;
    if (typeof col !== "string") continue;
    if (resolveColumn(q.signal, col).kind !== "structural") continue;
    if (numeric.has(col)) continue;
    if (time.has(col)) {
      if (m.op === "MIN" || m.op === "MAX") continue;
      throw new KopaiQueryValidationError(
        `${m.op} on ${col}: the column is a time; only MIN and MAX apply to it.`
      );
    }
    const fix =
      ARRAY_COLUMN_FIX[col] ??
      "the column is not numeric; choose a numeric column or a numeric attribute";
    throw new KopaiQueryValidationError(`${m.op} on ${col}: ${fix}.`);
  }
}

function validateMetricMeasures(
  q: AggregateQuery,
  metricType: MetricType
): void {
  const ops = distributionMeasures(q);
  for (const m of ops) validateDistributionMeasure(q, m, metricType);
  for (const m of q.measures) {
    if (!isDistributionOp(m.op) && "column" in m) {
      validateDistributionStat(m.op, m.column, metricType);
    }
  }

  const first = ops[0];
  if (!first) return;

  // V6. A series walk needs every point of a series in one group.
  for (const d of q.dimensions ?? []) {
    if (typeof d === "string" && TIME_DIMENSIONS.has(d)) {
      throw new KopaiQueryValidationError(
        `${d} cannot be a dimension next to ${first.op}: group by time with output timeSeries.`
      );
    }
  }

  // V7.
  for (const leaf of collectFilterLeaves(q.filters)) {
    const col = leaf.column;
    if (typeof col !== "string") continue;
    if (resolveColumn("metrics", col).kind !== "structural") continue;
    if (SERIES_LEVEL_FILTER_COLUMNS.has(col)) continue;
    throw new KopaiQueryValidationError(
      `A filter on ${col} cannot be combined with ${first.op}: filters on Value/Count/Flags/… remove points from the counter walk; ` +
        `filter by series attributes instead (MetricName, MetricUnit, ScopeName, ScopeVersion, IsMonotonic, or attributes).`
    );
  }

  // V8. Every key in a result row must be distinct.
  const owners = new Map<string, string>();
  const claim = (key: string, owner: string) => {
    const existing = owners.get(key);
    if (existing !== undefined) {
      throw new KopaiQueryValidationError(
        `${owner} collides with ${existing}; rename the measure.`
      );
    }
    owners.set(key, owner);
  };
  claim("bucket_start", "the time bucket key bucket_start");
  for (const d of q.dimensions ?? []) {
    const key = columnRefProjectionKey(d);
    claim(key, `dimension ${key}`);
  }
  for (const m of ops) {
    for (const suffix of DISTRIBUTION_OP_EXTRA_KEYS[m.op]) {
      claim(`${m.as}${suffix}`, `${m.as}'s ${GENERATED_KEY_KIND[suffix]}`);
    }
  }
  for (const m of q.measures) claim(m.as, `alias ${m.as}`);
}

function validateDistributionMeasure(
  q: AggregateQuery,
  m: AnyMeasure & { op: DistributionOp },
  metricType: MetricType
): void {
  // V10, ahead of V1 for the clearer message.
  if (metricType === "ExponentialHistogram") {
    throw new KopaiQueryValidationError(
      `${m.op} on ExponentialHistogram is not supported yet; open an issue if you need it.`
    );
  }

  // V1.
  const types = OP_METRIC_TYPES[m.op];
  if (!types.includes(metricType)) {
    throw new KopaiQueryValidationError(
      `${m.op} needs MetricType ${types.join(" or ")}; got ${metricType}.`
    );
  }

  if (m.op !== "INCREASE" && m.op !== "RATE") return;

  // V2.
  const columns = COUNTER_COLUMNS[metricType] ?? [];
  const col = "column" in m ? m.column : undefined;
  if (typeof col !== "string" || !columns.includes(col)) {
    const got = col === undefined ? "nothing" : columnRefProjectionKey(col);
    throw new KopaiQueryValidationError(
      `On ${metricType}, ${m.op} reads ${columns.join(" or ")}; got ${got}.`
    );
  }

  // V3. Without the pin, an UpDownCounter's real drops become fake resets.
  if (metricType === "Sum" && !hasMonotonicPin(q.filters)) {
    throw new KopaiQueryValidationError(
      `${m.op} on Sum needs a monotonic counter: add {column:'IsMonotonic', op:'eq', value:true}; UpDownCounters use AVG/MAX.`
    );
  }
}

// V5: P*, AVG and RATE_AVG over a histogram's or summary's Sum or Count treat
// each batch total as one observation, which is not a latency statistic. SUM,
// MIN, MAX, RATE_SUM and RATE_MAX stay: on delta data they mean something.
function validateDistributionStat(
  op: string,
  column: ColumnRefStructural,
  metricType: MetricType
): void {
  if (!DISTRIBUTION_STAT_OPS.has(op)) return;
  if (column !== "Sum" && column !== "Count") return;
  let fix: string;
  switch (metricType) {
    case "Histogram":
      fix = "use HISTOGRAM_QUANTILE / HISTOGRAM_AVG";
      break;
    case "Summary":
      fix = "use SUMMARY_QUANTILE";
      break;
    case "ExponentialHistogram":
      fix = "ExponentialHistogram distributions are not supported yet";
      break;
    default:
      return;
  }
  throw new KopaiQueryValidationError(
    `${op} on ${metricType} ${column} treats each data point as one observation: ${fix}; open an issue for per-interval load stats.`
  );
}

// ============================================================
// Parse + validate, as one step
// ============================================================

export type ParseKopaiQueryResult =
  { ok: true; data: KopaiQuery } | { ok: false; issues: KopaiQueryIssue[] };

/**
 * Parses unknown input into a `KopaiQuery` and runs the cross-field checks
 * `validateKopaiQuery` holds, reporting problems as issues instead of
 * throwing.
 *
 * WHY return rather than throw: the callers want different error types from
 * the same checks. The SDK query builder wraps these issues in a
 * `KopaiQueryBuildError`; the MCP tool maps them into an `invalid_input`
 * result with each path prefixed `query.` and the root path renamed. Handing
 * back a plain list leaves that choice to the caller and keeps one
 * dispatch-and-validate path shared instead of one copy per surface.
 */
export function parseKopaiQuery(input: unknown): ParseKopaiQueryResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return {
      ok: false,
      issues: [{ path: "", message: "Expected a query object." }],
    };
  }

  const { signal, mode } = input as { signal?: unknown; mode?: unknown };

  // Both halves are reported together: a caller that got one wrong has often
  // got the other wrong too, and neither can be diagnosed by a branch schema
  // because no branch can be selected without both.
  const pairIssues: KopaiQueryIssue[] = [];
  if (!isSignal(signal)) {
    pairIssues.push({
      path: "signal",
      message: `Expected one of ${SIGNALS.join(", ")}.`,
    });
  }
  if (!isQueryMode(mode)) {
    pairIssues.push({
      path: "mode",
      message: `Expected one of ${MODES.join(", ")}.`,
    });
  }
  if (pairIssues.length > 0) return { ok: false, issues: pairIssues };

  const schema = branchSchemaFor(signal, mode);
  if (!schema) {
    // Unreachable while the branch table stays total over the pair above.
    // Kept so that adding a signal or mode to one and not the other surfaces
    // as an issue rather than as a crash.
    return {
      ok: false,
      issues: [
        {
          path: "",
          message: `No query shape for signal "${String(signal)}" in "${String(mode)}" mode.`,
        },
      ],
    };
  }

  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    // Issues that land on a nested union arrive as a bare "Invalid input",
    // because zod cannot know which member was meant. explainIssues answers
    // that question so the caller is told the field it actually got wrong.
    return {
      ok: false,
      issues: explainIssues(schema, input, parsed.error.issues),
    };
  }

  // Cross-field semantic checks the zod schema cannot express (required
  // MetricType filter, having/orderBy alias and dimension references, numeric
  // column typing). They throw on the first failure, so this is one issue
  // against the query as a whole rather than a field.
  try {
    validateKopaiQuery(parsed.data as KopaiQuery);
  } catch (e) {
    return {
      ok: false,
      issues: [
        { path: "", message: e instanceof Error ? e.message : String(e) },
      ],
    };
  }

  return { ok: true, data: parsed.data as KopaiQuery };
}
