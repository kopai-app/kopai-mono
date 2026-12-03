import { describe, expect, it, vi } from "vitest";
import { fetchNodeDetails } from "./details.js";
import { M_MS } from "./config.js";
import { msToNs } from "./time.js";
import type { ServiceMapClient } from "./types.js";

const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);
const MS = 1_000_000;

type Agg = (q: Record<string, unknown>) => Promise<{ data: unknown[] }>;
type Page = (f: Record<string, unknown>) => Promise<{ data: unknown[] }>;

function fake(opts: { agg?: Agg; page?: Page }) {
  const aggregate = vi.fn(opts.agg ?? (async () => ({ data: [] })));
  const search = vi.fn(opts.page ?? (async () => ({ data: [] })));
  const client = {
    queryTracesAggregate: aggregate,
    searchTracesPage: search,
  } as unknown as ServiceMapClient;
  return { client, aggregate, search };
}

const isOps = (q: Record<string, unknown>) =>
  (q.dimensions as unknown[] | undefined)?.[0] === "SpanName";

const opRow = (name: string, calls: number, errRate: number) => ({
  SpanName: name,
  calls,
  errRate,
});

describe("fetchNodeDetails", () => {
  it("basis calls makes no request", async () => {
    const f = fake({});
    const d = await fetchNodeDetails(
      f.client,
      { service: "db", basis: "calls" },
      { nowMs: NOW }
    );
    expect(d).toEqual({ p95Ms: null, operations: null });
    expect(f.aggregate).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
  });

  it("ranks operations by errors, keeps failing ones, max 5", async () => {
    const f = fake({
      agg: async (q) =>
        isOps(q)
          ? {
              data: [
                opRow("ok", 100, 0),
                opRow("a", 10, 0.5), // 5
                opRow("b", 100, 0.05), // 5, more calls
                opRow("c", 20, 0.1), // 2
                opRow("d", 3, 1), // 3
                opRow("e", 10, 0.2), // 2, fewer calls than c
                opRow("f", 50, 0.02), // 1
                opRow("g", 1000, 0.0001), // 0.1 -> 0, dropped
              ],
            }
          : { data: [{ p95Ns: 120 * MS }] },
    });
    const d = await fetchNodeDetails(
      f.client,
      { service: "api", basis: "requests" },
      { nowMs: NOW }
    );
    expect(d.operations).toEqual([
      { name: "b", calls: 100, errors: 5 },
      { name: "a", calls: 10, errors: 5 },
      { name: "d", calls: 3, errors: 3 },
      { name: "c", calls: 20, errors: 2 },
      { name: "e", calls: 10, errors: 2 },
    ]);
  });

  it("queries operations over the window with service and kind filters", async () => {
    const f = fake({});
    await fetchNodeDetails(
      f.client,
      { service: "api", basis: "requests" },
      { nowMs: NOW }
    );
    const q = f.aggregate.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find(isOps)!;
    expect(q.timeDimension).toEqual({
      type: "absolute",
      startTime: new Date(NOW - M_MS).toISOString(),
      endTime: new Date(NOW).toISOString(),
    });
    expect(q.filters).toEqual([
      { column: "service.name", op: "eq", value: "api" },
      { column: "SpanKind", op: "in", values: ["Server", "Consumer"] },
    ]);
    expect(q.measures).toEqual([
      { op: "COUNT", as: "calls" },
      { op: "ERROR_RATE", as: "errRate" },
    ]);
  });

  it("filters span kinds per basis", async () => {
    const kindsOf = async (basis: "requests" | "outgoing" | "spans") => {
      const f = fake({});
      await fetchNodeDetails(f.client, { service: "s", basis }, { nowMs: NOW });
      const q = f.aggregate.mock.calls[0]![0] as {
        filters: { column: string; values?: string[] }[];
      };
      return q.filters.find((x) => x.column === "SpanKind")?.values;
    };
    expect(await kindsOf("requests")).toEqual(["Server", "Consumer"]);
    expect(await kindsOf("outgoing")).toEqual(["Client", "Producer"]);
    expect(await kindsOf("spans")).toBeUndefined();
  });

  it("takes P95 from the aggregate (ns to ms) over the recent window", async () => {
    const f = fake({
      agg: async (q) =>
        isOps(q) ? { data: [] } : { data: [{ p95Ns: 250.5 * MS }] },
    });
    const d = await fetchNodeDetails(
      f.client,
      { service: "api", basis: "requests" },
      { nowMs: NOW }
    );
    expect(d.p95Ms).toBeCloseTo(250.5);
    expect(f.search).not.toHaveBeenCalled();
    const q = f.aggregate.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find((x) => !isOps(x))!;
    expect(q.measures).toEqual([
      { op: "P95", column: "Duration", as: "p95Ns" },
    ]);
    expect(q.timeDimension).toEqual({
      type: "absolute",
      startTime: new Date(NOW - 600_000).toISOString(),
      endTime: new Date(NOW).toISOString(),
    });
  });

  it("falls back to sampling when the percentile aggregate rejects", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      SpanKind: "Server",
      Duration: String((i + 1) * MS),
    }));
    rows.push({ SpanKind: "Client", Duration: String(9999 * MS) });
    const f = fake({
      agg: async (q) => {
        if (isOps(q)) return { data: [] };
        throw new Error("Percentile measures are not yet supported");
      },
      page: async () => ({ data: rows }),
    });
    const d = await fetchNodeDetails(
      f.client,
      { service: "api", basis: "requests" },
      { nowMs: NOW }
    );
    expect(d.p95Ms).toBe(95); // nearest rank, Client span ignored
    const filter = f.search.mock.calls[0]![0] as Record<string, unknown>;
    expect(filter).toMatchObject({
      serviceName: "api",
      timestampMin: msToNs(NOW - 600_000),
      limit: 1000,
    });
  });

  it("falls back when the aggregate has no usable number; no spans gives null", async () => {
    const f = fake({
      agg: async (q) => (isOps(q) ? { data: [] } : { data: [{ p95Ns: null }] }),
    });
    const d = await fetchNodeDetails(
      f.client,
      { service: "api", basis: "spans" },
      { nowMs: NOW }
    );
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(d.p95Ms).toBeNull();
    expect(d.operations).toEqual([]);
  });

  it("both requests failing gives nulls", async () => {
    const f = fake({
      agg: async () => {
        throw new Error("down");
      },
      page: async () => {
        throw new Error("down");
      },
    });
    const d = await fetchNodeDetails(
      f.client,
      { service: "api", basis: "outgoing" },
      { nowMs: NOW }
    );
    expect(d).toEqual({ p95Ms: null, operations: null });
  });

  it("rejects when aborted", async () => {
    const f = fake({});
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      fetchNodeDetails(
        f.client,
        { service: "api", basis: "requests" },
        { nowMs: NOW, signal: ctl.signal }
      )
    ).rejects.toThrow("aborted");
    expect(f.aggregate).not.toHaveBeenCalled();
  });
});
