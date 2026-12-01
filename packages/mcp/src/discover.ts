import { Buffer } from "node:buffer";

import { kopaiQuery, type datasource } from "@kopai/core";

import { DISCOVER_ARGUMENT_LIMITS, MAX_RESULT_CHARACTERS } from "./limits.js";
import type { ToolIssue } from "./results.js";

/**
 * `metrics_discover`'s arguments, cursor, overview and pages.
 *
 * WHY in memory, in this package: the datasource interface hands over the whole
 * listing and nothing narrower, and filtering it here leaves the datasources
 * and the REST route as they are. The cost is that every call, every page
 * included, reads the whole listing; pushing the filters down is KOP-242.
 */

type DiscoveredMetric = datasource.DiscoveredMetric;

/** The filters a call applies. A key is present only when its filter is. */
export interface DiscoverFilters {
  service?: string;
  metricType?: datasource.MetricType;
  nameContains?: string;
}

/**
 * A metric's identity in a cut list. A metric is one (name, type) pair: one
 * name can be listed under several types, and each is a separate metric.
 */
export interface ListingKey {
  name: string;
  type: string;
}

export interface DiscoverArguments {
  filters: DiscoverFilters;
  /** Set when the call carried a cursor: the page starts strictly after it. */
  after?: ListingKey;
}

export type ParsedDiscoverArguments =
  | { ok: true; value: DiscoverArguments }
  | { ok: false; message: string; issues?: ToolIssue[] };

/** A successful answer, or why none fits. */
export type DiscoverAnswer =
  | { ok: true; payload: Record<string, unknown>; rowCount: number }
  | { ok: false; message: string };

/** A metric stripped to what cannot be guessed or derived. */
export interface MetricIdentity {
  name: string;
  type: string;
  unit?: string;
  description?: string;
}

/** A cut-list entry: a metric's identity, its description possibly dropped. */
type CutListEntry = MetricIdentity & { descriptionOmitted?: true };

export interface OverviewRow {
  /** `null` counts the metrics with no `service.name` value at all. */
  service: string | null;
  type: string;
  count: number;
}

const FILTER_NAMES = ["service", "metricType", "nameContains"] as const;
type FilterName = (typeof FILTER_NAMES)[number];
type ArgumentName = FilterName | "cursor";
const ARGUMENT_NAMES: readonly ArgumentName[] = [...FILTER_NAMES, "cursor"];
const METRIC_TYPES: readonly string[] = kopaiQuery.METRIC_TYPES;

/**
 * The `note` on each answer that is not the listing in full. Each says what
 * was left out and names the next call, because the answer alone cannot.
 */
export const DISCOVER_NOTES = {
  overview:
    "The listing is above the size limit even without attributes, so this is an overview instead: the number of metrics for each `service.name` and type, with `service: null` counting the metrics that have no `service.name`. To list the metrics in a row, call again with its `service` and `metricType`; `metricType` alone also lists the metrics without a `service.name`, and `nameContains` narrows by name. A list too long for one answer comes back a page at a time.",
  overviewCut:
    "The listing is above the size limit even without attributes, so this is an overview instead: the number of metrics for each `service.name` and type, with `service: null` counting the metrics that have no `service.name`. The overview is above the size limit too, so it holds only its largest rows; `totalRows` counts them all. To list the metrics in a row, call again with its `service` and `metricType`; `metricType` alone also lists the metrics in the rows left out here and those without a `service.name`, and `nameContains` narrows by name. A list too long for one answer comes back a page at a time.",
  page: "The metrics matching these filters are above the size limit even without attributes, so they are listed without attributes, sorted by name and then type, a page at a time; `total` counts all of them. For the next page, call again with `cursor` set to `nextCursor`: the cursor keeps these filters. To see a metric's attributes, call with a `nameContains` narrow enough for the listing to fit.",
  lastPage:
    "This is the last page of the metrics matching these filters, listed without attributes and sorted by name and then type; `total` counts all of them. To see a metric's attributes, call with a `nameContains` narrow enough for the listing to fit.",
  pastTheEnd:
    "No metrics matching this cursor's filters are left after it: the ones that were left have stopped being listed since the previous page. Paging has ended. To list again from the start, call with the same filters and no `cursor`.",
  nothingMatches:
    "No metric matches these filters. `service` must equal a `service.name` value exactly, and `nameContains` matches part of the name, ignoring ASCII case. Call again with fewer filters, or with none to see what exists.",
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const code = (text: string): string => `\`${text}\``;

/** "a", "a or b", "a, b or c". */
function listOf(items: readonly string[], conjunction: string): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${conjunction} ${items.at(-1)}`;
}

/**
 * Lower-cases A to Z and nothing else: the folding SQLite's `LIKE` does, so
 * `nameContains` matches what KopaiQuery's `contains` matches there.
 */
const lowerAscii = (text: string): string =>
  text.replace(/[A-Z]+/g, (run) => run.toLowerCase());

/** What is wrong with one argument's value, or `undefined` if nothing is. */
function problemWith(name: ArgumentName, value: unknown): string | undefined {
  if (name === "metricType") {
    if (typeof value === "string" && METRIC_TYPES.includes(value)) {
      return undefined;
    }
    const expected = `Expected one of ${listOf(METRIC_TYPES, "or")}, in exact case`;
    const meant =
      typeof value === "string"
        ? METRIC_TYPES.find((type) => lowerAscii(type) === lowerAscii(value))
        : undefined;
    return meant === undefined
      ? `${expected}.`
      : `${expected}: did you mean "${meant}"?`;
  }
  if (typeof value !== "string") return "Expected a string.";
  if (value === "") {
    return "Expected a non-empty string. Leave the argument out rather than sending it empty.";
  }
  // Code points, not `.length`: see DISCOVER_ARGUMENT_LIMITS.
  const max = DISCOVER_ARGUMENT_LIMITS[name];
  const length = [...value].length;
  if (length > max) {
    return `Expected at most ${max.toLocaleString("en-US")} characters, received ${length.toLocaleString("en-US")}.`;
  }
  return undefined;
}

/** Built key by key, so the filters always serialize in the same order. */
function filtersOf(values: Partial<Record<string, unknown>>): DiscoverFilters {
  const filters: DiscoverFilters = {};
  if (typeof values.service === "string") filters.service = values.service;
  if (typeof values.metricType === "string") {
    filters.metricType = values.metricType as datasource.MetricType;
  }
  if (typeof values.nameContains === "string") {
    filters.nameContains = values.nameContains;
  }
  return filters;
}

export const hasFilters = (filters: DiscoverFilters): boolean =>
  Object.keys(filters).length > 0;

/**
 * Bumped whenever what a cursor holds changes meaning. A cursor in any other
 * version is refused rather than read the new way.
 */
const CURSOR_VERSION = 1;

/**
 * A cursor: base64url over JSON holding the format version, the call's
 * filters and the last (name, type) its page returned.
 *
 * WHY the filters travel in the cursor: a cursor is a position in one sorted
 * list, and under other filters that position means nothing. Holding them
 * lets a call send the cursor alone, and lets the handler refuse a page asked
 * for under different filters rather than skip or repeat metrics silently.
 *
 * WHY JSON inside: `JSON.stringify` escapes a lone surrogate, so any name or
 * filter survives the trip through UTF-8 unchanged.
 */
export function encodeCursor(
  filters: DiscoverFilters,
  last: ListingKey
): string {
  const body = { v: CURSOR_VERSION, f: filters, k: [last.name, last.type] };
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

function decodeCursor(
  cursor: string
): DiscoverArguments | "malformed" | "otherVersion" {
  // Node's decoder skips characters outside the alphabet rather than failing,
  // so a cursor with a stray character would otherwise decode to something.
  if (!BASE64URL.test(cursor)) return "malformed";
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return "malformed";
  }
  if (!isRecord(body)) return "malformed";
  if (body.v !== CURSOR_VERSION) {
    return typeof body.v === "number" ? "otherVersion" : "malformed";
  }
  const { f, k } = body;
  if (
    !isRecord(f) ||
    !Array.isArray(k) ||
    k.length !== 2 ||
    typeof k[0] !== "string" ||
    typeof k[1] !== "string"
  ) {
    return "malformed";
  }
  // Held to the same rules as filters sent as arguments: a cursor is input
  // like any other, and an edited one must not get past them.
  for (const [name, value] of Object.entries(f)) {
    if (
      !(FILTER_NAMES as readonly string[]).includes(name) ||
      problemWith(name as FilterName, value) !== undefined
    ) {
      return "malformed";
    }
  }
  return { filters: filtersOf(f), after: { name: k[0], type: k[1] } };
}

const sameFilter = (name: FilterName, stored: string, sent: string) =>
  name === "nameContains"
    ? lowerAscii(stored) === lowerAscii(sent)
    : stored === sent;

const START_OVER =
  "Repeat the first call's filters without `cursor` to list from the start.";

/**
 * Validates `metrics_discover`'s input in full, cursor included, before
 * anything is read.
 *
 * WHY here and not in the SDK: the validator is pass-through (see
 * `validator.ts`), so nothing above this sees the input. The tool used to
 * ignore its input altogether, which was harmless only while it had none.
 */
export function parseDiscoverArguments(
  input: unknown
): ParsedDiscoverArguments {
  // The SDK hands over `{}` when a client sends no `arguments`; `undefined`
  // and `null` reach here only from a direct caller, and mean the same.
  const args = input ?? {};
  if (!isRecord(args)) {
    return {
      ok: false,
      message: "Expected an object of arguments, or no arguments.",
    };
  }

  // Every argument is optional and nothing else is read, so an extra key
  // would be dropped without a word. The likeliest one is a filter under
  // another name — `name`, `type`, `serviceName` — and dropping it would
  // answer an unfiltered call as though it were the filtered one.
  const unknownKeys = Object.keys(args).filter(
    (key) => !(ARGUMENT_NAMES as readonly string[]).includes(key)
  );
  const issues: ToolIssue[] = unknownKeys.map((key) => ({
    path: key,
    message: "Unknown argument.",
  }));

  const sent: Partial<Record<ArgumentName, string>> = {};
  for (const name of ARGUMENT_NAMES) {
    const value = args[name];
    // WHY `null` is "not sent": a client with a strict schema sends every
    // property, and `null` for each one it means to leave out.
    if (value === undefined || value === null) continue;
    const problem = problemWith(name, value);
    if (problem === undefined) sent[name] = value as string;
    else issues.push({ path: name, message: problem });
  }

  if (issues.length > 0) {
    const arguments_ = listOf(ARGUMENT_NAMES.map(code), "and");
    return {
      ok: false,
      message:
        unknownKeys.length > 0
          ? `${listOf(unknownKeys.map(code), "and")} ${unknownKeys.length > 1 ? "are not arguments" : "is not an argument"} of this tool. Its arguments are ${arguments_}, all optional.`
          : "The arguments are not valid.",
      issues,
    };
  }

  if (sent.cursor === undefined) {
    return { ok: true, value: { filters: filtersOf(sent) } };
  }

  const decoded = decodeCursor(sent.cursor);
  if (decoded === "malformed") {
    return {
      ok: false,
      message: `\`cursor\` is not a cursor this tool returned. ${START_OVER}`,
      issues: [{ path: "cursor", message: "Not a cursor this tool returned." }],
    };
  }
  if (decoded === "otherVersion") {
    return {
      ok: false,
      message: `\`cursor\` was returned by another version of this tool. ${START_OVER}`,
      issues: [
        {
          path: "cursor",
          message: `A cursor in another format version; this tool reads version ${CURSOR_VERSION}.`,
        },
      ],
    };
  }

  // A filter sent beside the cursor must equal the one it holds, rather than
  // replace it: the cursor is a position in the list those filters produced.
  // Sending the same value is allowed — a client that repeats the first
  // call's arguments with each page is doing nothing wrong.
  for (const name of FILTER_NAMES) {
    const value = sent[name];
    if (value === undefined) continue;
    const stored = decoded.filters[name];
    if (stored === undefined) {
      issues.push({
        path: "cursor",
        message: `The call that returned this cursor had no \`${name}\`, so one cannot be added while paging.`,
      });
    } else if (!sameFilter(name, stored, value)) {
      issues.push({
        path: "cursor",
        message: `The call that returned this cursor had \`${name}\` ${JSON.stringify(stored)}, not ${JSON.stringify(value)}.`,
      });
    }
  }
  if (issues.length > 0) {
    return {
      ok: false,
      message:
        "The filters sent with `cursor` differ from the ones it was returned for. Send `cursor` alone to continue, or start a new listing without it.",
      issues,
    };
  }

  return { ok: true, value: decoded };
}

function serviceNamesOf(metric: DiscoveredMetric): readonly string[] {
  const values = metric.resourceAttributes?.values?.["service.name"];
  return Array.isArray(values) ? values : [];
}

/**
 * The number of values both datasources keep per attribute. ClickHouse's
 * discover table itself holds no more (`groupUniqArray(101)`), so the rest of
 * a metric's services are not known to discovery at all.
 */
const SERVICE_NAMES_KEPT = 100;

/**
 * Whether a metric's `service.name` values may have been cut at that cap.
 * `_truncated` covers all of a metric's resource attributes, not one key, so a
 * metric with exactly 100 services and another attribute cut passes too.
 */
function servicesCut(metric: DiscoveredMetric): boolean {
  return (
    metric.resourceAttributes?._truncated === true &&
    serviceNamesOf(metric).length >= SERVICE_NAMES_KEPT
  );
}

/**
 * Whether a metric passes every filter given.
 *
 * `service` is an exact match on one of the metric's `service.name` values.
 * Both datasources keep at most 100 values per attribute, so a metric seen in
 * more services than that may be missed; the argument's description says so,
 * and so does the answer when nothing matches ({@link nothingMatches}).
 */
export function matcher(
  filters: DiscoverFilters
): (metric: DiscoveredMetric) => boolean {
  const { service, metricType, nameContains } = filters;
  const needle =
    nameContains === undefined ? undefined : lowerAscii(nameContains);
  return (metric) =>
    (metricType === undefined || metric.type === metricType) &&
    (service === undefined || serviceNamesOf(metric).includes(service)) &&
    (needle === undefined || lowerAscii(metric.name).includes(needle));
}

/**
 * Compares by UTF-16 code unit, which is what `<` does on strings.
 *
 * WHY not `localeCompare`: its order depends on the runtime's ICU data and
 * locale, and two orders between pages would skip or repeat metrics.
 */
const byCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const byKey = (a: ListingKey, b: ListingKey): number =>
  byCodeUnit(a.name, b.name) || byCodeUnit(a.type, b.type);

/**
 * Removes duplicate (name, type) entries, keeping the first, and sorts the
 * rest by name and then type.
 *
 * WHY sort here rather than trust the datasource: SQLite returns insertion
 * order and ClickHouse sorts by UTF-8 bytes, which disagrees with code units
 * for characters past U+FFFF. A cursor is only a position in a fixed order.
 */
export function sortedUnique(
  metrics: readonly DiscoveredMetric[]
): DiscoveredMetric[] {
  const typesByName = new Map<string, Set<string>>();
  const unique: DiscoveredMetric[] = [];
  for (const metric of metrics) {
    let types = typesByName.get(metric.name);
    if (types === undefined) {
      types = new Set();
      typesByName.set(metric.name, types);
    }
    if (types.has(metric.type)) continue;
    types.add(metric.type);
    unique.push(metric);
  }
  return unique.sort(byKey);
}

/** The index of the first metric that sorts strictly after `key`. */
function firstAfter(sorted: readonly ListingKey[], key: ListingKey): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (byKey(sorted[mid] as ListingKey, key) <= 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function identityOf(metric: DiscoveredMetric): MetricIdentity {
  const { name, type, unit, description } = metric;
  return {
    name,
    type,
    ...(unit === undefined ? {} : { unit }),
    ...(description === undefined ? {} : { description }),
  };
}

function withoutDescription(entry: MetricIdentity): CutListEntry {
  const { name, type, unit } = entry;
  return {
    name,
    type,
    ...(unit === undefined ? {} : { unit }),
    descriptionOmitted: true,
  };
}

const serializedLength = (value: unknown): number =>
  JSON.stringify(value).length;

const MAX = MAX_RESULT_CHARACTERS.toLocaleString("en-US");

/**
 * The filtered call that matched nothing. It replaces the first step.
 *
 * WHY count the metrics whose services may have been cut: one reported by
 * more than 100 services is matched against only the 100 discovery kept, so
 * for a `service` filter an empty answer is not proof that the service reports
 * none. The ones that pass the other filters are those it may have missed, and
 * the note says how to list them rather than leave the empty answer to read as
 * definite. It says "may": the cut flag does not name the attribute.
 */
export function nothingMatches(
  metrics: readonly DiscoveredMetric[],
  filters: DiscoverFilters
): Record<string, unknown> {
  const { service, ...others } = filters;
  const passesOthers = matcher(others);
  const missed =
    service === undefined
      ? 0
      : sortedUnique(metrics.filter((m) => servicesCut(m) && passesOthers(m)))
          .length;
  if (missed === 0) {
    return { metrics: [], total: 0, note: DISCOVER_NOTES.nothingMatches };
  }
  const one = missed === 1;
  const counted = one
    ? "1 metric"
    : `${missed.toLocaleString("en-US")} metrics`;
  const matching = hasFilters(others) ? " matching the other filters" : "";
  const them = one ? "it" : "them";
  return {
    metrics: [],
    total: 0,
    note: `No metric matches these filters. \`service\` must equal a \`service.name\` value exactly, and \`nameContains\` matches part of the name, ignoring ASCII case. But ${counted}${matching} may be reported by more than ${SERVICE_NAMES_KEPT} services, and only ${SERVICE_NAMES_KEPT} \`service.name\` values are kept for each, so this service may report ${them}. To list ${them}, call again without \`service\`, narrowing with \`metricType\` or \`nameContains\` instead.`,
  };
}

/**
 * The overview: one row per (`service.name` value, type), counting the metrics
 * of that type reported with that value.
 *
 * A metric with several values counts in each of their rows, so the rows add
 * up to more than `metricCount`. One with none, or only empty ones, counts in
 * its type's `service: null` row. Duplicate (name, type) entries count once,
 * with their values merged.
 */
function overviewRows(metrics: readonly DiscoveredMetric[]): {
  rows: OverviewRow[];
  metricCount: number;
} {
  const servicesByMetric = new Map<
    string,
    { type: string; services: Set<string> }
  >();
  for (const metric of metrics) {
    const key = JSON.stringify([metric.name, metric.type]);
    let entry = servicesByMetric.get(key);
    if (entry === undefined) {
      entry = { type: metric.type, services: new Set() };
      servicesByMetric.set(key, entry);
    }
    for (const service of serviceNamesOf(metric)) {
      if (service !== "") entry.services.add(service);
    }
  }

  const rows = new Map<string, OverviewRow>();
  for (const { type, services } of servicesByMetric.values()) {
    for (const service of services.size > 0 ? services : [null]) {
      const key = JSON.stringify([service, type]);
      const row = rows.get(key);
      if (row === undefined) rows.set(key, { service, type, count: 1 });
      else row.count += 1;
    }
  }

  // Largest first, so a cut overview keeps the rows that matter most; then a
  // fixed order for ties, with the rows no service can select last.
  const byService = (a: string | null, b: string | null): number =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : byCodeUnit(a, b);
  const sorted = [...rows.values()].sort(
    (a, b) =>
      b.count - a.count ||
      byService(a.service, b.service) ||
      byCodeUnit(a.type, b.type)
  );
  return { rows: sorted, metricCount: servicesByMetric.size };
}

/**
 * The answer to a call with no arguments whose listing does not fit even
 * without attributes.
 *
 * WHY counts rather than the first names that fit: a caller asking "what
 * metrics are there" on a large workspace needs to know where to look next,
 * and an arbitrary slice of names answers a different question. Every row
 * names the filters that list it.
 */
export function overviewAnswer(
  metrics: readonly DiscoveredMetric[]
): DiscoverAnswer {
  const { rows, metricCount } = overviewRows(metrics);
  const whole = {
    overview: rows,
    omitted: "metrics",
    metricCount,
    totalRows: rows.length,
    note: DISCOVER_NOTES.overview,
  };
  if (serializedLength(whole) <= MAX_RESULT_CHARACTERS) {
    return { ok: true, payload: whole, rowCount: rows.length };
  }

  // Cut in sort order, with no cursor: the rows left out are reached by
  // filtering, which is what the note says.
  const cut = (kept: OverviewRow[]) => ({
    overview: kept,
    omitted: "metrics",
    truncated: true,
    metricCount,
    totalRows: rows.length,
    note: DISCOVER_NOTES.overviewCut,
  });
  let used = serializedLength(cut([]));
  let count = 0;
  for (const row of rows) {
    used += serializedLength(row) + (count > 0 ? 1 : 0);
    if (used > MAX_RESULT_CHARACTERS) break;
    count += 1;
  }
  if (count === 0) {
    return {
      ok: false,
      message: `The overview's first row, a \`service.name\` of ${[...(rows[0]?.service ?? "")].length.toLocaleString("en-US")} characters, is above the ${MAX} characters the host will accept on its own.`,
    };
  }
  return { ok: true, payload: cut(rows.slice(0, count)), rowCount: count };
}

const page = (
  metrics: CutListEntry[],
  total: number,
  nextCursor: string | null,
  note: string
) => ({
  metrics,
  omitted: "attributes",
  truncated: true,
  total,
  nextCursor,
  note,
});

/**
 * The longest run of entries from `start` that fits with its cursor, or
 * `undefined` if not even one does.
 *
 * WHY the longest that fits rather than the first run that stops fitting: the
 * cursor's length depends on the last entry's name, so a page that does not
 * fit ending at one metric can still fit ending at the next. A page may end
 * anywhere, a name's types included — the cursor holds the type too.
 */
function fitPage(
  sorted: readonly DiscoveredMetric[],
  start: number,
  filters: DiscoverFilters,
  first: CutListEntry
): { entries: CutListEntry[]; nextCursor: string | null } | undefined {
  const total = sorted.length;
  const lastIndex = total - 1;
  // Measured with `""` standing in for the cursor, whose own characters are
  // added per candidate: base64url needs no escaping in JSON.
  const shellMore = serializedLength(page([], total, "", DISCOVER_NOTES.page));
  const shellLast = serializedLength(
    page([], total, null, DISCOVER_NOTES.lastPage)
  );
  const entries: CutListEntry[] = [];
  let used = 0;
  let best: { count: number; nextCursor: string | null } | undefined;
  for (let i = start; i <= lastIndex; i++) {
    const metric = sorted[i] as DiscoveredMetric;
    const entry = i === start ? first : identityOf(metric);
    used += serializedLength(entry) + (entries.length > 0 ? 1 : 0);
    if (Math.min(shellMore, shellLast) + used > MAX_RESULT_CHARACTERS) break;
    entries.push(entry);
    if (i === lastIndex) {
      if (shellLast + used <= MAX_RESULT_CHARACTERS) {
        best = { count: entries.length, nextCursor: null };
      }
      continue;
    }
    // Checked before it is returned: a cursor the next call would refuse as
    // too long is worse than a shorter page.
    const cursor = encodeCursor(filters, metric);
    if (
      cursor.length <= DISCOVER_ARGUMENT_LIMITS.cursor &&
      shellMore + cursor.length + used <= MAX_RESULT_CHARACTERS
    ) {
      best = { count: entries.length, nextCursor: cursor };
    }
  }
  return (
    best && {
      entries: entries.slice(0, best.count),
      nextCursor: best.nextCursor,
    }
  );
}

/**
 * One page of a cut list: the metrics matching the filters, without
 * attributes, sorted, from just after `after` (or the start) for as many as
 * fit.
 *
 * `sorted` comes from {@link sortedUnique}. `truncated` is on every page, the
 * last included, because each holds fewer metrics than match; paging ends
 * when `nextCursor` is `null`.
 *
 * A page holds at least one metric while any remain. When the next one does
 * not fit on its own, its description is dropped and it carries
 * `descriptionOmitted: true`; when it still does not fit, or its cursor would
 * be above the cap, there is no page, and the caller refuses.
 */
export function pageAnswer(
  sorted: readonly DiscoveredMetric[],
  filters: DiscoverFilters,
  after: ListingKey | undefined
): DiscoverAnswer {
  const total = sorted.length;
  const start = after === undefined ? 0 : firstAfter(sorted, after);
  const next = sorted[start];
  if (next === undefined) {
    return {
      ok: true,
      payload: page([], total, null, DISCOVER_NOTES.pastTheEnd),
      rowCount: 0,
    };
  }

  const first = identityOf(next);
  const fitted =
    fitPage(sorted, start, filters, first) ??
    (first.description === undefined
      ? undefined
      : fitPage(sorted, start, filters, withoutDescription(first)));

  if (fitted === undefined) {
    // The metric is too large on its own; or its cursor is above the cap; or
    // it fits only with no cursor after it, and the metrics after it do not
    // fit beside it. Each is named for what it is: blaming the name for the
    // last one sent the caller after the wrong limit.
    const alone = serializedLength(
      page([withoutDescription(first)], total, null, DISCOVER_NOTES.page)
    );
    const cursorTooLong =
      encodeCursor(filters, next).length > DISCOVER_ARGUMENT_LIMITS.cursor;
    return {
      ok: false,
      message:
        alone > MAX_RESULT_CHARACTERS
          ? `The next metric serialized to ${serializedLength(withoutDescription(first)).toLocaleString("en-US")} characters even without its description, above the ${MAX} the host will accept.`
          : cursorTooLong
            ? `The next metric's name is ${[...next.name].length.toLocaleString("en-US")} characters long, too long for a cursor of at most ${DISCOVER_ARGUMENT_LIMITS.cursor.toLocaleString("en-US")} characters, so the listing cannot be paged past it.`
            : `The next metric, without its description, and the cursor after it are together above the ${MAX} the host will accept, and the metrics after it do not fit beside it, so no page can hold it.`,
    };
  }

  return {
    ok: true,
    payload: page(
      fitted.entries,
      total,
      fitted.nextCursor,
      fitted.nextCursor === null ? DISCOVER_NOTES.lastPage : DISCOVER_NOTES.page
    ),
    rowCount: fitted.entries.length,
  };
}
