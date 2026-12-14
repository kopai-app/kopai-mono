# @kopai/cli

## 0.10.8

### Patch Changes

- Updated dependencies [a49b643]
  - @kopai/core@0.14.2
  - @kopai/sdk@0.11.3

## 0.10.7

### Patch Changes

- Updated dependencies [708f2e1]
  - @kopai/core@0.14.1
  - @kopai/sdk@0.11.2

## 0.10.6

### Patch Changes

- 73c5830: Bump runtime dependencies (fastify 5.12.8, @fastify/swagger, @fastify/swagger-ui, commander, @clickhouse/client, @bufbuild/protobuf, @modelcontextprotocol/*, kysely, @tanstack/react-virtual). Narrow `server.addresses()` results for fastify 5.12.8's `AddressInfo | string` typing.

## 0.10.5

### Patch Changes

- 162ed85: `traces search` and `logs search` say in `--timestamp-min` help that with no
  time range the search covers the last 24 hours.
- Updated dependencies [162ed85]
  - @kopai/core@0.14.0
  - @kopai/sdk@0.11.1

## 0.10.4

### Patch Changes

- Updated dependencies [0dd26d9]
- Updated dependencies [0dd26d9]
  - @kopai/core@0.13.0
  - @kopai/sdk@0.11.0

## 0.10.3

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

## 0.10.2

### Patch Changes

- Updated dependencies [5d04644]
  - @kopai/sdk@0.9.1

## 0.10.1

### Patch Changes

- 1fb095c: Add KopaiQuery — a unified, type-safe query surface across traces, logs, and metrics, in both raw and aggregate modes.

  KopaiQuery gives every signal type one query model with one set of semantics, compiled to backend-specific SQL and exposed end to end: a builder and client methods in the SDK, HTTP routes in the API, datasource implementations for ClickHouse and SQLite, and a dashboard `DataSource` variant in the UI.

  **`@kopai/core`** — new `kopaiQuery` (query model + zod schemas) and `kopaiQueryCompiler` (compiler + `KopaiQueryValidationError`) modules, exported from the package root; `metricsBaseSchema` is now exported too. The `ReadTelemetryDatasource` interface gains a `ReadQueryDatasource` member (7 `query*` methods).

  **`@kopai/sdk`** — new `kq` query builder and `KopaiClient` methods (`query()`, `queryTracesRaw/Aggregate`, `queryLogsRaw/Aggregate`, `queryMetricsRaw/Aggregate`), plus `KopaiQueryResponse`, `KopaiQueryBuildError`, and `KopaiQueryBuildIssue` exports. A new Node-only subpath export `@kopai/sdk/node` (`clientFromConfig`, `loadConfig`, `resolveConnection`, `DEFAULT_URL`, `CONFIG_FILENAME`) reads `.kopairc` and builds a configured client for code-mode scripts; the package root stays platform-neutral (browser-safe). `KopaiError.message` now includes the RFC 7807 `detail` text (composed as `"<title>: <detail>"`, falling back to title-only then `HTTP <status>`), so a server-side validation failure logs the actionable explanation — e.g. `"Invalid query: Percentile measures (P50-P999) are not yet supported on the sqlite backend."` — instead of just the generic title. The `detail`, `code`, `status`, and `type` fields are unchanged.

  **`@kopai/api`** — new `POST /signals/query/{traces,logs,metrics}/{raw,aggregate}` routes; the error handler maps `KopaiQueryValidationError` to a 400.

  **`@kopai/clickhouse-datasource` / `@kopai/sqlite-datasource`** — implement the new query methods. `ZeroThreshold` is excluded from the KopaiQuery surface so both backends behave identically: the ClickHouse OTel-collector schema has no `ZeroThreshold` column on the exponential-histogram table (it is coerced to `undefined` on read) while SQLite stores it, so a raw `ExponentialHistogram` query previously returned a different shape per backend, and filtering/grouping/aggregating on the field would have generated SQL against a non-existent ClickHouse column. `ZeroThreshold` is removed from the `MetricColumn` enum (moved to `METRIC_EXCLUDED`) and is no longer projected by the SQLite raw `ExponentialHistogram` query. The field remains in the underlying storage schemas and the legacy `getMetrics` read paths; only the unified KopaiQuery surface excludes it.

  **`@kopai/ui` / `@kopai/ui-core`** — the dashboard `DataSource` union gains a `query` variant (KopaiQuery), wired through `useKopaiData` and the renderer, and the observability catalog's `acceptsDataFrom` lists now include `"query"` for the log/trace/metric renderers — letting dashboard components source data from KopaiQuery. The metric renderers (`MetricTimeSeries`, `MetricHistogram`, `MetricStat`, `MetricTable`) now surface an explicit error when a `query` dataSource returns rows they can't draw — most commonly an aggregate-mode result, or a query for a different signal — instead of silently falling back to an empty panel and hiding the misconfiguration. Empty result sets and not-yet-loaded responses still render normally (no error); a shared `narrowQueryRows` helper distinguishes a genuine shape mismatch from an empty/absent response. As part of this work `@kopai/ui` now re-exports DOM-free symbols from `@kopai/ui-core` instead of shipping its own copies (public API unchanged — additive only; new code should prefer importing non-DOM symbols from `@kopai/ui-core` directly), and `CatalogueComponentProps` is added to the `@kopai/ui-core` public barrel so `@kopai/ui`'s dashboard primitives can use it.

  **`@kopai/cli`** — `.kopairc` reading and connection resolution now come from `@kopai/sdk/node` (single source of truth) instead of a private copy. No change to CLI behavior or flags.

  **Compatibility:** widening `ReadTelemetryDatasource` is purely additive for callers of the interface and for existing HTTP/SDK clients. Anyone _implementing_ `ReadTelemetryDatasource` outside this repo must add the new `query*` methods. All consumers within this repo are updated.

- Updated dependencies [1fb095c]
  - @kopai/core@0.11.0
  - @kopai/sdk@0.9.0

## 0.10.0

### Minor Changes

- 94418fc: Fix default kopai/cli url

## 0.9.3

### Patch Changes

- 97124e9: Defaulted the CLI API URL to the hosted Kopai endpoint (https://api.kopai.app/v2) so `kopai login` and query commands work against kopai.app without `--url`.

## 0.9.2

### Patch Changes

- Updated dependencies [0ec5875]
  - @kopai/sdk@0.8.0

## 0.9.1

### Patch Changes

- Updated dependencies [b88c36f]
  - @kopai/core@0.10.0
  - @kopai/sdk@0.7.1

## 0.9.0

### Minor Changes

- 3894c34: Add aggregate metrics

### Patch Changes

- Updated dependencies [3894c34]
  - @kopai/core@0.9.0
  - @kopai/sdk@0.7.0

## 0.8.2

### Patch Changes

- Updated dependencies [5aea6c3]
  - @kopai/core@0.8.0
  - @kopai/sdk@0.6.0

## 0.8.1

### Patch Changes

- Updated dependencies [3bf6838]
  - @kopai/sdk@0.5.0

## 0.8.0

### Minor Changes

- 593e7ea: Check for updates. Warn if not at latest version

## 0.7.0

### Minor Changes

- 4731538: Move `/signals` prefix from baseUrl into SDK paths. baseUrl is now the server root (e.g. `http://localhost:8000`). CLI `--url` flag and config now point to server root. Dashboard schema fetch includes auth header.
- 4731538: Add dynamic dashboard

### Patch Changes

- Updated dependencies [4731538]
- Updated dependencies [4731538]
  - @kopai/sdk@0.4.0
  - @kopai/core@0.7.0

## 0.6.0

### Minor Changes

- 1aa5992: Add login-related commands

## 0.5.3

### Patch Changes

- Updated dependencies [56f9607]
  - @kopai/core@0.6.0
  - @kopai/sdk@0.3.1

## 0.5.2

### Patch Changes

- 94f2112: Promote --url, --token, --config, --timeout to top-level and all subcommands; add usage examples to --help

## 0.5.1

### Patch Changes

- Updated dependencies [21ad97d]
  - @kopai/sdk@0.3.0

## 0.5.0

### Minor Changes

- 20dcacc: Cosmetic improvements for CLI startup

## 0.4.0

### Minor Changes

- acd7540: Add ui package

## 0.3.3

### Patch Changes

- Updated dependencies [853f95e]
  - @kopai/core@0.5.0
  - @kopai/sdk@0.2.3

## 0.3.2

### Patch Changes

- Updated dependencies [c9fe7a3]
  - @kopai/core@0.4.0
  - @kopai/sdk@0.2.2

## 0.3.1

### Patch Changes

- Updated dependencies [03ebb7d]
  - @kopai/core@0.3.0
  - @kopai/sdk@0.2.1

## 0.3.0

### Minor Changes

- 4508492: Unstuck publish

## 0.2.0

### Minor Changes

- 1da61f2: Publish all on same version

### Patch Changes

- Updated dependencies [1da61f2]
  - @kopai/core@0.2.0
  - @kopai/sdk@0.2.0

## 0.1.0

### Minor Changes

- b5074c3: Initial provenance publish for dependencies

### Patch Changes

- Updated dependencies [b5074c3]
  - @kopai/core@0.1.0
  - @kopai/sdk@0.1.0

## 0.0.1

### Patch Changes

- c3d4ac5: initial publish
