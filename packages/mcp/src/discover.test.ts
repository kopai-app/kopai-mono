/// <reference types="vitest/globals" />
import { Buffer } from "node:buffer";

import type { datasource } from "@kopai/core";

import { DISCOVER_NOTES } from "./discover.js";
import {
  DISCOVER_ARGUMENT_LIMITS,
  DISCOVERY_SIZE_REMEDIES,
  MAX_RESULT_CHARACTERS,
} from "./limits.js";
import { runMetricsDiscoverTool } from "./tools.js";

type Metric = datasource.DiscoveredMetric;
type Payload = Record<string, unknown>;
interface Entry {
  name: string;
  type: string;
  unit?: string;
  description?: string;
  descriptionOmitted?: true;
}

function metric(
  name: string,
  opts: {
    type?: string;
    services?: string[];
    description?: string;
  } = {}
): Metric {
  const services = opts.services ?? ["checkout"];
  return {
    name,
    type: (opts.type ?? "Gauge") as datasource.MetricType,
    unit: "1",
    description: opts.description ?? "A metric.",
    attributes: { values: { "http.route": ["/orders"] } },
    resourceAttributes: {
      values: services.length > 0 ? { "service.name": services } : {},
    },
  };
}

/**
 * Runs one call against a datasource that serves `listing` — or, when it is a
 * function, whatever it returns at the time, so a test can change the listing
 * between pages.
 */
async function discover(listing: Metric[] | (() => Metric[]), input?: unknown) {
  let reads = 0;
  const ds = {
    query: async () => ({ data: [] }),
    discoverMetrics: async () => {
      reads += 1;
      return { metrics: typeof listing === "function" ? listing() : listing };
    },
  } as unknown as datasource.ReadTelemetryDatasource;
  const run = await runMetricsDiscoverTool(input, {
    readTelemetryDatasource: ds,
  });
  const text = run.result.content[0]?.text ?? "{}";
  return { run, text, payload: JSON.parse(text) as Payload, reads };
}

const keyOf = (entry: { name: string; type: string }) =>
  `${entry.name} / ${entry.type}`;
const entriesOf = (payload: Payload) => payload.metrics as Entry[];

/**
 * Follows `nextCursor` from `first` until it is `null`, checking what every
 * page of a cut list must hold. `between` runs after each page but the last.
 */
async function pageThrough(
  listing: () => Metric[],
  first: Record<string, unknown>,
  between?: (pageNumber: number, payload: Payload) => void
): Promise<Payload[]> {
  const pages: Payload[] = [];
  let input: Record<string, unknown> = first;
  for (let n = 1; n <= 100; n++) {
    const { run, text, payload } = await discover(listing, input);
    expect(run.outcome).toBe("ok");
    expect(run.detail).toBe("truncated");
    expect(run.rowCount).toBe(entriesOf(payload).length);
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARACTERS);
    expect(payload.truncated).toBe(true);
    expect(payload.omitted).toBe("attributes");
    pages.push(payload);
    if (payload.nextCursor === null) return pages;
    // At least one entry while any remain.
    expect(entriesOf(payload).length).toBeGreaterThan(0);
    between?.(n, payload);
    input = { cursor: payload.nextCursor };
  }
  throw new Error("Paging did not end.");
}

/** A fixed shuffle, so a failure reproduces. */
function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  let seed = 42;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * `count` names, each listed as a Gauge and then a Sum, in sort order, every
 * entry about 280 characters without attributes — so 2,000 entries do not fit
 * in one answer and take four pages.
 */
const twoTypesEach = (count: number, services = ["checkout"]) =>
  Array.from({ length: count }, (_, i) => {
    const name = `paged.metric.${String(i).padStart(5, "0")}`;
    const description = "d".repeat(201);
    return [
      metric(name, { type: "Gauge", services, description }),
      metric(name, { type: "Sum", services, description }),
    ];
  }).flat();

const decodeCursor = (cursor: unknown) =>
  JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8")) as {
    v: number;
    f: Record<string, string>;
    k: [string, string];
  };
const encodeCursor = (body: unknown) =>
  Buffer.from(JSON.stringify(body), "utf8").toString("base64url");

/**
 * What `@kopai/mcp` 0.4.2 answered when the listing fit: a copy of its
 * `degradations()`, kept here so that "unchanged" is checked against the old
 * code rather than against the new code's idea of it.
 */
function answerOf042(full: { metrics: Metric[] }): Payload | undefined {
  const identity = (m: Metric) => ({
    name: m.name,
    type: m.type,
    ...(m.unit === undefined ? {} : { unit: m.unit }),
    ...(m.description === undefined ? {} : { description: m.description }),
  });
  const stages: Payload[] = [
    { ...full },
    {
      metrics: full.metrics.map((m) => ({
        ...identity(m),
        attributeKeys: Object.keys(m.attributes?.values ?? {}),
        resourceAttributeKeys: Object.keys(m.resourceAttributes?.values ?? {}),
      })),
      omitted: "attributeValues",
      note: "The full listing was above the size limit, so the values seen on each attribute were dropped. The attribute keys are complete; query a metric grouped by a key to see its values.",
    },
    {
      metrics: full.metrics.map(identity),
      omitted: "attributes",
      note: "The listing was above the size limit even without attribute values, so the attributes were dropped too. Every metric present is named; query one to see its attributes.",
    },
  ];
  return stages.find(
    (stage) => JSON.stringify(stage).length <= MAX_RESULT_CHARACTERS
  );
}

/** `count` metrics with `keys` attribute keys of `values` values each. */
const withAttributes = (count: number, keys: number, values: number) =>
  Array.from({ length: count }, (_, m) => ({
    ...metric(`metric.number.${m}.with.a.reasonably.long.name`),
    attributes: {
      values: Object.fromEntries(
        Array.from({ length: keys }, (_, k) => [
          `attribute.key.${k}`,
          Array.from({ length: values }, (_, v) =>
            `value-${v}`.padEnd(40, "x")
          ),
        ])
      ),
    },
  }));

describe("metrics_discover with no arguments (acceptance 1, 2)", () => {
  const bulk = (service: string, type: string, count: number, prefix: string) =>
    Array.from({ length: count }, (_, i) =>
      metric(`${prefix}.${String(i).padStart(4, "0")}.with.a.realistic.name`, {
        type,
        services: [service],
      })
    );

  // 5,239 metrics: the bulk is three large groups, and the rest exercise each
  // rule of the sort and of the counting.
  const large = shuffled([
    ...bulk("clickhouse-operator", "Gauge", 1316, "chi_clickhouse_metric"),
    ...bulk("otel-collector", "Sum", 2000, "otelcol_exporter"),
    ...bulk("tenant-service", "Histogram", 1900, "http.server.request"),
    // Equal counts: by service, in code units ("Zeta" before "alpha"), then
    // by type, with the `null` row last.
    ...bulk("alpha", "Gauge", 5, "alpha.gauge"),
    ...bulk("alpha", "Sum", 5, "alpha.sum"),
    ...bulk("Zeta", "Gauge", 5, "zeta.gauge"),
    // No `service.name`, or only an empty one: both count in the null row.
    ...Array.from({ length: 3 }, (_, i) =>
      metric(`orphan.${i}`, { services: [] })
    ),
    ...Array.from({ length: 2 }, (_, i) =>
      metric(`blank.${i}`, { services: [""] })
    ),
    // One metric in two services counts in both rows; the same (name, type)
    // listed twice counts once.
    metric("shared.metric", { type: "Summary", services: ["alpha", "Zeta"] }),
    metric("shared.metric", { type: "Summary", services: ["alpha"] }),
    // U+1F600 is D83D DE00 in UTF-16 and sorts before U+FFFD by code unit,
    // though after it by UTF-8 bytes.
    metric("emoji.metric", { type: "Summary", services: ["\u{1F600}"] }),
    metric("replacement.metric", { type: "Summary", services: ["\uFFFD"] }),
  ]);

  it("answers a workspace of 5,000+ metrics with an overview in sort order", async () => {
    const { run, text, payload } = await discover(large);
    expect(run.outcome).toBe("ok");
    expect(run.result.isError).toBeUndefined();
    expect(run.detail).toBe("overview");
    expect(Object.keys(payload)).toEqual([
      "overview",
      "omitted",
      "metricCount",
      "totalRows",
      "note",
    ]);
    expect(payload.overview).toEqual([
      { service: "otel-collector", type: "Sum", count: 2000 },
      { service: "tenant-service", type: "Histogram", count: 1900 },
      { service: "clickhouse-operator", type: "Gauge", count: 1316 },
      { service: "Zeta", type: "Gauge", count: 5 },
      { service: "alpha", type: "Gauge", count: 5 },
      { service: "alpha", type: "Sum", count: 5 },
      { service: null, type: "Gauge", count: 5 },
      { service: "Zeta", type: "Summary", count: 1 },
      { service: "alpha", type: "Summary", count: 1 },
      { service: "\u{1F600}", type: "Summary", count: 1 },
      { service: "\uFFFD", type: "Summary", count: 1 },
    ]);
    expect(payload.omitted).toBe("metrics");
    expect(payload.metricCount).toBe(5239);
    expect(payload.totalRows).toBe(11);
    expect(payload.note).toBe(DISCOVER_NOTES.overview);
    expect(run.rowCount).toBe(11);
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARACTERS);
  });

  it.each([
    ["in full", withAttributes(5, 3, 4), "full"],
    ["without attribute values", withAttributes(40, 20, 20), "attributeValues"],
    ["without attributes", withAttributes(900, 30, 1), "attributes"],
  ])(
    "answers exactly as 0.4.2 did when the listing fits %s, in the datasource's order",
    async (_, metrics, detail) => {
      // Unsorted, with a duplicate: neither is touched by the existing steps.
      const listing = shuffled([...metrics, metrics[0] as Metric]);
      const { run, text } = await discover(listing);
      expect(run.outcome).toBe("ok");
      expect(run.detail).toBe(detail);
      expect(run.rowCount).toBe(listing.length);
      expect(text).toBe(JSON.stringify(answerOf042({ metrics: listing })));
    }
  );

  it("answers an empty workspace as before", async () => {
    const { run, payload } = await discover([]);
    expect(run.detail).toBe("full");
    expect(payload).toEqual({ metrics: [] });
  });
});

describe("metrics_discover filters (acceptance 3)", () => {
  const listing = [
    metric("http.server.duration", { type: "Histogram" }),
    metric("http.server.active", { type: "Sum", services: ["billing"] }),
    metric("HTTP.Client.Duration", {
      type: "Histogram",
      services: ["checkout", "billing"],
    }),
    metric("checkout.v2.only", { services: ["checkout-v2"] }),
    metric("Checkout.case", { services: ["Checkout"] }),
    metric("disk.50%.used"),
    metric("disk.500.used"),
    metric("queue.a_b.depth"),
    metric("queue.axb.depth"),
    metric("path.a\\b.count"),
    metric("path.ab.count"),
    metric("CAFé.visits"),
    metric("cafÉ.orders"),
  ];
  const namesFor = async (input: Record<string, unknown>) => {
    const { run, payload } = await discover(listing, input);
    expect(run.outcome).toBe("ok");
    return entriesOf(payload).map((m) => m.name);
  };

  it("matches `service` exactly, against any of a metric's values", async () => {
    expect(await namesFor({ service: "checkout" })).toEqual([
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
    ]);
    expect(await namesFor({ service: "billing" })).toEqual([
      "http.server.active",
      "HTTP.Client.Duration",
    ]);
    expect(await namesFor({ service: "Checkout" })).toEqual(["Checkout.case"]);
  });

  it("matches `metricType` exactly", async () => {
    expect(await namesFor({ metricType: "Histogram" })).toEqual([
      "http.server.duration",
      "HTTP.Client.Duration",
    ]);
  });

  it("matches `nameContains` as a substring, ignoring ASCII case only", async () => {
    expect(await namesFor({ nameContains: "http" })).toEqual([
      "http.server.duration",
      "http.server.active",
      "HTTP.Client.Duration",
    ]);
    expect(await namesFor({ nameContains: "CLIENT.duration" })).toEqual([
      "HTTP.Client.Duration",
    ]);
    // ASCII letters fold; É and é do not, as in SQLite's LIKE.
    expect(await namesFor({ nameContains: "café" })).toEqual(["CAFé.visits"]);
    expect(await namesFor({ nameContains: "CAFÉ" })).toEqual(["cafÉ.orders"]);
  });

  it("matches `%`, `_` and `\\` in `nameContains` literally", async () => {
    expect(await namesFor({ nameContains: "50%" })).toEqual(["disk.50%.used"]);
    expect(await namesFor({ nameContains: "a_b" })).toEqual([
      "queue.a_b.depth",
    ]);
    expect(await namesFor({ nameContains: "a\\b" })).toEqual([
      "path.a\\b.count",
    ]);
  });

  it("requires every filter given to match", async () => {
    expect(
      await namesFor({
        service: "billing",
        metricType: "Histogram",
        nameContains: "duration",
      })
    ).toEqual(["HTTP.Client.Duration"]);
  });

  it("answers a filtered listing that fits at the first step, in the datasource's order", async () => {
    const { run, payload } = await discover(listing, { service: "billing" });
    expect(run.detail).toBe("full");
    expect(run.rowCount).toBe(2);
    expect(payload).toEqual({
      metrics: [
        JSON.parse(JSON.stringify(listing[1])),
        JSON.parse(JSON.stringify(listing[2])),
      ],
    });
  });

  it("takes the existing steps on a filtered listing too", async () => {
    const metrics = [
      ...withAttributes(900, 30, 1),
      metric("other.metric", { services: ["billing"] }),
    ];
    const { run, payload } = await discover(metrics, { service: "checkout" });
    expect(run.detail).toBe("attributes");
    expect(run.rowCount).toBe(900);
    expect(payload.omitted).toBe("attributes");
    expect(payload).not.toHaveProperty("total");
  });
});

describe("metrics_discover cut lists (acceptance 4)", () => {
  it("pages through every metric exactly once, sorted, from an unsorted listing with duplicates", async () => {
    const sorted = twoTypesEach(1000);
    const served = shuffled([...sorted, ...sorted.slice(0, 50)]);
    const pages = await pageThrough(() => served, { nameContains: "PAGED" });

    expect(pages.length).toBeGreaterThan(2);
    const keys = pages.flatMap(entriesOf).map(keyOf);
    expect(keys).toEqual(sorted.map(keyOf));
    for (const page of pages) expect(page.total).toBe(2000);

    // A page ending between a name's Gauge and its Sum resumes at the Sum.
    const boundaries = pages
      .slice(1)
      .map((page, i) => [
        entriesOf(pages[i] as Payload).at(-1) as Entry,
        entriesOf(page)[0] as Entry,
      ]);
    expect(boundaries.some(([last, next]) => last?.name === next?.name)).toBe(
      true
    );
  });

  it("sorts by UTF-16 code unit, not by locale or by UTF-8 bytes", async () => {
    // Each entry is 30,000 characters, so a page holds four.
    const names = ["b", "\uFFFDx", "é", "a", "\u{1F600}x", "Z", "B"];
    const listing = names.map((name) =>
      metric(name, { description: "d".repeat(30_000) })
    );
    const pages = await pageThrough(() => listing, { service: "checkout" });
    expect(pages.flatMap(entriesOf).map((m) => m.name)).toEqual([
      "B",
      "Z",
      "a",
      "b",
      "é",
      "\u{1F600}x",
      "\uFFFDx",
    ]);
  });

  it("returns a metric added after the cursor and not one added before it", async () => {
    const listing = twoTypesEach(1000);
    let cursorKey = "";
    const pages = await pageThrough(
      () => listing,
      { nameContains: "paged" },
      (n, payload) => {
        if (n !== 1) return;
        cursorKey = keyOf(entriesOf(payload).at(-1) as Entry);
        listing.push(metric("paged.metric.00000.added-before"));
        listing.push(metric("paged.metric.99999.added-after"));
      }
    );
    expect(
      keyOf({ name: "paged.metric.00000.added-before", type: "Gauge" }) <
        cursorKey
    ).toBe(true);

    const keys = pages.flatMap(entriesOf).map(keyOf);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain("paged.metric.00000.added-before / Gauge");
    expect(keys.filter((k) => k.includes("added-after"))).toEqual([
      "paged.metric.99999.added-after / Gauge",
    ]);
    expect(keys).toHaveLength(2001);
    // `total` is recomputed on every call.
    expect(pages[0]?.total).toBe(2000);
    expect(pages[1]?.total).toBe(2002);
  });

  it("shapes a page with the next cursor, and the last page without one", async () => {
    const pages = await pageThrough(() => twoTypesEach(1000), {
      nameContains: "paged",
    });
    const [first] = pages;
    const last = pages.at(-1) as Payload;
    expect(Object.keys(first as Payload)).toEqual([
      "metrics",
      "omitted",
      "truncated",
      "total",
      "nextCursor",
      "note",
    ]);
    expect(typeof first?.nextCursor).toBe("string");
    expect(first?.note).toBe(DISCOVER_NOTES.page);
    expect(last.nextCursor).toBeNull();
    expect(last.truncated).toBe(true);
    expect(last.note).toBe(DISCOVER_NOTES.lastPage);
    // Entries keep the "without attributes" shape.
    expect(entriesOf(first as Payload)[0]).toEqual({
      name: "paged.metric.00000",
      type: "Gauge",
      unit: "1",
      description: "d".repeat(201),
    });
  });

  it("ends a page at the metric whose cursor fits, past one whose name is too long for a cursor", async () => {
    const listing = twoTypesEach(500);
    // Sorts between paged.metric.00010 and paged.metric.00011.
    const long = `paged.metric.00010.${"x".repeat(13_000)}`;
    listing.push(metric(long));
    const pages = await pageThrough(() => listing, { nameContains: "paged" });
    const keys = pages.flatMap(entriesOf).map(keyOf);
    expect(keys).toContain(`${long} / Gauge`);
    expect(keys).toHaveLength(1001);
    expect(new Set(keys).size).toBe(1001);
  });
});

describe("metrics_discover cursors (acceptance 5)", () => {
  // Alternate names in each of two services; 1,500 entries per service, so
  // each service's list takes three pages.
  const twoServices = () =>
    twoTypesEach(1500).map((m, i) => ({
      ...m,
      resourceAttributes: {
        values: {
          "service.name": [
            Math.floor(i / 2) % 2 === 0 ? "checkout" : "billing",
          ],
        },
      },
    }));
  const servicesOf = (listing: Metric[]) =>
    new Map(
      listing.map((m) => [
        keyOf(m),
        m.resourceAttributes.values["service.name"]?.[0],
      ])
    );

  async function firstPage(listing: Metric[], input: Record<string, unknown>) {
    const { run, payload } = await discover(listing, input);
    expect(run.detail).toBe("truncated");
    expect(typeof payload.nextCursor).toBe("string");
    return payload;
  }

  it("applies the cursor's filters to a call that sends only the cursor", async () => {
    const listing = twoServices();
    const service = servicesOf(listing);
    const pages = await pageThrough(() => listing, {
      service: "checkout",
      metricType: "Sum",
    });
    const entries = pages.flatMap(entriesOf);
    expect(entries).toHaveLength(750);
    for (const entry of entries) {
      expect(entry.type).toBe("Sum");
      expect(service.get(keyOf(entry))).toBe("checkout");
    }
  });

  it("keeps a stored filter that is not sent, and accepts one sent with its stored value", async () => {
    const listing = twoServices();
    const service = servicesOf(listing);
    const page1 = await firstPage(listing, {
      service: "checkout",
      nameContains: "paged.METRIC",
    });

    for (const alongside of [
      {},
      { service: "checkout" },
      // Compared ignoring ASCII case, as the filter itself is.
      { nameContains: "PAGED.metric" },
      { service: "checkout", nameContains: "paged.METRIC" },
      { service: null, metricType: null },
    ]) {
      const { run, payload } = await discover(listing, {
        cursor: page1.nextCursor,
        ...alongside,
      });
      expect(run.outcome).toBe("ok");
      const entries = entriesOf(payload);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(service.get(keyOf(entry))).toBe("checkout");
      }
      // The page starts strictly after the cursor's key.
      expect(
        keyOf(entries[0] as Entry) > keyOf(entriesOf(page1).at(-1) as Entry)
      ).toBe(true);
    }
  });

  it.each([
    [
      "a different value",
      { service: "billing" },
      /had `service` "checkout", not "billing"/,
    ],
    [
      "a filter the cursor does not hold",
      { metricType: "Gauge" },
      /had no `metricType`/,
    ],
  ])(
    "refuses %s on `cursor`, before reading the listing",
    async (_, alongside, message) => {
      const listing = twoServices();
      const page1 = await firstPage(listing, { service: "checkout" });
      const { run, payload, reads } = await discover(listing, {
        cursor: page1.nextCursor,
        ...alongside,
      });
      expect(run.outcome).toBe("invalid_input");
      expect(reads).toBe(0);
      const issues = payload.issues as { path: string; message: string }[];
      expect(issues.map((i) => i.path)).toEqual(["cursor"]);
      expect(issues[0]?.message).toMatch(message);
    }
  );

  const valid = { v: 1, f: { service: "checkout" }, k: ["a", "Gauge"] };
  it.each([
    ["characters outside base64url", "not a cursor!"],
    ["base64url that is not JSON", "AAAA"],
    ["JSON that is not an object", encodeCursor([1, 2])],
    ["no format version", encodeCursor({ ...valid, v: undefined })],
    ["no key", encodeCursor({ ...valid, k: undefined })],
    [
      "a key that is not a pair of strings",
      encodeCursor({ ...valid, k: ["a"] }),
    ],
    ["no filters", encodeCursor({ ...valid, f: undefined })],
    ["an unknown filter", encodeCursor({ ...valid, f: { name: "x" } })],
    ["an empty filter", encodeCursor({ ...valid, f: { service: "" } })],
    [
      "a wrongly cased type filter",
      encodeCursor({ ...valid, f: { metricType: "gauge" } }),
    ],
  ])("refuses a cursor with %s as malformed", async (_, cursor) => {
    const { run, payload, reads } = await discover(twoServices(), { cursor });
    expect(run.outcome).toBe("invalid_input");
    expect(reads).toBe(0);
    expect(payload.message).toBe(
      "`cursor` is not a cursor this tool returned. Repeat the first call's filters without `cursor` to list from the start."
    );
    expect(payload.issues).toEqual([
      { path: "cursor", message: "Not a cursor this tool returned." },
    ]);
  });

  it("refuses a cursor in another format version", async () => {
    const listing = twoServices();
    const page1 = await firstPage(listing, { service: "checkout" });
    const body = decodeCursor(page1.nextCursor);
    expect(body.v).toBe(1);
    const { run, payload, reads } = await discover(listing, {
      cursor: encodeCursor({ ...body, v: 2 }),
    });
    expect(run.outcome).toBe("invalid_input");
    expect(reads).toBe(0);
    expect(payload.message).toBe(
      "`cursor` was returned by another version of this tool. Repeat the first call's filters without `cursor` to list from the start."
    );
    expect((payload.issues as { path: string }[])[0]?.path).toBe("cursor");
  });

  it("puts at least one metric on every page, and drops a description that does not fit on its own", async () => {
    const listing = [
      metric("big.1", { description: "d".repeat(140_000) }),
      metric("big.2", { description: "d".repeat(140_000) }),
      metric("big.3", { description: "d".repeat(200_000) }),
      metric("big.4", { description: "d".repeat(140_000) }),
    ];
    const pages = await pageThrough(() => listing, { nameContains: "big" });
    // Two do not fit together; big.3 fits only without its description, and
    // then leaves room for big.4.
    expect(pages.map((p) => entriesOf(p).map((m) => m.name))).toEqual([
      ["big.1"],
      ["big.2"],
      ["big.3", "big.4"],
    ]);
    expect(entriesOf(pages[2] as Payload)[0]).toEqual({
      name: "big.3",
      type: "Gauge",
      unit: "1",
      descriptionOmitted: true,
    });
    expect(entriesOf(pages[1] as Payload)[0]).not.toHaveProperty(
      "descriptionOmitted"
    );
  });

  it("round-trips a cursor built from filters at their caps, with non-ASCII, quote and backslash characters, after a long name", async () => {
    // 256 and 255 code points: more UTF-16 units than that, and more UTF-8
    // bytes still. A lone surrogate is escaped by JSON and survives too.
    const service = `${`"\\é\u{1F600}\uD800`.repeat(51)}x`;
    const nameContains = `\\"ü\u{1F680}x`.repeat(51);
    expect([...service]).toHaveLength(DISCOVER_ARGUMENT_LIMITS.service);
    expect([...nameContains]).toHaveLength(
      DISCOVER_ARGUMENT_LIMITS.nameContains
    );

    const listing = Array.from({ length: 30 }, (_, i) =>
      metric(
        `${String(i).padStart(2, "0")}${nameContains}${"n".repeat(3000)}`,
        {
          type: "Histogram",
          services: [service],
          description: "d".repeat(4000),
        }
      )
    );
    const filters = {
      service,
      metricType: "Histogram",
      nameContains: nameContains.toUpperCase().replace(/Ü/g, "ü"),
    };
    const pages = await pageThrough(() => listing, filters);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flatMap(entriesOf).map((m) => m.name)).toEqual(
      listing.map((m) => m.name)
    );

    const cursor = pages[0]?.nextCursor as string;
    expect(cursor.length).toBeLessThanOrEqual(DISCOVER_ARGUMENT_LIMITS.cursor);
    const body = decodeCursor(cursor);
    expect(body.f).toEqual(filters);
    expect(body.k).toEqual([
      (entriesOf(pages[0] as Payload).at(-1) as Entry).name,
      "Histogram",
    ]);
  });

  it("returns and accepts a cursor of exactly the 16,384-character cap", async () => {
    const filters = { service: "checkout" };
    const cursorFor = (name: string) =>
      encodeCursor({ v: 1, f: filters, k: [name, "Gauge"] });
    // Each "a" adds one UTF-8 byte, so some length lands on the cap exactly.
    let length = 1;
    while (
      cursorFor("a".repeat(length)).length < DISCOVER_ARGUMENT_LIMITS.cursor
    ) {
      length += 1;
    }
    const atCap = "a".repeat(length);
    expect(cursorFor(atCap)).toHaveLength(DISCOVER_ARGUMENT_LIMITS.cursor);

    // Descriptions this long hold each page to one entry.
    const listing = [atCap, "b1", "b2"].map((name) =>
      metric(name, { description: "d".repeat(100_000) })
    );
    const pages = await pageThrough(() => listing, filters);
    expect(pages.map((p) => entriesOf(p).map((m) => m.name))).toEqual([
      [atCap],
      ["b1"],
      ["b2"],
    ]);
    expect(pages[0]?.nextCursor).toHaveLength(DISCOVER_ARGUMENT_LIMITS.cursor);
    expect(decodeCursor(pages[0]?.nextCursor).k).toEqual([atCap, "Gauge"]);
  });
});

describe("metrics_discover input (acceptance 6)", () => {
  const listing = [metric("http.server.duration")];

  it.each([
    ["an unknown key", { name: "x" }, "name", "Unknown argument."],
    [
      "an empty `service`",
      { service: "" },
      "service",
      "Expected a non-empty string. Leave the argument out rather than sending it empty.",
    ],
    [
      "an empty `nameContains`",
      { nameContains: "" },
      "nameContains",
      "Expected a non-empty string. Leave the argument out rather than sending it empty.",
    ],
    [
      "an empty `cursor`",
      { cursor: "" },
      "cursor",
      "Expected a non-empty string. Leave the argument out rather than sending it empty.",
    ],
    [
      "an empty `metricType`",
      { metricType: "" },
      "metricType",
      "Expected one of Gauge, Sum, Histogram, ExponentialHistogram or Summary, in exact case.",
    ],
    [
      "a wrongly cased `metricType`",
      { metricType: "gauge" },
      "metricType",
      'Expected one of Gauge, Sum, Histogram, ExponentialHistogram or Summary, in exact case: did you mean "Gauge"?',
    ],
    [
      "a `service` of 257 code points",
      { service: "é".repeat(257) },
      "service",
      "Expected at most 256 characters, received 257.",
    ],
    [
      "a `nameContains` of 256 code points",
      { nameContains: "x".repeat(256) },
      "nameContains",
      "Expected at most 255 characters, received 256.",
    ],
    [
      "a `cursor` of 16,385 characters",
      { cursor: "A".repeat(16_385) },
      "cursor",
      "Expected at most 16,384 characters, received 16,385.",
    ],
    [
      "a `service` that is not a string",
      { service: 5 },
      "service",
      "Expected a string.",
    ],
  ])(
    "refuses %s as invalid_input on the argument, before reading the listing",
    async (_, input, path, message) => {
      const { run, payload, reads } = await discover(listing, input);
      expect(run.outcome).toBe("invalid_input");
      expect(run.detail).toBeUndefined();
      expect(reads).toBe(0);
      expect(payload.issues).toEqual([{ path, message }]);
    }
  );

  it("names the arguments when a key is unknown, and reports every issue", async () => {
    const { payload } = await discover(listing, {
      type: "Gauge",
      service: "",
    });
    expect(payload.message).toBe(
      "`type` is not an argument of this tool. Its arguments are `service`, `metricType`, `nameContains` and `cursor`, all optional."
    );
    expect((payload.issues as { path: string }[]).map((i) => i.path)).toEqual([
      "type",
      "service",
    ]);
  });

  it("refuses arguments that are not an object", async () => {
    const { run, reads } = await discover(listing, ["service"]);
    expect(run.outcome).toBe("invalid_input");
    expect(reads).toBe(0);
  });

  it("counts length in code points, as JSON Schema does", async () => {
    // 512 UTF-16 units each, but 256 and 255 code points: at the caps.
    const { run } = await discover(listing, {
      service: "\u{1F600}".repeat(256),
      nameContains: "\u{1F600}".repeat(255),
    });
    expect(run.outcome).toBe("ok");
  });

  it.each([
    ["missing arguments", undefined],
    ["`null` arguments", null],
    ["an empty object", {}],
    [
      "every argument `null`",
      { service: null, metricType: null, nameContains: null, cursor: null },
    ],
  ])("treats %s as no arguments", async (_, input) => {
    const { run, payload } = await discover(listing, input);
    expect(run.outcome).toBe("ok");
    expect(run.detail).toBe("full");
    expect(payload).toEqual({
      metrics: [JSON.parse(JSON.stringify(listing[0]))],
    });
  });

  it("answers a filtered call that matches nothing with its note", async () => {
    const { run, payload } = await discover(listing, { service: "Checkout" });
    expect(run.outcome).toBe("ok");
    expect(run.detail).toBe("full");
    expect(run.rowCount).toBe(0);
    expect(payload).toEqual({
      metrics: [],
      total: 0,
      note: DISCOVER_NOTES.nothingMatches,
    });
    expect(payload.note).toMatch(
      /`service` must equal a `service.name` value exactly/
    );
  });

  describe("a `service` that matches nothing, beside metrics whose services were cut at 100", () => {
    const hundred = Array.from({ length: 100 }, (_, i) => `service.${i}`);
    const cut = (name: string, type = "Gauge"): Metric => {
      const m = metric(name, { type, services: hundred });
      return {
        ...m,
        resourceAttributes: { ...m.resourceAttributes, _truncated: true },
      };
    };
    const noteFor = async (listing: Metric[], input: unknown) => {
      const { run, payload } = await discover(listing, input);
      expect(run.outcome).toBe("ok");
      expect(run.detail).toBe("full");
      expect(run.rowCount).toBe(0);
      expect(payload.metrics).toEqual([]);
      expect(payload.total).toBe(0);
      return payload.note as string;
    };
    const listing = [
      cut("http.server.request.duration"),
      cut("http.server.request.duration"),
      cut("rpc.server.duration"),
      metric("orders.placed", { type: "Sum" }),
    ];

    it("counts them, once each, and says how to list them", async () => {
      const note = await noteFor(listing, { service: "service.150" });
      expect(note).toMatch(/`service` must equal a `service.name` value/);
      expect(note).toMatch(
        /But 2 metrics may be reported by more than 100 services, and only 100 `service.name` values are kept for each, so this service may report them\. To list them, call again without `service`/
      );
    });

    it("counts only the ones that pass the other filters", async () => {
      const note = await noteFor(listing, {
        service: "service.150",
        nameContains: "HTTP",
      });
      expect(note).toMatch(
        /But 1 metric matching the other filters may be reported by more than 100 services.*may report it\. To list it,/
      );
    });

    it.each([
      [
        "none of them passes the other filters",
        listing,
        { service: "service.150", metricType: "Sum" },
      ],
      ["the call has no `service`", listing, { nameContains: "nowhere" }],
      [
        "100 services were not cut",
        [metric("http.server.request.duration", { services: hundred })],
        { service: "service.150" },
      ],
    ])("keeps the plain note when %s", async (_, metrics, input) => {
      expect(await noteFor(metrics, input)).toBe(DISCOVER_NOTES.nothingMatches);
    });
  });

  it("answers an empty cursor page when the metrics after the cursor are gone", async () => {
    let listing = twoTypesEach(1000);
    const page1 = (await discover(() => listing, { nameContains: "paged" }))
      .payload;
    const last = entriesOf(page1).at(-1) as Entry;
    // Everything after the cursor stops being listed.
    listing = listing.filter((m) => keyOf(m) <= keyOf(last));

    const { run, payload } = await discover(() => listing, {
      cursor: page1.nextCursor,
    });
    expect(run.outcome).toBe("ok");
    expect(run.detail).toBe("truncated");
    expect(run.rowCount).toBe(0);
    expect(payload).toEqual({
      metrics: [],
      omitted: "attributes",
      truncated: true,
      total: entriesOf(page1).length,
      nextCursor: null,
      note: DISCOVER_NOTES.pastTheEnd,
    });
  });
});

describe("metrics_discover overview cuts and size guards (acceptance 7)", () => {
  it("cuts an overview that does not fit, in sort order, with `truncated`", async () => {
    // 3,000 services with one, two or three Gauges each: 3,000 rows of about
    // 85 characters do not fit.
    const serviceName = (i: number) =>
      `service.number.${String(i).padStart(4, "0")}.with.a.long.name`;
    const countOf = (i: number) => 1 + (i % 3);
    const listing = Array.from({ length: 3000 }, (_, i) =>
      Array.from({ length: countOf(i) }, (_, j) =>
        metric(`metric.${i}.${j}`, { services: [serviceName(i)] })
      )
    ).flat();
    const expected = Array.from({ length: 3000 }, (_, i) => ({
      service: serviceName(i),
      type: "Gauge",
      count: countOf(i),
    })).sort((a, b) => b.count - a.count || (a.service < b.service ? -1 : 1));

    const { run, text, payload } = await discover(listing);
    expect(run.outcome).toBe("ok");
    expect(run.detail).toBe("overview");
    expect(Object.keys(payload)).toEqual([
      "overview",
      "omitted",
      "truncated",
      "metricCount",
      "totalRows",
      "note",
    ]);
    const rows = payload.overview as unknown[];
    expect(rows).toEqual(expected.slice(0, rows.length));
    expect(rows.length).toBeLessThan(3000);
    expect(run.rowCount).toBe(rows.length);
    expect(payload.truncated).toBe(true);
    expect(payload.metricCount).toBe(listing.length);
    expect(payload.totalRows).toBe(3000);
    expect(payload.note).toBe(DISCOVER_NOTES.overviewCut);
    expect(payload).not.toHaveProperty("nextCursor");
    // As many rows as fit: one more would not.
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARACTERS);
    expect(
      JSON.stringify({ ...payload, overview: [...rows, expected[rows.length]] })
        .length
    ).toBeGreaterThan(MAX_RESULT_CHARACTERS);
  });

  const refusedWith = async (listing: Metric[], input: unknown) => {
    const { run, payload } = await discover(listing, input);
    expect(run.outcome).toBe("result_too_large");
    expect(run.detail).toBeUndefined();
    expect(payload.remedies).toEqual([...DISCOVERY_SIZE_REMEDIES]);
    return payload.message as string;
  };

  it("refuses a metric that does not fit even without its description", async () => {
    const message = await refusedWith(
      [metric(`huge.${"x".repeat(160_000)}`), metric("small")],
      { service: "checkout" }
    );
    expect(message).toMatch(/even without its description/);
  });

  it("refuses a page whose every possible cursor is above the cap", async () => {
    const listing = Array.from({ length: 20 }, (_, i) =>
      metric(`${String(i).padStart(2, "0")}${"n".repeat(13_000)}`)
    );
    const message = await refusedWith(listing, { nameContains: "n" });
    expect(message).toMatch(
      /too long for a cursor of at most 16,384 characters/
    );
  });

  it("names the result limit, not the cursor's, when the next metric fits only with no cursor after it", async () => {
    // The first fits alone as a last page, and its cursor (about 12,000
    // characters) is under the cap, but not both together; the second does
    // not fit beside it.
    const listing = [
      { ...metric(`a${"n".repeat(8_999)}`), unit: "u".repeat(140_000) },
      { ...metric("b"), unit: "u".repeat(2_000) },
    ];
    const message = await refusedWith(listing, { metricType: "Gauge" });
    expect(message).not.toMatch(/too long for a cursor/);
    expect(message).toMatch(
      /the cursor after it are together above the 150,000 the host will accept/
    );
  });

  it("refuses an overview whose first row does not fit", async () => {
    const huge = "s".repeat(160_000);
    const listing = [
      metric("a", { services: [huge] }),
      metric("b", { services: [huge] }),
      ...Array.from({ length: 1000 }, (_, i) =>
        metric(`metric.${i}`, {
          services: [`service.${i}`],
          description: "d".repeat(150),
        })
      ),
    ];
    const message = await refusedWith(listing, {});
    expect(message).toMatch(/overview's first row/);
  });
});
