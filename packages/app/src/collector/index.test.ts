/// <reference types="vitest/globals" />
import {
  createOptimizedDatasource,
  initializeDatabase,
} from "@kopai/sqlite-datasource";
import Fastify, { type FastifyInstance } from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { DatabaseSync } from "node:sqlite";

import { otelCollectorRoutes } from "./index.js";

// The collector as server.ts mounts it: zod compilers, the real routes and
// the SQLite datasource local Kopai writes to.
let connection: DatabaseSync;
let app: FastifyInstance;

beforeEach(async () => {
  connection = initializeDatabase(":memory:");
  app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(otelCollectorRoutes, {
    telemetryDatasource: createOptimizedDatasource(connection),
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  connection.close();
});

const resource = {
  attributes: [{ key: "service.name", value: { stringValue: "checkout" } }],
};
const now = "1700000000000000000";

const requests = {
  "/v1/traces": {
    resourceSpans: [
      {
        resource,
        scopeSpans: [
          {
            spans: [
              {
                traceId: "5b8efff798038103d269b633813fc60c",
                spanId: "eee19b7ec3c1b174",
                name: "POST /orders",
                startTimeUnixNano: now,
                endTimeUnixNano: "1700000000500000000",
              },
            ],
          },
        ],
      },
    ],
  },
  "/v1/metrics": {
    resourceMetrics: [
      {
        resource,
        scopeMetrics: [
          {
            metrics: [
              {
                name: "orders",
                sum: {
                  aggregationTemporality: 2,
                  isMonotonic: true,
                  dataPoints: [{ timeUnixNano: now, asInt: "3" }],
                },
              },
            ],
          },
        ],
      },
    ],
  },
  "/v1/logs": {
    resourceLogs: [
      {
        resource,
        scopeLogs: [
          {
            logRecords: [
              { timeUnixNano: now, body: { stringValue: "order placed" } },
            ],
          },
        ],
      },
    ],
  },
};

describe("OTLP/JSON export response", () => {
  it.each(Object.entries(requests))(
    "%s answers a fully accepted request with a valid response",
    async (url, payload) => {
      const res = await app.inject({
        method: "POST",
        url,
        headers: { "content-type": "application/json" },
        payload,
      });

      expect(res.statusCode).toBe(200);
      // OTLP spec: a fully accepted request leaves partial_success unset.
      // It used to answer {"partialSuccess":{"rejectedSpans":""}}, and "" is
      // not a valid OTLP/JSON int64: the PHP SDK failed every export on it.
      expect(res.json()).toEqual({});
    }
  );
});
