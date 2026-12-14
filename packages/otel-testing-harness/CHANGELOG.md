# @kopai/otel-testing-harness

## 0.1.12

### Patch Changes

- Updated dependencies [a49b643]
  - @kopai/core@0.14.2
  - @kopai/sqlite-datasource@0.15.3
  - @kopai/collector@0.7.9

## 0.1.11

### Patch Changes

- Updated dependencies [708f2e1]
  - @kopai/core@0.14.1
  - @kopai/sqlite-datasource@0.15.2
  - @kopai/collector@0.7.8

## 0.1.10

### Patch Changes

- 73c5830: Bump runtime dependencies (fastify 5.12.8, @fastify/swagger, @fastify/swagger-ui, commander, @clickhouse/client, @bufbuild/protobuf, @modelcontextprotocol/*, kysely, @tanstack/react-virtual). Narrow `server.addresses()` results for fastify 5.12.8's `AddressInfo | string` typing.
- Updated dependencies [73c5830]
  - @kopai/collector@0.7.7
  - @kopai/sqlite-datasource@0.15.1

## 0.1.9

### Patch Changes

- 162ed85: `getTraces` and `getLogs` keep returning stored data of any age when the
  filter has no `timestampMin`, so fixtures with fixed timestamps still match.
  The underlying datasource now limits such searches to the last 24 hours;
  `harness.datasource` follows that rule.
- Updated dependencies [162ed85]
  - @kopai/core@0.14.0
  - @kopai/sqlite-datasource@0.15.0
  - @kopai/collector@0.7.6

## 0.1.8

### Patch Changes

- Updated dependencies [0dd26d9]
- Updated dependencies [0dd26d9]
  - @kopai/core@0.13.0
  - @kopai/sqlite-datasource@0.14.0
  - @kopai/collector@0.7.5

## 0.1.7

### Patch Changes

- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
  - @kopai/core@0.12.0
  - @kopai/sqlite-datasource@0.13.0
  - @kopai/collector@0.7.4

## 0.1.6

### Patch Changes

- 5d04644: Update runtime dependencies. Notable upgrades: zod 4.5.4, fastify 5.12.1, @fastify/vite 10 (which moves to @fastify/static 10), @fastify/swagger-ui 6.1.1, @bufbuild/protobuf 2.14, kysely 0.29.5, @tanstack/react-virtual 3.14.10 and recharts 3.10.1. No public API changes in any @kopai package.
- b7ecda1: Update runtime dependencies. Notable upgrades: OpenTelemetry JS SDK 2.10 / experimental 0.221 (log record processors now take an options object), fastify-type-provider-zod 7, fastify-plugin 6, @fastify/swagger-ui 6, kysely 0.29.4, and recharts 3.10. @kopai/clickhouse-datasource also bumps @clickhouse/client to 1.23, which raises its Node.js requirement to >=20. @kopai/ui and @kopai/ui-core now require react >=19.2.8 as a peer. No public API changes in any @kopai package.
- Updated dependencies [5d04644]
- Updated dependencies [b7ecda1]
  - @kopai/collector@0.7.3
  - @kopai/sqlite-datasource@0.12.1

## 0.1.5

### Patch Changes

- Updated dependencies [1fb095c]
  - @kopai/core@0.11.0
  - @kopai/sqlite-datasource@0.12.0
  - @kopai/collector@0.7.2

## 0.1.4

### Patch Changes

- Updated dependencies [b88c36f]
  - @kopai/core@0.10.0
  - @kopai/collector@0.7.1
  - @kopai/sqlite-datasource@0.11.1

## 0.1.3

### Patch Changes

- Updated dependencies [3894c34]
  - @kopai/sqlite-datasource@0.11.0
  - @kopai/collector@0.7.0
  - @kopai/core@0.9.0

## 0.1.2

### Patch Changes

- Updated dependencies [5aea6c3]
  - @kopai/sqlite-datasource@0.10.0
  - @kopai/core@0.8.0
  - @kopai/collector@0.6.2

## 0.1.1

### Patch Changes

- 05e4970: Add otel-testing-harness
