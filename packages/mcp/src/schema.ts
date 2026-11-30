import { kopaiQuery } from "@kopai/core";
import { z } from "zod";

import { dedupe } from "./dedupe.js";
import { applyDescriptions, descriptionOverrides } from "./describe.js";
import { DISCOVER_ARGUMENT_LIMITS, LIMITS } from "./limits.js";

/**
 * The `query` tool's input: the KopaiQuery body under a single `query`
 * property, because an MCP tool's input schema must have an object root and
 * KopaiQuery is a union.
 *
 * Strict, so the document says `additionalProperties: false` on the root as
 * well as on every node inside it. In `io: "input"` mode zod leaves a plain
 * `z.object` open, which advertised a tool that accepted arguments it would
 * then ignore; `runQueryTool` rejects them, and the schema now agrees.
 */
const QueryToolInput = z.strictObject({ query: kopaiQuery.KopaiQuery });

/**
 * The advertised input schema for the `query` tool, deduplicated into `$defs`.
 *
 * WHY generated here, at module scope, rather than inside the per-request
 * server factory: the transport builds a fresh server per request, and
 * generating plus deduplicating this document costs ~11 ms — around a hundred
 * times a request's own work. The document depends on nothing request-scoped,
 * so it is built once per process and shared.
 */
const OVERRIDES = descriptionOverrides(
  LIMITS.raw.max,
  LIMITS.aggregate.max,
  LIMITS.raw.fallback,
  LIMITS.aggregate.fallback
);

const described = applyDescriptions(
  z.toJSONSchema(QueryToolInput, { io: "input" }) as Record<string, unknown>,
  OVERRIDES
);

/** How many nodes each override matched. Asserted in the tests, not at runtime. */
export const DESCRIPTION_OVERRIDES_APPLIED = described.applied;

export const QUERY_TOOL_INPUT_SCHEMA: Record<string, unknown> = dedupe(
  described.document
);

/**
 * The `metrics_discover` tool's input: four optional string arguments.
 *
 * Written out rather than generated from zod: zod counts a string's length in
 * UTF-16 units and JSON Schema's `maxLength` in code points, and the handler
 * (`parseDiscoverArguments`) counts code points. It validates everything
 * itself, so this document only advertises. The rule that a filter sent with
 * `cursor` must equal the one it holds is the handler's alone: it would need
 * a conditional at the root, which the Anthropic API refuses.
 *
 * The descriptions are flat for the reason the tool descriptions are; see
 * `register.ts`.
 */
export const METRICS_DISCOVER_TOOL_INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    service: {
      type: "string",
      minLength: 1,
      maxLength: DISCOVER_ARGUMENT_LIMITS.service,
      // The 100 is both datasources' cap on the values kept per attribute
      // (`MAX_ATTR_VALUES`).
      description:
        "A `service.name` value, matched exactly. A metric keeps at most 100 `service.name` values, so one reported by more than 100 services may be missing. The attribute values listed for a metric come from every service that reports it, not only this one.",
    },
    metricType: {
      type: "string",
      enum: [...kopaiQuery.METRIC_TYPES],
      description: "The metric's type, in exact case.",
    },
    nameContains: {
      type: "string",
      minLength: 1,
      maxLength: DISCOVER_ARGUMENT_LIMITS.nameContains,
      description:
        "Text the metric's name contains, compared ignoring ASCII case. `%`, `_` and `\\` match themselves.",
    },
    cursor: {
      type: "string",
      minLength: 1,
      maxLength: DISCOVER_ARGUMENT_LIMITS.cursor,
      description:
        "`nextCursor` from a previous response. The filters of the call that returned it apply; a filter sent with it must have the same value.",
    },
  },
  additionalProperties: false,
};
