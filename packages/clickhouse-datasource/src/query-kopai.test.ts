import { describe, it, expect } from "vitest";
import { kopaiQuery, kopaiQueryCompiler } from "@kopai/core";
import { buildKopaiSql } from "./query-kopai.js";

// ---------------------------------------------------------------------------
// Filter compilation tests via the public buildKopaiSql entry point.
// We use a TraceRawQuery scaffold and vary only the filters array.
// compileTimeRange consumes params `tsLo_0` and `tsHi_1`, so filter params
// start at index 2 — assertions use regex patterns to avoid coupling.
// ---------------------------------------------------------------------------

function baseTraceRaw(
  filters: kopaiQuery.TraceRawQuery["filters"]
): kopaiQuery.TraceRawQuery {
  return {
    signal: "traces",
    mode: "raw",
    timeDimension: {
      type: "absolute",
      startTime: "2024-01-01T00:00:00.000Z",
      endTime: "2024-01-02T00:00:00.000Z",
    },
    filters,
  };
}

describe("compileFilter (clickhouse)", () => {
  it("emits string-equality SQL for a string-valued eq leaf", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "SpanName", op: "eq", value: "hello" }])
    );
    expect(sql).toMatch(/`SpanName` = \{s_\d+:String\}/);
    expect(Object.values(params)).toContain("hello");
  });

  it("emits numeric-comparison SQL for a number-valued eq leaf", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "Duration", op: "eq", value: 42 }])
    );
    expect(sql).toMatch(/`Duration` = \{n_\d+:Float64\}/);
    expect(Object.values(params)).toContain(42);
  });

  it("emits boolean-as-string SQL for a boolean-valued eq leaf", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([
        {
          column: { container: "SpanAttributes", key: "feature.enabled" },
          op: "eq",
          value: true,
        },
      ])
    );
    expect(sql).toMatch(
      /SpanAttributes\['feature\.enabled'\] = \{b_\d+:String\}/
    );
    expect(Object.values(params)).toContain("true");
  });

  it("emits AND group for {and:[...]} logical", () => {
    const { sql } = buildKopaiSql(
      baseTraceRaw([
        {
          and: [
            { column: "SpanName", op: "eq", value: "a" },
            { column: "service.name", op: "eq", value: "b" },
          ],
        },
      ])
    );
    expect(sql).toMatch(
      /\(`SpanName` = \{s_\d+:String\} AND `ServiceName` = \{s_\d+:String\}\)/
    );
  });

  it("emits OR group for {or:[...]} logical", () => {
    const { sql } = buildKopaiSql(
      baseTraceRaw([
        {
          or: [
            { column: "SpanName", op: "eq", value: "a" },
            { column: "SpanName", op: "eq", value: "b" },
          ],
        },
      ])
    );
    expect(sql).toMatch(
      /\(`SpanName` = \{s_\d+:String\} OR `SpanName` = \{s_\d+:String\}\)/
    );
  });

  it("emits IN SQL with String element type for string-valued in", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "service.name", op: "in", values: ["x", "y"] }])
    );
    expect(sql).toMatch(/`ServiceName` IN \{sin_\d+:Array\(String\)\}/);
    expect(Object.values(params)).toContainEqual(["x", "y"]);
  });

  it("emits IN SQL with Float64 element type for number-valued in", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "Duration", op: "in", values: [1, 2] }])
    );
    expect(sql).toMatch(/`Duration` IN \{nin_\d+:Array\(Float64\)\}/);
    expect(Object.values(params)).toContainEqual([1, 2]);
  });

  it("emits NOT IN for notIn op", () => {
    const { sql } = buildKopaiSql(
      baseTraceRaw([
        { column: "service.name", op: "notIn", values: ["x", "y"] },
      ])
    );
    expect(sql).toMatch(/`ServiceName` NOT IN \{sin_\d+:Array\(String\)\}/);
  });

  it("emits ILIKE for contains", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "SpanName", op: "contains", value: "abc" }])
    );
    expect(sql).toMatch(/`SpanName` ILIKE \{s_\d+:String\}/);
    expect(Object.values(params)).toContain("%abc%");
  });

  it("emits NOT ILIKE for notContains", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "SpanName", op: "notContains", value: "abc" }])
    );
    expect(sql).toMatch(/`SpanName` NOT ILIKE \{s_\d+:String\}/);
    expect(Object.values(params)).toContain("%abc%");
  });

  it("emits prefix ILIKE for startsWith", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "SpanName", op: "startsWith", value: "abc" }])
    );
    expect(sql).toMatch(/`SpanName` ILIKE \{s_\d+:String\}/);
    expect(Object.values(params)).toContain("abc%");
  });

  it("emits suffix ILIKE for endsWith", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "SpanName", op: "endsWith", value: "abc" }])
    );
    expect(sql).toMatch(/`SpanName` ILIKE \{s_\d+:String\}/);
    expect(Object.values(params)).toContain("%abc");
  });

  it("emits comparator SQL for gt/gte/lt/lte", () => {
    const { sql, params } = buildKopaiSql(
      baseTraceRaw([{ column: "Duration", op: "gt", value: 10 }])
    );
    expect(sql).toMatch(/`Duration` > \{n_\d+:Float64\}/);
    expect(Object.values(params)).toContain(10);
  });

  it("emits empty()/notEmpty() for isNull / isNotNull", () => {
    const { sql: nullSql } = buildKopaiSql(
      baseTraceRaw([{ column: "SpanName", op: "isNull" }])
    );
    expect(nullSql).toContain("empty(`SpanName`)");
    const { sql: notNullSql } = buildKopaiSql(
      baseTraceRaw([{ column: "SpanName", op: "isNotNull" }])
    );
    expect(notNullSql).toContain("notEmpty(`SpanName`)");
  });

  // ClickHouse refuses empty()/notEmpty() on a DateTime64 or a number with
  // ILLEGAL_TYPE_OF_ARGUMENT. These columns are never null, so the check is
  // a constant.
  it("emits a constant for isNull / isNotNull on a time or numeric column (KOP-235)", () => {
    for (const column of ["Timestamp", "Duration"] as const) {
      const { sql: nullSql } = buildKopaiSql(
        baseTraceRaw([{ column, op: "isNull" }])
      );
      expect(nullSql).toContain(" AND 1=0");
      expect(nullSql).not.toContain("empty(");
      const { sql: notNullSql } = buildKopaiSql(
        baseTraceRaw([{ column, op: "isNotNull" }])
      );
      expect(notNullSql).toContain(" AND 1=1");
      expect(notNullSql).not.toContain("notEmpty(");
    }
  });
});

// ---------------------------------------------------------------------------
// Null checks: every structural column is placed (KOP-235)
//
// empty()/notEmpty() take a String or an Array. The builder keeps its own
// list of the columns that are neither, and a column missing from it compiles
// to SQL ClickHouse rejects. The lists below say how each column core exposes
// should compile; a column added to core fails here until it is placed, and
// datasource-query-six.test.ts runs the same checks against ClickHouse, which
// is what tells a wrong placement from a right one.
// ---------------------------------------------------------------------------

const NULL_CHECK_PLACEMENT = {
  traces: {
    emptyCall: [
      "SpanId",
      "TraceId",
      "ParentSpanId",
      "SpanKind",
      "SpanName",
      "StatusCode",
      "StatusMessage",
      "TraceState",
      "ScopeName",
      "ScopeVersion",
    ],
    constant: ["Timestamp", "Duration"],
  },
  logs: {
    emptyCall: [
      "Body",
      "EventName",
      "SeverityText",
      "SpanId",
      "TraceId",
      "ScopeName",
      "ScopeVersion",
      "ScopeSchemaUrl",
      "ResourceSchemaUrl",
    ],
    constant: ["Timestamp", "SeverityNumber", "TraceFlags"],
  },
  metrics: {
    emptyCall: [
      "MetricName",
      "MetricDescription",
      "MetricUnit",
      "ScopeName",
      "ScopeVersion",
      "ScopeSchemaUrl",
      "ResourceSchemaUrl",
      "BucketCounts",
      "ExplicitBounds",
      "PositiveBucketCounts",
      "NegativeBucketCounts",
      "ValueAtQuantiles.Quantile",
      "ValueAtQuantiles.Value",
    ],
    constant: [
      "TimeUnix",
      "StartTimeUnix",
      "Value",
      "Count",
      "Sum",
      "Min",
      "Max",
      "AggregationTemporality",
      "IsMonotonic",
      "Flags",
      "Scale",
      "ZeroCount",
      "PositiveOffset",
      "NegativeOffset",
    ],
  },
} as const;

describe("null checks place every structural column (clickhouse, KOP-235)", () => {
  const signals = ["traces", "logs", "metrics"] as const;

  function nullCheckSql(
    signal: (typeof signals)[number],
    column: string,
    op: "isNull" | "isNotNull"
  ): string {
    // MetricType is the table, not a column: the pin is stripped from WHERE.
    const pin =
      signal === "metrics"
        ? [{ column: "MetricType", op: "eq", value: "Sum" }]
        : [];
    const q = kopaiQuery.KopaiQuery.parse({
      signal,
      mode: "raw",
      timeDimension: { type: "relative", lookback: "1h" },
      filters: [...pin, { column, op }],
    });
    return buildKopaiSql(q).sql;
  }

  it.each(signals)(
    "%s: the lists cover core's structural columns",
    (signal) => {
      const placed = [
        ...NULL_CHECK_PLACEMENT[signal].emptyCall,
        ...NULL_CHECK_PLACEMENT[signal].constant,
      ];
      const expected = kopaiQueryCompiler
        .allStructuralColumns(signal)
        .filter((c) => c !== "MetricType");
      expect([...placed].sort()).toEqual([...expected].sort());
    }
  );

  it.each(signals)(
    "%s: String and Array columns compile to empty()",
    (signal) => {
      for (const column of NULL_CHECK_PLACEMENT[signal].emptyCall) {
        expect(nullCheckSql(signal, column, "isNull")).toContain(
          `empty(\`${column}\`)`
        );
        expect(nullCheckSql(signal, column, "isNotNull")).toContain(
          `notEmpty(\`${column}\`)`
        );
      }
    }
  );

  it.each(signals)(
    "%s: time, numeric and Bool columns compile to a constant",
    (signal) => {
      for (const column of NULL_CHECK_PLACEMENT[signal].constant) {
        const nullSql = nullCheckSql(signal, column, "isNull");
        expect(nullSql).toContain(" AND 1=0");
        expect(nullSql).not.toContain("empty(");
        const notNullSql = nullCheckSql(signal, column, "isNotNull");
        expect(notNullSql).toContain(" AND 1=1");
        expect(notNullSql).not.toContain("notEmpty(");
      }
    }
  );
});

// ---------------------------------------------------------------------------
// Cross-backend AND/OR matrix test.
// Same nested shape as packages/sqlite-datasource/src/query-builder.test.ts
// — keep both in sync so a parenthesization regression on either backend is
// caught.
//
// Shape:  AND[ OR[ leaf, leaf ], OR[ leaf, leaf, leaf ], leaf ]
// Mixes:  eq (string), gt (number), contains, isNull, in, attr-ref eq
// ---------------------------------------------------------------------------

describe("compileFilter (clickhouse) — nested AND/OR matrix", () => {
  const matrixFilter: kopaiQuery.TraceRawQuery["filters"] = [
    {
      and: [
        {
          or: [
            { column: "SpanName", op: "eq", value: "checkout" },
            { column: "SpanName", op: "contains", value: "pay" },
          ],
        },
        {
          or: [
            { column: "Duration", op: "gt", value: 1000 },
            {
              column: { container: "SpanAttributes", key: "http.status_code" },
              op: "eq",
              value: 500,
            },
            { column: "StatusMessage", op: "isNull" },
          ],
        },
        {
          column: "TraceId",
          op: "in",
          values: ["t1", "t2"],
        },
      ],
    },
  ];

  it("preserves AND-of-ORs parenthesization across nested mixed-op leaves", () => {
    const { sql } = buildKopaiSql(baseTraceRaw(matrixFilter));

    // Outer AND group + two inner OR groups + a flat IN leaf. Asserted with
    // regexes so the param names (which include a monotonic counter) don't
    // couple the test to numbering.
    expect(sql).toMatch(
      /\(\(`SpanName` = \{s_\d+:String\} OR `SpanName` ILIKE \{s_\d+:String\}\) AND \(`Duration` > \{n_\d+:Float64\} OR toFloat64OrNull\(SpanAttributes\['http\.status_code'\]\) = \{n_\d+:Float64\} OR empty\(`StatusMessage`\)\) AND `TraceId` IN \{sin_\d+:Array\(String\)\}\)/
    );
  });

  it("binds one parameter per leaf value", () => {
    const { params } = buildKopaiSql(baseTraceRaw(matrixFilter));
    const values = Object.values(params);
    expect(values).toContain("checkout");
    expect(values).toContain("%pay%");
    expect(values).toContain(1000);
    // Number-valued eq on an attribute ref still binds as Float64 (the
    // value-typed leaf, not the storage-typed cell).
    expect(values).toContain(500);
    expect(values).toContainEqual(["t1", "t2"]);
  });
});

// ---------------------------------------------------------------------------
// Aggregate-mode test scaffolding
// ---------------------------------------------------------------------------

function baseTraceAggregate(
  overrides: Partial<kopaiQuery.TraceAggregateQuery> = {}
): kopaiQuery.TraceAggregateQuery {
  return {
    signal: "traces",
    mode: "aggregate",
    measures: [{ op: "COUNT", as: "c" }],
    timeDimension: {
      type: "absolute",
      startTime: "2024-01-01T00:00:00.000Z",
      endTime: "2024-01-02T00:00:00.000Z",
    },
    output: { type: "summary" },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Single-element AND/OR groups
// ---------------------------------------------------------------------------

describe("compileFilter (clickhouse) — single-element AND/OR groups", () => {
  it("wraps a single-element AND in its own paren group", () => {
    const { sql } = buildKopaiSql(
      baseTraceRaw([{ and: [{ column: "SpanName", op: "eq", value: "x" }] }])
    );
    expect(sql).toMatch(/\(`SpanName` = \{s_\d+:String\}\)/);
  });

  it("wraps a single-element OR in its own paren group", () => {
    const { sql } = buildKopaiSql(
      baseTraceRaw([{ or: [{ column: "SpanName", op: "eq", value: "x" }] }])
    );
    expect(sql).toMatch(/\(`SpanName` = \{s_\d+:String\}\)/);
  });
});

// ---------------------------------------------------------------------------
// Attribute refs across query slots
// (P1 gap: previously only tested inside filters)
// ---------------------------------------------------------------------------

describe("attribute refs across query slots (clickhouse)", () => {
  it("compiles attr-ref dimensions to Map() lookup + dotted alias", () => {
    const { sql } = buildKopaiSql(
      baseTraceAggregate({
        dimensions: [{ container: "SpanAttributes", key: "http.route" }],
      })
    );
    expect(sql).toContain(
      "SpanAttributes['http.route'] AS `SpanAttributes.http.route`"
    );
    expect(sql).toContain("GROUP BY SpanAttributes['http.route']");
  });

  it("accepts an attribute dimension key with characters outside the identifier allowlist (M3)", () => {
    // OTel attribute keys can contain '/', spaces, etc. The SELECT alias must
    // be backtick-escaped rather than allowlisted, so grouping by such a key
    // succeeds (parity with SQLite) instead of throwing a 400.
    const { sql } = buildKopaiSql(
      baseTraceAggregate({
        dimensions: [{ container: "SpanAttributes", key: "k8s/node name" }],
      })
    );
    expect(sql).toContain("SpanAttributes['k8s/node name']");
    expect(sql).toContain("AS `SpanAttributes.k8s/node name`");
  });

  it("compiles attr-ref COUNT_DISTINCT to uniq(Map())", () => {
    const { sql } = buildKopaiSql(
      baseTraceAggregate({
        measures: [
          {
            op: "COUNT_DISTINCT",
            column: { container: "SpanAttributes", key: "user.id" },
            as: "distinct_users",
          },
        ],
      })
    );
    // nullIf maps a missing key (Map default "") and empty values to NULL,
    // which uniq() ignores — matching SQLite's COUNT(DISTINCT NULLIF(...))
    // so distinct counts agree across backends.
    expect(sql).toContain(
      "uniq(nullIf(SpanAttributes['user.id'], '')) AS `distinct_users`"
    );
  });

  it("compiles attr-ref SUM measure with numeric cast", () => {
    // Attribute-Map values are strings; the backend wraps in toFloat64OrNull
    // for numeric aggregations.
    const { sql } = buildKopaiSql(
      baseTraceAggregate({
        measures: [
          {
            op: "SUM",
            column: { container: "SpanAttributes", key: "bytes.sent" },
            as: "total_bytes",
          },
        ],
      })
    );
    expect(sql).toContain(
      "sum(toFloat64OrNull(SpanAttributes['bytes.sent'])) AS `total_bytes`"
    );
  });

  it("compiles attr-ref orderBy column in aggregate mode", () => {
    const { sql } = buildKopaiSql(
      baseTraceAggregate({
        dimensions: [{ container: "SpanAttributes", key: "http.route" }],
        orderBy: [
          {
            type: "dimension",
            column: { container: "SpanAttributes", key: "http.route" },
            direction: "desc",
          },
        ],
      })
    );
    expect(sql).toContain("ORDER BY SpanAttributes['http.route'] DESC");
  });

  it("compiles attr-ref orderBy column in raw mode", () => {
    const { sql } = buildKopaiSql({
      signal: "traces",
      mode: "raw",
      timeDimension: {
        type: "absolute",
        startTime: "2024-01-01T00:00:00.000Z",
        endTime: "2024-01-02T00:00:00.000Z",
      },
      orderBy: [
        {
          type: "dimension",
          column: { container: "SpanAttributes", key: "request.id" },
          direction: "asc",
        },
      ],
    });
    expect(sql).toContain("ORDER BY SpanAttributes['request.id'] ASC");
  });
});

// ---------------------------------------------------------------------------
// Percentile measure ops (P50 – P999)
// (P1 gap: previously only P50/P95/P999 spot-checked)
// ---------------------------------------------------------------------------

describe("percentile measures (clickhouse)", () => {
  const quantiles: ReadonlyArray<[kopaiQuery.NumericOp, string]> = [
    ["P50", "0.5"],
    ["P75", "0.75"],
    ["P90", "0.9"],
    ["P95", "0.95"],
    ["P99", "0.99"],
    ["P999", "0.999"],
  ];

  // Deterministic sampling (KOP-70): the same rows always give the same
  // percentile, so an alert and a later diagnosis agree.
  it.each(quantiles)("compiles %s to quantileDeterministic(%s)", (op, q) => {
    const { sql } = buildKopaiSql(
      baseTraceAggregate({
        measures: [{ op, column: "Duration", as: "p" }],
      })
    );
    expect(sql).toContain(
      `quantileDeterministic(${q})(\`Duration\`, cityHash64(TraceId, SpanId)) AS \`p\``
    );
    expect(sql).not.toMatch(/\bquantile\(/);
  });

  it("hashes the raw cursor's log row identity", () => {
    const { sql } = buildKopaiSql({
      signal: "logs",
      mode: "aggregate",
      measures: [{ op: "P95", column: "SeverityNumber", as: "p" }],
      timeDimension: { type: "relative", lookback: "1h" },
      output: { type: "summary" },
    });
    expect(sql).toContain(
      "quantileDeterministic(0.95)(`SeverityNumber`, sipHash64(Timestamp, Body, ServiceName, TraceId, SpanId))"
    );
  });

  it("hashes the metric series identity and time, not the cursor hash", () => {
    const { sql } = buildKopaiSql({
      signal: "metrics",
      mode: "aggregate",
      measures: [{ op: "P95", column: "Value", as: "p" }],
      filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
      timeDimension: { type: "relative", lookback: "1h" },
      output: { type: "summary" },
    });
    expect(sql).toContain(
      "quantileDeterministic(0.95)(`Value`, sipHash64(sipHash64(MetricName, MetricUnit, ScopeName, ScopeVersion, toString(ResourceAttributes), toString(Attributes)), TimeUnix))"
    );
  });
});

// ---------------------------------------------------------------------------
// HAVING — all 6 comparator ops
// (P1 gap: previously only gt tested via integration tests)
// ---------------------------------------------------------------------------

describe("HAVING clause (clickhouse)", () => {
  const havingOps: ReadonlyArray<[kopaiQuery.HavingExpr["op"], string]> = [
    ["eq", "="],
    ["neq", "<>"],
    ["gt", ">"],
    ["gte", ">="],
    ["lt", "<"],
    ["lte", "<="],
  ];

  it.each(havingOps)(
    "emits HAVING %s as %s for measure aliases",
    (op, sqlOp) => {
      const { sql } = buildKopaiSql(
        baseTraceAggregate({ havings: [{ measure: "c", op, value: 10 }] })
      );
      expect(sql).toMatch(
        new RegExp(`HAVING \`c\` ${escapeRegex(sqlOp)} \\{hv_\\d+:Float64\\}`)
      );
    }
  );

  it("joins multiple HAVING clauses with AND", () => {
    const { sql } = buildKopaiSql(
      baseTraceAggregate({
        havings: [
          { measure: "c", op: "gt", value: 1 },
          { measure: "c", op: "lt", value: 100 },
        ],
      })
    );
    expect(sql).toMatch(
      /HAVING `c` > \{hv_\d+:Float64\} AND `c` < \{hv_\d+:Float64\}/
    );
  });
});

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("buildKopaiSql raw mode without dimensions", () => {
  it("builds a TraceRawQuery with no dimensions field", () => {
    const { sql } = buildKopaiSql({
      signal: "traces",
      mode: "raw",
      timeDimension: { type: "relative", lookback: "1h" },
    });
    // Selects the full TRACE_RAW_SELECT list — sanity check a few cols.
    expect(sql).toContain("FROM otel_traces");
    expect(sql).toContain("Timestamp");
    expect(sql).toContain("SpanId");
    expect(sql).toContain("SpanAttributes");
  });
});

// ---------------------------------------------------------------------------
// Cursor parsing — errors must surface as KopaiQueryValidationError so the
// API error handler maps them to 400 (Invalid query) instead of 500
// (Internal server error). Mirrors the SQLite behaviour for parity.
// ---------------------------------------------------------------------------

describe("cursor parsing (clickhouse)", () => {
  const baseTimeDim: kopaiQuery.TraceRawQuery["timeDimension"] = {
    type: "absolute",
    startTime: "2024-01-01T00:00:00.000Z",
    endTime: "2024-01-02T00:00:00.000Z",
  };

  it("throws KopaiQueryValidationError when separator is missing", () => {
    expect(() =>
      buildKopaiSql({
        signal: "traces",
        mode: "raw",
        timeDimension: baseTimeDim,
        cursor: "no-separator-here",
      })
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });

  it("throws KopaiQueryValidationError when timestamp is non-numeric", () => {
    expect(() =>
      buildKopaiSql({
        signal: "traces",
        mode: "raw",
        timeDimension: baseTimeDim,
        cursor: "not-a-number:abc",
      })
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });

  it("accepts a well-formed cursor with the ':' separator", () => {
    const { sql, params } = buildKopaiSql({
      signal: "traces",
      mode: "raw",
      timeDimension: baseTimeDim,
      cursor: "1704067200000000000:span-abc",
    });
    expect(sql).toMatch(
      /Timestamp < \{curTs_\d+:DateTime64\(9\)\} OR \(Timestamp = \{curTs_\d+:DateTime64\(9\)\} AND SpanId < \{curId_\d+:String\}\)/
    );
    expect(Object.values(params)).toContain("span-abc");
  });

  // For logs and metrics the cursor id is bound as `{curHash:UInt64}` against
  // a `sipHash64(...)` predicate. Letting a non-numeric value through to the
  // server produces a CH parse error (500). Reject upfront with a 400.
  it("rejects logs cursor with a non-numeric id (must be UInt64)", () => {
    expect(() =>
      buildKopaiSql({
        signal: "logs",
        mode: "raw",
        timeDimension: baseTimeDim,
        cursor: "1704067200000000000:not-a-number",
      })
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });

  it("rejects metrics cursor with a non-numeric id (must be UInt64)", () => {
    expect(() =>
      buildKopaiSql({
        signal: "metrics",
        mode: "raw",
        timeDimension: baseTimeDim,
        filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
        cursor: "1704067200000000000:not-a-number",
      })
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });

  // The cursor predicate is built against the time column (Timestamp/TimeUnix)
  // and the structural tiebreaker (SpanId / row hash). If the user-specified
  // primary sort is anything else, the predicate and the ORDER BY disagree and
  // pagination skips or repeats rows. Reject the combination explicitly.
  it("rejects cursor when primary orderBy is not the time column", () => {
    expect(() =>
      buildKopaiSql({
        signal: "traces",
        mode: "raw",
        timeDimension: baseTimeDim,
        orderBy: [{ type: "dimension", column: "Duration", direction: "desc" }],
        cursor: "1704067200000000000:span-abc",
      })
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });

  it("accepts cursor when primary orderBy IS the time column", () => {
    const { sql } = buildKopaiSql({
      signal: "traces",
      mode: "raw",
      timeDimension: baseTimeDim,
      orderBy: [{ type: "dimension", column: "Timestamp", direction: "asc" }],
      cursor: "1704067200000000000:span-abc",
    });
    expect(sql).toContain("Timestamp >");
  });

  // H1: the keyset predicate resumes on (timeColumn, tiebreaker) only. A
  // secondary sort key after the time column makes ORDER BY disagree with the
  // predicate and silently skips/repeats rows — reject it even though the
  // primary key IS the time column.
  it("rejects cursor when a secondary (non-time) sort key is present", () => {
    expect(() =>
      buildKopaiSql({
        signal: "traces",
        mode: "raw",
        timeDimension: baseTimeDim,
        orderBy: [
          { type: "dimension", column: "Timestamp", direction: "desc" },
          { type: "dimension", column: "Duration", direction: "desc" },
        ],
        cursor: "1704067200000000000:span-abc",
      })
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });
});

describe("ORDER BY tiebreaker (clickhouse)", () => {
  const baseTimeDim: kopaiQuery.TraceRawQuery["timeDimension"] = {
    type: "absolute",
    startTime: "2024-01-01T00:00:00.000Z",
    endTime: "2024-01-02T00:00:00.000Z",
  };

  // H1: ensureTiebreaker must append the SpanId tiebreaker even when the
  // ORDER BY contains ParentSpanId — a substring match wrongly treats
  // "parentspanid" as already containing "spanid" and drops the tiebreaker,
  // leaving a non-unique, non-deterministic sort.
  it("appends the SpanId tiebreaker when ordering by ParentSpanId", () => {
    const { sql } = buildKopaiSql({
      signal: "traces",
      mode: "raw",
      timeDimension: baseTimeDim,
      orderBy: [
        { type: "dimension", column: "Timestamp", direction: "desc" },
        { type: "dimension", column: "ParentSpanId", direction: "desc" },
      ],
    });
    expect(sql).toContain("ParentSpanId");
    expect(sql).toMatch(/,\s*SpanId DESC/);
  });

  it("does not duplicate the SpanId tiebreaker when already sorting by SpanId", () => {
    const { sql } = buildKopaiSql({
      signal: "traces",
      mode: "raw",
      timeDimension: baseTimeDim,
      orderBy: [{ type: "dimension", column: "SpanId", direction: "desc" }],
    });
    // Exactly one SpanId sort token (no "SpanId DESC, SpanId DESC").
    expect(sql).not.toMatch(/SpanId DESC,\s*SpanId DESC/);
  });

  it("rejects cursor id exceeding UInt64 max for non-trace signals", () => {
    // 2^64 — one above the UInt64 range. Without an explicit check the
    // numeric string passes through to CH and fails at execution.
    const beyondU64 = "18446744073709551616";
    expect(() =>
      buildKopaiSql({
        signal: "logs",
        mode: "raw",
        timeDimension: baseTimeDim,
        cursor: `1704067200000000000:${beyondU64}`,
      })
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });
});

// ---------------------------------------------------------------------------
// MetricType placement — must be at top level (AND). Inside an OR the SQL
// builder cannot pick a per-type table, and would otherwise emit invalid SQL
// referencing a non-existent column on the chosen table. The compiler-level
// validator rejects this case as ambiguous; the SQL builder duplicates the
// check so direct callers (e.g. these tests) hit the same error class.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// MetricType outside the pinning filter (KOP-235)
//
// No metric table has a MetricType column: the table is the type. A MetricType
// dimension used to be sent as a column and ClickHouse answered
// UNKNOWN_IDENTIFIER. It reads as the pinned type instead.
// ---------------------------------------------------------------------------

describe("MetricType as a dimension or sort key (clickhouse, KOP-235)", () => {
  const timeDimension = { type: "relative", lookback: "1h" } as const;
  const pinSum = { column: "MetricType", op: "eq", value: "Sum" } as const;

  it("selects and groups by the pinned type as a literal", () => {
    const { sql } = buildKopaiSql({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricName", "MetricType"],
      measures: [{ op: "COUNT", as: "n" }],
      filters: [pinSum],
      timeDimension,
      output: { type: "summary" },
    });
    expect(sql).toContain("'Sum' AS `MetricType`");
    expect(sql).toContain("GROUP BY `MetricName`, 'Sum'");
    expect(sql).not.toContain("`MetricType` AS");
    expect(sql).toContain("FROM otel_metrics_sum");
  });

  it("uses the type the filter pinned, whichever it is", () => {
    const { sql } = buildKopaiSql({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricType"],
      measures: [{ op: "COUNT", as: "n" }],
      filters: [{ column: "MetricType", op: "in", values: ["Histogram"] }],
      timeDimension,
      output: { type: "timeSeries", granularity: "5m" },
    });
    expect(sql).toContain("'Histogram' AS `MetricType`");
    expect(sql).toContain("FROM otel_metrics_histogram");
  });

  it("does the same on the staged path (INCREASE)", () => {
    const { sql } = buildKopaiSql({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricName", "MetricType"],
      measures: [{ op: "INCREASE", column: "Value", as: "inc" }],
      filters: [pinSum, { column: "IsMonotonic", op: "eq", value: true }],
      timeDimension,
      output: { type: "summary" },
    });
    expect(sql).toContain("'Sum' AS `$d1`");
    expect(sql).toContain("`$d1` AS `MetricType`");
    // The row stage is the one that reads the table: the name must not
    // reach it. Later stages know it only as a result key.
    const rowStage = sql.slice(0, sql.indexOf("`$s` AS ("));
    expect(rowStage).toContain("FROM otel_metrics_sum");
    expect(rowStage).not.toContain("MetricType");
  });

  it("drops a MetricType sort key from an aggregate, keeping the others", () => {
    const { sql } = buildKopaiSql({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricName", "MetricType"],
      measures: [{ op: "COUNT", as: "n" }],
      filters: [pinSum],
      orderBy: [
        { type: "dimension", column: "MetricType", direction: "asc" },
        { type: "dimension", column: "MetricName", direction: "desc" },
      ],
      timeDimension,
      output: { type: "summary" },
    });
    expect(sql).toContain("ORDER BY `MetricName` DESC");
    expect(sql).not.toMatch(/ORDER BY[^\n]*MetricType/);
  });

  it("compiles a raw query sorted by MetricType as if it were not sorted", () => {
    // An absolute window, so both statements carry the same time bounds.
    const window = {
      type: "absolute",
      startTime: "2024-01-01T00:00:00.000Z",
      endTime: "2024-01-02T00:00:00.000Z",
    } as const;
    const unsorted = buildKopaiSql({
      signal: "metrics",
      mode: "raw",
      filters: [pinSum],
      timeDimension: window,
    });
    const sorted = buildKopaiSql({
      signal: "metrics",
      mode: "raw",
      filters: [pinSum],
      timeDimension: window,
      orderBy: [{ type: "dimension", column: "MetricType", direction: "asc" }],
    });
    expect(sorted.sql).toBe(unsorted.sql);
    expect(sorted.sql).not.toContain("MetricType");
  });

  it("lets a cursor through when MetricType is the only sort key", () => {
    // Without the drop this is "a non-time sort key" and the cursor check
    // refuses it.
    const { sql } = buildKopaiSql({
      signal: "metrics",
      mode: "raw",
      filters: [pinSum],
      timeDimension,
      orderBy: [{ type: "dimension", column: "MetricType", direction: "desc" }],
      cursor: "1704067200000000000:42",
    });
    expect(sql).toContain("ORDER BY TimeUnix DESC, _rowHash DESC");
  });
});

describe("metric type placement (clickhouse)", () => {
  it("rejects MetricType inside an OR branch with KopaiQueryValidationError", () => {
    expect(() =>
      buildKopaiSql({
        signal: "metrics",
        mode: "raw",
        timeDimension: { type: "relative", lookback: "1h" },
        filters: [
          {
            or: [
              { column: "MetricType", op: "eq", value: "Gauge" },
              { column: "MetricType", op: "eq", value: "Sum" },
            ],
          },
        ],
      } as unknown as kopaiQuery.KopaiQuery)
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });

  it("rejects raw-mode measure-typed orderBy with KopaiQueryValidationError", () => {
    // Defensive: the compiler-level validator also rejects this, but the
    // SQL builder must surface KopaiQueryValidationError (not plain Error)
    // so direct callers get a 400, not 500.
    expect(() =>
      buildKopaiSql({
        signal: "traces",
        mode: "raw",
        timeDimension: { type: "relative", lookback: "1h" },
        orderBy: [{ type: "measure", alias: "n", direction: "desc" }],
      } as unknown as kopaiQuery.KopaiQuery)
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });

  it("rejects MetricType nested deep inside an OR branch", () => {
    expect(() =>
      buildKopaiSql({
        signal: "metrics",
        mode: "raw",
        timeDimension: { type: "relative", lookback: "1h" },
        filters: [
          {
            or: [
              {
                and: [{ column: "MetricType", op: "eq", value: "Gauge" }],
              },
            ],
          },
        ],
      } as unknown as kopaiQuery.KopaiQuery)
    ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });
});

describe("empty logical group fallback (clickhouse)", () => {
  // Zod enforces .min(1) on and/or arrays, so an empty group is unreachable
  // through the validated API. buildKopaiSql is called directly here, so cover
  // its defensive 1=1 fallback to guard against a regression (or a future
  // relaxation of the min(1) constraint).
  it("emits 1=1 for an empty and-group", () => {
    const { sql } = buildKopaiSql(
      baseTraceRaw([
        { and: [] },
      ] as unknown as kopaiQuery.TraceRawQuery["filters"])
    );
    expect(sql).toContain("1=1");
  });

  it("emits 1=1 for an empty or-group", () => {
    const { sql } = buildKopaiSql(
      baseTraceRaw([
        { or: [] },
      ] as unknown as kopaiQuery.TraceRawQuery["filters"])
    );
    expect(sql).toContain("1=1");
  });
});

// ---------------------------------------------------------------------------
// Filter values read for the column they are compared to (KOP-235)
//
// ClickHouse parses a String parameter into the column's exact type, so a
// value has to be sent as the type the column holds. The database-backed
// tests in datasource-query-six.test.ts run these shapes; here the SQL text.
// ---------------------------------------------------------------------------

describe("filters on typed columns (clickhouse, KOP-235)", () => {
  const timeDimension = { type: "relative", lookback: "1h" } as const;
  const pinSum = { column: "MetricType", op: "eq", value: "Sum" } as const;
  const sumRaw = (
    filter: NonNullable<kopaiQuery.MetricRawQuery["filters"]>[number]
  ) =>
    buildKopaiSql({
      signal: "metrics",
      mode: "raw",
      filters: [pinSum, filter],
      timeDimension,
    });

  describe("a time column", () => {
    it("binds nanoseconds as a DateTime64(9) in UTC", () => {
      const { sql, params } = buildKopaiSql(
        baseTraceRaw([
          { column: "Timestamp", op: "gte", value: 1704067201000000000 },
        ])
      );
      expect(sql).toMatch(/`Timestamp` >= \{t_\d+:DateTime64\(9, 'UTC'\)\}/);
      expect(sql).not.toContain("Float64");
      expect(Object.values(params)).toContain("2024-01-01 00:00:01.000000000");
    });

    it("keeps every digit of a nanosecond string", () => {
      const { sql, params } = buildKopaiSql(
        baseTraceRaw([
          { column: "Timestamp", op: "eq", value: "1704067201123456789" },
        ])
      );
      expect(sql).toMatch(/`Timestamp` = \{t_\d+:DateTime64\(9, 'UTC'\)\}/);
      expect(Object.values(params)).toContain("2024-01-01 00:00:01.123456789");
    });

    it("reads an ISO 8601 date-time, with or without an offset", () => {
      for (const value of [
        "2024-01-01T00:00:01.5Z",
        "2024-01-01T01:00:01.5+01:00",
        "2024-01-01 00:00:01.5",
      ]) {
        const { sql, params } = buildKopaiSql(
          baseTraceRaw([{ column: "Timestamp", op: "neq", value }])
        );
        expect(sql).toMatch(/`Timestamp` <> \{t_\d+:DateTime64\(9, 'UTC'\)\}/);
        expect(Object.values(params), value).toContain(
          "2024-01-01 00:00:01.500000000"
        );
      }
    });

    it("gives each value of in / notIn its own parameter", () => {
      const { sql, params } = buildKopaiSql(
        baseTraceRaw([
          {
            column: "Timestamp",
            op: "notIn",
            values: ["2024-01-01T00:00:01Z", "1704067202000000000"],
          },
        ])
      );
      expect(sql).toMatch(
        /`Timestamp` NOT IN \(\{t_\d+:DateTime64\(9, 'UTC'\)\}, \{t_\d+:DateTime64\(9, 'UTC'\)\}\)/
      );
      expect(Object.values(params)).toEqual(
        expect.arrayContaining([
          "2024-01-01 00:00:01.000000000",
          "2024-01-01 00:00:02.000000000",
        ])
      );
    });

    it("covers the metric time columns", () => {
      const { sql } = sumRaw({ column: "StartTimeUnix", op: "gt", value: 0 });
      expect(sql).toMatch(/`StartTimeUnix` > \{t_\d+:DateTime64\(9, 'UTC'\)\}/);
    });

    it("refuses what is not an instant when the validator was skipped", () => {
      expect(() =>
        buildKopaiSql(
          baseTraceRaw([{ column: "Timestamp", op: "gte", value: 1704067201 }])
        )
      ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
      expect(() =>
        buildKopaiSql(
          baseTraceRaw([{ column: "Timestamp", op: "eq", value: true }])
        )
      ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
    });
  });

  describe("a numeric column", () => {
    it("binds a string that spells a number as that number", () => {
      const { sql, params } = buildKopaiSql(
        baseTraceRaw([{ column: "Duration", op: "eq", value: "1.5" }])
      );
      expect(sql).toMatch(/`Duration` = \{n_\d+:Float64\}/);
      expect(Object.values(params)).toContain(1.5);
      expect(Object.values(params)).not.toContain("1.5");
    });

    it("binds an integer whole, as UInt64 or Int64", () => {
      // A Float64 would round 2^53 + 1; a String would be parsed into the
      // column's own type, which refuses "007" and wraps 2^64 round to 0.
      const cases = [
        ["9007199254740993", "UInt64", "9007199254740993"],
        ["007", "UInt64", "7"],
        ["18446744073709551615", "UInt64", "18446744073709551615"],
        ["-5", "Int64", "-5"],
        ["-9223372036854775808", "Int64", "-9223372036854775808"],
      ] as const;
      for (const [value, type, bound] of cases) {
        const { sql, params } = buildKopaiSql(
          baseTraceRaw([{ column: "Duration", op: "eq", value }])
        );
        expect(sql, value).toContain(`\`Duration\` = {n_`);
        expect(sql, value).toMatch(new RegExp(`\\{n_\\d+:${type}\\}`));
        expect(Object.values(params), value).toContain(bound);
      }
    });

    it("binds an integer no 64-bit type holds as a Float64", () => {
      const { sql, params } = buildKopaiSql(
        baseTraceRaw([
          { column: "Duration", op: "neq", value: "18446744073709551616" },
        ])
      );
      expect(sql).toMatch(/`Duration` <> \{n_\d+:Float64\}/);
      expect(Object.values(params)).toContain(18446744073709551616);
    });

    it("gives each string of a list its own typed parameter", () => {
      const { sql, params } = buildKopaiSql(
        baseTraceRaw([
          { column: "Duration", op: "notIn", values: ["1", "2e3", "-4"] },
        ])
      );
      expect(sql).toMatch(
        /`Duration` NOT IN \(\{n_\d+:UInt64\}, \{n_\d+:Float64\}, \{n_\d+:Int64\}\)/
      );
      expect(Object.values(params)).toEqual(
        expect.arrayContaining(["1", 2000, "-4"])
      );
    });

    it("binds inf and nan, which JSON has no number for, as Float64", () => {
      for (const [value, bound] of [
        ["inf", Infinity],
        ["-Infinity", -Infinity],
        ["1e999", Infinity],
      ] as const) {
        const { sql, params } = buildKopaiSql(
          baseTraceRaw([{ column: "Duration", op: "eq", value }])
        );
        expect(sql, value).toMatch(/`Duration` = \{n_\d+:Float64\}/);
        expect(Object.values(params), value).toContain(bound);
      }
      const { params } = buildKopaiSql(
        baseTraceRaw([{ column: "Duration", op: "neq", value: "NaN" }])
      );
      expect(Object.values(params).some((p) => Number.isNaN(p))).toBe(true);
    });

    it("refuses a string that spells no number when the validator was skipped", () => {
      expect(() =>
        buildKopaiSql(
          baseTraceRaw([{ column: "Duration", op: "eq", value: "kop" }])
        )
      ).toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
    });

    it("leaves numbers and attributes as they were", () => {
      const { sql } = buildKopaiSql(
        baseTraceRaw([
          { column: "Duration", op: "in", values: [1, 2] },
          {
            column: { container: "SpanAttributes", key: "k" },
            op: "eq",
            value: "1.5",
          },
        ])
      );
      expect(sql).toMatch(/`Duration` IN \{nin_\d+:Array\(Float64\)\}/);
      expect(sql).toMatch(/SpanAttributes\['k'\] = \{s_\d+:String\}/);
    });
  });

  describe("IsMonotonic", () => {
    it("writes every accepted spelling as true or false", () => {
      for (const [value, bound] of [
        ["TRUE", "true"],
        ["1", "true"],
        ["False", "false"],
        ["0", "false"],
      ] as const) {
        const { sql, params } = sumRaw({
          column: "IsMonotonic",
          op: "eq",
          value,
        });
        expect(sql).toMatch(/`IsMonotonic` = \{s_\d+:String\}/);
        expect(Object.values(params), value).toContain(bound);
      }
      const { sql, params } = sumRaw({
        column: "IsMonotonic",
        op: "in",
        values: ["0", "1"],
      });
      expect(sql).toMatch(/`IsMonotonic` IN \{sin_\d+:Array\(String\)\}/);
      expect(Object.values(params)).toContainEqual(["false", "true"]);
    });

    it("keeps a boolean value on the Bool parameter", () => {
      const { sql } = sumRaw({ column: "IsMonotonic", op: "eq", value: true });
      expect(sql).toMatch(/`IsMonotonic` = \{b_\d+:Bool\}/);
    });
  });

  describe("AggregationTemporality", () => {
    const column = "AggregationTemporality";

    it("compares the stored number for the name a row shows", () => {
      const { sql, params } = sumRaw({
        column,
        op: "eq",
        value: "AGGREGATION_TEMPORALITY_CUMULATIVE",
      });
      expect(sql).toMatch(/`AggregationTemporality` = \{n_\d+:Float64\}/);
      expect(Object.values(params)).toContain(2);
    });

    it("maps each name of a list, and a name no row has to -1", () => {
      const { sql, params } = sumRaw({
        column,
        op: "notIn",
        values: ["AGGREGATION_TEMPORALITY_DELTA", "1", "0", "nope"],
      });
      expect(sql).toMatch(
        /`AggregationTemporality` NOT IN \{nin_\d+:Array\(Float64\)\}/
      );
      expect(Object.values(params)).toContainEqual([1, 1, 0, -1]);
    });

    it("matches a text pattern against the name", () => {
      const { sql, params } = sumRaw({
        column,
        op: "notContains",
        value: "delta",
      });
      expect(sql).toMatch(
        /transform\(AggregationTemporality, \[0, 1, 2\], \['AGGREGATION_TEMPORALITY_UNSPECIFIED', 'AGGREGATION_TEMPORALITY_DELTA', 'AGGREGATION_TEMPORALITY_CUMULATIVE'\], ''\) NOT ILIKE \{s_\d+:String\}/
      );
      expect(Object.values(params)).toContain("%delta%");
    });
  });

  describe("service.name, the attribute a top-level column holds", () => {
    it("equals a boolean or a number as text, and ranges through toFloat64OrNull", () => {
      // `ServiceName = {:Bool}` and `ServiceName > {:Float64}` have no
      // common type in ClickHouse (code 386).
      const { sql, params } = buildKopaiSql(
        baseTraceRaw([
          { column: "service.name", op: "eq", value: true },
          { column: "service.name", op: "neq", value: 5 },
          { column: "service.name", op: "gt", value: 5 },
        ])
      );
      expect(sql).toMatch(/`ServiceName` = \{b_\d+:String\}/);
      expect(sql).toMatch(/`ServiceName` <> \{s_\d+:String\}/);
      expect(sql).toMatch(
        /toFloat64OrNull\(`ServiceName`\) > \{n_\d+:Float64\}/
      );
      expect(Object.values(params)).toEqual(
        expect.arrayContaining(["true", "5", 5])
      );
    });

    it("keeps in / notIn with numbers on the column itself", () => {
      // Cast first, a name that is not a number would be NULL and drop out
      // of `notIn [5]`, which has always kept it.
      const { sql } = buildKopaiSql(
        baseTraceRaw([{ column: "service.name", op: "notIn", values: [5] }])
      );
      expect(sql).toMatch(/`ServiceName` NOT IN \{nin_\d+:Array\(Float64\)\}/);
      expect(sql).not.toContain("toFloat64OrNull(`ServiceName`)");
    });

    it("orders it as text for MIN and MAX, and reads a number where a measure computes", () => {
      const { sql } = buildKopaiSql({
        signal: "traces",
        mode: "aggregate",
        measures: [
          { op: "MIN", column: "service.name", as: "lo" },
          { op: "MAX", column: "service.name", as: "hi" },
          { op: "SUM", column: "service.name", as: "total" },
          { op: "RATE_MAX", column: "service.name", as: "rate" },
          { op: "P95", column: "service.name", as: "p" },
        ],
        timeDimension,
        output: { type: "summary" },
      });
      expect(sql).toContain("min(`ServiceName`) AS `lo`");
      expect(sql).toContain("max(`ServiceName`) AS `hi`");
      // sum() of a String is an error (code 43); of the cast, a null.
      expect(sql).toContain("sum(toFloat64OrNull(`ServiceName`)) AS `total`");
      expect(sql).toMatch(
        /\(max\(toFloat64OrNull\(`ServiceName`\)\) \/ \d+\) AS `rate`/
      );
      expect(sql).toMatch(
        /quantileDeterministic\(0\.95\)\(toFloat64OrNull\(`ServiceName`\), /
      );
    });

    it("does the same next to a counter measure, where rows are staged", () => {
      const staged = (op: "MAX" | "SUM") =>
        buildKopaiSql({
          signal: "metrics",
          mode: "aggregate",
          measures: [
            { op: "INCREASE", column: "Value", as: "inc" },
            { op, column: "service.name", as: "m" },
          ],
          filters: [
            { column: "MetricType", op: "eq", value: "Sum" },
            { column: "IsMonotonic", op: "eq", value: true },
          ],
          timeDimension,
          output: { type: "summary" },
        }).sql;
      expect(staged("MAX")).not.toContain("toFloat64OrNull(`ServiceName`)");
      expect(staged("SUM")).toContain("toFloat64OrNull(`ServiceName`)");
    });

    it("still reads the column itself for text, and counts it as before", () => {
      const { sql } = buildKopaiSql({
        signal: "traces",
        mode: "aggregate",
        measures: [{ op: "COUNT_DISTINCT", column: "service.name", as: "n" }],
        filters: [{ column: "service.name", op: "eq", value: "a" }],
        timeDimension,
        output: { type: "summary" },
      });
      expect(sql).toMatch(/`ServiceName` = \{s_\d+:String\}/);
      expect(sql).toContain("uniq(`ServiceName`) AS `n`");
    });
  });

  it("text patterns on text columns compile as before", () => {
    const cases = [
      ["contains", "ILIKE", "%a\\_b%"],
      ["notContains", "NOT ILIKE", "%a\\_b%"],
      ["startsWith", "ILIKE", "a\\_b%"],
      ["endsWith", "ILIKE", "%a\\_b"],
    ] as const;
    for (const [op, sqlOp, pattern] of cases) {
      const { sql, params } = buildKopaiSql(
        baseTraceRaw([{ column: "SpanName", op, value: "a_b" }])
      );
      expect(sql, op).toContain(`\`SpanName\` ${sqlOp} {s_2:String}`);
      expect(Object.values(params), op).toContain(pattern);
    }
  });
});

// ---------------------------------------------------------------------------
// A measure alias that names a stored column (KOP-235)
// ---------------------------------------------------------------------------

describe("measure alias against the columns a query reads (clickhouse, KOP-235)", () => {
  const timeDimension = { type: "relative", lookback: "1h" } as const;
  const traces = (
    over: Partial<kopaiQuery.TraceAggregateQuery>
  ): kopaiQuery.TraceAggregateQuery => ({
    signal: "traces",
    mode: "aggregate",
    measures: [{ op: "COUNT", as: "n" }],
    timeDimension,
    output: { type: "summary" },
    ...over,
  });
  const refuses = (q: kopaiQuery.KopaiQuery, where: string) => {
    expect(() => buildKopaiSql(q)).toThrow(
      kopaiQueryCompiler.KopaiQueryValidationError
    );
    expect(() => buildKopaiSql(q)).toThrow(
      new RegExp(
        `is also the name of a stored column that ${where} in this query.*rename the measure`
      )
    );
  };

  it("refuses the time column, which every query's window reads", () => {
    refuses(
      traces({ measures: [{ op: "COUNT", as: "Timestamp" }] }),
      "the time window reads"
    );
    refuses(
      {
        signal: "metrics",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "TimeUnix" }],
        filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
        timeDimension,
        output: { type: "summary" },
      },
      "the time window reads"
    );
  });

  it("refuses a column a filter reads, through any kind of ref", () => {
    refuses(
      traces({
        measures: [{ op: "COUNT", as: "Duration" }],
        filters: [{ or: [{ column: "Duration", op: "gt", value: 5 }] }],
      }),
      "a filter reads"
    );
    refuses(
      traces({
        measures: [{ op: "COUNT", as: "ServiceName" }],
        filters: [{ column: "service.name", op: "eq", value: "a" }],
      }),
      "a filter reads"
    );
    refuses(
      traces({
        measures: [{ op: "COUNT", as: "SpanAttributes" }],
        filters: [
          {
            column: { container: "SpanAttributes", key: "k" },
            op: "eq",
            value: "v",
          },
        ],
      }),
      "a filter reads"
    );
    refuses(
      traces({
        measures: [{ op: "COUNT", as: "ResourceAttributes" }],
        filters: [{ column: "host.name", op: "eq", value: "h" }],
      }),
      "a filter reads"
    );
  });

  it("refuses a column a dimension reads under another key", () => {
    refuses(
      traces({
        measures: [{ op: "COUNT", as: "ServiceName" }],
        dimensions: ["service.name"],
      }),
      "a dimension reads"
    );
    refuses(
      traces({
        measures: [{ op: "COUNT", as: "SpanAttributes" }],
        dimensions: [{ container: "SpanAttributes", key: "k" }],
      }),
      "a dimension reads"
    );
  });

  it("refuses a column another measure reads", () => {
    refuses(
      traces({
        measures: [
          { op: "SUM", column: "Duration", as: "Duration" },
          { op: "AVG", column: "Duration", as: "mean" },
        ],
      }),
      "another measure reads"
    );
    refuses(
      traces({
        measures: [
          { op: "ERROR_RATE", as: "rate" },
          { op: "COUNT", as: "StatusCode" },
        ],
      }),
      "another measure reads"
    );
    // A percentile also reads the columns of its sampling key.
    refuses(
      traces({
        measures: [
          { op: "P95", column: "Duration", as: "p95" },
          { op: "COUNT", as: "SpanId" },
        ],
      }),
      "another measure reads"
    );
  });

  it("keeps an alias that names the column the measure itself reads", () => {
    const { sql } = buildKopaiSql(
      traces({
        measures: [{ op: "SUM", column: "Duration", as: "Duration" }],
        dimensions: ["SpanName"],
      })
    );
    expect(sql).toContain("sum(`Duration`) AS `Duration`");
    expect(() =>
      buildKopaiSql(
        traces({ measures: [{ op: "ERROR_RATE", as: "StatusCode" }] })
      )
    ).not.toThrow();
    expect(() =>
      buildKopaiSql(
        traces({ measures: [{ op: "P95", column: "Duration", as: "SpanId" }] })
      )
    ).not.toThrow();
  });

  it("keeps an alias that names a column the query does not read", () => {
    expect(() =>
      buildKopaiSql(
        traces({
          measures: [{ op: "COUNT", as: "SpanName" }],
          filters: [{ column: "StatusCode", op: "eq", value: "Error" }],
          dimensions: ["SpanKind"],
        })
      )
    ).not.toThrow();
    // A null check on a column that is never null compiles to a constant.
    expect(() =>
      buildKopaiSql(
        traces({
          measures: [{ op: "COUNT", as: "Duration" }],
          filters: [{ column: "Duration", op: "isNotNull" }],
        })
      )
    ).not.toThrow();
  });

  it("does not apply to the staged metric path, which selects from its own stages", () => {
    expect(() =>
      buildKopaiSql({
        signal: "metrics",
        mode: "aggregate",
        measures: [{ op: "INCREASE", column: "Value", as: "TimeUnix" }],
        filters: [
          { column: "MetricType", op: "eq", value: "Sum" },
          { column: "IsMonotonic", op: "eq", value: true },
        ],
        timeDimension,
        output: { type: "summary" },
      })
    ).not.toThrow();
  });
});
