/// <reference types="vitest/globals" />
import type { datasource } from "@kopai/core";
import {
  createOptimizedDatasource,
  initializeDatabase,
} from "@kopai/sqlite-datasource";
import Fastify, { type FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";

import { LIMITS } from "./limits.js";
import { mcpRoutes } from "./routes.js";

const MCP_ACCEPT = "application/json, text/event-stream";

/** Wide enough that no fixture falls outside it. */
const WIDE_WINDOW = {
  type: "absolute" as const,
  startTime: "1970-01-01T00:00:00.000Z",
  endTime: "2200-01-01T00:00:00.000Z",
};

let connection: DatabaseSync;
let ds: datasource.TelemetryDatasource;
let app: FastifyInstance;
let url: string;

async function writeSpan(opts: {
  traceId: string;
  spanId: string;
  serviceName: string;
  spanName: string;
  startTimeNanos: string;
  endTimeNanos: string;
}) {
  await ds.writeTraces({
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: opts.serviceName } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: "test-scope" },
            spans: [
              {
                traceId: opts.traceId,
                spanId: opts.spanId,
                name: opts.spanName,
                startTimeUnixNano: opts.startTimeNanos,
                endTimeUnixNano: opts.endTimeNanos,
              },
            ],
          },
        ],
      },
    ],
  });
}

/**
 * Writes one data point per metric, grouped by service.
 *
 * Every data point carries an attribute: `DbDatasource` builds its listing
 * from attribute rows, so a metric with none would never be listed there.
 */
async function writeMetrics(
  metrics: {
    name: string;
    type: "Gauge" | "Sum";
    service?: string;
    description?: string;
  }[]
) {
  const services = [...new Set(metrics.map((m) => m.service ?? "checkout"))];
  const dataPoints = [
    {
      asDouble: 1,
      timeUnixNano: "1700000000000000000",
      startTimeUnixNano: "1700000000000000000",
      attributes: [{ key: "http.route", value: { stringValue: "/orders" } }],
    },
  ];
  await ds.writeMetrics({
    resourceMetrics: services.map((service) => ({
      resource: {
        attributes: [{ key: "service.name", value: { stringValue: service } }],
      },
      scopeMetrics: [
        {
          scope: { name: "test-scope" },
          metrics: metrics
            .filter((m) => (m.service ?? "checkout") === service)
            .map((m) => ({
              name: m.name,
              unit: "1",
              description: m.description ?? "A metric.",
              ...(m.type === "Gauge"
                ? { gauge: { dataPoints } }
                : {
                    sum: {
                      aggregationTemporality: 2,
                      isMonotonic: true,
                      dataPoints,
                    },
                  }),
            })),
        },
      ],
    })),
  });
}

/** Sends a JSON-RPC tools/call and returns the tool's parsed payload. */
async function callTool(name: string, args: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: MCP_ACCEPT },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await res.text();
  // The legacy leg frames its answer as an event stream.
  const body = text.startsWith("event:")
    ? (text.split("\n").find((l) => l.startsWith("data:")) ?? "")
        .slice(5)
        .trim()
    : text;
  const envelope = JSON.parse(body) as {
    result?: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content?: Array<{ text: string }>;
    };
  };
  const result = envelope.result;
  return {
    status: res.status,
    isError: result?.isError === true,
    structured: result?.structuredContent,
    text: result?.content?.[0]?.text,
  };
}

const traceRaw = (extra: Record<string, unknown> = {}) => ({
  query: {
    signal: "traces",
    mode: "raw",
    dimensions: ["TraceId", "SpanId"],
    timeDimension: WIDE_WINDOW,
    ...extra,
  },
});

const traceAggregate = (extra: Record<string, unknown> = {}) => ({
  query: {
    signal: "traces",
    mode: "aggregate",
    measures: [{ op: "COUNT", as: "spans" }],
    dimensions: ["service.name"],
    timeDimension: WIDE_WINDOW,
    output: { type: "summary" },
    ...extra,
  },
});

beforeEach(async () => {
  connection = initializeDatabase(":memory:");
  ds = createOptimizedDatasource(connection);
  app = Fastify({ logger: false });
  await app.register(mcpRoutes, {
    readTelemetryDatasource: ds,
    allowedHosts: ["127.0.0.1", "localhost"],
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  url = `http://127.0.0.1:${port}/mcp`;
});

afterEach(async () => {
  await app.close();
  connection.close();
});

describe("against a real SQLite datasource", () => {
  it("returns real rows for a raw trace query", async () => {
    await writeSpan({
      traceId: "trace1",
      spanId: "span1",
      serviceName: "checkout",
      spanName: "POST /orders",
      startTimeNanos: "1700000000000000000",
      endTimeNanos: "1700000000500000000",
    });

    const res = await callTool("query", traceRaw());
    expect(res.isError).toBe(false);
    const data = res.structured?.data as Array<Record<string, unknown>>;
    expect(data).toHaveLength(1);
    expect(data[0]?.SpanId).toBe("span1");
    expect(res.structured).toHaveProperty("nextCursor");
  });

  it("returns real grouped rows for an aggregate query, with no nextCursor", async () => {
    for (const [i, service] of ["checkout", "checkout", "billing"].entries()) {
      await writeSpan({
        traceId: `trace${i}`,
        spanId: `span${i}`,
        serviceName: service,
        spanName: "op",
        startTimeNanos: `170000000${i}000000000`,
        endTimeNanos: `170000000${i}500000000`,
      });
    }

    const res = await callTool("query", traceAggregate());
    expect(res.isError).toBe(false);
    const data = res.structured?.data as Array<Record<string, unknown>>;
    const byService = Object.fromEntries(
      data.map((r) => [r["service.name"], r.spans])
    );
    expect(byService).toEqual({ checkout: 2, billing: 1 });
    // The aggregate response genuinely carries no cursor — asserted here
    // because the fake in the unit tests could not have told us.
    expect(res.structured).not.toHaveProperty("nextCursor");
  });

  it("returns the same JSON the REST route would return", async () => {
    await writeSpan({
      traceId: "trace1",
      spanId: "span1",
      serviceName: "checkout",
      spanName: "POST /orders",
      startTimeNanos: "1700000000000000000",
      endTimeNanos: "1700000000500000000",
    });

    // What the REST handler does, with the tool's effective limit applied.
    const viaRest = await ds.queryTracesRaw({
      ...traceRaw().query,
      limit: LIMITS.raw.fallback,
    } as never);
    const viaTool = await callTool("query", traceRaw());

    expect(viaTool.structured).toEqual(JSON.parse(JSON.stringify(viaRest)));
  });

  it("discovers real metrics", async () => {
    await ds.writeMetrics({
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout" } },
            ],
          },
          scopeMetrics: [
            {
              scope: { name: "test-scope" },
              metrics: [
                {
                  name: "orders.placed",
                  unit: "1",
                  description: "Orders placed",
                  sum: {
                    aggregationTemporality: 2,
                    isMonotonic: true,
                    dataPoints: [
                      {
                        asInt: "5",
                        timeUnixNano: "1700000000000000000",
                        startTimeUnixNano: "1700000000000000000",
                        attributes: [],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    });

    const res = await callTool("metrics_discover", {});
    expect(res.isError).toBe(false);
    const metrics = res.structured?.metrics as Array<{ name: string }>;
    expect(metrics.map((m) => m.name)).toContain("orders.placed");
  });

  it("discovers with no `arguments` at all, as with an empty object", async () => {
    await writeMetrics([{ name: "orders.placed", type: "Sum" }]);
    const res = await callTool("metrics_discover", undefined);
    expect(res.isError).toBe(false);
    const metrics = res.structured?.metrics as Array<{ name: string }>;
    expect(metrics.map((m) => m.name)).toEqual(["orders.placed"]);
  });

  it("discovers real metrics filtered by service and type, attributes included", async () => {
    await writeMetrics([
      { name: "orders.placed", type: "Sum" },
      { name: "orders.latency", type: "Gauge" },
      { name: "invoices.sent", type: "Sum", service: "billing" },
    ]);

    const res = await callTool("metrics_discover", {
      service: "checkout",
      metricType: "Sum",
    });
    expect(res.isError).toBe(false);
    const metrics = res.structured?.metrics as Array<{
      name: string;
      attributes: { values: Record<string, string[]> };
    }>;
    expect(metrics.map((m) => m.name)).toEqual(["orders.placed"]);
    expect(metrics[0]?.attributes.values).toEqual({
      "http.route": ["/orders"],
    });
  });

  it("pages through real metrics by cursor, each exactly once and in order", async () => {
    // Written in reverse, so the order is the tool's. 2,000-character
    // descriptions: 100 of them do not fit in one answer.
    const names = Array.from(
      { length: 100 },
      (_, i) => `orders.metric.${String(99 - i).padStart(3, "0")}`
    );
    await writeMetrics([
      ...names.map((name) => ({
        name,
        type: "Gauge" as const,
        description: "d".repeat(2000),
      })),
      { name: "orders.metric.billing", type: "Gauge", service: "billing" },
    ]);

    const listed: string[] = [];
    let res = await callTool("metrics_discover", { service: "checkout" });
    let pages = 1;
    for (;;) {
      expect(res.isError).toBe(false);
      expect(res.structured?.truncated).toBe(true);
      expect(res.structured?.total).toBe(100);
      listed.push(
        ...(res.structured?.metrics as Array<{ name: string }>).map(
          (m) => m.name
        )
      );
      const cursor = res.structured?.nextCursor;
      if (cursor === null) break;
      // The cursor alone: it carries the `service` filter.
      res = await callTool("metrics_discover", { cursor });
      pages += 1;
    }
    expect(pages).toBeGreaterThan(1);
    expect(listed).toEqual([...names].reverse());
  });

  // `nameContains` is filtered in memory, `contains` in SQL. A model that
  // finds a metric with one and queries it with the other must get the same
  // names, `%`, `_` and `\` included.
  it("matches `nameContains` as KopaiQuery's `contains` does on SQLite", async () => {
    const names = [
      "http.server.duration",
      "HTTP.Client.Duration",
      "disk.50%.used",
      "disk.500.used",
      "queue.a_b.depth",
      "queue.axb.depth",
      "path.a\\b.count",
      "path.ab.count",
      "CAFé.visits",
      "cafÉ.orders",
      "upstream.bytes",
      "backup.Up.count",
      "startup.time",
    ];
    await writeMetrics(names.map((name) => ({ name, type: "Gauge" })));

    const needles = [
      "http",
      "HTTP",
      "Duration",
      "50%",
      "%",
      "_",
      "a_b",
      "\\",
      "a\\b",
      "up",
      "UP",
      "café",
      "CAFÉ",
      "é",
      ".",
      "nothing.matches",
    ];
    const answers = new Map<string, string[]>();
    for (const needle of needles) {
      const discovered = await callTool("metrics_discover", {
        metricType: "Gauge",
        nameContains: needle,
      });
      const queried = await callTool("query", {
        query: {
          signal: "metrics",
          mode: "aggregate",
          measures: [{ op: "COUNT", as: "points" }],
          dimensions: ["MetricName"],
          filters: [
            { column: "MetricType", op: "eq", value: "Gauge" },
            { column: "MetricName", op: "contains", value: needle },
          ],
          timeDimension: WIDE_WINDOW,
          output: { type: "summary" },
        },
      });
      expect(discovered.isError).toBe(false);
      expect(queried.isError).toBe(false);
      const viaDiscover = (
        discovered.structured?.metrics as Array<{ name: string }>
      )
        .map((m) => m.name)
        .sort();
      const viaQuery = (
        queried.structured?.data as Array<{ MetricName: string }>
      )
        .map((r) => r.MetricName)
        .sort();
      expect({ needle, names: viaDiscover }).toEqual({
        needle,
        names: viaQuery,
      });
      answers.set(needle, viaDiscover);
    }
    // Anchors, so the comparison cannot pass by both sides finding nothing.
    expect(answers.get("up")).toEqual([
      "backup.Up.count",
      "startup.time",
      "upstream.bytes",
    ]);
    expect(answers.get("%")).toEqual(["disk.50%.used"]);
    expect(answers.get("_")).toEqual(["queue.a_b.depth"]);
    expect(answers.get("\\")).toEqual(["path.a\\b.count"]);
    expect(answers.get("é")).toEqual(["CAFé.visits"]);
    expect(answers.get(".")).toHaveLength(names.length);
  });

  it("reports a real compiler rejection as invalid_input at `query`", async () => {
    // Metric queries require a MetricType filter. This is the datasource's own
    // validator talking, not the tool's.
    const res = await callTool("query", {
      query: {
        signal: "metrics",
        mode: "raw",
        dimensions: ["Value"],
        timeDimension: WIDE_WINDOW,
      },
    });
    expect(res.isError).toBe(true);
    expect(res.structured?.error).toBe("invalid_input");
    const issues = res.structured?.issues as Array<{ path: string }>;
    expect(issues[0]?.path).toBe("query");
  });

  it("refuses a real unordered aggregate overflow with no rows", async () => {
    for (let i = 0; i < 4; i++) {
      await writeSpan({
        traceId: `trace${i}`,
        spanId: `span${i}`,
        serviceName: `service-${i}`,
        spanName: "op",
        startTimeNanos: `170000000${i}000000000`,
        endTimeNanos: `170000000${i}500000000`,
      });
    }

    const res = await callTool("query", traceAggregate({ limit: 2 }));
    expect(res.isError).toBe(true);
    expect(res.structured?.error).toBe("result_too_large");
    expect(res.structured?.data).toBeUndefined();
    // A summary query has no granularity, so the advice is about grouping.
    expect((res.structured?.remedies as string[]).join(" ")).toMatch(
      /fewer dimensions/
    );
  });

  it("refuses a real ordered aggregate overflow too", async () => {
    for (let i = 0; i < 4; i++) {
      await writeSpan({
        traceId: `trace${i}`,
        spanId: `span${i}`,
        serviceName: `service-${i}`,
        spanName: "op",
        startTimeNanos: `170000000${i}000000000`,
        endTimeNanos: `170000000${i}500000000`,
      });
    }

    const res = await callTool(
      "query",
      traceAggregate({
        limit: 2,
        orderBy: [{ type: "measure", alias: "spans", direction: "desc" }],
      })
    );
    expect(res.isError).toBe(true);
    expect(res.structured?.error).toBe("result_too_large");
    expect(res.structured?.data).toBeUndefined();
    expect(res.structured?.truncated).toBeUndefined();
  });

  it("rejects an over-cap raw limit before reaching the database", async () => {
    const res = await callTool(
      "query",
      traceRaw({ limit: LIMITS.raw.max + 1 })
    );
    expect(res.isError).toBe(true);
    expect(res.structured?.error).toBe("invalid_input");
    const issues = res.structured?.issues as Array<{ path: string }>;
    expect(issues.map((i) => i.path)).toEqual(["query.limit"]);
  });
});
