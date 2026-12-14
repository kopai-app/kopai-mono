import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  expectTypeOf,
} from "vitest";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { ClickHouseReadDatasource } from "./datasource.js";
import { createOtelTables } from "./test/otel-ddl.js";
import {
  kopaiQuery,
  kopaiQueryCompiler,
  type denormalizedSignals,
  type kopaiQuery as kopaiQueryNs,
} from "@kopai/core";

// ---------------------------------------------------------------------------
// Six-narrow-method test file. Mirrors datasource-query.test.ts but exercises
// the per-(signal,mode) entry points and runs inline type tests. Uses its
// own database name so it can run independently alongside the other file.
// ---------------------------------------------------------------------------

const CLICKHOUSE_HTTP_PORT = 8123;
const TEST_DATABASE = "test_q6_db";
const CONTAINER_STARTUP_TIMEOUT = 60_000;

let container: StartedTestContainer;
let adminClient: ClickHouseClient;
let ds: ClickHouseReadDatasource;
let baseUrl: string;

const dirname = path.dirname(fileURLToPath(import.meta.url));

function assertDefined<T>(
  value: T | undefined | null,
  msg = "Expected defined"
): asserts value is T {
  if (value === undefined || value === null) throw new Error(msg);
}

// Always false at runtime, typed as boolean so the type-only branch
// remains type-checked without being flagged as unreachable code.
const NEVER_TRUE: boolean = false;

function requestContext() {
  return {
    database: TEST_DATABASE,
    username: "default",
    password: "",
  };
}

function relativeWindow() {
  return {
    type: "absolute" as const,
    startTime: "2020-01-01T00:00:00.000Z",
    endTime: "2030-01-01T00:00:00.000Z",
  };
}

function makeSpan(
  overrides: Partial<Record<string, unknown>> & {
    Timestamp: string;
    TraceId: string;
    SpanId: string;
    SpanName: string;
    ServiceName: string;
  }
) {
  return {
    ParentSpanId: "",
    TraceState: "",
    SpanKind: "SERVER",
    ResourceAttributes: {},
    ScopeName: "",
    ScopeVersion: "",
    SpanAttributes: {},
    Duration: 1000000,
    StatusCode: "Ok",
    StatusMessage: "",
    "Events.Timestamp": [],
    "Events.Name": [],
    "Events.Attributes": [],
    "Links.TraceId": [],
    "Links.SpanId": [],
    "Links.TraceState": [],
    "Links.Attributes": [],
    ...overrides,
  };
}

beforeAll(async () => {
  container = await new GenericContainer(
    "clickhouse/clickhouse-server:25.6-alpine"
  )
    .withExposedPorts(CLICKHOUSE_HTTP_PORT)
    .withBindMounts([
      {
        source: path.join(dirname, "test-users.xml"),
        target: "/etc/clickhouse-server/users.d/test-users.xml",
      },
    ])
    .withWaitStrategy(
      Wait.forHttp("/", CLICKHOUSE_HTTP_PORT).forResponsePredicate(
        (response) => response === "Ok.\n"
      )
    )
    .start();

  baseUrl = `http://${container.getHost()}:${String(container.getMappedPort(CLICKHOUSE_HTTP_PORT))}`;

  adminClient = createClient({
    url: baseUrl,
    username: "default",
    password: "",
  });

  await adminClient.command({
    query: `CREATE DATABASE IF NOT EXISTS ${TEST_DATABASE}`,
  });

  const dbClient = createClient({
    url: baseUrl,
    database: TEST_DATABASE,
    username: "default",
    password: "",
  });

  await createOtelTables(dbClient);
  await seedTraces(dbClient);
  await seedLogs(dbClient);
  await seedMetrics(dbClient);
  await dbClient.close();

  ds = new ClickHouseReadDatasource(baseUrl);
}, CONTAINER_STARTUP_TIMEOUT);

afterAll(async () => {
  await ds?.close();
  await adminClient?.close();
  await container?.stop();
});

async function seedTraces(client: ClickHouseClient) {
  await client.insert({
    table: "otel_traces",
    values: [
      makeSpan({
        Timestamp: "2024-01-01 00:00:01.000000000",
        TraceId: "trace-001",
        SpanId: "span-001",
        SpanName: "GET /api/users",
        ServiceName: "user-service",
        ResourceAttributes: { "service.version": "1.0" },
        SpanAttributes: { "http.method": "GET" },
        Duration: 5000000,
      }),
      makeSpan({
        Timestamp: "2024-01-01 00:00:02.000000000",
        TraceId: "trace-001",
        SpanId: "span-002",
        ParentSpanId: "span-001",
        SpanName: "DB query",
        SpanKind: "CLIENT",
        ServiceName: "user-service",
        ResourceAttributes: { "service.version": "1.0" },
        SpanAttributes: { "db.system": "postgresql" },
        Duration: 2000000,
      }),
      makeSpan({
        Timestamp: "2024-01-01 00:00:03.000000000",
        TraceId: "trace-002",
        SpanId: "span-003",
        SpanName: "POST /api/orders",
        ServiceName: "order-service",
        ResourceAttributes: { "service.version": "2.0" },
        SpanAttributes: { "http.method": "POST" },
        Duration: 15000000,
        StatusCode: "Error",
        StatusMessage: "Internal server error",
      }),
    ],
    format: "JSONEachRow",
  });
}

async function seedLogs(client: ClickHouseClient) {
  await client.insert({
    table: "otel_logs",
    values: [
      {
        Timestamp: "2024-01-01 00:00:01.000000000",
        TraceId: "trace-001",
        SpanId: "span-001",
        TraceFlags: 0,
        SeverityText: "INFO",
        SeverityNumber: 9,
        ServiceName: "user-service",
        Body: "Request received",
        ResourceSchemaUrl: "",
        ResourceAttributes: { "service.version": "1.0" },
        ScopeSchemaUrl: "",
        ScopeName: "",
        ScopeVersion: "",
        ScopeAttributes: {},
        LogAttributes: { "request.id": "req-001" },
      },
      {
        Timestamp: "2024-01-01 00:00:02.000000000",
        TraceId: "trace-001",
        SpanId: "span-002",
        TraceFlags: 0,
        SeverityText: "ERROR",
        SeverityNumber: 17,
        ServiceName: "user-service",
        Body: "Database connection failed",
        ResourceSchemaUrl: "",
        ResourceAttributes: { "service.version": "1.0" },
        ScopeSchemaUrl: "",
        ScopeName: "",
        ScopeVersion: "",
        ScopeAttributes: {},
        LogAttributes: { "error.type": "ConnectionError" },
        EventName: "db.connection.error",
      },
      {
        Timestamp: "2024-01-01 00:00:03.000000000",
        TraceId: "",
        SpanId: "",
        TraceFlags: 0,
        SeverityText: "WARN",
        SeverityNumber: 13,
        ServiceName: "order-service",
        Body: "Slow query detected",
        ResourceSchemaUrl: "",
        ResourceAttributes: {},
        ScopeSchemaUrl: "",
        ScopeName: "",
        ScopeVersion: "",
        ScopeAttributes: {},
        LogAttributes: {},
      },
    ],
    format: "JSONEachRow",
  });
}

async function seedMetrics(client: ClickHouseClient) {
  const baseGauge = {
    ResourceAttributes: { "service.version": "1.0" },
    ResourceSchemaUrl: "",
    ScopeName: "otel-sdk",
    ScopeVersion: "1.0.0",
    ScopeAttributes: {},
    ScopeDroppedAttrCount: 0,
    ScopeSchemaUrl: "",
    ServiceName: "user-service",
    MetricName: "system.cpu.utilization",
    MetricDescription: "",
    MetricUnit: "1",
    StartTimeUnix: "2024-01-01 00:00:00.000000000",
    Flags: 0,
    "Exemplars.FilteredAttributes": [],
    "Exemplars.TimeUnix": [],
    "Exemplars.Value": [],
    "Exemplars.SpanId": [],
    "Exemplars.TraceId": [],
  };

  await client.insert({
    table: "otel_metrics_gauge",
    values: [
      {
        ...baseGauge,
        Attributes: { cpu: "0" },
        TimeUnix: "2024-01-01 00:00:01.000000000",
        Value: 0.75,
      },
      {
        ...baseGauge,
        Attributes: { cpu: "1" },
        TimeUnix: "2024-01-01 00:00:02.000000000",
        Value: 0.82,
      },
      {
        ...baseGauge,
        Attributes: { cpu: "2" },
        TimeUnix: "2024-01-01 00:00:03.000000000",
        Value: 0.6,
      },
    ],
    format: "JSONEachRow",
  });

  await client.insert({
    table: "otel_metrics_sum",
    values: [
      {
        ResourceAttributes: { "service.version": "1.0" },
        ResourceSchemaUrl: "",
        ScopeName: "otel-sdk",
        ScopeVersion: "1.0.0",
        ScopeAttributes: {},
        ScopeDroppedAttrCount: 0,
        ScopeSchemaUrl: "",
        ServiceName: "user-service",
        MetricName: "http.server.request.count",
        MetricDescription: "Total HTTP requests",
        MetricUnit: "{requests}",
        Attributes: { "http.method": "GET" },
        StartTimeUnix: "2024-01-01 00:00:00.000000000",
        TimeUnix: "2024-01-01 00:00:01.000000000",
        Value: 42,
        Flags: 0,
        "Exemplars.FilteredAttributes": [],
        "Exemplars.TimeUnix": [],
        "Exemplars.Value": [],
        "Exemplars.SpanId": [],
        "Exemplars.TraceId": [],
        AggregationTemporality: 2,
        IsMonotonic: true,
      },
    ],
    format: "JSONEachRow",
  });
}

// ---------------------------------------------------------------------------
// queryTracesRaw
// ---------------------------------------------------------------------------
describe("ClickHouseReadDatasource.queryTracesRaw", () => {
  it("returns all spans (no filter)", async () => {
    const result = await ds.queryTracesRaw({
      signal: "traces",
      mode: "raw",
      dimensions: ["TraceId", "SpanId"],
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(3);
    expect(result.nextCursor).toBeNull();
  });

  it("filters by TraceId", async () => {
    const result = await ds.queryTracesRaw({
      signal: "traces",
      mode: "raw",
      dimensions: ["TraceId", "SpanId"],
      filters: [{ column: "TraceId", op: "eq", value: "trace-001" }],
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(2);
    expect(result.data.every((r) => r.TraceId === "trace-001")).toBe(true);
  });

  it("paginates with cursor", async () => {
    const page1 = await ds.queryTracesRaw({
      signal: "traces",
      mode: "raw",
      dimensions: ["TraceId", "SpanId"],
      filters: [{ column: "TraceId", op: "eq", value: "trace-001" }],
      timeDimension: relativeWindow(),
      limit: 1,
      requestContext: requestContext(),
    });
    expect(page1.data.length).toBe(1);
    expect(page1.nextCursor).not.toBeNull();
    assertDefined(page1.nextCursor);

    const page2 = await ds.queryTracesRaw({
      signal: "traces",
      mode: "raw",
      dimensions: ["TraceId", "SpanId"],
      filters: [{ column: "TraceId", op: "eq", value: "trace-001" }],
      timeDimension: relativeWindow(),
      limit: 1,
      cursor: page1.nextCursor,
      requestContext: requestContext(),
    });
    expect(page2.data.length).toBe(1);
    expect(page2.nextCursor).toBeNull();
    const r1 = page1.data[0];
    const r2 = page2.data[0];
    assertDefined(r1);
    assertDefined(r2);
    expect(r1.SpanId).not.toBe(r2.SpanId);
  });

  it("throws without requestContext", async () => {
    await expect(
      ds.queryTracesRaw({
        signal: "traces",
        mode: "raw",
        dimensions: ["TraceId"],
        timeDimension: relativeWindow(),
      })
    ).rejects.toThrow("requestContext must provide");
  });

  it("return type narrows to { data: OtelTracesRow[]; nextCursor: string | null }", () => {
    type R = Awaited<ReturnType<typeof ds.queryTracesRaw>>;
    expectTypeOf<R>().toEqualTypeOf<{
      data: denormalizedSignals.OtelTracesRow[];
      nextCursor: string | null;
    }>();
  });

  it("rejects a LogRawQuery at compile time", () => {
    if (NEVER_TRUE) {
      const logQ: kopaiQueryNs.LogRawQuery = {
        signal: "logs",
        mode: "raw",
        dimensions: ["Body"],
        timeDimension: relativeWindow(),
      };
      // @ts-expect-error LogRawQuery is not assignable to TraceRawQuery
      void ds.queryTracesRaw({ ...logQ, requestContext: requestContext() });
    }
    expect(true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// queryTracesAggregate
// ---------------------------------------------------------------------------
describe("ClickHouseReadDatasource.queryTracesAggregate", () => {
  it("counts spans per service", async () => {
    const result = await ds.queryTracesAggregate({
      signal: "traces",
      mode: "aggregate",
      dimensions: ["service.name"],
      measures: [{ op: "COUNT", as: "n" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    const map = new Map(
      result.data.map((r) => [String(r["service.name"]), Number(r.n)])
    );
    expect(map.get("user-service")).toBe(2);
    expect(map.get("order-service")).toBe(1);
  });

  it("computes ERROR_RATE per service", async () => {
    const result = await ds.queryTracesAggregate({
      signal: "traces",
      mode: "aggregate",
      dimensions: ["service.name"],
      measures: [{ op: "ERROR_RATE", as: "err" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    const map = new Map(
      result.data.map((r) => [String(r["service.name"]), Number(r.err)])
    );
    expect(map.get("user-service")).toBe(0);
    expect(map.get("order-service")).toBe(1);
  });

  it("return type narrows to { data: KopaiAggregateRow[] }", () => {
    type R = Awaited<ReturnType<typeof ds.queryTracesAggregate>>;
    expectTypeOf<R>().toEqualTypeOf<{
      data: kopaiQueryNs.KopaiAggregateRow[];
    }>();
  });

  it("rejects a TraceRawQuery at compile time", () => {
    if (NEVER_TRUE) {
      const rawQ: kopaiQueryNs.TraceRawQuery = {
        signal: "traces",
        mode: "raw",
        dimensions: ["SpanId"],
        timeDimension: relativeWindow(),
      };
      // @ts-expect-error TraceRawQuery is not assignable to TraceAggregateQuery
      void ds.queryTracesAggregate({
        ...rawQ,
        requestContext: requestContext(),
      });
    }
    expect(true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// queryLogsRaw
// ---------------------------------------------------------------------------
describe("ClickHouseReadDatasource.queryLogsRaw", () => {
  it("returns all logs", async () => {
    const result = await ds.queryLogsRaw({
      signal: "logs",
      mode: "raw",
      dimensions: ["Timestamp", "Body"],
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(3);
  });

  it("filters by SeverityText", async () => {
    const result = await ds.queryLogsRaw({
      signal: "logs",
      mode: "raw",
      dimensions: ["Timestamp", "SeverityText"],
      filters: [{ column: "SeverityText", op: "eq", value: "ERROR" }],
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(1);
    const row = result.data[0];
    assertDefined(row);
    expect(row.SeverityText).toBe("ERROR");
  });

  it("return type narrows to { data: OtelLogsRow[]; nextCursor: string | null }", () => {
    type R = Awaited<ReturnType<typeof ds.queryLogsRaw>>;
    expectTypeOf<R>().toEqualTypeOf<{
      data: denormalizedSignals.OtelLogsRow[];
      nextCursor: string | null;
    }>();
  });

  it("rejects a TraceRawQuery at compile time", () => {
    if (NEVER_TRUE) {
      const traceQ: kopaiQueryNs.TraceRawQuery = {
        signal: "traces",
        mode: "raw",
        dimensions: ["SpanId"],
        timeDimension: relativeWindow(),
      };
      // @ts-expect-error TraceRawQuery is not assignable to LogRawQuery
      void ds.queryLogsRaw({ ...traceQ, requestContext: requestContext() });
    }
    expect(true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// queryLogsAggregate
// ---------------------------------------------------------------------------
describe("ClickHouseReadDatasource.queryLogsAggregate", () => {
  it("counts logs per service", async () => {
    const result = await ds.queryLogsAggregate({
      signal: "logs",
      mode: "aggregate",
      dimensions: ["service.name"],
      measures: [{ op: "COUNT", as: "n" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    const map = new Map(
      result.data.map((r) => [String(r["service.name"]), Number(r.n)])
    );
    expect(map.get("user-service")).toBe(2);
    expect(map.get("order-service")).toBe(1);
  });

  it("avg SeverityNumber per service", async () => {
    const result = await ds.queryLogsAggregate({
      signal: "logs",
      mode: "aggregate",
      dimensions: ["service.name"],
      measures: [{ op: "AVG", column: "SeverityNumber", as: "avg_sev" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    const user = result.data.find((r) => r["service.name"] === "user-service");
    assertDefined(user);
    expect(Number(user.avg_sev)).toBe(13); // avg of 9 and 17
  });

  it("return type narrows to { data: KopaiAggregateRow[] }", () => {
    type R = Awaited<ReturnType<typeof ds.queryLogsAggregate>>;
    expectTypeOf<R>().toEqualTypeOf<{
      data: kopaiQueryNs.KopaiAggregateRow[];
    }>();
  });

  it("rejects a MetricAggregateQuery at compile time", () => {
    if (NEVER_TRUE) {
      const metricQ: kopaiQueryNs.MetricAggregateQuery = {
        signal: "metrics",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "c" }],
        timeDimension: relativeWindow(),
        output: { type: "summary" },
      };
      // @ts-expect-error MetricAggregateQuery is not assignable to LogAggregateQuery
      void ds.queryLogsAggregate({
        ...metricQ,
        requestContext: requestContext(),
      });
    }
    expect(true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// queryMetricsRaw
// ---------------------------------------------------------------------------
describe("ClickHouseReadDatasource.queryMetricsRaw", () => {
  it("returns Gauge rows with MetricType filter", async () => {
    const result = await ds.queryMetricsRaw({
      signal: "metrics",
      mode: "raw",
      dimensions: ["MetricName", "Value"],
      filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(3);
    const row = result.data[0];
    assertDefined(row);
    expect(row.MetricType).toBe("Gauge");
  });

  it("rejects metric query without a MetricType filter", async () => {
    await expect(
      ds.queryMetricsRaw({
        signal: "metrics",
        mode: "raw",
        dimensions: ["MetricName"],
        timeDimension: relativeWindow(),
        requestContext: requestContext(),
      })
    ).rejects.toThrow(/MetricType/);
  });

  it("return type narrows to { data: OtelMetricsRow[]; nextCursor: string | null }", () => {
    type R = Awaited<ReturnType<typeof ds.queryMetricsRaw>>;
    expectTypeOf<R>().toEqualTypeOf<{
      data: denormalizedSignals.OtelMetricsRow[];
      nextCursor: string | null;
    }>();
  });

  it("rejects a LogRawQuery at compile time", () => {
    if (NEVER_TRUE) {
      const logQ: kopaiQueryNs.LogRawQuery = {
        signal: "logs",
        mode: "raw",
        dimensions: ["Body"],
        timeDimension: relativeWindow(),
      };
      // @ts-expect-error LogRawQuery is not assignable to MetricRawQuery
      void ds.queryMetricsRaw({ ...logQ, requestContext: requestContext() });
    }
    expect(true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// queryMetricsAggregate
// ---------------------------------------------------------------------------
describe("ClickHouseReadDatasource.queryMetricsAggregate", () => {
  it("sums Sum-type Value grouped by attribute", async () => {
    const result = await ds.queryMetricsAggregate({
      signal: "metrics",
      mode: "aggregate",
      dimensions: [{ container: "Attributes", key: "http.method" }],
      measures: [{ op: "SUM", column: "Value", as: "total" }],
      filters: [{ column: "MetricType", op: "eq", value: "Sum" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(1);
    const row = result.data[0];
    assertDefined(row);
    expect(row["Attributes.http.method"]).toBe("GET");
    expect(Number(row.total)).toBe(42);
  });

  it("rejects metric query without a MetricType filter", async () => {
    await expect(
      ds.queryMetricsAggregate({
        signal: "metrics",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "cnt" }],
        timeDimension: relativeWindow(),
        output: { type: "summary" },
        requestContext: requestContext(),
      })
    ).rejects.toThrow(/MetricType/);
  });

  it("return type narrows to { data: KopaiAggregateRow[] }", () => {
    type R = Awaited<ReturnType<typeof ds.queryMetricsAggregate>>;
    expectTypeOf<R>().toEqualTypeOf<{
      data: kopaiQueryNs.KopaiAggregateRow[];
    }>();
  });

  it("rejects a LogAggregateQuery at compile time", () => {
    if (NEVER_TRUE) {
      const logQ: kopaiQueryNs.LogAggregateQuery = {
        signal: "logs",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "c" }],
        timeDimension: relativeWindow(),
        output: { type: "summary" },
      };
      // @ts-expect-error LogAggregateQuery is not assignable to MetricAggregateQuery
      void ds.queryMetricsAggregate({
        ...logQ,
        requestContext: requestContext(),
      });
    }
    expect(true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Query shapes ClickHouse used to reject (KOP-235)
//
// Both passed validation and compiled, and the SQL text looked fine in the
// unit tests; only the database could say it was wrong. These run it.
// ---------------------------------------------------------------------------
const METRIC_TYPES = [
  "Gauge",
  "Sum",
  "Histogram",
  "ExponentialHistogram",
  "Summary",
] as const;

describe("null checks on every structural column (KOP-235)", () => {
  // empty()/notEmpty() fail with ILLEGAL_TYPE_OF_ARGUMENT on a DateTime64, a
  // number or a Bool. The type check happens before any row is read, so an
  // empty table is enough to catch a column compiled the wrong way.
  async function runNullChecks(
    signal: "traces" | "logs" | "metrics",
    columns: readonly string[],
    pin: readonly { column: string; op: string; value: string }[] = []
  ) {
    for (const column of columns) {
      for (const op of ["isNull", "isNotNull"]) {
        const q = kopaiQuery.KopaiQuery.parse({
          signal,
          mode: "raw",
          timeDimension: relativeWindow(),
          filters: [...pin, { column, op }],
        });
        await expect(
          ds.query({ ...q, requestContext: requestContext() }),
          `${signal} ${column} ${op}`
        ).resolves.toBeDefined();
      }
    }
  }

  it("traces", async () => {
    await runNullChecks(
      "traces",
      kopaiQueryCompiler.allStructuralColumns("traces")
    );
  });

  it("logs", async () => {
    await runNullChecks(
      "logs",
      kopaiQueryCompiler.allStructuralColumns("logs")
    );
  });

  it.each(METRIC_TYPES)("metrics, %s", async (metricType) => {
    const columns = [
      ...kopaiQuery.METRIC_STRUCTURAL_COLUMNS_BY_TYPE[metricType],
    ].filter((c) => c !== "MetricType");
    await runNullChecks("metrics", columns, [
      { column: "MetricType", op: "eq", value: metricType },
    ]);
  });

  it("a time or numeric column is never null: isNotNull keeps every row, isNull none", async () => {
    for (const column of ["Timestamp", "Duration"] as const) {
      const notNull = await ds.queryTracesRaw({
        signal: "traces",
        mode: "raw",
        filters: [{ column, op: "isNotNull" }],
        timeDimension: relativeWindow(),
        requestContext: requestContext(),
      });
      expect(notNull.data.length).toBe(3);
      const isNull = await ds.queryTracesRaw({
        signal: "traces",
        mode: "raw",
        filters: [{ column, op: "isNull" }],
        timeDimension: relativeWindow(),
        requestContext: requestContext(),
      });
      expect(isNull.data.length).toBe(0);
    }
  });

  it("a String column still reads the empty string as null", async () => {
    // Two of the three seeded spans have no StatusMessage.
    const isNull = await ds.queryTracesRaw({
      signal: "traces",
      mode: "raw",
      filters: [{ column: "StatusMessage", op: "isNull" }],
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    expect(isNull.data.map((r) => r.SpanId).sort()).toEqual([
      "span-001",
      "span-002",
    ]);
    const notNull = await ds.queryTracesRaw({
      signal: "traces",
      mode: "raw",
      filters: [{ column: "StatusMessage", op: "isNotNull" }],
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    expect(notNull.data.map((r) => r.SpanId)).toEqual(["span-003"]);
  });

  it("an aggregate filtered on Timestamp isNotNull counts what the unfiltered one counts", async () => {
    // The shape that failed in production: a redundant null check next to
    // other filters.
    const count = async (
      filters: kopaiQueryNs.TraceAggregateQuery["filters"]
    ) => {
      const result = await ds.queryTracesAggregate({
        signal: "traces",
        mode: "aggregate",
        measures: [{ op: "COUNT", as: "n" }],
        filters,
        timeDimension: relativeWindow(),
        output: { type: "summary" },
        requestContext: requestContext(),
      });
      return Number(result.data[0]?.n);
    };
    const service = {
      column: "service.name",
      op: "eq",
      value: "user-service",
    } as const;
    expect(await count([service])).toBe(2);
    expect(
      await count([service, { column: "Timestamp", op: "isNotNull" }])
    ).toBe(2);
  });
});

describe("MetricType outside the pinning filter (KOP-235)", () => {
  // No metric table has a MetricType column; ClickHouse answered a query that
  // named one with UNKNOWN_IDENTIFIER.
  it("labels each group with the pinned type (Sum)", async () => {
    const result = await ds.queryMetricsAggregate({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricName", "MetricType"],
      measures: [{ op: "COUNT", as: "n" }],
      filters: [{ column: "MetricType", op: "eq", value: "Sum" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    expect(result.data).toEqual([
      { MetricName: "http.server.request.count", MetricType: "Sum", n: 1 },
    ]);
  });

  it("labels each group with the pinned type (Gauge)", async () => {
    const result = await ds.queryMetricsAggregate({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricName", "MetricType"],
      measures: [{ op: "COUNT", as: "n" }],
      filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    expect(result.data).toEqual([
      { MetricName: "system.cpu.utilization", MetricType: "Gauge", n: 3 },
    ]);
  });

  it.each(METRIC_TYPES)(
    "groups by MetricType alone on the %s table: one group when rows match, none when the table is empty",
    async (metricType) => {
      const result = await ds.queryMetricsAggregate({
        signal: "metrics",
        mode: "aggregate",
        dimensions: ["MetricType"],
        measures: [{ op: "COUNT", as: "n" }],
        filters: [{ column: "MetricType", op: "eq", value: metricType }],
        timeDimension: relativeWindow(),
        output: { type: "summary" },
        requestContext: requestContext(),
      });
      // Only the Gauge and Sum tables are seeded. A constant key must not
      // invent a group over no rows.
      const expected: Record<string, kopaiQueryNs.KopaiAggregateRow[]> = {
        Gauge: [{ MetricType: "Gauge", n: 3 }],
        Sum: [{ MetricType: "Sum", n: 1 }],
      };
      expect(result.data).toEqual(expected[metricType] ?? []);
    }
  );

  it("keeps the label in a time series", async () => {
    const result = await ds.queryMetricsAggregate({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricType"],
      measures: [{ op: "COUNT", as: "n" }],
      filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
      timeDimension: relativeWindow(),
      output: { type: "timeSeries", granularity: "1h" },
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(1);
    const row = result.data[0];
    assertDefined(row);
    expect(row.MetricType).toBe("Gauge");
    expect(Number(row.n)).toBe(3);
    expect(row.bucket_start).toBeDefined();
  });

  it("accepts a sort on MetricType and applies the other keys", async () => {
    const result = await ds.queryMetricsAggregate({
      signal: "metrics",
      mode: "aggregate",
      dimensions: [{ container: "Attributes", key: "cpu" }, "MetricType"],
      measures: [{ op: "MAX", column: "Value", as: "peak" }],
      filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
      orderBy: [
        { type: "dimension", column: "MetricType", direction: "asc" },
        {
          type: "dimension",
          column: { container: "Attributes", key: "cpu" },
          direction: "desc",
        },
      ],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    expect(result.data.map((r) => r["Attributes.cpu"])).toEqual([
      "2",
      "1",
      "0",
    ]);
    expect(result.data.every((r) => r.MetricType === "Gauge")).toBe(true);
  });

  it("labels groups on the staged path (INCREASE)", async () => {
    const result = await ds.queryMetricsAggregate({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricName", "MetricType"],
      measures: [{ op: "INCREASE", column: "Value", as: "inc" }],
      filters: [
        { column: "MetricType", op: "eq", value: "Sum" },
        { column: "IsMonotonic", op: "eq", value: true },
      ],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(1);
    const row = result.data[0];
    assertDefined(row);
    expect(row.MetricName).toBe("http.server.request.count");
    expect(row.MetricType).toBe("Sum");
  });

  it("runs the staged path with a MetricType dimension on an empty table (HISTOGRAM_QUANTILE)", async () => {
    const result = await ds.queryMetricsAggregate({
      signal: "metrics",
      mode: "aggregate",
      dimensions: ["MetricType"],
      measures: [{ op: "HISTOGRAM_QUANTILE", quantile: 0.95, as: "p95" }],
      filters: [{ column: "MetricType", op: "eq", value: "Histogram" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    expect(result.data).toEqual([]);
  });

  it("returns raw rows when the only sort key is MetricType", async () => {
    const result = await ds.queryMetricsRaw({
      signal: "metrics",
      mode: "raw",
      filters: [{ column: "MetricType", op: "eq", value: "Gauge" }],
      orderBy: [{ type: "dimension", column: "MetricType", direction: "asc" }],
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    expect(result.data.length).toBe(3);
    expect(result.data.every((r) => r.MetricType === "Gauge")).toBe(true);
  });

  it("refuses a measure over MetricType before it reaches ClickHouse", async () => {
    await expect(
      ds.queryMetricsAggregate({
        signal: "metrics",
        mode: "aggregate",
        measures: [{ op: "COUNT_DISTINCT", column: "MetricType", as: "types" }],
        filters: [{ column: "MetricType", op: "eq", value: "Sum" }],
        timeDimension: relativeWindow(),
        output: { type: "summary" },
        requestContext: requestContext(),
      })
    ).rejects.toThrow(kopaiQueryCompiler.KopaiQueryValidationError);
  });
});

// ---------------------------------------------------------------------------
// A query is answered or refused, never left for the database to reject
// (KOP-235)
//
// ClickHouse checks types before it reads a row, so the three seeded rows are
// enough: a filter or alias compiled the wrong way fails here whatever the
// data. "Refused" is a KopaiQueryValidationError, which reaches the caller as
// a 400 that names the fix; anything else thrown is the server error these
// tests exist to keep out.
// ---------------------------------------------------------------------------
async function answeredOrRefused(
  label: string,
  query: unknown
): Promise<"answered" | "refused"> {
  const parsed = kopaiQuery.KopaiQuery.safeParse(query);
  if (!parsed.success) return "refused";
  try {
    await ds.query({ ...parsed.data, requestContext: requestContext() });
    return "answered";
  } catch (e) {
    if (e instanceof kopaiQueryCompiler.KopaiQueryValidationError) {
      return "refused";
    }
    throw new Error(
      `${label}: reached ClickHouse and failed: ${e instanceof Error ? e.message : String(e)}`,
      { cause: e }
    );
  }
}

const SPAN_1_NS = 1704067201000000000; // 2024-01-01T00:00:01Z, span-001

describe("every filter shape on every structural column (KOP-235)", () => {
  const SCALARS = [
    "1",
    "1.5",
    "-1",
    "kop",
    "",
    "true",
    "inf",
    "-inf",
    "nan",
    "1e999",
    "[]",
    "[10,50,100]",
    "[19, 29, 10, 4]",
    "[0.5,0.99]",
    "[1.5",
    "18446744073709551616",
    1704067201000000,
    "2024-01-01T00:00:01Z",
    "2024-01-01 00:00:01",
    "1704067201000000000",
    "AGGREGATION_TEMPORALITY_DELTA",
    true,
    false,
    0,
    1,
    1.5,
    -1,
    1704067201,
    SPAN_1_NS,
  ];
  const LISTS = [
    ["1", "2"],
    ["kop"],
    ["true", "false"],
    ["2024-01-01T00:00:01Z", "1704067202000000000"],
    [1, 2],
    [SPAN_1_NS],
  ];
  const leaves = (column: string): object[] => [
    ...["eq", "neq"].flatMap((op) =>
      SCALARS.map((value) => ({ column, op, value }))
    ),
    ...["contains", "notContains", "startsWith", "endsWith"].map((op) => ({
      column,
      op,
      value: "1",
    })),
    ...["gt", "gte", "lt", "lte"].flatMap((op) =>
      [0, 1, 1.5, 1704067201, SPAN_1_NS].map((value) => ({ column, op, value }))
    ),
    ...["in", "notIn"].flatMap((op) =>
      LISTS.map((values) => ({ column, op, values }))
    ),
  ];

  async function runFilterShapes(
    signal: "traces" | "logs" | "metrics",
    columns: readonly string[],
    pin: readonly object[] = []
  ) {
    const outcomes = { answered: 0, refused: 0 };
    for (const column of columns) {
      for (const leaf of leaves(column)) {
        for (const mode of ["raw", "aggregate"] as const) {
          const outcome = await answeredOrRefused(
            `${signal} ${mode} ${JSON.stringify(leaf)}`,
            {
              signal,
              mode,
              timeDimension: relativeWindow(),
              filters: [...pin, leaf],
              ...(mode === "aggregate"
                ? {
                    measures: [{ op: "COUNT", as: "n" }],
                    output: { type: "summary" },
                  }
                : {}),
            }
          );
          outcomes[outcome]++;
        }
      }
    }
    // Both happen on every signal: text columns answer, typed ones refuse junk.
    expect(outcomes.answered).toBeGreaterThan(0);
    expect(outcomes.refused).toBeGreaterThan(0);
  }

  it("traces", async () => {
    await runFilterShapes("traces", [
      ...kopaiQueryCompiler.allStructuralColumns("traces"),
      "service.name",
      "host.name",
    ]);
  }, 120_000);

  it("logs", async () => {
    await runFilterShapes("logs", [
      ...kopaiQueryCompiler.allStructuralColumns("logs"),
      "service.name",
    ]);
  }, 120_000);

  it.each(METRIC_TYPES)(
    "metrics, %s",
    async (metricType) => {
      const columns = [
        ...kopaiQuery.METRIC_STRUCTURAL_COLUMNS_BY_TYPE[metricType],
      ].filter((c) => c !== "MetricType");
      await runFilterShapes(
        "metrics",
        [...columns, "service.name"],
        [{ column: "MetricType", op: "eq", value: metricType }]
      );
    },
    120_000
  );
});

describe("filter values are read for the column they are compared to (KOP-235)", () => {
  const spans = async (filters: kopaiQueryNs.TraceRawQuery["filters"]) => {
    const result = await ds.queryTracesRaw({
      signal: "traces",
      mode: "raw",
      filters,
      timeDimension: relativeWindow(),
      requestContext: requestContext(),
    });
    return result.data.map((r) => r.SpanId).sort();
  };

  it("a time column takes nanoseconds, as a number or a digit string", async () => {
    // DateTime64 against a Float64 of nanoseconds overflowed (code 407).
    expect(
      await spans([{ column: "Timestamp", op: "gte", value: SPAN_1_NS + 1e9 }])
    ).toEqual(["span-002", "span-003"]);
    expect(
      await spans([{ column: "Timestamp", op: "lt", value: SPAN_1_NS + 1e9 }])
    ).toEqual(["span-001"]);
    expect(
      await spans([
        { column: "Timestamp", op: "eq", value: "1704067202000000000" },
      ])
    ).toEqual(["span-002"]);
    expect(
      await spans([
        { column: "Timestamp", op: "neq", value: "1704067202000000000" },
      ])
    ).toEqual(["span-001", "span-003"]);
  });

  it("a time column takes an ISO 8601 date-time", async () => {
    // ClickHouse would not read '…T00:00:02Z' into a DateTime64 (code 53).
    expect(
      await spans([
        { column: "Timestamp", op: "eq", value: "2024-01-01T00:00:02Z" },
      ])
    ).toEqual(["span-002"]);
    expect(
      await spans([
        { column: "Timestamp", op: "eq", value: "2024-01-01T01:00:02+01:00" },
      ])
    ).toEqual(["span-002"]);
    expect(
      await spans([
        {
          column: "Timestamp",
          op: "in",
          values: ["2024-01-01T00:00:01.000Z", "1704067203000000000"],
        },
      ])
    ).toEqual(["span-001", "span-003"]);
    expect(
      await spans([
        { column: "Timestamp", op: "notIn", values: [String(SPAN_1_NS)] },
      ])
    ).toEqual(["span-002", "span-003"]);
  });

  it("the form ClickHouse already read still names the same instant", async () => {
    expect(
      await spans([
        { column: "Timestamp", op: "eq", value: "2024-01-01 00:00:02.000" },
      ])
    ).toEqual(["span-002"]);
  });

  it("a numeric column takes a string that spells a number", async () => {
    expect(
      await spans([{ column: "Duration", op: "eq", value: "5000000" }])
    ).toEqual(["span-001"]);
    // "1.5", "-1" and "5e6" could not be read into a UInt64 (code 53).
    expect(
      await spans([{ column: "Duration", op: "eq", value: "1.5" }])
    ).toEqual([]);
    expect(
      await spans([{ column: "Duration", op: "neq", value: "-1" }])
    ).toEqual(["span-001", "span-002", "span-003"]);
    expect(
      await spans([
        { column: "Duration", op: "in", values: ["5e6", "2000000"] },
      ])
    ).toEqual(["span-001", "span-002"]);
    expect(
      await spans([
        { column: "Duration", op: "notIn", values: ["5000000", "-1", "1.5"] },
      ])
    ).toEqual(["span-002", "span-003"]);
  });

  it("an integer string is compared by value, whatever the column's width", async () => {
    // Read into the column's own type, "005000000" was refused (code 53) and
    // 2^64 wrapped round to 0.
    expect(
      await spans([{ column: "Duration", op: "eq", value: "005000000" }])
    ).toEqual(["span-001"]);
    expect(
      await spans([
        { column: "Duration", op: "eq", value: "18446744073709551616" },
      ])
    ).toEqual([]);
    expect(await spans([{ column: "Duration", op: "gt", value: -1 }])).toEqual([
      "span-001",
      "span-002",
      "span-003",
    ]);
    expect(
      await spans([{ column: "Duration", op: "neq", value: "-5000000" }])
    ).toEqual(["span-001", "span-002", "span-003"]);
  });

  it("service.name takes a boolean or a number, though a text column holds it", async () => {
    // The String column against a Bool or a Float64 had no common type (386).
    const all = ["span-001", "span-002", "span-003"];
    expect(
      await spans([{ column: "service.name", op: "eq", value: true }])
    ).toEqual([]);
    expect(
      await spans([{ column: "service.name", op: "neq", value: true }])
    ).toEqual(all);
    expect(
      await spans([{ column: "service.name", op: "eq", value: 5 }])
    ).toEqual([]);
    expect(
      await spans([{ column: "service.name", op: "neq", value: 5 }])
    ).toEqual(all);
    expect(
      await spans([{ column: "service.name", op: "gt", value: 5 }])
    ).toEqual([]);
    expect(
      await spans([{ column: "service.name", op: "eq", value: "user-service" }])
    ).toEqual(["span-001", "span-002"]);
  });

  it("service.name keeps what it did as a text column", async () => {
    // No service is named 5: notIn keeps every row, as it always has.
    expect(
      await spans([{ column: "service.name", op: "notIn", values: [5] }])
    ).toEqual(["span-001", "span-002", "span-003"]);
    expect(
      await spans([{ column: "service.name", op: "in", values: [5] }])
    ).toEqual([]);
    const result = await ds.queryTracesAggregate({
      signal: "traces",
      mode: "aggregate",
      measures: [
        { op: "MIN", column: "service.name", as: "lo" },
        { op: "MAX", column: "service.name", as: "hi" },
        { op: "SUM", column: "service.name", as: "total" },
        { op: "COUNT_DISTINCT", column: "service.name", as: "services" },
      ],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    expect(result.data[0]?.lo).toBe("order-service");
    expect(result.data[0]?.hi).toBe("user-service");
    // sum() of a String was an error (code 43); it is the null any other
    // attribute that is not a number gives.
    expect(result.data[0]?.total).toBeNull();
    expect(Number(result.data[0]?.services)).toBe(2);
  });

  it("a numeric column takes inf and nan, which JSON has no number for", async () => {
    expect(
      await spans([{ column: "Duration", op: "eq", value: "inf" }])
    ).toEqual([]);
    expect(
      await spans([{ column: "Duration", op: "neq", value: "-inf" }])
    ).toEqual(["span-001", "span-002", "span-003"]);
    expect(
      await spans([{ column: "Duration", op: "lt", value: 1e30 }])
    ).toEqual(["span-001", "span-002", "span-003"]);
    expect(
      await spans([
        { column: "Duration", op: "in", values: ["nan", "5000000"] },
      ])
    ).toEqual(["span-001"]);
  });

  it("refuses a time value in microseconds, and a number on an exact time match", async () => {
    await expect(
      spans([{ column: "Timestamp", op: "gte", value: 1704067201000000 }])
    ).rejects.toThrow(/looks like seconds, milliseconds or microseconds/);
    await expect(
      spans([{ column: "Timestamp", op: "eq", value: SPAN_1_NS }])
    ).rejects.toThrow(
      /matches it to the nanosecond.*Pass the digits as a string/
    );
  });

  const sumPoints = async (
    filter: NonNullable<kopaiQueryNs.MetricAggregateQuery["filters"]>[number]
  ) => {
    const result = await ds.queryMetricsAggregate({
      signal: "metrics",
      mode: "aggregate",
      measures: [{ op: "COUNT", as: "n" }],
      filters: [{ column: "MetricType", op: "eq", value: "Sum" }, filter],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
      requestContext: requestContext(),
    });
    return Number(result.data[0]?.n ?? 0);
  };

  it("AggregationTemporality is filtered by the name rows show", async () => {
    // Stored as an Int32, so the name could not be read into it (code 53).
    const column = "AggregationTemporality";
    expect(
      await sumPoints({
        column,
        op: "eq",
        value: "AGGREGATION_TEMPORALITY_CUMULATIVE",
      })
    ).toBe(1);
    expect(
      await sumPoints({
        column,
        op: "eq",
        value: "AGGREGATION_TEMPORALITY_DELTA",
      })
    ).toBe(0);
    expect(
      await sumPoints({
        column,
        op: "neq",
        value: "AGGREGATION_TEMPORALITY_DELTA",
      })
    ).toBe(1);
    expect(
      await sumPoints({
        column,
        op: "in",
        values: [
          "AGGREGATION_TEMPORALITY_DELTA",
          "AGGREGATION_TEMPORALITY_CUMULATIVE",
        ],
      })
    ).toBe(1);
    expect(await sumPoints({ column, op: "contains", value: "cumul" })).toBe(1);
    expect(await sumPoints({ column, op: "endsWith", value: "_DELTA" })).toBe(
      0
    );
    // The stored number, spelled as text, is what worked before and still does.
    expect(await sumPoints({ column, op: "eq", value: "2" })).toBe(1);
    expect(await sumPoints({ column, op: "eq", value: "no such name" })).toBe(
      0
    );
  });

  it("IsMonotonic takes true and false however they are spelled", async () => {
    const column = "IsMonotonic";
    expect(await sumPoints({ column, op: "eq", value: true })).toBe(1);
    expect(await sumPoints({ column, op: "eq", value: "TRUE" })).toBe(1);
    expect(await sumPoints({ column, op: "eq", value: "1" })).toBe(1);
    expect(await sumPoints({ column, op: "eq", value: "false" })).toBe(0);
    expect(await sumPoints({ column, op: "in", values: ["0", "1"] })).toBe(1);
    expect(await sumPoints({ column, op: "notIn", values: ["True"] })).toBe(0);
  });
});

describe("a measure alias that names a stored column (KOP-235)", () => {
  // ClickHouse reads a name as a SELECT alias before a column. An alias the
  // rest of the query also reads as a column used to fail with
  // ILLEGAL_AGGREGATION, MULTIPLE_EXPRESSIONS_FOR_ALIAS or
  // ILLEGAL_TYPE_OF_ARGUMENT.
  const base = {
    signal: "traces" as const,
    mode: "aggregate" as const,
    timeDimension: relativeWindow(),
    output: { type: "summary" as const },
  };

  it("every structural column name, as an alias, is answered or refused", async () => {
    const outcomes = { answered: 0, refused: 0 };
    const columns = [
      ...kopaiQueryCompiler.allStructuralColumns("traces"),
      "ServiceName",
      "SpanAttributes",
      "ResourceAttributes",
      "bucket_start",
    ];
    for (const as of columns) {
      const variants: object[] = [
        { measures: [{ op: "COUNT", as }] },
        {
          measures: [{ op: "COUNT", as }],
          output: { type: "timeSeries", granularity: "1h" },
        },
        {
          measures: [{ op: "COUNT", as }],
          filters: [{ column: "SpanName", op: "isNotNull" }],
        },
        {
          measures: [{ op: "COUNT", as }],
          filters: [{ column: "Duration", op: "gt", value: 0 }],
        },
        {
          measures: [{ op: "COUNT", as }],
          filters: [
            { column: "service.name", op: "eq", value: "user-service" },
          ],
        },
        {
          measures: [{ op: "COUNT", as }],
          filters: [
            {
              column: { container: "SpanAttributes", key: "http.method" },
              op: "isNotNull",
            },
          ],
        },
        { measures: [{ op: "COUNT", as }], dimensions: ["SpanName"] },
        { measures: [{ op: "COUNT", as }], dimensions: ["service.name"] },
        { measures: [{ op: "COUNT", as }], dimensions: ["host.name"] },
        {
          measures: [
            { op: "COUNT", as },
            { op: "P95", column: "Duration", as: "p" },
          ],
        },
        {
          measures: [
            { op: "ERROR_RATE", as: "e" },
            { op: "COUNT", as },
          ],
        },
        {
          measures: [{ op: "COUNT", as }],
          havings: [{ measure: as, op: "gte", value: 0 }],
          orderBy: [{ type: "measure", alias: as, direction: "desc" }],
        },
      ];
      for (const variant of variants) {
        const outcome = await answeredOrRefused(
          `alias ${as} ${JSON.stringify(variant)}`,
          { ...base, ...variant }
        );
        outcomes[outcome]++;
      }
    }
    expect(outcomes.answered).toBeGreaterThan(0);
    expect(outcomes.refused).toBeGreaterThan(0);
  }, 120_000);

  it("refuses an alias that a filter, the time window or another measure reads", async () => {
    const refused = async (over: object, where: RegExp) => {
      const q = kopaiQuery.KopaiQuery.parse({ ...base, ...over });
      const run = ds.query({ ...q, requestContext: requestContext() });
      await expect(run).rejects.toBeInstanceOf(
        kopaiQueryCompiler.KopaiQueryValidationError
      );
      await expect(run).rejects.toThrow(where);
    };
    await refused(
      {
        measures: [{ op: "COUNT", as: "Duration" }],
        filters: [{ column: "Duration", op: "gt", value: 5 }],
      },
      /Measure alias "Duration" is also the name of a stored column that a filter reads.*rename the measure/
    );
    await refused(
      { measures: [{ op: "COUNT", as: "Timestamp" }] },
      /Measure alias "Timestamp" is also the name of a stored column that the time window reads/
    );
    await refused(
      {
        measures: [
          { op: "SUM", column: "Duration", as: "total" },
          { op: "COUNT", as: "Duration" },
        ],
      },
      /Measure alias "Duration" is also the name of a stored column that another measure reads/
    );
    await refused(
      {
        measures: [{ op: "COUNT", as: "ServiceName" }],
        dimensions: ["service.name"],
      },
      /Measure alias "ServiceName" is also the name of a stored column that a dimension reads/
    );
  });

  it("keeps an alias that names the column the measure itself reads", async () => {
    const result = await ds.queryTracesAggregate({
      ...base,
      measures: [{ op: "SUM", column: "Duration", as: "Duration" }],
      havings: [{ measure: "Duration", op: "gt", value: 0 }],
      orderBy: [{ type: "measure", alias: "Duration", direction: "desc" }],
      requestContext: requestContext(),
    });
    expect(Number(result.data[0]?.Duration)).toBe(22_000_000);
  });

  it("keeps an alias that names a column the query does not read", async () => {
    const result = await ds.queryTracesAggregate({
      ...base,
      measures: [{ op: "COUNT", as: "SpanName" }],
      filters: [{ column: "Duration", op: "isNotNull" }],
      requestContext: requestContext(),
    });
    expect(Number(result.data[0]?.SpanName)).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Cross-checks: existing `query()` still works post-rewire and delegates
// to the same narrow methods.
// ---------------------------------------------------------------------------
describe("ClickHouseReadDatasource.query() dispatches to the six methods", () => {
  it("traces raw via query() matches queryTracesRaw()", async () => {
    const q = {
      signal: "traces",
      mode: "raw",
      dimensions: ["TraceId", "SpanId"],
      timeDimension: relativeWindow(),
    } as const satisfies kopaiQueryNs.TraceRawQuery;
    const viaQuery = await ds.query({
      ...q,
      requestContext: requestContext(),
    });
    const viaNarrow = await ds.queryTracesRaw({
      ...q,
      requestContext: requestContext(),
    });
    expect(viaQuery.data.length).toBe(viaNarrow.data.length);
    expect(viaQuery.nextCursor).toBe(viaNarrow.nextCursor);
  });

  it("metrics aggregate via query() matches queryMetricsAggregate()", async () => {
    // Narrow `output` to literal summary so the conditional
    // `KopaiQueryResult<Q>` selects the summary branch.
    const q = {
      signal: "metrics",
      mode: "aggregate",
      measures: [{ op: "SUM", column: "Value", as: "total" }],
      filters: [{ column: "MetricType", op: "eq", value: "Sum" }],
      timeDimension: relativeWindow(),
      output: { type: "summary" },
    } as const satisfies kopaiQueryNs.MetricAggregateQuery;
    const viaQuery = await ds.query({
      ...q,
      requestContext: requestContext(),
    });
    const viaNarrow = await ds.queryMetricsAggregate({
      ...q,
      requestContext: requestContext(),
    });
    expect(viaQuery.data).toEqual(viaNarrow.data);
  });

  it("logs raw via query() matches queryLogsRaw()", async () => {
    const q = {
      signal: "logs",
      mode: "raw",
      dimensions: ["Timestamp", "Body"],
      timeDimension: relativeWindow(),
    } as const satisfies kopaiQueryNs.LogRawQuery;
    const viaQuery = await ds.query({
      ...q,
      requestContext: requestContext(),
    });
    const viaNarrow = await ds.queryLogsRaw({
      ...q,
      requestContext: requestContext(),
    });
    expect(viaQuery.data.length).toBe(viaNarrow.data.length);
    expect(viaQuery.nextCursor).toBe(viaNarrow.nextCursor);
  });
});
