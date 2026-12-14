---
"@kopai/core": patch
"@kopai/clickhouse-datasource": patch
"@kopai/sqlite-datasource": patch
---

A KopaiQuery is answered or refused; it no longer reaches ClickHouse as SQL
the database rejects (KOP-235).

Six query shapes passed validation and then failed in ClickHouse, which the
caller saw as a server error with nothing to repair from. Each is now either
made to work or refused by `validateKopaiQuery` with a message that says what
the column accepts.

Now works:

- A filter on a time column (`Timestamp`, `TimeUnix`, `StartTimeUnix`). A
  number or a digit string is nanoseconds since the Unix epoch, the unit
  result rows carry; `eq`, `neq`, `in` and `notIn` also take an ISO 8601
  date-time string (`"2026-12-01T00:00:00.137Z"`, with or without an offset;
  no zone means UTC). Both backends compile the value from the same parser
  (`kopaiQueryCompiler.parseTimeFilterValue`), so it names the same instant on
  each.
- A string that spells a number against a numeric column
  (`Duration eq "1.5"`), whatever the column's integer type. An integer
  string is compared digit for digit, past the 2^53 a JavaScript number
  holds exactly.
- `AggregationTemporality` filtered by the name rows show
  (`AGGREGATION_TEMPORALITY_DELTA`), including text patterns, on ClickHouse,
  where it is stored as a number.
- A boolean or a number compared to `service.name` on ClickHouse, like any
  other attribute.

Now refused, with the fix in the message:

- A text pattern (`contains`, `notContains`, `startsWith`, `endsWith`) on a
  number, boolean, time or list column.
- A boolean compared to a text or time column; a string that spells no number
  on a numeric column; a string that is neither true nor false on
  `IsMonotonic`; any comparison on a list column (`BucketCounts`,
  `ExplicitBounds` and the like), which only takes null checks.
- A measure alias that is also a dimension of the query, or `bucket_start` in
  a time series: a result row has one key per name.
- On ClickHouse, a measure alias that names a stored column the same query
  reads in a filter, a dimension, the time window or another measure.
  ClickHouse resolves a name to an alias before a column and failed with
  ILLEGAL_AGGREGATION. A measure may still carry the name of the column it
  reads itself (`SUM(Duration) AS Duration`).

Behaviour changes to queries that did not fail:

- A number on a time column was read as seconds by ClickHouse and as
  nanoseconds by SQLite. It is nanoseconds on both. A value that looks like
  epoch seconds or milliseconds is refused rather than compared as
  nanoseconds, and the message says how to convert it.
- A boolean compared to a time column or to `AggregationTemporality`, and
  `in` with strings on a list column, returned an answer with no meaning;
  they are refused.
