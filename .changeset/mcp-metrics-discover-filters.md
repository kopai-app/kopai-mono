---
"@kopai/mcp": minor
---

`metrics_discover` takes optional filters and a cursor, and answers a large
workspace instead of refusing it. It used to return `result_too_large`
whenever the metric names alone did not fit in 150,000 characters, which on
a workspace of about 860 names or more was every call.

- Arguments, all optional: `service` (an exact `service.name` value),
  `metricType` (exact case), `nameContains` (a substring of the name, ignoring
  ASCII case, with `%`, `_` and `\` matched literally) and `cursor`. Unknown
  keys, empty strings, strings over their caps and a wrongly cased
  `metricType` are `invalid_input`, with the argument as the issue path.
  `null` counts as not sent. The filters run in memory, on the whole listing,
  so every call still reads all of it.
- A listing that fits at one of the existing steps (in full, without
  attribute values, without attributes) is answered as before. With no
  arguments the answer is unchanged, order included.
- With no arguments, a listing that does not fit even without attributes is
  answered with an overview: `overview` rows of `{ service, type, count }`,
  with `omitted: "metrics"`, `metricCount`, `totalRows` and a `note`. It is
  cut in sort order, with `truncated: true`, if it does not fit itself.
- With filters, a listing that does not fit, and every call with `cursor`, is
  answered with one page of a cut list: `metrics` without attributes, sorted
  by name and type, with `omitted: "attributes"`, `truncated: true`, `total`,
  `nextCursor` and a `note`. Paging ends when `nextCursor` is `null`. A call
  with only `cursor` uses the filters the cursor holds.
- A filtered call that matches nothing answers
  `{ metrics: [], total: 0, note }`. Discovery keeps at most 100
  `service.name` values per metric, so when `service` is sent and metrics
  that may be reported by more than 100 services pass the other filters, the
  note counts them and says to call without `service` to list them.

A successful answer can now be an overview or one page of a list. A caller
that reads it, a live page in particular, should check `omitted` and
`truncated`, and follow `nextCursor`.

For hosts:

- `ToolCallEvent` gains `detail` (`full`, `attributeValues`, `attributes`,
  `overview` or `truncated`), set on `ok` `metrics_discover` answers, and
  `rowCount` is the number of metrics or overview rows in the answer.
  `TOOL_CALL_DETAILS`, `ToolCallDetail` and `DISCOVER_ARGUMENT_LIMITS` are
  exported.
- `runMetricsDiscoverTool` takes `(input, ctx)`, as `runQueryTool` does. This
  breaks a direct caller of `runMetricsDiscoverTool(ctx)`: call
  `runMetricsDiscoverTool({}, ctx)` for the previous answer. Arguments are
  now validated, so an unknown key, which the tool used to ignore, is
  `invalid_input`.
- `DISCOVERY_SIZE_REMEDIES` names the filters. It is now returned only when a
  single overview row or metric does not fit on its own, or a page's cursor
  would be above its 16,384-character cap.
