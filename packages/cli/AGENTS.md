# Kopai CLI - Agent Guide

Machine-readable documentation for LLM agents.

## Installation

```bash
pnpm add @kopai/cli
# or run via npx
npx @kopai/cli <command>
```

## Configuration

**Default:** `http://localhost:8000`, local Kopai (`@kopai/app`). No token needed.

`kopai login` saves a token and the address `https://api.kopai.app/v2` to `.kopairc` in the current folder. After that, the CLI reads from Kopai Cloud when you run it in that folder. `kopai login --global` writes `~/.kopairc` instead, which covers folders that have no `.kopairc` of their own. `--url` overrides both the default address and the one saved in `.kopairc`.

To persist configuration, create `.kopairc` in current or home directory:

```json
{
  "url": "https://your-kopai-server.com/signals",
  "token": "your-token"
}
```

Or use flags: `--url <url> --token <token>`

## Commands

### Traces

```bash
# Get all spans for a trace
kopai traces get <traceId> --json

# Search traces
kopai traces search --service myapp --limit 100 --json
kopai traces search --span-name "GET /api" --status-code ERROR --json
kopai traces search --timestamp-min 1700000000000000000 --timestamp-max 1700001000000000000 --json
kopai traces search --span-attr key=value --resource-attr service.version=1.0 --json
```

### Logs

```bash
# Search logs
kopai logs search --service myapp --limit 100 --json
kopai logs search --severity-text ERROR --json
kopai logs search --body "exception" --json
kopai logs search --trace-id abc123 --json
kopai logs search --log-attr key=value --json
```

### Metrics

```bash
# Discover available metrics
kopai metrics discover --json

# Search metrics (--type required)
kopai metrics search --type Gauge --name http_requests_total --json
kopai metrics search --type Sum --service myapp --json
kopai metrics search --type Histogram --attr endpoint=/api --json
```

## Output Formats

- `--json` / `-j`: JSON output (default when piped)
- `--table` / `-t`: Table output (default for TTY)

Always use `--json` when parsing output programmatically.

## Exit Codes

| Code | Meaning                    |
| ---- | -------------------------- |
| 0    | Success                    |
| 1    | API/runtime error          |
| 2    | Invalid arguments          |
| 3    | Config error (missing url) |

## Common Flags

| Flag              | Short | Description                       |
| ----------------- | ----- | --------------------------------- |
| `--json`          | `-j`  | JSON output                       |
| `--table`         | `-t`  | Table output                      |
| `--fields <f>`    | `-f`  | Comma-separated fields to include |
| `--limit <n>`     | `-l`  | Max results                       |
| `--timeout <ms>`  |       | Request timeout                   |
| `--config <path>` | `-c`  | Config file path                  |
| `--url <url>`     |       | API base URL                      |
| `--token <token>` |       | Auth token                        |

## Filter Options

Flags marked `(repeatable)` can be specified multiple times; all conditions must match (AND logic).

### Traces Search

- `--trace-id`, `--span-id`, `--parent-span-id`
- `--service` / `-s`, `--span-name`, `--span-kind`, `--status-code`, `--scope`
- `--timestamp-min`, `--timestamp-max` (nanoseconds). Without either, the search covers the last 24 hours (a `--trace-id` lookup is not limited).
- `--duration-min`, `--duration-max` (nanoseconds)
- `--span-attr key=value` (repeatable)
- `--resource-attr key=value` (repeatable)
- `--sort ASC|DESC`

### Logs Search

- `--trace-id`, `--span-id`
- `--service` / `-s`, `--scope`
- `--severity-text`, `--severity-min`, `--severity-max`
- `--body` / `-b` (substring match)
- `--timestamp-min`, `--timestamp-max` (nanoseconds). Without either, the search covers the last 24 hours (a `--trace-id` lookup is not limited).
- `--log-attr key=value` (repeatable)
- `--resource-attr key=value` (repeatable)
- `--scope-attr key=value` (repeatable)
- `--sort ASC|DESC`

### Metrics Search

- `--type` (required): Gauge, Sum, Histogram, ExponentialHistogram, Summary
- `--name` / `-n`, `--service` / `-s`, `--scope`
- `--time-min`, `--time-max` (nanoseconds)
- `--attr` / `-a` key=value (repeatable)
- `--resource-attr key=value` (repeatable)
- `--scope-attr key=value` (repeatable)
- `--sort ASC|DESC`

## Available Fields (--fields)

### Traces (get/search)

`SpanId, TraceId, Timestamp, Duration, ParentSpanId, ServiceName, SpanName, SpanKind, StatusCode, StatusMessage, SpanAttributes, ResourceAttributes, ScopeName, ScopeVersion, TraceState, Events, Links`

### Logs (search)

`Timestamp, TraceId, SpanId, ServiceName, SeverityText, SeverityNumber, Body, LogAttributes, ResourceAttributes, ScopeName, ScopeVersion, ScopeAttributes, TraceFlags`

### Metrics (search)

`TimeUnix, StartTimeUnix, MetricType, MetricName, MetricDescription, MetricUnit, ServiceName, Value, Count, Sum, Min, Max, Attributes, ResourceAttributes, ScopeName, ScopeAttributes, Exemplars, BucketCounts, ExplicitBounds`

### Metrics (discover)

`name, type, unit, description, attributes, resourceAttributes`

### Dashboards

```bash
# Print UI tree component schema
kopai dashboards schema

# Create a dashboard (pipe uiTree JSON via stdin)
echo '{"uiTree":{"root":"s1","elements":{"s1":{"key":"s1","type":"Stack","props":{"direction":"vertical","gap":"md","align":null},"children":[],"parentKey":""}}},"metadata":{}}' | kopai dashboards create --name "My Dashboard" --tree-version "0.5.0" --json
```

## Examples for Agents

```bash
# Find recent errors
kopai traces search --status-code ERROR --limit 10 --json

# Get logs for a specific trace
kopai logs search --trace-id abc123 --json

# List all available metrics
kopai metrics discover --json

# Get CPU metrics
kopai metrics search --type Gauge --name process_cpu_seconds_total --json

# Filter by multiple attributes (repeat flag for each)
kopai traces search --span-attr rpc.system=grpc --span-attr rpc.service=UserService --json

# Select specific fields
kopai traces search --fields TraceId,SpanName,Duration --table
kopai logs search --fields Timestamp,Body,SeverityText --json
kopai metrics discover --fields name,type --table
```
