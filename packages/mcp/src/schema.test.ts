/// <reference types="vitest/globals" />
import { kopaiQuery, type datasource } from "@kopai/core";
import { Ajv2020 } from "ajv/dist/2020.js";
import { z } from "zod";

import { dedupe } from "./dedupe.js";
import {
  METRICS_DISCOVER_TOOL_INPUT_SCHEMA,
  QUERY_TOOL_INPUT_SCHEMA,
} from "./schema.js";
import { runMetricsDiscoverTool } from "./tools.js";

const RAW_SCHEMA = z.toJSONSchema(z.object({ query: kopaiQuery.KopaiQuery }), {
  io: "input",
}) as Record<string, unknown>;

// No `ajv-formats`: the generated document contains no `format` keyword at
// all — zod emits the ISO datetime constraint as a `pattern` — so a format
// library would add a dependency and validate nothing.
function compile(schema: Record<string, unknown>) {
  const ajv = new Ajv2020({ strict: false, allErrors: false });
  return ajv.compile(schema);
}

const td = { type: "relative", lookback: "1h" };

const VALID: Array<[string, unknown]> = [
  [
    "traces/aggregate minimal",
    {
      query: {
        signal: "traces",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "c" }],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  [
    "traces/aggregate timeSeries + dimensions + filters",
    {
      query: {
        signal: "traces",
        mode: "aggregate",
        measures: [{ op: "P95", column: "Duration", as: "p95" }],
        dimensions: ["service.name"],
        filters: [{ column: "StatusCode", op: "eq", value: "Error" }],
        timeDimension: td,
        output: { type: "timeSeries", granularity: "5m" },
        limit: 100,
      },
    },
  ],
  [
    "traces/aggregate nested logical filter",
    {
      query: {
        signal: "traces",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "c" }],
        filters: [
          {
            or: [
              { column: "service.name", op: "eq", value: "a" },
              {
                and: [
                  { column: "SpanName", op: "eq", value: "x" },
                  { column: "Duration", op: "gt", value: 5 },
                ],
              },
            ],
          },
        ],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  [
    "traces/aggregate in-filter + having + orderBy",
    {
      query: {
        signal: "traces",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "c" }],
        dimensions: ["SpanName"],
        filters: [
          { column: "SpanKind", op: "in", values: ["Server", "Client"] },
        ],
        havings: [{ measure: "c", op: "gt", value: 10 }],
        orderBy: [{ type: "measure", alias: "c", direction: "desc" }],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  [
    "traces/raw",
    {
      query: {
        signal: "traces",
        mode: "raw",
        dimensions: ["SpanId"],
        timeDimension: td,
      },
    },
  ],
  [
    "traces/raw attr-ref dimension",
    {
      query: {
        signal: "traces",
        mode: "raw",
        dimensions: [{ container: "SpanAttributes", key: "http.method" }],
        timeDimension: td,
        limit: 50,
      },
    },
  ],
  [
    "logs/aggregate",
    {
      query: {
        signal: "logs",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "n" }],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  [
    "logs/raw absolute window",
    {
      query: {
        signal: "logs",
        mode: "raw",
        dimensions: ["Body"],
        timeDimension: {
          type: "absolute",
          startTime: "2026-01-01T00:00:00Z",
          endTime: "2026-01-02T00:00:00Z",
        },
      },
    },
  ],
  [
    "metrics/aggregate",
    {
      query: {
        signal: "metrics",
        mode: "aggregate",
        measures: [{ op: "AVG", column: "Value", as: "v" }],
        filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  [
    "metrics/raw",
    {
      query: {
        signal: "metrics",
        mode: "raw",
        dimensions: ["Value"],
        timeDimension: td,
      },
    },
  ],
  [
    "metrics/aggregate histogram quantile and request rate",
    {
      query: {
        signal: "metrics",
        mode: "aggregate",
        measures: [
          { op: "HISTOGRAM_QUANTILE", quantile: 0.95, as: "p95" },
          { op: "HISTOGRAM_AVG", as: "avg" },
          { op: "RATE", column: "Count", as: "rps" },
        ],
        filters: [{ column: "MetricType", op: "eq", value: "Histogram" }],
        timeDimension: td,
        output: { type: "timeSeries", granularity: "5m" },
      },
    },
  ],
  [
    "metrics/aggregate counter increase and summary quantile",
    {
      query: {
        signal: "metrics",
        mode: "aggregate",
        measures: [
          { op: "INCREASE", column: "Value", as: "inc" },
          { op: "SUMMARY_QUANTILE", quantile: 0.99, as: "p99" },
        ],
        filters: [{ column: "MetricType", op: "eq", value: "Sum" }],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
];

const INVALID: Array<[string, unknown]> = [
  [
    "missing timeDimension",
    { query: { signal: "traces", mode: "raw", dimensions: ["SpanId"] } },
  ],
  [
    "unknown column",
    {
      query: {
        signal: "traces",
        mode: "raw",
        dimensions: ["NoSuchColumn"],
        timeDimension: td,
      },
    },
  ],
  [
    "wrong-signal column",
    {
      query: {
        signal: "logs",
        mode: "raw",
        dimensions: ["SpanKind"],
        timeDimension: td,
      },
    },
  ],
  [
    "unknown signal",
    { query: { signal: "events", mode: "raw", timeDimension: td } },
  ],
  ["missing mode", { query: { signal: "traces", timeDimension: td } }],
  [
    "limit 0",
    { query: { signal: "traces", mode: "raw", timeDimension: td, limit: 0 } },
  ],
  [
    "limit above the schema cap",
    {
      query: { signal: "traces", mode: "raw", timeDimension: td, limit: 20000 },
    },
  ],
  [
    "bad lookback",
    {
      query: {
        signal: "traces",
        mode: "raw",
        timeDimension: { type: "relative", lookback: "0h" },
      },
    },
  ],
  [
    "measure on the wrong signal",
    {
      query: {
        signal: "logs",
        mode: "aggregate",
        measures: [{ op: "P95", column: "Duration", as: "p" }],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  [
    "timeSeries without granularity",
    {
      query: {
        signal: "traces",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "c" }],
        timeDimension: td,
        output: { type: "timeSeries" },
      },
    },
  ],
  [
    "quantile outside (0, 1)",
    {
      query: {
        signal: "metrics",
        mode: "aggregate",
        measures: [{ op: "HISTOGRAM_QUANTILE", quantile: 1, as: "p" }],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  [
    "histogram quantile with a column",
    {
      query: {
        signal: "metrics",
        mode: "aggregate",
        measures: [
          {
            op: "HISTOGRAM_QUANTILE",
            quantile: 0.5,
            column: "BucketCounts",
            as: "p",
          },
        ],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  [
    "counter op on traces",
    {
      query: {
        signal: "traces",
        mode: "aggregate",
        measures: [{ op: "RATE", column: "Duration", as: "r" }],
        timeDimension: td,
        output: { type: "summary" },
      },
    },
  ],
  ["no query key", {}],
  ["query is not an object", { query: "hello" }],
];

describe("QUERY_TOOL_INPUT_SCHEMA", () => {
  it("has an object root, as MCP requires of a tool input schema", () => {
    expect(QUERY_TOOL_INPUT_SCHEMA.type).toBe("object");
  });

  it("closes every object, so an unknown key is a schema violation", () => {
    // In `io: "input"` mode zod leaves a plain `z.object` open, which
    // advertised a tool that would accept a misspelled key and then run the
    // query without it. The query shapes are strict, so the document says so.
    const doc = JSON.stringify(QUERY_TOOL_INPUT_SCHEMA);
    expect(QUERY_TOOL_INPUT_SCHEMA.additionalProperties).toBe(false);
    expect(
      doc.split('"additionalProperties":false').length - 1
    ).toBeGreaterThan(50);
    const validate = compile(QUERY_TOOL_INPUT_SCHEMA);
    expect(
      validate({
        query: {
          signal: "traces",
          mode: "raw",
          timeDimension: td,
          filter: [{ column: "StatusCode", op: "eq", value: "Error" }],
        },
      })
    ).toBe(false);
    expect(
      validate({
        query: { signal: "traces", mode: "raw", timeDimension: td },
        limit: 5,
      })
    ).toBe(false);
  });

  // The tool schema is generated from the zod descriptions, so what a model
  // is told about the distribution ops arrives through it (KOP-70).
  it("advertises the distribution ops and how to report them", () => {
    const doc = JSON.stringify(QUERY_TOOL_INPUT_SCHEMA);
    for (const op of kopaiQuery.DISTRIBUTION_OPS) {
      expect(doc).toContain(`"const":"${op}"`);
    }
    expect(doc).toContain("show only the value");
    expect(doc).toContain("IsMonotonic");
  });

  it("compiles under a 2020-12 validator — every $ref resolves", () => {
    expect(() => compile(QUERY_TOOL_INPUT_SCHEMA)).not.toThrow();
  });

  it("is deduplicated into $defs and much smaller than the raw document", () => {
    const rawLen = JSON.stringify(RAW_SCHEMA).length;
    const outLen = JSON.stringify(QUERY_TOOL_INPUT_SCHEMA).length;
    expect(
      Object.keys(QUERY_TOOL_INPUT_SCHEMA.$defs ?? {}).length
    ).toBeGreaterThan(0);
    // Measured at 79.2%. Asserted loosely so that a schema change is not a
    // test failure, while a silent loss of deduplication still is.
    expect(outLen).toBeLessThan(rawLen * 0.5);
  });

  it("accepts every valid query the raw schema accepts", () => {
    const validate = compile(QUERY_TOOL_INPUT_SCHEMA);
    for (const [name, input] of VALID) {
      expect(validate(input), `${name} should be accepted`).toBe(true);
    }
  });

  it("rejects every invalid query the raw schema rejects", () => {
    const validate = compile(QUERY_TOOL_INPUT_SCHEMA);
    for (const [name, input] of INVALID) {
      expect(validate(input), `${name} should be rejected`).toBe(false);
    }
  });
});

describe("dedupe is lossless on the real query schema", () => {
  // The property the whole reduction rests on: the deduplicated document must
  // accept and reject exactly what the raw one does. A $ref pointing at the
  // wrong definition would still compile and would still look like a schema.
  const validateRaw = compile(RAW_SCHEMA);
  const validateDeduped = compile(dedupe(structuredClone(RAW_SCHEMA)));

  it("agrees with the raw schema on every hand-written case", () => {
    for (const [name, input] of [...VALID, ...INVALID]) {
      expect(validateDeduped(input), `disagreed on: ${name}`).toBe(
        validateRaw(input)
      );
    }
  });

  it("agrees with the raw schema across 4,000 mutated inputs", () => {
    const corpus = VALID.map(([, input]) => input);
    const pick = <T>(xs: T[]): T => {
      const chosen = xs[Math.floor(Math.random() * xs.length)];
      if (chosen === undefined) throw new Error("pick from an empty array");
      return chosen;
    };
    const disagreements: string[] = [];

    for (let i = 0; i < 4000; i++) {
      const mutated = structuredClone(pick(corpus)) as Record<string, unknown>;
      const sites: Array<[Record<string, unknown>, string]> = [];
      (function walk(x: unknown) {
        if (x && typeof x === "object") {
          for (const k of Object.keys(x as Record<string, unknown>)) {
            sites.push([x as Record<string, unknown>, k]);
            walk((x as Record<string, unknown>)[k]);
          }
        }
      })(mutated);
      if (sites.length === 0) continue;

      const [obj, key] = pick(sites);
      const roll = Math.random();
      if (roll < 0.35) delete obj[key];
      else if (roll < 0.7)
        obj[key] = pick([null, 0, -1, "zzz", [], {}, true, 99999] as unknown[]);
      else obj[`${key}_x`] = "extra";

      if (validateRaw(mutated) !== validateDeduped(mutated)) {
        disagreements.push(JSON.stringify(mutated).slice(0, 160));
      }
    }

    expect(disagreements).toEqual([]);
  });
});

describe("METRICS_DISCOVER_TOOL_INPUT_SCHEMA", () => {
  const validate = compile(METRICS_DISCOVER_TOOL_INPUT_SCHEMA);

  it("is an object schema with no conditional at its root", () => {
    expect(METRICS_DISCOVER_TOOL_INPUT_SCHEMA.type).toBe("object");
    for (const keyword of ["anyOf", "oneOf", "allOf", "if", "required"]) {
      expect(METRICS_DISCOVER_TOOL_INPUT_SCHEMA).not.toHaveProperty(keyword);
    }
    expect(
      Object.keys(
        METRICS_DISCOVER_TOOL_INPUT_SCHEMA.properties as Record<string, unknown>
      )
    ).toEqual(["service", "metricType", "nameContains", "cursor"]);
  });

  // The handler validates on its own — the SDK's validator is pass-through —
  // so the document must not advertise a different rule from the one applied.
  // Each case is run through both.
  it.each<[string, Record<string, unknown>, boolean]>([
    ["no arguments", {}, true],
    [
      "every argument",
      { service: "a", metricType: "Gauge", nameContains: "b", cursor: "c" },
      true,
    ],
    ["an unknown key", { name: "x" }, false],
    ["an empty `service`", { service: "" }, false],
    ["an empty `nameContains`", { nameContains: "" }, false],
    ["an empty `cursor`", { cursor: "" }, false],
    ["a wrongly cased `metricType`", { metricType: "gauge" }, false],
    // Code points, not UTF-16 units: 512 units, 256 code points.
    ["a `service` of 256 emoji", { service: "\u{1F600}".repeat(256) }, true],
    ["a `service` of 257 emoji", { service: "\u{1F600}".repeat(257) }, false],
    [
      "a `nameContains` of 255 emoji",
      { nameContains: "\u{1F600}".repeat(255) },
      true,
    ],
    [
      "a `nameContains` of 256 characters",
      { nameContains: "x".repeat(256) },
      false,
    ],
    ["a `cursor` of 16,385 characters", { cursor: "A".repeat(16_385) }, false],
  ])("judges %s the way the handler does", async (_, input, accepted) => {
    expect(validate(input)).toBe(accepted);
    const run = await runMetricsDiscoverTool(input, {
      readTelemetryDatasource: {
        discoverMetrics: async () => ({ metrics: [] }),
      } as unknown as datasource.ReadTelemetryDatasource,
    });
    // An accepted cursor of "c" is still not one this tool returned. The
    // schema cannot know that, so that is the one issue allowed to remain.
    const issues = (run.result.structuredContent as { issues?: unknown[] })
      .issues;
    if (accepted && input.cursor !== undefined) {
      expect(issues).toEqual([
        { path: "cursor", message: "Not a cursor this tool returned." },
      ]);
    } else {
      expect(run.outcome).toBe(accepted ? "ok" : "invalid_input");
    }
  });
});
