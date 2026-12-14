# @kopai/ui

## 0.17.3

### Patch Changes

- Updated dependencies [a49b643]
  - @kopai/core@0.14.2
  - @kopai/sdk@0.11.3
  - @kopai/ui-core@0.3.5

## 0.17.2

### Patch Changes

- Updated dependencies [708f2e1]
  - @kopai/core@0.14.1
  - @kopai/sdk@0.11.2
  - @kopai/ui-core@0.3.4

## 0.17.1

### Patch Changes

- 73c5830: Bump runtime dependencies (fastify 5.12.8, @fastify/swagger, @fastify/swagger-ui, commander, @clickhouse/client, @bufbuild/protobuf, @modelcontextprotocol/*, kysely, @tanstack/react-virtual). Narrow `server.addresses()` results for fastify 5.12.8's `AddressInfo | string` typing.

## 0.17.0

### Minor Changes

- 162ed85: The Traces and Logs pages open on "Last 1 Hour" and no longer offer "All
  time". On a large workspace an all-time search ran past the request timeout
  and the page showed "Request timed out" (KOP-216). An absolute time range in
  the URL is kept: the trace search shows it as "Custom range" and keeps it when
  other filters are submitted, and the Logs filter opens in Absolute mode with
  its bounds. A log search by trace ID is not limited to the last hour, and its
  lookback shows "Whole trace". The Logs default hour restarts from now whenever
  a filter changes.
  Switching the Logs filter back to Lookback selects "Last 1 Hour".

### Patch Changes

- Updated dependencies [162ed85]
  - @kopai/core@0.14.0
  - @kopai/sdk@0.11.1
  - @kopai/ui-core@0.3.3

## 0.16.2

### Patch Changes

- Updated dependencies [0dd26d9]
- Updated dependencies [0dd26d9]
  - @kopai/core@0.13.0
  - @kopai/sdk@0.11.0
  - @kopai/ui-core@0.3.2

## 0.16.1

### Patch Changes

- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
  - @kopai/core@0.12.0
  - @kopai/sdk@0.10.0
  - @kopai/ui-core@0.3.1

## 0.16.0

### Minor Changes

- 2868f27: Add an `AggregateTable` dashboard component that renders aggregate-mode `query` results (dimension + measure columns) as a table, with unit-aware cells and humanised headers.

  Previously every data-bound SDUI renderer validated for raw signal rows, so an aggregate query (e.g. top spans by `AVG(Duration)`, request counts grouped by `StatusCode`) had no renderer and, if bound to `MetricTable`, failed at render with "This panel displays raw metric rows…". `AggregateTable` accepts the polymorphic aggregate result and derives its columns from the rows, so any signal's aggregate output can be displayed.

  Because the columns come from the query rather than a fixed schema, the component carries no unit or naming metadata of its own. Two further props supply it, alongside the existing `maxRows`. Following the rest of the catalog, both are nullable but must be present — pass `null` when unused.

  **`units`** maps a column name to its OTel unit, so the cell renders in human terms:

  ```ts
  props: {
    maxRows: 10,
    units: { avg_duration_ns: "ns", error_rate: "1" },
    labels: null,
  }
  ```

  This matters most for durations. OTel stores span `Duration` in nanoseconds, so an unannotated `AVG(Duration)` of `23070000` renders as `23.07M` — digits that coincidentally match the millisecond value, which is what makes the bare SI suffix misleading. Annotated, the same cell reads `23.07 ms`. Units resolve through the same scale resolver the charts and `MetricStat` already use, so `ns`/`us`/`ms`/`s` render as durations, `By` as bytes, `"1"` as a percentage, and an unknown unit as a scaled number with the unit appended (`{spans}` → `2.50 M spans`). Unannotated columns keep plain K/M/G scaling.

  **`labels`** overrides the header for any column. Headers are otherwise derived automatically: snake_case, dotted and PascalCase names become Title Case (`span_count` → "Span Count", `service.name` → "Service Name", `SpanName` → "Span Name"), acronym runs stay whole (`HTTPRoute` → "HTTP Route"), and a trailing unit token is dropped when the column is unit-annotated (`avg_duration_ns` + `ns` → "Avg Duration") since the unit already appears in the cell. The drop only fires when name and annotation agree — `avg_duration_ms` annotated `ns` keeps its suffix rather than being relabelled to something the values contradict. Humanising flattens dotted OTel attribute names (`SpanAttributes.http.route` → "Span Attributes Http Route"), which is the case `labels` exists to fix.

  Separately, nanoseconds gained a scale family in the shared unit resolver. Any metric whose OTel unit is `ns` previously fell through to generic scaling and rendered as `23.1 M ns`; it now renders as `23.1 ms`. This affects `MetricStat`, `MetricTimeSeries`, and `MetricHistogram` as well as the new table. No other unit changes behaviour.

### Patch Changes

- 5d04644: Update runtime dependencies. Notable upgrades: zod 4.5.4, fastify 5.12.1, @fastify/vite 10 (which moves to @fastify/static 10), @fastify/swagger-ui 6.1.1, @bufbuild/protobuf 2.14, kysely 0.29.5, @tanstack/react-virtual 3.14.10 and recharts 3.10.1. No public API changes in any @kopai package.
- b7ecda1: Update runtime dependencies. Notable upgrades: OpenTelemetry JS SDK 2.10 / experimental 0.221 (log record processors now take an options object), fastify-type-provider-zod 7, fastify-plugin 6, @fastify/swagger-ui 6, kysely 0.29.4, and recharts 3.10. @kopai/clickhouse-datasource also bumps @clickhouse/client to 1.23, which raises its Node.js requirement to >=20. @kopai/ui and @kopai/ui-core now require react >=19.2.8 as a peer. No public API changes in any @kopai package.
- b013ebb: Fix service chips on the traces page rendering as solid blocks with unreadable
  labels in Safari (KOP-29).

  The chip tint was built by appending a hex alpha suffix to the `hsl()` string
  from `getServiceColor()`, which is not a valid CSS colour. Chromium drops the
  declaration, leaving no tint at all; WebKit accepts it on the property-assignment
  path React uses and resolves it to the opaque colour, painting each chip over its
  own same-coloured label.

  `colors.ts` now owns the palette and exposes `getServiceTint(name, alpha)` and
  `getServiceLabelColor(name)`, so fill and label are derived separately. The label
  lightness also lifts it above the WCAG AA contrast threshold on the dark
  background, which the previous 50% did not meet for many hues.

- b013ebb: Make the Tags filter on the traces page actually filter.

  Two silent failures stacked: the parsed tags were sent under a `tags` key, which
  `traceSummariesFilterSchema` does not define, so zod stripped it before the
  request left the SDK; and the logfmt key pattern excluded `.`, clipping dotted
  OpenTelemetry attribute names to their last segment
  (`http.request.method=GET` parsed as `{ method: "GET" }`).

  Tags are now sent as `spanAttributes` with their keys intact. Note that they
  match span attributes only — resource-level attributes such as
  `deployment.environment` are not searched by this box.

- e78c7af: Fixed the trace search form keeping filters from a previous search after browser back/forward. The form now rebuilds itself whenever the committed search changes, so a service can no longer be paired with an operation belonging to a different one. Filters carried in the URL — operation, tags, lookback, durations and limit — are also restored into the form on load, where previously only the service was and the rest were silently dropped on the next submit. The operation list now waits for the service picker to settle before fetching, instead of issuing a request per service arrowed past.
- 6881047: Fixed the trace search operation picker staying empty until a search had already been run. Operations now load from the service selected in the form rather than the one in the URL, which only catches up on submit. Changing the service also clears any operation held over from the previous one, the picker is disabled until a service is chosen, and selecting "All Services" now actually clears the service filter instead of re-applying the current one.
- Updated dependencies [2868f27]
- Updated dependencies [5d04644]
- Updated dependencies [b7ecda1]
  - @kopai/ui-core@0.3.0
  - @kopai/sdk@0.9.1

## 0.15.0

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
  - @kopai/sdk@0.9.0
  - @kopai/ui-core@0.2.0

## 0.14.0

### Minor Changes

- 0ec5875: Expose additional elements to allow implementation of a custom catalog

### Patch Changes

- Updated dependencies [0ec5875]
  - @kopai/sdk@0.8.0

## 0.13.0

### Minor Changes

- eac75d0: Improve uiTree schema and remove unncessary components and exports

## 0.12.0

### Minor Changes

- b88c36f: Fix problem with ISO timestamps being passed instead of timestamps in nanos

### Patch Changes

- Updated dependencies [b88c36f]
  - @kopai/core@0.10.0
  - @kopai/sdk@0.7.1

## 0.11.0

### Minor Changes

- c73dc8c: Add missing TraceSummariesView

## 0.10.0

### Minor Changes

- 3894c34: Add aggregate metrics

### Patch Changes

- Updated dependencies [3894c34]
  - @kopai/core@0.9.0
  - @kopai/sdk@0.7.0

## 0.9.0

### Minor Changes

- 5aea6c3: Add new trace-related API methods

### Patch Changes

- Updated dependencies [5aea6c3]
  - @kopai/core@0.8.0
  - @kopai/sdk@0.6.0

## 0.8.0

### Minor Changes

- 5910c06: Use kopai SDK to get dashboards; preserve NULL histogram/summary Sum on write path
- 5910c06: Fix metrics rendering and sqlite data parsing

## 0.7.0

### Minor Changes

- 3bf6838: Add additional dashboard methods to sdk

### Patch Changes

- Updated dependencies [3bf6838]
  - @kopai/sdk@0.5.0

## 0.6.0

### Minor Changes

- 4731538: Add dynamic dashboard

### Patch Changes

- 4731538: Move `/signals` prefix from baseUrl into SDK paths. baseUrl is now the server root (e.g. `http://localhost:8000`). CLI `--url` flag and config now point to server root. Dashboard schema fetch includes auth header.
- Updated dependencies [4731538]
- Updated dependencies [4731538]
  - @kopai/sdk@0.4.0
  - @kopai/core@0.7.0

## 0.5.0

### Minor Changes

- 2a14c75: Add kopaiClient as a param

## 0.4.0

### Minor Changes

- 56f9607: Add clickhouse datasource

### Patch Changes

- Updated dependencies [56f9607]
  - @kopai/core@0.6.0
  - @kopai/sdk@0.3.1

## 0.3.0

### Minor Changes

- 21ad97d: Dependency updates

### Patch Changes

- Updated dependencies [21ad97d]
  - @kopai/sdk@0.3.0

## 0.2.0

### Minor Changes

- 4dc8ee8: fix local cors issue

## 0.1.0

### Minor Changes

- acd7540: Add ui package

## 0.0.5

### Patch Changes

- Updated dependencies [853f95e]
  - @kopai/core@0.5.0

## 0.0.4

### Patch Changes

- Updated dependencies [c9fe7a3]
  - @kopai/core@0.4.0

## 0.0.3

### Patch Changes

- Updated dependencies [03ebb7d]
  - @kopai/core@0.3.0

## 0.0.2

### Patch Changes

- Updated dependencies [1da61f2]
  - @kopai/core@0.2.0

## 0.0.1

### Patch Changes

- Updated dependencies [b5074c3]
  - @kopai/core@0.1.0
