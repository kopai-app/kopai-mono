# @kopai/clickhouse-datasource

## 0.12.3

### Patch Changes

- a49b643: A KopaiQuery is answered or refused; it no longer reaches ClickHouse as SQL
  the database rejects (KOP-235).

  Six query shapes passed validation and then failed in ClickHouse, which the
  caller saw as a server error with nothing to repair from. Each is now either
  made to work or refused by `validateKopaiQuery` with a message that says what
  the column accepts.

  Now works:

  - A filter on a time column (`Timestamp`, `TimeUnix`, `StartTimeUnix`), in
    nanoseconds since the Unix epoch, the unit result rows carry. `gt`, `gte`,
    `lt` and `lte` take a number. `eq`, `neq`, `in` and `notIn` take a digit
    string (`"1796083200137000000"`) or an ISO 8601 date-time string
    (`"2026-12-01T00:00:00.137Z"`, with or without an offset; no zone means
    UTC). Both backends compile the value from the same parser
    (`kopaiQueryCompiler.parseTimeFilterValue`), so it names the same instant on
    each, and ClickHouse reads it as UTC whatever the server's time zone.
  - A string that spells a number against a numeric column
    (`Duration eq "1.5"`), whatever the column's integer type. An integer
    string is compared digit for digit, past the 2^53 a JavaScript number
    holds exactly. `"inf"`, `"-inf"` and `"nan"` count as numbers: JSON has no
    other way to name them.
  - `AggregationTemporality` filtered by the name rows show
    (`AGGREGATION_TEMPORALITY_DELTA`), including text patterns, on ClickHouse,
    where it is stored as a number.
  - A boolean or a number compared to `service.name` on ClickHouse, and `SUM`,
    `AVG`, the rates and the percentiles of it (null, as for any attribute
    that is not a number). `MIN`, `MAX`, `in` and `notIn` on it are unchanged.

  Now refused, with the fix in the message:

  - A text pattern (`contains`, `notContains`, `startsWith`, `endsWith`) on a
    number, boolean, time or list column.
  - A boolean compared to a text or time column; a string that spells no number
    on a numeric column; a string that is neither true nor false on
    `IsMonotonic`.
  - On a list column (`BucketCounts`, `ExplicitBounds` and the like), anything
    but a null check or `eq` / `neq` against the whole list written as a string
    (`"[10,50,100]"`).
  - A measure alias that is also a dimension of the query, or `bucket_start` in
    a time series: a result row has one key per name.
  - On ClickHouse, a measure alias that names a stored column the same query
    reads in a filter, a dimension, the time window or another measure.
    ClickHouse resolves a name to an alias before a column and failed with
    ILLEGAL_AGGREGATION. A measure may still carry the name of the column it
    reads itself (`SUM(Duration) AS Duration`).

  Behaviour changes to queries that did not fail:

  - A number on a time column was read as seconds by ClickHouse and as
    nanoseconds by SQLite. It is nanoseconds on both. A value small enough to
    be epoch seconds, milliseconds or microseconds is refused rather than
    compared as nanoseconds, and the message says how to convert it.
  - `eq`, `neq`, `in` and `notIn` on a time column no longer take a number. A
    JSON number rounds nanoseconds to the nearest 256, so the match silently
    found nothing; the message asks for the digits as a string. A range bound
    may still be a number, and is exact to within 128 ns.
  - A time column no longer takes the other spellings ClickHouse happened to
    read (`"1796083200.137"`, more than nine fraction digits), nor
    `IsMonotonic` the other spellings of a boolean (`"yes"`, `"t"`, `"on"`):
    SQLite never read them.
  - A list literal has to be numbers in brackets (`"[0.5,0.99]"`); forms such
    as `"[1,]"`, `"[.5]"` or `"[null]"` are refused.
  - A boolean compared to a time column or to `AggregationTemporality`, and
    `in` with strings on a list column, returned an answer with no meaning;
    they are refused.

- Updated dependencies [a49b643]
  - @kopai/core@0.14.2

## 0.12.2

### Patch Changes

- 708f2e1: Two KopaiQuery shapes that passed validation and then failed in the database
  now run (KOP-235).

  `isNull` / `isNotNull` on a time, numeric or boolean column (`Timestamp`,
  `Duration`, `SeverityNumber`, `TraceFlags`, `TimeUnix`, `Value`, `Count`,
  `IsMonotonic` and the like). ClickHouse compiled every null check to
  `empty()` / `notEmpty()`, which only accept strings, arrays and maps, so
  these failed with ILLEGAL_TYPE_OF_ARGUMENT and an HTTP 500. Such a column
  always holds a value: `isNotNull` now keeps every row and `isNull` keeps
  none. String, array and map columns are unchanged. SQLite was not affected.

  `MetricType` outside the filter that pins it. Each metric type has its own
  table and none has a `MetricType` column, so a `MetricType` dimension was
  answered with UNKNOWN_IDENTIFIER by ClickHouse and "no such column" by
  SQLite. A metric query reads exactly one type, so:

  - as a dimension it is the pinned type, on every row, in summary, time series
    and the INCREASE / RATE / HISTOGRAM_QUANTILE / HISTOGRAM_AVG /
    SUMMARY_QUANTILE path;
  - as a sort key it is ignored, in raw and aggregate queries, since it cannot
    change the order;
  - as a measure column (`COUNT_DISTINCT` on `MetricType`) it is rejected by
    `validateKopaiQuery` with a `KopaiQueryValidationError` that says to add it
    to `dimensions` and to run one query per type.

  `@kopai/core` exports `kopaiQueryCompiler.orderByWithoutMetricType` for
  datasources that compile `orderBy` themselves.

- Updated dependencies [708f2e1]
  - @kopai/core@0.14.1

## 0.12.1

### Patch Changes

- 73c5830: Bump runtime dependencies (fastify 5.12.8, @fastify/swagger, @fastify/swagger-ui, commander, @clickhouse/client, @bufbuild/protobuf, @modelcontextprotocol/*, kysely, @tanstack/react-virtual). Narrow `server.addresses()` results for fastify 5.12.8's `AddressInfo | string` typing.

## 0.12.0

### Minor Changes

- 162ed85: A span search, log search or trace summaries request with no time range now
  covers the last 24 hours instead of all stored data. With only
  `timestampMax`, it covers the 24 hours before it, or before now if it is
  later. An ascending page with a cursor starts 24 hours before the cursor, so
  paging forward skips no rows as the clock moves. A span or log lookup by a
  non-empty `traceId` is not limited. To page through a fixed window, send
  `timestampMin`. On a large workspace an unbounded search ran past
  the request timeout and failed (KOP-216). Metrics are unchanged.

  `@kopai/core` exports the rule as `dataFilterSchemas.withDefaultTimeWindow`
  and `dataFilterSchemas.DEFAULT_TIME_WINDOW_MS`, and documents it on the `timestampMin` and
  `timestampMax` fields. Pass `timestampMin: "0"` to search all stored data.

  Trace summaries also skip a redundant `TraceId IN (…)` subquery when the time
  range is the only filter.

### Patch Changes

- Updated dependencies [162ed85]
  - @kopai/core@0.14.0

## 0.11.0

### Minor Changes

- 0dd26d9: KopaiQuery can now read OTel histograms, summaries and counters correctly.
  Five metric measure ops, each limited to the metric types it applies to:

  - `HISTOGRAM_QUANTILE` `{op, quantile, as}`: a quantile from histogram buckets
    merged across series and the window. Each row also carries `<as>_low` and
    `<as>_high` (the bucket the true value lies in), `<as>_coarsened` (1 when
    series used different bucket layouts) and `<as>_error` (`"mixed_units"`,
    `"no_shared_bounds"`, `"malformed_buckets"` or null). A data problem makes that group's value null
    with a code; the query does not fail.
  - `HISTOGRAM_AVG` `{op, as}`: increase of `Sum` ÷ increase of `Count`, plus
    `<as>_error`.
  - `SUMMARY_QUANTILE` `{op, quantile, as}`: the highest of each instance's
    latest value for that quantile.
  - `INCREASE` / `RATE` `{op, column, as}`: counter growth and per-second rate,
    on Sum `Value` or Histogram `Count`/`Sum`. Sum counters need an
    `{column: "IsMonotonic", op: "eq", value: true}` filter.

  All of them handle delta and cumulative temporality, restarts and staleness
  markers, read a baseline from up to 5 minutes before the window, and return
  null rather than 0 when nothing was observed. Queries without them compile as
  before, with two changes: `P50`–`P999` now use `quantileDeterministic`, so the
  same rows always give the same value, and the queries below are refused.

  Queries that used to return a meaningless number or a server error are now
  refused with a 400 that names the fix:

  - A numeric measure (`SUM`, `AVG`, `P95`, …) on a structural column that is not
    numeric on any signal, e.g. `SUM(SpanName)` or `P95(BucketCounts)`. On a
    time column (`Timestamp`, `TimeUnix`, `StartTimeUnix`) only `MIN` and `MAX`
    are kept: they still return the first or last time.
  - `P50`–`P999`, `AVG` and `RATE_AVG` on the `Sum` or `Count` of a Histogram,
    Summary or ExponentialHistogram metric. `SUM`, `MIN`, `MAX`, `RATE_SUM` and
    `RATE_MAX` there are unchanged.
  - Next to one of the new ops only: filters on per-point columns (`Value`,
    `Count`, `Flags`, `AggregationTemporality`, `MetricDescription`, …) and
    `TimeUnix`/`StartTimeUnix` as dimensions.

  `P50`–`P999` now compile to ClickHouse `quantileDeterministic` with a row hash
  per signal, so the same rows always return the same percentile. Accuracy is
  unchanged.

  The new ops need **ClickHouse 24.x or later** (`arrayFold` with
  `arrayIntersect`); they are tested on 25.6.

### Patch Changes

- Updated dependencies [0dd26d9]
  - @kopai/core@0.13.0

## 0.10.0

### Minor Changes

- d3afabc: Reject an unknown key or an inverted time window instead of running a different
  query.

  Every object in the query language was a `z.object`, which drops a key it does
  not recognise. A caller that wrote `filter` for `filters` got back the entire
  unfiltered window, with no issue raised and nothing in the response to say a
  field had been ignored — the query ran, so the result read as an answer rather
  than as a mistake. The MCP `query` tool is driven by a model, which makes a
  near-miss key the normal case rather than a rare one, and its advertised schema
  made this worse: in `io: "input"` mode zod emits no `additionalProperties` for a
  plain `z.object`, so the document stated no rule a host could have enforced
  either. (The same failure, one layer up, is the `spanAttributes` bug in the
  trace Tags filter — a key zod stripped, and a search that silently ran
  unfiltered.)

  All of them are now `z.strictObject`, so an unrecognized key is reported. The
  generated tool schema says `additionalProperties: false` on every node, and
  `runQueryTool` also rejects an argument written beside `query` rather than
  inside it — `{query, limit}` used to drop the `limit` and run with the default.

  `parseKopaiQuery` names the key in the issue path and, where one is close
  enough, the key that was probably meant: `filter` is answered with
  `Did you mean "filters"?`, and so are `limitt`, `dimension` and `colunm`. The
  budget is one insertion, deletion, substitution or transposition, scaled so a
  short key cannot be corrected into an unrelated one, and a tie yields no
  suggestion. Where nothing is close, the message lists the keys accepted at that
  path. Each unknown key gets its own issue rather than one issue for the object.

  `validateKopaiQuery` now also rejects an absolute window whose `startTime` is
  not before its `endTime`. Both bounds are valid datetimes, so no schema can
  catch it; left through, the query matched nothing and the empty result was
  indistinguishable from "there is no telemetry in that window", which sends the
  caller to widen a window that was inverted. Equal bounds are rejected too —
  `endTime` is exclusive.

  Behaviour that changes with this, all of it previously silent:

  - A field removed from the query language is reported rather than dropped:
    `kind` on a filter leaf, `compareOffset` on a time dimension.
  - The HTTP query routes answer 400 for an unknown field in the body instead of
    stripping it and running the query.
  - `KopaiClient`'s query methods throw on an unknown field instead of dropping
    it before the request, and the query builder rejects reversed
    `timeAbsolute` bounds at `build()`.
  - A dashboard definition whose `query` datasource carries an extra key in
    `params` now fails validation rather than running a narrower query than it
    describes.

### Patch Changes

- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
  - @kopai/core@0.12.0

## 0.9.0

### Minor Changes

- b7ecda1: Update runtime dependencies. Notable upgrades: OpenTelemetry JS SDK 2.10 / experimental 0.221 (log record processors now take an options object), fastify-type-provider-zod 7, fastify-plugin 6, @fastify/swagger-ui 6, kysely 0.29.4, and recharts 3.10. @kopai/clickhouse-datasource also bumps @clickhouse/client to 1.23, which raises its Node.js requirement to >=20. @kopai/ui and @kopai/ui-core now require react >=19.2.8 as a peer. No public API changes in any @kopai package.

### Patch Changes

- 5d04644: Update runtime dependencies. Notable upgrades: zod 4.5.4, fastify 5.12.1, @fastify/vite 10 (which moves to @fastify/static 10), @fastify/swagger-ui 6.1.1, @bufbuild/protobuf 2.14, kysely 0.29.5, @tanstack/react-virtual 3.14.10 and recharts 3.10.1. No public API changes in any @kopai package.

## 0.8.0

### Minor Changes

- 1fb095c: Add KopaiQuery — a unified, type-safe query surface across traces, logs, and metrics, in both raw and aggregate modes.

  KopaiQuery gives every signal type one query model with one set of semantics, compiled to backend-specific SQL and exposed end to end: a builder and client methods in the SDK, HTTP routes in the API, datasource implementations for ClickHouse and SQLite, and a dashboard `DataSource` variant in the UI.

  **`@kopai/core`** — new `kopaiQuery` (query model + zod schemas) and `kopaiQueryCompiler` (compiler + `KopaiQueryValidationError`) modules, exported from the package root; `metricsBaseSchema` is now exported too. The `ReadTelemetryDatasource` interface gains a `ReadQueryDatasource` member (7 `query*` methods).

  **`@kopai/sdk`** — new `kq` query builder and `KopaiClient` methods (`query()`, `queryTracesRaw/Aggregate`, `queryLogsRaw/Aggregate`, `queryMetricsRaw/Aggregate`), plus `KopaiQueryResponse`, `KopaiQueryBuildError`, and `KopaiQueryBuildIssue` exports. A new Node-only subpath export `@kopai/sdk/node` (`clientFromConfig`, `loadConfig`, `resolveConnection`, `DEFAULT_URL`, `CONFIG_FILENAME`) reads `.kopairc` and builds a configured client for code-mode scripts; the package root stays platform-neutral (browser-safe). `KopaiError.message` now includes the RFC 7807 `detail` text (composed as `"<title>: <detail>"`, falling back to title-only then `HTTP <status>`), so a server-side validation failure logs the actionable explanation — e.g. `"Invalid query: Percentile measures (P50-P999) are not yet supported on the sqlite backend."` — instead of just the generic title. The `detail`, `code`, `status`, and `type` fields are unchanged.

  **`@kopai/api`** — new `POST /signals/query/{traces,logs,metrics}/{raw,aggregate}` routes; the error handler maps `KopaiQueryValidationError` to a 400.

  **`@kopai/clickhouse-datasource` / `@kopai/sqlite-datasource`** — implement the new query methods. `ZeroThreshold` is excluded from the KopaiQuery surface so both backends behave identically: the ClickHouse OTel-collector schema has no `ZeroThreshold` column on the exponential-histogram table (it is coerced to `undefined` on read) while SQLite stores it, so a raw `ExponentialHistogram` query previously returned a different shape per backend, and filtering/grouping/aggregating on the field would have generated SQL against a non-existent ClickHouse column. `ZeroThreshold` is removed from the `MetricColumn` enum (moved to `METRIC_EXCLUDED`) and is no longer projected by the SQLite raw `ExponentialHistogram` query. The field remains in the underlying storage schemas and the legacy `getMetrics` read paths; only the unified KopaiQuery surface excludes it.

  **`@kopai/ui` / `@kopai/ui-core`** — the dashboard `DataSource` union gains a `query` variant (KopaiQuery), wired through `useKopaiData` and the renderer, and the observability catalog's `acceptsDataFrom` lists now include `"query"` for the log/trace/metric renderers — letting dashboard components source data from KopaiQuery. The metric renderers (`MetricTimeSeries`, `MetricHistogram`, `MetricStat`, `MetricTable`) now surface an explicit error when a `query` dataSource returns rows they can't draw — most commonly an aggregate-mode result, or a query for a different signal — instead of silently falling back to an empty panel and hiding the misconfiguration. Empty result sets and not-yet-loaded responses still render normally (no error); a shared `narrowQueryRows` helper distinguishes a genuine shape mismatch from an empty/absent response. As part of this work `@kopai/ui` now re-exports DOM-free symbols from `@kopai/ui-core` instead of shipping its own copies (public API unchanged — additive only; new code should prefer importing non-DOM symbols from `@kopai/ui-core` directly), and `CatalogueComponentProps` is added to the `@kopai/ui-core` public barrel so `@kopai/ui`'s dashboard primitives can use it.

  **`@kopai/cli`** — `.kopairc` reading and connection resolution now come from `@kopai/sdk/node` (single source of truth) instead of a private copy. No change to CLI behavior or flags.

  **Compatibility:** widening `ReadTelemetryDatasource` is purely additive for callers of the interface and for existing HTTP/SDK clients. Anyone _implementing_ `ReadTelemetryDatasource` outside this repo must add the new `query*` methods. All consumers within this repo are updated.

### Patch Changes

- Updated dependencies [1fb095c]
  - @kopai/core@0.11.0

## 0.7.0

### Minor Changes

- f3edc9f: Allow setting clickhouseSettings in filter context
- f3edc9f: Use latest Opentelemetry collector's clickhouse exporter DB schema

## 0.6.1

### Patch Changes

- Updated dependencies [b88c36f]
  - @kopai/core@0.10.0

## 0.6.0

### Minor Changes

- 343a649: Fix trace duration calculation in older ClickHouse version

## 0.5.0

### Minor Changes

- 3894c34: Add aggregate metrics

### Patch Changes

- Updated dependencies [3894c34]
  - @kopai/core@0.9.0

## 0.4.0

### Minor Changes

- 5aea6c3: Add new trace-related API methods

### Patch Changes

- Updated dependencies [5aea6c3]
  - @kopai/core@0.8.0

## 0.3.1

### Patch Changes

- Updated dependencies [4731538]
  - @kopai/core@0.7.0

## 0.3.0

### Minor Changes

- 4d35733: Simplify MV discovery, improve logging

## 0.2.0

### Minor Changes

- 7542c2b: Make debugging easier

## 0.1.2

### Patch Changes

- ed34f9e: Add option to optimize metrics discover performance using materialized views

## 0.1.1

### Patch Changes

- 56f9607: Add clickhouse datasource
- Updated dependencies [56f9607]
  - @kopai/core@0.6.0
