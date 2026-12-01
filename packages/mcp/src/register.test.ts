/// <reference types="vitest/globals" />
import { McpServer } from "@modelcontextprotocol/server";
import type { datasource } from "@kopai/core";

import { registerTools } from "./register.js";

interface Registered {
  name: string;
  config: {
    title?: string;
    description?: string;
    inputSchema?: unknown;
    outputSchema?: unknown;
    annotations?: Record<string, unknown>;
  };
  handler: (input: unknown) => Promise<{ isError?: true }>;
}

/**
 * A stand-in for McpServer that records registrations, so the registration
 * itself can be asserted on without a transport.
 */
function recordingServer() {
  const tools: Registered[] = [];
  const server = {
    registerTool: (
      name: string,
      config: Registered["config"],
      handler: Registered["handler"]
    ) => {
      tools.push({ name, config, handler });
      return {};
    },
  } as unknown as McpServer;
  return { server, tools };
}

const fakeDatasource = (
  onQuery: () => unknown = () => ({ data: [], nextCursor: null })
) =>
  ({
    query: async () => onQuery(),
    discoverMetrics: async () => ({ metrics: [] }),
  }) as unknown as datasource.ReadTelemetryDatasource;

const rawInput = {
  query: {
    signal: "traces",
    mode: "raw",
    timeDimension: { type: "relative", lookback: "1h" },
  },
};

describe("registerTools", () => {
  it("registers exactly the two read-only tools", () => {
    const { server, tools } = recordingServer();
    registerTools(server, { readTelemetryDatasource: fakeDatasource() });
    expect(tools.map((t) => t.name)).toEqual(["query", "metrics_discover"]);
  });

  it("marks both tools read-only, non-destructive, idempotent and closed-world", () => {
    const { server, tools } = recordingServer();
    registerTools(server, { readTelemetryDatasource: fakeDatasource() });
    for (const tool of tools) {
      expect(tool.config.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        title: tool.config.title,
      });
    }
  });

  it("advertises no outputSchema", () => {
    const { server, tools } = recordingServer();
    registerTools(server, { readTelemetryDatasource: fakeDatasource() });
    for (const tool of tools) {
      expect(tool.config.outputSchema).toBeUndefined();
    }
  });

  it("gives each tool a title and a description naming its limits", () => {
    const { server, tools } = recordingServer();
    registerTools(server, { readTelemetryDatasource: fakeDatasource() });
    const query = tools.find((t) => t.name === "query");
    expect(query?.config.title).toBe("Query telemetry");
    expect(query?.config.description).toMatch(/signal/);
    expect(query?.config.description).toMatch(/200/);
    expect(query?.config.description).toMatch(/500/);
    // The levers, stated where a model reads before it writes a query.
    expect(query?.config.description).toMatch(
      /multiplied by the number of time buckets/
    );
    expect(query?.config.description).toMatch(/two calls/);
    expect(query?.config.description).toMatch(/metrics_discover/);
    const discover = tools.find((t) => t.name === "metrics_discover");
    expect(discover?.config.title).toBe("Discover metrics");
    expect(discover?.config.description).toMatch(/150,000 characters/);
    // It has arguments now; the description used to say it had none.
    expect(discover?.config.description).not.toMatch(/Takes no arguments/);
    expect(discover?.config.description).toMatch(
      /`service`, `metricType` and `nameContains`/
    );
    expect(discover?.config.description).toMatch(/nextCursor/);
  });

  // The handler used to be registered as `async () => ...`, so whatever a
  // caller sent was dropped and every call was answered as unfiltered.
  it("hands metrics_discover its arguments", async () => {
    const events: { outcome: string }[] = [];
    const { server, tools } = recordingServer();
    registerTools(server, {
      readTelemetryDatasource: fakeDatasource(),
      onToolCall: (e) => events.push(e),
    });
    const result = (await tools[1]?.handler({ service: "" })) as {
      structuredContent?: { error?: string; issues?: { path: string }[] };
    };
    expect(result.structuredContent?.error).toBe("invalid_input");
    expect(result.structuredContent?.issues?.[0]?.path).toBe("service");
    expect(events.map((e) => e.outcome)).toEqual(["invalid_input"]);
  });

  it("fires onToolCall exactly once per call, with the outcome", async () => {
    const events: {
      tool: string;
      outcome: string;
      rowCount?: number;
      detail?: string;
    }[] = [];
    const { server, tools } = recordingServer();
    registerTools(server, {
      readTelemetryDatasource: fakeDatasource(),
      onToolCall: (e) => events.push(e),
    });

    await tools[0]?.handler(rawInput);
    expect(events).toHaveLength(1);
    expect(events[0]?.tool).toBe("query");
    expect(events[0]?.outcome).toBe("ok");

    await tools[1]?.handler({});
    expect(events).toHaveLength(2);
    expect(events[1]?.tool).toBe("metrics_discover");
    // How much of the listing the answer carried, and how many metrics.
    expect(events[1]?.detail).toBe("full");
    expect(events[1]?.rowCount).toBe(0);
    expect(events[0]).not.toHaveProperty("detail");
  });

  it("reports the outcome of a failure, not just of a success", async () => {
    const events: { outcome: string }[] = [];
    const { server, tools } = recordingServer();
    registerTools(server, {
      readTelemetryDatasource: fakeDatasource(),
      onToolCall: (e) => events.push(e),
    });
    await tools[0]?.handler({ query: { signal: "nope" } });
    expect(events.map((e) => e.outcome)).toEqual(["invalid_input"]);
  });

  // Nothing in the tools is expected to throw. The point is that the reporting
  // does not depend on that holding: a datasource is supplied by the host, and
  // a throw that skipped the observer would lose exactly the calls most worth
  // seeing — while reaching the SDK as a bare message with no structured
  // payload.
  it("reports a tool that throws, rather than losing the call", async () => {
    const events: { tool: string; outcome: string }[] = [];
    const logged: unknown[] = [];
    const { server, tools } = recordingServer();
    registerTools(server, {
      readTelemetryDatasource: {
        query: async () => {
          throw new TypeError("a bug below the tool layer");
        },
        discoverMetrics: async () => ({ metrics: [] }),
      } as unknown as datasource.ReadTelemetryDatasource,
      logger: { error: (payload) => logged.push(payload) },
      onToolCall: (e) => events.push(e),
    });

    const result = (await tools[0]?.handler(rawInput)) as {
      isError?: true;
      structuredContent?: { error?: string };
    };
    expect(events.map((e) => e.outcome)).toEqual(["upstream_error"]);
    expect(result.isError).toBe(true);
    // A structured payload, not the SDK's bare text — a page reads this
    // channel and nothing else.
    expect(result.structuredContent?.error).toBe("upstream_error");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toBeInstanceOf(TypeError);
  });

  it("reports a discovery tool that throws outside its own catch", async () => {
    const events: { tool: string; outcome: string }[] = [];
    const { server, tools } = recordingServer();
    registerTools(server, {
      readTelemetryDatasource: {
        query: async () => ({ data: [] }),
        // A datasource that does not honour the contract: `metrics` is what
        // every stage of the listing reads, and those reads are deliberately
        // outside the call's own try.
        discoverMetrics: async () => ({}),
      } as unknown as datasource.ReadTelemetryDatasource,
      onToolCall: (e) => events.push(e),
    });
    await tools[1]?.handler({});
    expect(events.map((e) => e.outcome)).toEqual(["upstream_error"]);
  });

  it("survives an observer that throws — the host's bug is not the caller's", async () => {
    const { server, tools } = recordingServer();
    registerTools(server, {
      readTelemetryDatasource: fakeDatasource(),
      onToolCall: () => {
        throw new Error("the host's counter blew up");
      },
    });
    const result = await tools[0]?.handler(rawInput);
    expect(result?.isError).toBeUndefined();
  });
});

describe("registering against a real McpServer", () => {
  // Guards the specific trap the pass-through validator sits next to:
  // `fromJsonSchema` takes a provider object with a `getValidator` method, not
  // a validator function. A bare function throws inside the SDK, which
  // swallows it into a 500 on `initialize` — so the failure presents as "the
  // whole server is broken" rather than as a bad argument here.
  it("accepts the schemas and the pass-through validator without throwing", () => {
    const server = new McpServer({ name: "kopai", version: "0.0.0" });
    expect(() =>
      registerTools(server, { readTelemetryDatasource: fakeDatasource() })
    ).not.toThrow();
  });
});
