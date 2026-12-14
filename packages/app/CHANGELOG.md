# @kopai/app

## 0.15.10

### Patch Changes

- Updated dependencies [a49b643]
  - @kopai/core@0.14.2
  - @kopai/sqlite-datasource@0.15.3
  - @kopai/api@0.10.3
  - @kopai/collector@0.7.9
  - @kopai/mcp@0.5.0
  - @kopai/ui@0.17.3

## 0.15.9

### Patch Changes

- Updated dependencies [708f2e1]
  - @kopai/core@0.14.1
  - @kopai/sqlite-datasource@0.15.2
  - @kopai/api@0.10.2
  - @kopai/collector@0.7.8
  - @kopai/mcp@0.5.0
  - @kopai/ui@0.17.2

## 0.15.8

### Patch Changes

- Updated dependencies [5cdb530]
  - @kopai/mcp@0.5.0

## 0.15.7

### Patch Changes

- Updated dependencies [2ab1e88]
  - @kopai/mcp@0.4.3

## 0.15.6

### Patch Changes

- 73c5830: Bump runtime dependencies (fastify 5.12.8, @fastify/swagger, @fastify/swagger-ui, commander, @clickhouse/client, @bufbuild/protobuf, @modelcontextprotocol/*, kysely, @tanstack/react-virtual). Narrow `server.addresses()` results for fastify 5.12.8's `AddressInfo | string` typing.
- Updated dependencies [73c5830]
  - @kopai/collector@0.7.7
  - @kopai/mcp@0.4.2
  - @kopai/sqlite-datasource@0.15.1
  - @kopai/ui@0.17.1

## 0.15.5

### Patch Changes

- Updated dependencies [162ed85]
- Updated dependencies [162ed85]
  - @kopai/core@0.14.0
  - @kopai/sqlite-datasource@0.15.0
  - @kopai/ui@0.17.0
  - @kopai/api@0.10.1
  - @kopai/collector@0.7.6
  - @kopai/mcp@0.4.1

## 0.15.4

### Patch Changes

- Updated dependencies [ab5ba4c]
- Updated dependencies [ab5ba4c]
  - @kopai/api@0.10.0
  - @kopai/mcp@0.4.0

## 0.15.3

### Patch Changes

- Updated dependencies [1d4b96b]
  - @kopai/mcp@0.3.0

## 0.15.2

### Patch Changes

- Updated dependencies [0dd26d9]
- Updated dependencies [0dd26d9]
- Updated dependencies [0dd26d9]
  - @kopai/core@0.13.0
  - @kopai/mcp@0.2.0
  - @kopai/sqlite-datasource@0.14.0
  - @kopai/api@0.9.1
  - @kopai/collector@0.7.5
  - @kopai/ui@0.16.2

## 0.15.1

### Patch Changes

- Updated dependencies [aaec5bd]
  - @kopai/mcp@0.1.1

## 0.15.0

### Minor Changes

- b571f86: Serve the read-only MCP server from `@kopai/mcp` at `/mcp`, backed by the same
  SQLite data as the rest of the API. An MCP client on the same machine connects
  with one command:

  ```bash
  claude mcp add --transport http local-kopai http://localhost:8000/mcp
  ```

  The endpoint has no authentication, like the rest of the local app. It refuses
  any request whose `Host` or browser `Origin` is not a loopback name
  (`localhost`, `127.0.0.1`, `[::1]`), whatever `HOST` the server binds to. That
  keeps web pages, including DNS-rebinding ones, out of `/mcp`. It covers `/mcp`
  only: the REST routes, dashboard and collector do not check `Host` or `Origin`
  yet, so a DNS-rebinding page can still read local telemetry through them, and
  write telemetry that an agent later reads through `/mcp`.
  MCP clients outside a browser send no `Origin` — measured for Claude Code, curl
  and Node `fetch` — so they are unaffected.

  It is not network access control: with `HOST=0.0.0.0`, as in the Docker image,
  a client on the network can send any `Host`, exactly as it can already reach
  the REST routes.

  The startup banner gains an `MCP` row with the local URL, or says MCP is
  unavailable when `HOST` is a specific non-loopback address, where no URL would
  work. `/documentation` lists `POST /mcp` with how to connect, and hides the
  GET and DELETE routes that exist only to answer 405.

## 0.14.7

### Patch Changes

- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
- Updated dependencies [d3afabc]
  - @kopai/core@0.12.0
  - @kopai/api@0.9.0
  - @kopai/sqlite-datasource@0.13.0
  - @kopai/collector@0.7.4
  - @kopai/ui@0.16.1

## 0.14.6

### Patch Changes

- 5d04644: Update runtime dependencies. Notable upgrades: zod 4.5.4, fastify 5.12.1, @fastify/vite 10 (which moves to @fastify/static 10), @fastify/swagger-ui 6.1.1, @bufbuild/protobuf 2.14, kysely 0.29.5, @tanstack/react-virtual 3.14.10 and recharts 3.10.1. No public API changes in any @kopai package.
- b7ecda1: Update runtime dependencies. Notable upgrades: OpenTelemetry JS SDK 2.10 / experimental 0.221 (log record processors now take an options object), fastify-type-provider-zod 7, fastify-plugin 6, @fastify/swagger-ui 6, kysely 0.29.4, and recharts 3.10. @kopai/clickhouse-datasource also bumps @clickhouse/client to 1.23, which raises its Node.js requirement to >=20. @kopai/ui and @kopai/ui-core now require react >=19.2.8 as a peer. No public API changes in any @kopai package.
- Updated dependencies [2868f27]
- Updated dependencies [5d04644]
- Updated dependencies [b7ecda1]
- Updated dependencies [b013ebb]
- Updated dependencies [b013ebb]
- Updated dependencies [e78c7af]
- Updated dependencies [6881047]
  - @kopai/ui@0.16.0
  - @kopai/collector@0.7.3
  - @kopai/sqlite-datasource@0.12.1
  - @kopai/api@0.8.1

## 0.14.5

### Patch Changes

- Updated dependencies [1fb095c]
  - @kopai/core@0.11.0
  - @kopai/api@0.8.0
  - @kopai/sqlite-datasource@0.12.0
  - @kopai/ui@0.15.0
  - @kopai/collector@0.7.2

## 0.14.4

### Patch Changes

- Updated dependencies [0ec5875]
  - @kopai/ui@0.14.0

## 0.14.3

### Patch Changes

- Updated dependencies [eac75d0]
  - @kopai/ui@0.13.0

## 0.14.2

### Patch Changes

- Updated dependencies [b88c36f]
  - @kopai/core@0.10.0
  - @kopai/api@0.7.0
  - @kopai/ui@0.12.0
  - @kopai/collector@0.7.1
  - @kopai/sqlite-datasource@0.11.1

## 0.14.1

### Patch Changes

- Updated dependencies [c73dc8c]
  - @kopai/ui@0.11.0

## 0.14.0

### Minor Changes

- 3894c34: Add aggregate metrics

### Patch Changes

- Updated dependencies [3894c34]
  - @kopai/sqlite-datasource@0.11.0
  - @kopai/collector@0.7.0
  - @kopai/core@0.9.0
  - @kopai/api@0.6.0
  - @kopai/ui@0.10.0

## 0.13.3

### Patch Changes

- Updated dependencies [5aea6c3]
  - @kopai/sqlite-datasource@0.10.0
  - @kopai/core@0.8.0
  - @kopai/api@0.5.0
  - @kopai/ui@0.9.0
  - @kopai/collector@0.6.2

## 0.13.2

### Patch Changes

- Updated dependencies [5910c06]
- Updated dependencies [5910c06]
  - @kopai/ui@0.8.0
  - @kopai/sqlite-datasource@0.9.0

## 0.13.1

### Patch Changes

- Updated dependencies [3bf6838]
  - @kopai/ui@0.7.0

## 0.13.0

### Minor Changes

- 4731538: Add dynamic dashboard

### Patch Changes

- Updated dependencies [4731538]
- Updated dependencies [4731538]
  - @kopai/ui@0.6.0
  - @kopai/sqlite-datasource@0.8.0
  - @kopai/core@0.7.0
  - @kopai/api@0.4.0
  - @kopai/collector@0.6.1

## 0.12.2

### Patch Changes

- Updated dependencies [2a14c75]
  - @kopai/ui@0.5.0

## 0.12.1

### Patch Changes

- Updated dependencies [56f9607]
  - @kopai/sqlite-datasource@0.7.0
  - @kopai/collector@0.6.0
  - @kopai/core@0.6.0
  - @kopai/api@0.3.0
  - @kopai/ui@0.4.0

## 0.12.0

### Minor Changes

- 560e15c: Fix ugly warning displayed at /documentation

## 0.11.0

### Minor Changes

- 21ad97d: Dependency updates

### Patch Changes

- Updated dependencies [21ad97d]
  - @kopai/collector@0.5.0
  - @kopai/ui@0.3.0

## 0.10.0

### Minor Changes

- 20dcacc: Cosmetic improvements for CLI startup

## 0.9.0

### Minor Changes

- 4dc8ee8: fix local cors issue

### Patch Changes

- Updated dependencies [4dc8ee8]
  - @kopai/ui@0.2.0

## 0.8.0

### Minor Changes

- 0b8e6e8: Fix dist dir

## 0.7.0

### Minor Changes

- 8faf611: Fix vite path

## 0.6.1

### Patch Changes

- d2d8664: Fix vite mount path

## 0.6.0

### Minor Changes

- acd7540: Add ui package

### Patch Changes

- Updated dependencies [acd7540]
  - @kopai/sqlite-datasource@0.6.0
  - @kopai/ui@0.1.0

## 0.5.0

### Minor Changes

- ce8272f: Accept gzipped otel data

### Patch Changes

- Updated dependencies [ce8272f]
  - @kopai/collector@0.4.0

## 0.4.0

### Minor Changes

- 853f95e: improve performance

### Patch Changes

- Updated dependencies [853f95e]
  - @kopai/sqlite-datasource@0.5.0
  - @kopai/core@0.5.0
  - @kopai/api@0.2.3
  - @kopai/collector@0.3.1

## 0.3.0

### Minor Changes

- c9fe7a3: Add support for http/proto, update fix exemplar types

### Patch Changes

- Updated dependencies [c9fe7a3]
  - @kopai/sqlite-datasource@0.4.0
  - @kopai/collector@0.3.0
  - @kopai/core@0.4.0
  - @kopai/api@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [03ebb7d]
  - @kopai/sqlite-datasource@0.3.0
  - @kopai/core@0.3.0
  - @kopai/api@0.2.1
  - @kopai/collector@0.2.1

## 0.2.0

### Minor Changes

- 1da61f2: Publish all on same version

### Patch Changes

- Updated dependencies [1da61f2]
  - @kopai/api@0.2.0
  - @kopai/collector@0.2.0
  - @kopai/core@0.2.0
  - @kopai/sqlite-datasource@0.2.0

## 0.1.0

### Minor Changes

- b5074c3: Initial provenance publish for dependencies

### Patch Changes

- Updated dependencies [b5074c3]
  - @kopai/api@0.1.0
  - @kopai/collector@0.1.0
  - @kopai/core@0.1.0
  - @kopai/sqlite-datasource@0.1.0

## 0.0.1

### Patch Changes

- c3d4ac5: initial publish
