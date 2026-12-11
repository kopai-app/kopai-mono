---
"@kopai/core": patch
"@kopai/clickhouse-datasource": patch
"@kopai/sqlite-datasource": patch
---

Two KopaiQuery shapes that passed validation and then failed in the database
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
