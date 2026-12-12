/// <reference types="vitest/globals" />
import fastify, { type FastifyInstance } from "fastify";
import { create, fromBinary, toBinary, toJson } from "@bufbuild/protobuf";
import { collectorRoutes } from "../index.js";
import { PROTOBUF_CONTENT_TYPE } from "../protobuf/index.js";
import {
  ExportTraceServiceRequestSchema,
  ExportTraceServiceResponseSchema,
} from "../gen/opentelemetry/proto/collector/trace/v1/trace_service_pb.js";
import { partialSuccess } from "./partial-success.js";

describe("partialSuccess", () => {
  it("is unset when nothing was rejected", () => {
    expect(partialSuccess({ rejectedSpans: "", errorMessage: undefined })).toBe(
      undefined
    );
    expect(partialSuccess({ rejectedSpans: "0", errorMessage: "" })).toBe(
      undefined
    );
    expect(partialSuccess({ rejectedSpans: undefined })).toBe(undefined);
  });

  it("drops a count that is not a positive integer", () => {
    expect(partialSuccess({ rejectedSpans: "00" })).toBe(undefined);
    expect(partialSuccess({ rejectedSpans: "abc" })).toBe(undefined);
  });

  it("keeps a rejected count and its message", () => {
    expect(
      partialSuccess({ rejectedDataPoints: "3", errorMessage: "bad points" })
    ).toEqual({ rejectedDataPoints: "3", errorMessage: "bad points" });
  });

  it("keeps a warning message with nothing rejected", () => {
    expect(
      partialSuccess({ rejectedLogRecords: "", errorMessage: "truncated" })
    ).toEqual({ errorMessage: "truncated" });
  });
});

describe("export responses with rejections", () => {
  let server: FastifyInstance;

  beforeEach(async () => {
    server = fastify();
    await server.register(collectorRoutes, {
      telemetryDatasource: {
        writeTraces: vi
          .fn()
          .mockResolvedValue({ rejectedSpans: "3", errorMessage: "bad spans" }),
        writeMetrics: vi.fn().mockResolvedValue({ errorMessage: "truncated" }),
        writeLogs: vi.fn().mockResolvedValue({ rejectedLogRecords: "" }),
      },
    });
  });

  afterEach(() => server.close());

  const traceRequest = create(ExportTraceServiceRequestSchema, {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                traceId: new Uint8Array(16).fill(1),
                spanId: new Uint8Array(8).fill(1),
                name: "span",
                startTimeUnixNano: 1704067200000000000n,
                endTimeUnixNano: 1704067260000000000n,
              },
            ],
          },
        ],
      },
    ],
  });

  it("returns the rejected count and message as OTLP/JSON", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/traces",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify(
        toJson(ExportTraceServiceRequestSchema, traceRequest)
      ),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      partialSuccess: { rejectedSpans: "3", errorMessage: "bad spans" },
    });
  });

  it("returns the rejected count and message as protobuf", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/traces",
      headers: { "content-type": PROTOBUF_CONTENT_TYPE },
      payload: Buffer.from(
        toBinary(ExportTraceServiceRequestSchema, traceRequest)
      ),
    });

    expect(res.statusCode).toBe(200);
    const body = fromBinary(
      ExportTraceServiceResponseSchema,
      new Uint8Array(res.rawPayload)
    );
    expect(body.partialSuccess?.rejectedSpans).toBe(3n);
    expect(body.partialSuccess?.errorMessage).toBe("bad spans");
  });

  it("returns a warning message with nothing rejected", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/metrics",
      headers: { "content-type": "application/json" },
      payload: { resourceMetrics: [] },
    });

    expect(res.json()).toEqual({
      partialSuccess: { errorMessage: "truncated" },
    });
  });

  it("leaves partialSuccess unset when nothing was rejected", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/logs",
      headers: { "content-type": "application/json" },
      payload: { resourceLogs: [] },
    });

    expect(res.json()).toEqual({});
  });
});
