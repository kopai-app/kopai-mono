/// <reference types="vitest/globals" />
import type { AnyFilterExpr } from "./kopai-query-compiler.js";
import {
  KopaiQueryValidationError,
  collectFilterColumns,
  compileTimeWindow,
  allStructuralColumns,
  extractMetricType,
  findMetricTypePin,
  orderByWithoutMetricType,
  isListFilterLiteral,
  parseBooleanText,
  parseIntegerText,
  parseKopaiQuery,
  parseNumericText,
  parseTimeFilterValue,
  structuralColumnKind,
  validateKopaiQuery,
} from "./kopai-query-compiler.js";
import type { KopaiQuery, TimeDimension } from "./kopai-query.js";

// Minimal valid relative window.
const tdRelative: TimeDimension = { type: "relative", lookback: "1h" };

// Test fixtures often need to feed deliberately-invalid shapes to the
// runtime validator (e.g. wrong column for a signal, missing required
// MetricType filter). The validator signature is `(q: KopaiQuery) =>`,
// so we widen via a single typed helper instead of repeating
// `as unknown as KopaiQuery` at every callsite.
function asTestQuery(o: object): KopaiQuery {
  return o as KopaiQuery;
}
function asTestFilters(o: readonly object[]): AnyFilterExpr[] {
  return o as AnyFilterExpr[];
}

describe("collectFilterColumns (via validateKopaiQuery sanity column scan)", () => {
  // The MetricType-on-non-metric-query check at L577 walks the filter
  // tree via collectFilterColumns. We use that path to confirm AND/OR
  // recursion.
  it("1. recurses through nested and/or to find every leaf column", () => {
    // If recursion is broken, the buried MetricType ref below would be
    // missed and validation would (incorrectly) pass.
    const q = asTestQuery({
      signal: "traces",
      mode: "aggregate",
      measures: [{ op: "COUNT", as: "n" }],
      timeDimension: tdRelative,
      output: { type: "summary" },
      filters: [
        {
          and: [
            { column: "SpanName", op: "eq", value: "x" },
            {
              or: [
                // "MetricType" is invalid on traces — validator must
                // surface it, which requires reaching this leaf.
                { column: "MetricType", op: "isNull" },
              ],
            },
          ],
        },
      ],
    });
    expect(() => validateKopaiQuery(q)).toThrow(/MetricType/);
  });

  it("1b. directly: collectFilterColumns returns both nested leaves", () => {
    const filters = asTestFilters([
      {
        and: [
          { column: "SpanName", op: "eq", value: "x" },
          { or: [{ column: "TraceId", op: "isNull" }] },
        ],
      },
    ]);
    const cols = collectFilterColumns(filters);
    expect(cols).toContain("SpanName");
    expect(cols).toContain("TraceId");
  });
});

describe("findMetricTypePin (via extractMetricType + validator)", () => {
  // Build a minimal metric-aggregate skeleton parametrised by filters.
  const metricsAgg = (filters: unknown[]): KopaiQuery =>
    asTestQuery({
      signal: "metrics",
      mode: "aggregate",
      measures: [{ op: "COUNT", as: "n" }],
      timeDimension: tdRelative,
      output: { type: "summary" },
      filters,
    });

  it("2. extracts a single MetricType from a top-level eq filter", () => {
    const q = metricsAgg([{ column: "MetricType", op: "eq", value: "Gauge" }]);
    expect(extractMetricType(q)).toBe("Gauge");
  });

  it("3. extracts a MetricType from op:in with a single-element values list", () => {
    const q = metricsAgg([
      { column: "MetricType", op: "in", values: ["Histogram"] },
    ]);
    expect(extractMetricType(q)).toBe("Histogram");
  });

  it("4. flags ambiguity when op:in has multiple MetricType values", () => {
    const q = metricsAgg([
      { column: "MetricType", op: "in", values: ["Gauge", "Sum"] },
    ]);
    expect(() => extractMetricType(q)).toThrow(/single MetricType/);
  });

  it("5. flags ambiguity when MetricType filter sits inside an OR branch", () => {
    const q = metricsAgg([
      {
        or: [
          { column: "MetricType", op: "eq", value: "Gauge" },
          { column: "MetricType", op: "eq", value: "Sum" },
        ],
      },
    ]);
    expect(() => extractMetricType(q)).toThrow(/OR/);
  });

  it("6. flags conflicting MetricType eq filters at top level", () => {
    const q = metricsAgg([
      { column: "MetricType", op: "eq", value: "Gauge" },
      { column: "MetricType", op: "eq", value: "Sum" },
    ]);
    expect(() => extractMetricType(q)).toThrow(/Conflicting/);
  });

  it("6b. direct findMetricTypePin probe: pinned for top-level eq", () => {
    const r = findMetricTypePin(
      asTestFilters([{ column: "MetricType", op: "eq", value: "Gauge" }]),
      true
    );
    expect(r.kind).toBe("pinned");
    if (r.kind === "pinned") expect(r.value).toBe("Gauge");
  });
});

describe("compileTimeWindow — compareOffset removed", () => {
  it("7. relative window produces only startNs/endNs (no compare fields)", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const out = compileTimeWindow({ type: "relative", lookback: "1h" }, now);
    expect(typeof out.startNs).toBe("bigint");
    expect(typeof out.endNs).toBe("bigint");
    // Probe via Object.keys (no cast needed) — the compare* fields
    // should not exist on the runtime object at all.
    expect(Object.keys(out)).toEqual(["startNs", "endNs"]);
    expect(Object.keys(out)).not.toContain("compareStartNs");
    expect(Object.keys(out)).not.toContain("compareEndNs");
  });

  it("7b. zero-duration lookback rejected — would otherwise produce startNs == endNs", () => {
    // Defends against a query passing validation but reaching the
    // backend with an empty time window.
    expect(() =>
      compileTimeWindow({ type: "relative", lookback: "0s" })
    ).toThrow(KopaiQueryValidationError);
    expect(() =>
      compileTimeWindow({ type: "relative", lookback: "0h" })
    ).toThrow(KopaiQueryValidationError);
  });
});

describe("validateKopaiQuery — raw mode dimensions optional", () => {
  it("8. raw trace query without dimensions and without orderBy is valid", () => {
    const q = asTestQuery({
      signal: "traces",
      mode: "raw",
      timeDimension: tdRelative,
    });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("9. raw trace query without dimensions but with structural orderBy is valid", () => {
    const q = asTestQuery({
      signal: "traces",
      mode: "raw",
      timeDimension: tdRelative,
      orderBy: [{ type: "dimension", column: "Timestamp", direction: "desc" }],
    });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("10. raw query with explicit dimensions accepts orderBy column not in dimensions (projection is always full)", () => {
    const q = asTestQuery({
      signal: "traces",
      mode: "raw",
      dimensions: ["SpanName"],
      timeDimension: tdRelative,
      orderBy: [{ type: "dimension", column: "Timestamp", direction: "desc" }],
    });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("10b. raw mode still rejects orderBy of type 'measure'", () => {
    const q = asTestQuery({
      signal: "traces",
      mode: "raw",
      timeDimension: tdRelative,
      orderBy: [{ type: "measure", alias: "c", direction: "desc" }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(/measure is not allowed/);
  });

  it("11. metric query missing MetricType filter — error mentions new shape, not kind:", () => {
    const q = asTestQuery({
      signal: "metrics",
      mode: "aggregate",
      measures: [{ op: "COUNT", as: "n" }],
      timeDimension: tdRelative,
      output: { type: "summary" },
    });
    let caught: unknown;
    try {
      validateKopaiQuery(q);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(KopaiQueryValidationError);
    if (!(caught instanceof Error)) throw new Error("expected an Error");
    expect(caught.message).toContain("column:'MetricType'");
    expect(caught.message).not.toContain("kind:");
  });
});

describe("extractMetricType — typed return", () => {
  it("12. returns a typed MetricType for a pinned metric query", () => {
    const q = asTestQuery({
      signal: "metrics",
      mode: "aggregate",
      measures: [{ op: "COUNT", as: "n" }],
      timeDimension: tdRelative,
      output: { type: "summary" },
      filters: [{ column: "MetricType", op: "eq", value: "Sum" }],
    });
    expect(extractMetricType(q)).toBe("Sum");
  });
});

describe("validateKopaiQuery — metric column exists on pinned type (M4)", () => {
  const metricsAgg = (measures: unknown[], filters: unknown[]): KopaiQuery =>
    asTestQuery({
      signal: "metrics",
      mode: "aggregate",
      measures,
      timeDimension: tdRelative,
      output: { type: "summary" },
      filters,
    });

  it("13. rejects a structural column absent on the pinned MetricType", () => {
    // `Count` exists on Histogram/Summary, not on Gauge.
    const q = metricsAgg(
      [{ op: "SUM", column: "Count", as: "c" }],
      [{ column: "MetricType", op: "eq", value: "Gauge" }]
    );
    expect(() => validateKopaiQuery(q)).toThrow(/does not exist|Count/);
  });

  it("14. accepts a type-specific column on the matching MetricType", () => {
    const q = metricsAgg(
      [{ op: "SUM", column: "Count", as: "c" }],
      [{ column: "MetricType", op: "eq", value: "Histogram" }]
    );
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("15. accepts Value on Gauge", () => {
    const q = metricsAgg(
      [{ op: "AVG", column: "Value", as: "v" }],
      [{ column: "MetricType", op: "eq", value: "Gauge" }]
    );
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("16. rejects a dimension column absent on the pinned type", () => {
    const q = asTestQuery({
      signal: "metrics",
      mode: "aggregate",
      measures: [{ op: "COUNT", as: "n" }],
      dimensions: ["BucketCounts"], // Histogram-only
      timeDimension: tdRelative,
      output: { type: "summary" },
      filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(/does not exist|BucketCounts/);
  });
});

describe("validateKopaiQuery — numeric op on non-numeric column (L1)", () => {
  const tracesRaw = (filters: unknown[]): KopaiQuery =>
    asTestQuery({
      signal: "traces",
      mode: "raw",
      timeDimension: tdRelative,
      filters,
    });

  it("17. rejects gt on a string structural column", () => {
    const q = tracesRaw([{ column: "SpanName", op: "gt", value: 5 }]);
    expect(() => validateKopaiQuery(q)).toThrow(/numeric|SpanName/);
  });

  it("18. rejects eq with a numeric value on a string column", () => {
    const q = tracesRaw([{ column: "SpanName", op: "eq", value: 42 }]);
    expect(() => validateKopaiQuery(q)).toThrow(/numeric|SpanName/);
  });

  it("19. rejects in with numeric values on a string column", () => {
    const q = tracesRaw([{ column: "SpanName", op: "in", values: [1, 2] }]);
    expect(() => validateKopaiQuery(q)).toThrow(/numeric|SpanName/);
  });

  it("20. allows gt on a numeric structural column (Duration)", () => {
    const q = tracesRaw([{ column: "Duration", op: "gt", value: 5 }]);
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("21. allows eq with a string value on a string column", () => {
    const q = tracesRaw([{ column: "SpanName", op: "eq", value: "GET /" }]);
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("22. allows a numeric op on an attribute ref (coerced at SQL layer)", () => {
    const q = tracesRaw([
      {
        column: { container: "SpanAttributes", key: "http.status" },
        op: "gt",
        value: 200,
      },
    ]);
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });
});

describe("validateKopaiQuery — aggregate cross-field references", () => {
  const agg = (over: object): KopaiQuery =>
    asTestQuery({
      signal: "traces",
      mode: "aggregate",
      timeDimension: tdRelative,
      output: { type: "summary" },
      measures: [{ op: "COUNT", as: "c" }],
      ...over,
    });

  it("23. rejects duplicate measure aliases", () => {
    const q = agg({
      measures: [
        { op: "COUNT", as: "c" },
        { op: "ERROR_RATE", as: "c" },
      ],
    });
    expect(() => validateKopaiQuery(q)).toThrow(/[Dd]uplicate measure alias/);
  });

  it("24. rejects a HAVING that references an unknown measure alias", () => {
    const q = agg({
      havings: [{ measure: "missing", op: "gt", value: 1 }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(/having\.measure|missing/);
  });

  it("25. accepts a HAVING that references a declared alias", () => {
    const q = agg({ havings: [{ measure: "c", op: "gt", value: 1 }] });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("26. rejects an orderBy measure that references an unknown alias", () => {
    const q = agg({
      orderBy: [{ type: "measure", alias: "nope", direction: "desc" }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(/orderBy measure|nope/);
  });

  it("27. rejects an orderBy dimension absent from dimensions (aggregate mode)", () => {
    const q = agg({
      dimensions: ["SpanName"],
      orderBy: [{ type: "dimension", column: "SpanKind", direction: "asc" }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(/must appear in dimensions/);
  });

  it("28. accepts an orderBy dimension that appears in dimensions", () => {
    const q = agg({
      dimensions: ["SpanName"],
      orderBy: [{ type: "dimension", column: "SpanName", direction: "asc" }],
    });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("29. accepts an orderBy measure that references a declared alias", () => {
    const q = agg({
      orderBy: [{ type: "measure", alias: "c", direction: "desc" }],
    });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });
});

describe("validateKopaiQuery — absolute window must run forwards", () => {
  const absolute = (startTime: string, endTime: string) =>
    asTestQuery({
      signal: "traces",
      mode: "raw",
      timeDimension: { type: "absolute", startTime, endTime },
    });

  it("rejects a window whose bounds are reversed", () => {
    expect(() =>
      validateKopaiQuery(
        absolute("2026-02-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
      )
    ).toThrow(KopaiQueryValidationError);
  });

  it("says the bounds may be reversed rather than reporting no data", () => {
    // The whole point: an empty result is indistinguishable from "no
    // telemetry in that window", and the caller acts on the wrong one.
    expect(() =>
      validateKopaiQuery(
        absolute("2026-02-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
      )
    ).toThrow(/not before endTime|Swap the bounds/);
  });

  it("rejects equal bounds, because endTime is exclusive", () => {
    expect(() =>
      validateKopaiQuery(
        absolute("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
      )
    ).toThrow(/matches nothing/);
  });

  it("accepts a forward window, to the millisecond", () => {
    expect(() =>
      validateKopaiQuery(
        absolute("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.001Z")
      )
    ).not.toThrow();
  });

  it("reports an unparseable datetime rather than passing it through", () => {
    // Reachable only by calling the validator directly — the schema's pattern
    // catches this first — but the gate is called directly by both datasources.
    expect(() =>
      validateKopaiQuery(absolute("not-a-date", "2026-01-01T00:00:00.000Z"))
    ).toThrow(/startTime "not-a-date"/);
  });

  it("is reached through parseKopaiQuery, which both surfaces share", () => {
    const r = parseKopaiQuery({
      signal: "traces",
      mode: "raw",
      timeDimension: {
        type: "absolute",
        startTime: "2026-02-01T00:00:00.000Z",
        endTime: "2026-01-01T00:00:00.000Z",
      },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues[0]?.path).toBe("");
    expect(r.issues[0]?.message).toMatch(/endTime/);
  });
});

describe("parseKopaiQuery — branch dispatch, shared by the builder and the MCP tool", () => {
  it("parses a valid raw query and returns it", () => {
    const r = parseKopaiQuery({
      signal: "traces",
      mode: "raw",
      timeDimension: tdRelative,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.signal).toBe("traces");
    expect(r.data.mode).toBe("raw");
  });

  it("parses a valid aggregate query and returns it", () => {
    const r = parseKopaiQuery({
      signal: "traces",
      mode: "aggregate",
      measures: [{ op: "COUNT", as: "c" }],
      timeDimension: tdRelative,
      output: { type: "summary" },
    });
    expect(r.ok).toBe(true);
  });

  it("returns issues rather than throwing — the whole point of the split", () => {
    expect(() =>
      parseKopaiQuery({ signal: "nope", mode: "raw" })
    ).not.toThrow();
  });

  it("reports an unknown signal on `signal`, listing the accepted values", () => {
    const r = parseKopaiQuery({ signal: "spans", mode: "raw" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]?.path).toBe("signal");
    expect(r.issues[0]?.message).toMatch(/traces.*logs.*metrics/);
  });

  it("reports an unknown mode on `mode`, listing the accepted values", () => {
    const r = parseKopaiQuery({ signal: "traces", mode: "rawish" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]?.path).toBe("mode");
    expect(r.issues[0]?.message).toMatch(/aggregate.*raw/);
  });

  it("reports both halves of the pair at once when neither selects a branch", () => {
    const r = parseKopaiQuery({});
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path).sort()).toEqual(["mode", "signal"]);
  });

  it("reports a non-object input against the query as a whole", () => {
    for (const input of [null, "traces", 42, [], undefined]) {
      const r = parseKopaiQuery(input);
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.issues).toHaveLength(1);
      expect(r.issues[0]?.path).toBe("");
    }
  });

  it("names only the selected branch's fields — not all six branches", () => {
    // A trace aggregate whose measure column does not exist on traces. Parsed
    // against the whole union this reports every branch's failures at once;
    // against the one branch it names the offending field.
    const r = parseKopaiQuery({
      signal: "traces",
      mode: "aggregate",
      measures: [{ op: "AVG", column: "NoSuchColumn", as: "x" }],
      timeDimension: tdRelative,
      output: { type: "summary" },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    // Not just the offending branch — the offending field inside it, named.
    expect(r.issues.map((i) => i.path)).toEqual(["measures.0.column"]);
    expect(r.issues[0]?.message).toMatch(/NoSuchColumn/);
  });

  it("surfaces a cross-field compiler rejection as one issue at the root", () => {
    // Metric queries require a MetricType filter; the zod schema cannot
    // express that, so it comes back from validateKopaiQuery.
    const r = parseKopaiQuery({
      signal: "metrics",
      mode: "raw",
      timeDimension: tdRelative,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]?.path).toBe("");
    expect(r.issues[0]?.message).toMatch(/MetricType/);
  });

  it("agrees with validateKopaiQuery on a query the schema alone accepts", () => {
    const q = {
      signal: "traces",
      mode: "raw",
      timeDimension: tdRelative,
      orderBy: [{ type: "measure", alias: "c", direction: "desc" }],
    };
    // Same rejection, one throwing and one returning.
    expect(() => validateKopaiQuery(asTestQuery(q))).toThrow(
      /measure is not allowed/
    );
    const r = parseKopaiQuery(q);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues[0]?.message).toMatch(/measure is not allowed/);
  });
});

describe("MetricType is a constant within a metric query (KOP-235)", () => {
  const sumPin = [{ column: "MetricType", op: "eq", value: "Sum" }];
  const metricsAgg = (extra: object): KopaiQuery =>
    asTestQuery({
      signal: "metrics",
      mode: "aggregate",
      timeDimension: tdRelative,
      output: { type: "summary" },
      filters: sumPin,
      ...extra,
    });

  it("rejects COUNT_DISTINCT on MetricType and names the pinned type", () => {
    const q = metricsAgg({
      measures: [{ op: "COUNT_DISTINCT", column: "MetricType", as: "types" }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(KopaiQueryValidationError);
    expect(() => validateKopaiQuery(q)).toThrow(/COUNT_DISTINCT on MetricType/);
    expect(() => validateKopaiQuery(q)).toThrow(/"Sum"/);
  });

  it("rejects a numeric op on MetricType with the same message", () => {
    const q = metricsAgg({
      measures: [{ op: "SUM", column: "MetricType", as: "s" }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(KopaiQueryValidationError);
    expect(() => validateKopaiQuery(q)).toThrow(
      /SUM on MetricType: a metric query reads exactly one MetricType/
    );
  });

  it("accepts MetricType as a dimension", () => {
    const q = metricsAgg({
      measures: [{ op: "COUNT", as: "n" }],
      dimensions: ["MetricName", "MetricType"],
    });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("accepts an orderBy on the MetricType dimension", () => {
    const q = metricsAgg({
      measures: [{ op: "COUNT", as: "n" }],
      dimensions: ["MetricName", "MetricType"],
      orderBy: [{ type: "dimension", column: "MetricType", direction: "asc" }],
    });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });

  it("accepts a raw metrics query ordered by MetricType", () => {
    const q = asTestQuery({
      signal: "metrics",
      mode: "raw",
      timeDimension: tdRelative,
      filters: sumPin,
      orderBy: [{ type: "dimension", column: "MetricType", direction: "asc" }],
    });
    expect(() => validateKopaiQuery(q)).not.toThrow();
  });
});

describe("orderByWithoutMetricType (KOP-235)", () => {
  type Item = {
    type: "dimension" | "measure";
    column?: string;
    alias?: string;
    direction: "asc" | "desc";
  };
  const metricTypeItem: Item = {
    type: "dimension",
    column: "MetricType",
    direction: "asc",
  };
  const nameItem: Item = {
    type: "dimension",
    column: "MetricName",
    direction: "desc",
  };

  it("returns undefined for undefined", () => {
    expect(orderByWithoutMetricType("metrics", undefined)).toBeUndefined();
  });

  it("drops MetricType dimension items on metrics, keeping the rest in order", () => {
    const measureItem: Item = {
      type: "measure",
      alias: "n",
      direction: "desc",
    };
    expect(
      orderByWithoutMetricType("metrics", [
        nameItem,
        metricTypeItem,
        measureItem,
      ])
    ).toEqual([nameItem, measureItem]);
  });

  it("keeps a measure item whose alias is MetricType", () => {
    const aliased: Item = {
      type: "measure",
      alias: "MetricType",
      direction: "asc",
    };
    expect(orderByWithoutMetricType("metrics", [aliased])).toEqual([aliased]);
  });

  it("returns an empty array when only MetricType items are given", () => {
    expect(orderByWithoutMetricType("metrics", [metricTypeItem])).toEqual([]);
  });

  it("returns a copy with all items for other signals", () => {
    const input = [metricTypeItem, nameItem];
    const out = orderByWithoutMetricType("traces", input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });

  it("does not mutate the input array", () => {
    const input = [metricTypeItem, nameItem];
    orderByWithoutMetricType("metrics", input);
    expect(input).toEqual([metricTypeItem, nameItem]);
  });
});

// A filter value has to suit the kind of column it is compared to. Before
// these checks such a query reached ClickHouse, which refused the SQL, and
// the caller got a server error it could not repair from (KOP-235 follow-up).
describe("filter values suit the column they are compared to (KOP-235)", () => {
  const raw = (signal: string, filters: unknown[]): KopaiQuery =>
    asTestQuery({ signal, mode: "raw", timeDimension: tdRelative, filters });
  const traces = (filter: object) => raw("traces", [filter]);
  const logs = (filter: object) => raw("logs", [filter]);
  const metrics = (type: string, filter: object) =>
    raw("metrics", [{ column: "MetricType", op: "eq", value: type }, filter]);
  const refuses = (q: KopaiQuery, message: RegExp) => {
    expect(() => validateKopaiQuery(q)).toThrow(KopaiQueryValidationError);
    expect(() => validateKopaiQuery(q)).toThrow(message);
  };
  const accepts = (q: KopaiQuery) =>
    expect(() => validateKopaiQuery(q)).not.toThrow();

  describe("structuralColumnKind", () => {
    it("gives every structural column of every signal a kind", () => {
      for (const signal of ["traces", "logs", "metrics"] as const) {
        for (const column of allStructuralColumns(signal)) {
          expect(
            structuralColumnKind(signal, column),
            `${signal}.${column}`
          ).toBeDefined();
        }
      }
    });

    it("names the kind of each column that is not text", () => {
      const notText: Record<string, Record<string, string>> = {};
      for (const signal of ["traces", "logs", "metrics"] as const) {
        const kinds: Record<string, string> = {};
        for (const column of allStructuralColumns(signal)) {
          const kind = structuralColumnKind(signal, column);
          if (kind !== undefined && kind !== "text") kinds[column] = kind;
        }
        notText[signal] = kinds;
      }
      expect(notText).toEqual({
        traces: { Timestamp: "time", Duration: "number" },
        logs: {
          Timestamp: "time",
          SeverityNumber: "number",
          TraceFlags: "number",
        },
        metrics: {
          TimeUnix: "time",
          StartTimeUnix: "time",
          Value: "number",
          Count: "number",
          Sum: "number",
          Min: "number",
          Max: "number",
          Flags: "number",
          Scale: "number",
          ZeroCount: "number",
          PositiveOffset: "number",
          NegativeOffset: "number",
          IsMonotonic: "boolean",
          BucketCounts: "list",
          ExplicitBounds: "list",
          PositiveBucketCounts: "list",
          NegativeBucketCounts: "list",
          "ValueAtQuantiles.Quantile": "list",
          "ValueAtQuantiles.Value": "list",
        },
      });
    });

    it("is undefined for an attribute and for a semconv attribute", () => {
      expect(structuralColumnKind("traces", "service.name")).toBeUndefined();
      expect(structuralColumnKind("traces", "http.route")).toBeUndefined();
    });
  });

  describe("parseTimeFilterValue", () => {
    const T = 1796083200137000000n; // 2026-12-01T00:00:00.137Z
    it.each([
      ["a nanosecond digit string", "1796083200137000000", T],
      ["an ISO date-time in UTC", "2026-12-01T00:00:00.137Z", T],
      ["an ISO date-time with an offset", "2026-12-01T01:00:00.137+01:00", T],
      [
        "an ISO date-time with a negative offset",
        "2026-11-30T19:30:00.137-04:30",
        T,
      ],
      ["a date-time with no zone, read as UTC", "2026-12-01T00:00:00.137", T],
      [
        "a date and time separated by a space",
        "2026-12-01 00:00:00.137000000",
        T,
      ],
      [
        "nanosecond digits in the fraction",
        "2026-12-01T00:00:00.137000001Z",
        T + 1n,
      ],
      ["no fraction", "2026-12-01T00:00:00Z", T - 137000000n],
      ["no seconds", "2026-12-01T00:00Z", T - 137000000n],
      ["a date alone, read as midnight UTC", "2026-12-01", T - 137000000n],
      ["zero, the unset time", "0", 0n],
    ])("reads %s", (_name, value, expected) => {
      expect(parseTimeFilterValue("Timestamp", value)).toBe(expected);
    });

    it("reads a number as nanoseconds", () => {
      expect(parseTimeFilterValue("Timestamp", 1796083200137000000)).toBe(
        BigInt(1796083200137000000)
      );
      expect(parseTimeFilterValue("StartTimeUnix", 0)).toBe(0n);
      expect(parseTimeFilterValue("Timestamp", 1e17, "gte")).toBe(
        100000000000000000n
      );
    });

    it.each([
      ["epoch seconds", 1796083200],
      ["fractional epoch seconds", 1796083200.5],
      ["epoch milliseconds", 1796083200137],
      ["epoch microseconds", 1796083200137000],
      ["fractional epoch microseconds", 1796083200137000.5],
      ["epoch seconds as a digit string", "1796083200"],
      ["epoch microseconds as a digit string", "1796083200137000"],
    ])("refuses %s and says which unit it wants", (_name, value) => {
      expect(() => parseTimeFilterValue("Timestamp", value)).toThrow(
        /"Timestamp" is a time, compared in nanoseconds since the Unix epoch: .* looks like seconds, milliseconds or microseconds\. Convert it to nanoseconds \(seconds × 1e9, milliseconds × 1e6, microseconds × 1e3\)/
      );
    });

    it("refuses a number where the match is to the nanosecond", () => {
      // 1796083200137000000 is not a double: JSON.parse hands over
      // 1796083200136999936, and an exact match on it finds nothing.
      for (const op of ["eq", "neq", "in", "notIn"]) {
        expect(
          () => parseTimeFilterValue("Timestamp", 1796083200137000000, op),
          op
        ).toThrow(
          new RegExp(
            `"Timestamp" is a time, and "${op}" matches it to the nanosecond, which a JSON number cannot carry \\(1796083200137000000 arrived as 1796083200136999936\\)\\. ` +
              `Pass the digits as a string, such as "1796083200137000000", or an ISO 8601 date-time`
          )
        );
      }
      // A range bound is off by at most 128 ns, which a range can live with.
      for (const op of ["gt", "gte", "lt", "lte"]) {
        expect(parseTimeFilterValue("Timestamp", 1796083200137000000, op)).toBe(
          1796083200136999936n
        );
      }
      // Zero, the unset time, is exact.
      expect(parseTimeFilterValue("StartTimeUnix", 0, "eq")).toBe(0n);
      expect(
        parseTimeFilterValue("Timestamp", "1796083200137000000", "eq")
      ).toBe(1796083200137000000n);
    });

    it.each([
      ["text that is not a time", "kop"],
      ["an empty string", ""],
      ["a month that does not exist", "2026-13-01T00:00:00Z"],
      ["a day that does not exist", "2026-02-30T00:00:00Z"],
      ["an hour that does not exist", "2026-12-01T24:00:00Z"],
      ["a negative number spelled as text", "-5"],
      ["a time zone name", "2026-12-01T00:00:00 UTC"],
    ])("refuses %s", (_name, value) => {
      expect(() => parseTimeFilterValue("TimeUnix", value)).toThrow(
        /"TimeUnix" is a time: .* is not a time value\. Use nanoseconds since the Unix epoch.*or an ISO 8601 date-time/
      );
    });

    it("refuses an instant outside the range a time column holds", () => {
      expect(() => parseTimeFilterValue("Timestamp", -1e18)).toThrow(
        /outside the range/
      );
      expect(() => parseTimeFilterValue("Timestamp", 1e19)).toThrow(
        /outside the range/
      );
      expect(() =>
        parseTimeFilterValue("Timestamp", "9223372036854775808")
      ).toThrow(/outside the range/);
      expect(() =>
        parseTimeFilterValue("Timestamp", "1969-12-31T23:59:59Z")
      ).toThrow(/outside the range/);
      expect(() =>
        parseTimeFilterValue("Timestamp", "2300-01-01T00:00:00Z")
      ).toThrow(/outside the range/);
      expect(parseTimeFilterValue("Timestamp", "9223372036854775807")).toBe(
        9223372036854775807n
      );
    });

    it("offers a range operator only what it takes: a number, or timeDimension", () => {
      // gt/gte/lt/lte accept a number only; a date-time string there is a
      // schema error, so the message must not suggest one.
      for (const op of ["gt", "gte", "lt", "lte"]) {
        let message = "";
        try {
          parseTimeFilterValue("Timestamp", 1796083200, op);
        } catch (e) {
          message = e instanceof Error ? e.message : String(e);
        }
        expect(message, op).toMatch(
          /looks like seconds, milliseconds or microseconds\. Convert it to nanoseconds \(seconds × 1e9, milliseconds × 1e6, microseconds × 1e3\); to bound a query by ISO 8601 date-times, use timeDimension\./
        );
        expect(message, op).not.toMatch(/pass an ISO 8601 date-time/);
      }
      expect(() => parseTimeFilterValue("Timestamp", 1796083200, "eq")).toThrow(
        /or pass an ISO 8601 date-time such as "2026-12-01T00:00:00\.137Z"/
      );
      expect(() => parseTimeFilterValue("Timestamp", Number.NaN, "lt")).toThrow(
        /not a whole number of nanoseconds\. Use a number of nanoseconds since the Unix epoch.*use timeDimension/
      );
    });

    it("refuses a number that is not a whole number of nanoseconds", () => {
      expect(() => parseTimeFilterValue("Timestamp", Infinity)).toThrow(
        /not a whole number of nanoseconds/
      );
    });
  });

  it("parseNumericText reads decimal spellings only", () => {
    expect(parseNumericText("17")).toBe(17);
    expect(parseNumericText("-1.5")).toBe(-1.5);
    expect(parseNumericText("+1")).toBe(1);
    expect(parseNumericText(".5")).toBe(0.5);
    expect(parseNumericText("1e3")).toBe(1000);
    for (const junk of ["", " 1", "1 ", "kop", "0x10", "in", "nano", "--inf"]) {
      expect(parseNumericText(junk), JSON.stringify(junk)).toBeUndefined();
    }
  });

  it("parseNumericText reads the values JSON has no number for", () => {
    // A request cannot carry Infinity or NaN as numbers; these spellings are
    // the only way to ask for a gauge that reported one.
    for (const inf of ["inf", "+inf", "Infinity", "INF", "1e999"]) {
      expect(parseNumericText(inf), inf).toBe(Infinity);
    }
    for (const inf of ["-inf", "-Infinity", "-1e999"]) {
      expect(parseNumericText(inf), inf).toBe(-Infinity);
    }
    for (const nan of ["nan", "NaN", "-nan", "+nan"]) {
      expect(parseNumericText(nan), nan).toBeNaN();
    }
  });

  it("parseNumericText refuses a long digit run with a bad end without stalling", () => {
    // `\d+\.?\d*` split the run in every possible place: quadratic time on
    // a value the request body is free to make a megabyte long.
    const started = performance.now();
    expect(parseNumericText("9".repeat(200_000) + "x")).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("parseIntegerText keeps every digit of an integer and nothing else", () => {
    expect(parseIntegerText("9007199254740993")).toBe(9007199254740993n);
    expect(parseIntegerText("-5")).toBe(-5n);
    expect(parseIntegerText("+5")).toBe(5n);
    expect(parseIntegerText("007")).toBe(7n);
    for (const other of ["", "1.0", "1e3", ".5", " 1", "kop"]) {
      expect(parseIntegerText(other), JSON.stringify(other)).toBeUndefined();
    }
  });

  it("parseBooleanText reads true, false, 1 and 0 in any case", () => {
    expect(parseBooleanText("true")).toBe(true);
    expect(parseBooleanText("True")).toBe(true);
    expect(parseBooleanText("1")).toBe(true);
    expect(parseBooleanText("false")).toBe(false);
    expect(parseBooleanText("FALSE")).toBe(false);
    expect(parseBooleanText("0")).toBe(false);
    for (const junk of ["", "yes", "2", "kop"]) {
      expect(parseBooleanText(junk), JSON.stringify(junk)).toBeUndefined();
    }
  });

  describe("a text column", () => {
    it("refuses a boolean", () => {
      refuses(
        traces({ column: "SpanName", op: "eq", value: true }),
        /"SpanName" holds text and cannot be compared to the boolean true; use a string value/
      );
      refuses(
        logs({ column: "Body", op: "neq", value: false }),
        /"Body" holds text/
      );
      refuses(
        metrics("Sum", {
          column: "AggregationTemporality",
          op: "eq",
          value: true,
        }),
        /"AggregationTemporality" holds text/
      );
    });

    it("accepts strings and text patterns", () => {
      accepts(traces({ column: "SpanName", op: "eq", value: "true" }));
      accepts(traces({ column: "SpanName", op: "contains", value: "1" }));
      accepts(traces({ column: "SpanName", op: "in", values: ["a", "b"] }));
      accepts(
        metrics("Sum", {
          column: "AggregationTemporality",
          op: "eq",
          value: "AGGREGATION_TEMPORALITY_DELTA",
        })
      );
      accepts(
        metrics("Sum", {
          column: "AggregationTemporality",
          op: "contains",
          value: "DELTA",
        })
      );
    });
  });

  describe("a numeric column", () => {
    it.each(["contains", "notContains", "startsWith", "endsWith"])(
      "refuses %s",
      (op) => {
        refuses(
          traces({ column: "Duration", op, value: "1" }),
          new RegExp(
            `"Duration" holds numbers, and "${op}" matches text; compare it with eq, neq, gt, gte, lt, lte, in or notIn`
          )
        );
      }
    );

    it("refuses a string that does not spell a number", () => {
      refuses(
        traces({ column: "Duration", op: "eq", value: "kop" }),
        /"Duration" holds numbers: "kop" is not a number/
      );
      refuses(
        logs({ column: "SeverityNumber", op: "neq", value: "ERROR" }),
        /"SeverityNumber" holds numbers: "ERROR" is not a number/
      );
      refuses(
        metrics("Gauge", { column: "Value", op: "in", values: ["1", "x"] }),
        /"Value" holds numbers: "x" is not a number/
      );
      refuses(
        metrics("Gauge", { column: "Value", op: "notIn", values: [""] }),
        /"Value" holds numbers: "" is not a number/
      );
    });

    it("accepts numbers and strings that spell one", () => {
      accepts(traces({ column: "Duration", op: "eq", value: "1500" }));
      accepts(traces({ column: "Duration", op: "eq", value: "1.5" }));
      accepts(traces({ column: "Duration", op: "gt", value: 5 }));
      accepts(
        logs({ column: "SeverityNumber", op: "in", values: ["9", "17"] })
      );
      accepts(logs({ column: "SeverityNumber", op: "in", values: [9, 17] }));
      accepts(metrics("Gauge", { column: "Value", op: "neq", value: "-1e3" }));
    });
  });

  describe("a boolean column", () => {
    it("refuses a text pattern and a string that is neither true nor false", () => {
      refuses(
        metrics("Sum", { column: "IsMonotonic", op: "contains", value: "t" }),
        /"IsMonotonic" holds true or false, and "contains" matches text/
      );
      refuses(
        metrics("Sum", { column: "IsMonotonic", op: "eq", value: "kop" }),
        /"IsMonotonic" holds true or false: "kop" is neither\. Use true or false/
      );
      refuses(
        metrics("Sum", { column: "IsMonotonic", op: "in", values: ["1", "2"] }),
        /"IsMonotonic" holds true or false: "2" is neither/
      );
    });

    it("accepts booleans, 0 and 1, and their spellings", () => {
      accepts(metrics("Sum", { column: "IsMonotonic", op: "eq", value: true }));
      accepts(metrics("Sum", { column: "IsMonotonic", op: "eq", value: 1 }));
      accepts(
        metrics("Sum", { column: "IsMonotonic", op: "eq", value: "true" })
      );
      accepts(
        metrics("Sum", { column: "IsMonotonic", op: "neq", value: "False" })
      );
      accepts(
        metrics("Sum", { column: "IsMonotonic", op: "in", values: ["0", "1"] })
      );
    });
  });

  describe("a time column", () => {
    it("refuses a text pattern and a boolean", () => {
      refuses(
        traces({ column: "Timestamp", op: "contains", value: "2026" }),
        /"Timestamp" is a time, and "contains" matches text/
      );
      refuses(
        logs({ column: "Timestamp", op: "eq", value: true }),
        /"Timestamp" is a time and cannot be compared to the boolean true/
      );
    });

    it("refuses a value that is not an instant, wherever it sits", () => {
      refuses(
        traces({ column: "Timestamp", op: "eq", value: "kop" }),
        /"Timestamp" is a time: "kop" is not a time value/
      );
      refuses(
        metrics("Gauge", { column: "TimeUnix", op: "gte", value: 1796083200 }),
        /looks like seconds, milliseconds or microseconds/
      );
      refuses(
        traces({ column: "Timestamp", op: "gte", value: 1796083390000000 }),
        /1796083390000000 looks like seconds, milliseconds or microseconds/
      );
      refuses(
        metrics("Gauge", {
          column: "StartTimeUnix",
          op: "in",
          values: ["2026-12-01T00:00:00Z", "yesterday"],
        }),
        /"StartTimeUnix" is a time: "yesterday" is not a time value/
      );
      refuses(
        raw("traces", [
          {
            or: [
              { column: "SpanName", op: "eq", value: "a" },
              { and: [{ column: "Timestamp", op: "lt", value: 5 }] },
            ],
          },
        ]),
        /looks like seconds, milliseconds or microseconds/
      );
    });

    it("refuses a number on an exact match and says to send the digits as text", () => {
      refuses(
        traces({ column: "Timestamp", op: "eq", value: 1796083200137000000 }),
        /"eq" matches it to the nanosecond, which a JSON number cannot carry.*Pass the digits as a string/
      );
      refuses(
        metrics("Sum", {
          column: "TimeUnix",
          op: "notIn",
          values: [1796083200137000000, 1796083219137000000],
        }),
        /"notIn" matches it to the nanosecond/
      );
    });

    it("accepts nanoseconds and ISO 8601 date-times", () => {
      accepts(
        traces({ column: "Timestamp", op: "gte", value: 1796083200137000000 })
      );
      accepts(
        traces({ column: "Timestamp", op: "eq", value: "1796083200137000000" })
      );
      accepts(
        logs({
          column: "Timestamp",
          op: "eq",
          value: "2026-12-01T00:00:00.137Z",
        })
      );
      accepts(
        metrics("Sum", {
          column: "TimeUnix",
          op: "in",
          values: ["1796083200137000000", "2026-12-01T00:00:19.137Z"],
        })
      );
      accepts(metrics("Sum", { column: "StartTimeUnix", op: "gt", value: 0 }));
      accepts(metrics("Sum", { column: "StartTimeUnix", op: "eq", value: 0 }));
    });
  });

  describe("a list column", () => {
    it("refuses a comparison of single values", () => {
      refuses(
        metrics("Histogram", {
          column: "ExplicitBounds",
          op: "contains",
          value: "1",
        }),
        /"ExplicitBounds" holds a list of values, and "contains" compares single values; compare the whole list with eq or neq \(a string such as "\[0\.5,0\.99\]"\), or use isNull \/ isNotNull/
      );
      refuses(
        metrics("Summary", {
          column: "ValueAtQuantiles.Value",
          op: "in",
          values: ["1"],
        }),
        /"ValueAtQuantiles\.Value" holds a list of values, and "in" compares single values/
      );
      refuses(
        metrics("Histogram", {
          column: "BucketCounts",
          op: "startsWith",
          value: "[19",
        }),
        /"BucketCounts" holds a list of values, and "startsWith" compares single values.*"\[19,29,10,4\]"/
      );
      // A number is refused by the older rule for non-numeric columns.
      refuses(
        metrics("Histogram", { column: "BucketCounts", op: "gt", value: 1 }),
        /"BucketCounts" is not numeric/
      );
    });

    it("compares the whole list with eq or neq", () => {
      accepts(
        metrics("Histogram", {
          column: "ExplicitBounds",
          op: "eq",
          value: "[10,50,100]",
        })
      );
      accepts(
        metrics("Histogram", {
          column: "BucketCounts",
          op: "neq",
          value: "[19, 29, 10, 4]",
        })
      );
      accepts(
        metrics("Summary", {
          column: "ValueAtQuantiles.Quantile",
          op: "eq",
          value: "[0.5,0.99]",
        })
      );
    });

    it("refuses a value that is not a list the column can hold", () => {
      refuses(
        metrics("Histogram", {
          column: "ExplicitBounds",
          op: "eq",
          value: "kop",
        }),
        /"ExplicitBounds" holds a list of numbers: "kop" is not one\. Write the whole list as a string, such as "\[0\.5,0\.99\]"/
      );
      refuses(
        metrics("Histogram", {
          column: "ExplicitBounds",
          op: "eq",
          value: true,
        }),
        /"ExplicitBounds" holds a list of numbers: true is not one/
      );
      refuses(
        metrics("Histogram", {
          column: "BucketCounts",
          op: "eq",
          value: "[1.5]",
        }),
        /"BucketCounts" holds a list of whole numbers: "\[1\.5\]" is not one\. Write the whole list as a string, such as "\[19,29,10,4\]"/
      );
    });

    it("isListFilterLiteral takes what ClickHouse reads into the column", () => {
      for (const ok of [
        "[]",
        "[ ]",
        "[10,50,100]",
        "[10, 50 ,100 ]",
        "[-1.5e3]",
        "[0.5,0.99]",
      ]) {
        expect(isListFilterLiteral("ExplicitBounds", ok), ok).toBe(true);
      }
      for (const ok of [
        "[]",
        "[0]",
        "[19,29,10,4]",
        "[ 19, 29 ]",
        "[99999999999999999999]",
      ]) {
        expect(isListFilterLiteral("BucketCounts", ok), ok).toBe(true);
      }
      // Each of these reaches ClickHouse as an array it cannot read.
      for (const bad of [
        "",
        "kop",
        "10,50",
        "[1,2",
        "[1,]",
        " [1]",
        "[1] ",
        "[+1]",
        "[.5]",
        "[1.]",
        "[007]",
        "[inf]",
        "[null]",
        '["a"]',
        "[[1]]",
        "[1;2]",
        "[1\n]",
      ]) {
        expect(
          isListFilterLiteral("ExplicitBounds", bad),
          JSON.stringify(bad)
        ).toBe(false);
      }
      for (const bad of ["[1.0]", "[1e1]", "[-1]", "[00]", "[007]"]) {
        expect(isListFilterLiteral("BucketCounts", bad), bad).toBe(false);
      }
      expect(isListFilterLiteral("Duration", "[1]")).toBe(false);
      // Linear in the length of the list.
      const started = performance.now();
      expect(
        isListFilterLiteral("ExplicitBounds", "[" + "1,".repeat(200_000) + "x]")
      ).toBe(false);
      expect(performance.now() - started).toBeLessThan(1000);
    });

    it("accepts a null check", () => {
      accepts(
        metrics("Histogram", { column: "BucketCounts", op: "isNotNull" })
      );
    });
  });

  it("leaves attributes alone: their values are text the backends coerce", () => {
    const attr = { container: "SpanAttributes", key: "http.route" };
    accepts(traces({ column: attr, op: "eq", value: true }));
    accepts(traces({ column: attr, op: "contains", value: "1" }));
    accepts(traces({ column: attr, op: "gt", value: 5 }));
    accepts(traces({ column: "service.name", op: "eq", value: true }));
    accepts(traces({ column: "service.name", op: "eq", value: 5 }));
  });

  it("keeps the null checks of every kind of column", () => {
    for (const column of ["SpanName", "Duration", "Timestamp"]) {
      accepts(traces({ column, op: "isNull" }));
      accepts(traces({ column, op: "isNotNull" }));
    }
  });
});

describe("a measure alias cannot repeat another key of the result row (KOP-235)", () => {
  const agg = (over: object): KopaiQuery =>
    asTestQuery({
      signal: "traces",
      mode: "aggregate",
      timeDimension: tdRelative,
      output: { type: "summary" },
      measures: [{ op: "COUNT", as: "c" }],
      ...over,
    });

  it("refuses an alias that is also a dimension", () => {
    const q = agg({
      dimensions: ["SpanName"],
      measures: [{ op: "COUNT", as: "SpanName" }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(KopaiQueryValidationError);
    expect(() => validateKopaiQuery(q)).toThrow(
      /Measure alias "SpanName" is also a dimension of this query.*rename the measure/
    );
  });

  it("refuses an alias that is the pinned MetricType dimension", () => {
    const q = asTestQuery({
      signal: "metrics",
      mode: "aggregate",
      timeDimension: tdRelative,
      output: { type: "summary" },
      filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
      dimensions: ["MetricType"],
      measures: [{ op: "COUNT", as: "MetricType" }],
    });
    expect(() => validateKopaiQuery(q)).toThrow(
      /Measure alias "MetricType" is also a dimension/
    );
  });

  it("refuses bucket_start in a time series and allows it in a summary", () => {
    const measures = [{ op: "COUNT", as: "bucket_start" }];
    expect(() =>
      validateKopaiQuery(
        agg({ measures, output: { type: "timeSeries", granularity: "5m" } })
      )
    ).toThrow(/Measure alias "bucket_start" is the key a time series gives/);
    expect(() => validateKopaiQuery(agg({ measures }))).not.toThrow();
  });

  it("allows an alias that names a column the row does not carry", () => {
    expect(() =>
      validateKopaiQuery(
        agg({
          dimensions: ["SpanName"],
          measures: [{ op: "SUM", column: "Duration", as: "Duration" }],
        })
      )
    ).not.toThrow();
  });
});
