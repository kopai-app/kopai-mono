| title                 | impact   | tags                       |
| --------------------- | -------- | -------------------------- |
| Configure Environment | CRITICAL | setup, env, config, run-id |

# Configure Environment

Export these in the shell that launches the app — not in the shell you run the CLI from.
The SDK reads them at startup.

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_SERVICE_NAME=my-service

# compress exports; check your language in "Compression" below
export OTEL_EXPORTER_OTLP_COMPRESSION=gzip

# tag this validation run so assertions can read exactly its telemetry
RUN_ID=$(uuidgen)
export OTEL_RESOURCE_ATTRIBUTES="validation.run_id=$RUN_ID"

# flush promptly so short runs don't lose their tail
export OTEL_BSP_SCHEDULE_DELAY=500
export OTEL_METRIC_EXPORT_INTERVAL=1000
```

| Variable                         | Value                      | Purpose                                 |
| -------------------------------- | -------------------------- | --------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`    | `http://localhost:4318`    | Kopai collector                         |
| `OTEL_SERVICE_NAME`              | your service               | Identifies the service in telemetry     |
| `OTEL_EXPORTER_OTLP_COMPRESSION` | `gzip`                     | Compresses exports                      |
| `OTEL_RESOURCE_ATTRIBUTES`       | `validation.run_id=<uuid>` | Makes the validation loop deterministic |
| `OTEL_BSP_SCHEDULE_DELAY`        | `500`                      | Span flush interval, ms                 |
| `OTEL_METRIC_EXPORT_INTERVAL`    | `1000`                     | Metric export interval, ms              |

## The run tag

`OTEL_RESOURCE_ATTRIBUTES` is honoured by every OTel SDK and lands on the resource of
every span, log, and metric the process emits. That turns validation from a time-window
guess into an exact query:

```bash
npx @kopai/cli traces search --resource-attr "validation.run_id=$RUN_ID" --json
```

Only this run's data comes back — no stale spans from the previous attempt, no other
services on the same backend. Mint a fresh `$RUN_ID` every time you re-drive after a fix,
so a stale pass can never be mistaken for a fresh one. See `drive-traffic.md`.

You can stack more resource attributes on the same variable, comma-separated:

```bash
export OTEL_RESOURCE_ATTRIBUTES="validation.run_id=$RUN_ID,deployment.environment=local,service.version=$(git rev-parse --short HEAD)"
```

`service.version` is worth setting permanently — it answers "what changed?", which is
half of every incident. See [references/attributes.md](../references/attributes.md).

## Protocol: HTTP only

Kopai accepts OTLP over **HTTP** on port 4318. gRPC (4317) is not supported.

Some SDKs default to gRPC. If you see connection errors, force the protocol:

```bash
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

| SDK     | Default | Action                                          |
| ------- | ------- | ----------------------------------------------- |
| Node.js | HTTP    | None                                            |
| Python  | HTTP    | None                                            |
| Go      | gRPC    | Set `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf` |
| Java    | gRPC    | Set `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf` |
| .NET    | HTTP    | None                                            |
| Rust    | HTTP    | None                                            |

## Compression

Kopai accepts gzip-compressed OTLP. Most OpenTelemetry SDKs send uncompressed by
default, and gzip makes exports several times smaller, which matters most on slow links
to Kopai Cloud. `OTEL_EXPORTER_OTLP_COMPRESSION=gzip` turns it on, but not every setup
reads it:

| SDK                             | Action                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js, Python, Go, Java, .NET | None. The variable works                                                                                                                                                        |
| Next.js with `@vercel/otel`     | `@vercel/otel` ignores the variable. Use the manual SDK approach in `lang-nextjs.md` if you need gzip                                                                           |
| Ruby                            | None. The variable works for traces; the logs and metrics exporters already default to gzip                                                                                     |
| Erlang/Elixir                   | None for traces. The logs and metrics in `lang-erlang.md` are plain HTTP posts and stay uncompressed                                                                            |
| Rust                            | Enable the `gzip-http` feature on `opentelemetry-otlp` (0.31 or later). Without it the exporter's `build()` returns an error and the app panics at startup                      |
| PHP                             | `PsrTransportFactory::create()` ignores the variable. Pass `[]` (headers) and `'gzip'` as its 3rd and 4th arguments, as `lang-php.md` does                                      |
| C++                             | Works only if opentelemetry-cpp was built with `OTELCPP_WITH_OTLP_HTTP_COMPRESSION=ON`. Otherwise the SDK logs an error on every export: `unset OTEL_EXPORTER_OTLP_COMPRESSION` |
| Browser                         | Not available. Browser exporters have no environment and do not compress                                                                                                        |

A compression option passed in code overrides the variable, so don't hard-code
`compression: 'none'` (or `:none`).

## Sampling during validation

Leave sampling off while validating. `OTEL_TRACES_SAMPLER=always_on` is the default; if
anything set it otherwise, the assertions in `validate-traces.md` become probabilistic
and stop being a usable gate. Apply production sampling only after the loop is **green** —
see `sampling.md`.

## Reference

https://opentelemetry.io/docs/concepts/sdk-configuration/otlp-exporter-configuration/
