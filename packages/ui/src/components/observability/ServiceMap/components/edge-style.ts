/**
 * Fixed visual scales and colours of the Service Map: edge width comes from
 * fixed steps of the raw calls, never normalised to a running maximum, so an
 * edge keeps its width while other parts of the map grow. Every node is a
 * card of one fixed size, so the layout never depends on traffic.
 */
import type { NodeKind } from "../engine/types.js";

export type MapColorMode = "dark" | "light";

/**
 * The map's colours, set as CSS variables on its root element. Dark is the
 * design; light maps the same roles onto the host's tokens. The canvas
 * colour is always the host's background, so the map blends into the page.
 */
export const MAP_THEME: Record<MapColorMode, Record<string, string>> = {
  dark: {
    "--sm-bg": "hsl(var(--background, 240 5% 4%))",
    "--sm-surface": "#141416",
    "--sm-border": "#232327",
    "--sm-card-border": "#262626",
    "--sm-text": "#FAFAFA",
    "--sm-muted": "#A3A3A3",
    "--sm-icon": "#A3A2A8",
    "--sm-dim": "#75747C",
    "--sm-success": "#3FBF7F",
    "--sm-warning": "#E5A33B",
    "--sm-danger": "#E5604D",
    "--sm-dot": "rgb(255 255 255 / 0.07)",
  },
  light: {
    "--sm-bg": "hsl(var(--background, 60 9% 96%))",
    "--sm-surface": "#FFFFFF",
    "--sm-border": "#E4E4DF",
    "--sm-card-border": "#E4E4DF",
    "--sm-text": "#17171B",
    "--sm-muted": "#5D5F67",
    "--sm-icon": "#5D5F67",
    "--sm-dim": "#8F9199",
    "--sm-success": "#1E9B57",
    "--sm-warning": "#D88A0A",
    "--sm-danger": "#E4533B",
    "--sm-dot": "rgb(0 0 0 / 0.1)",
  },
};

/**
 * The same colours for use in `style` values. Each falls back to the dark
 * design value, so a part rendered outside a map root still has its colours.
 */
export const COLOR = {
  bg: "var(--sm-bg, #0A0A0B)",
  surface: "var(--sm-surface, #141416)",
  border: "var(--sm-border, #232327)",
  cardBorder: "var(--sm-card-border, #262626)",
  text: "var(--sm-text, #FAFAFA)",
  muted: "var(--sm-muted, #A3A3A3)",
  icon: "var(--sm-icon, #A3A2A8)",
  dim: "var(--sm-dim, #75747C)",
  success: "var(--sm-success, #3FBF7F)",
  warning: "var(--sm-warning, #E5A33B)",
  danger: "var(--sm-danger, #E5604D)",
} as const;

/** Thinnest and thickest edge stroke (px at zoom 1). */
export const EDGE_MIN_WIDTH = 1;
export const EDGE_MAX_WIDTH = 3;

/**
 * Edge stroke width from calls in the last 60 min, in fixed steps: under 10
 * calls 1 px, under 100 1.5 px, under 1,000 2 px, else 3 px.
 */
export function edgeStrokeWidth(calls: number): number {
  const c = Number.isFinite(calls) ? calls : 0;
  if (c < 10) return EDGE_MIN_WIDTH;
  if (c < 100) return 1.5;
  if (c < 1000) return 2;
  return EDGE_MAX_WIDTH;
}

/** Card size (px at zoom 1). Every node, of every kind, has this size. */
export const CARD_WIDTH = 220;
export const CARD_HEIGHT = 74;

/**
 * Opacity of what is out of focus: nodes with no traffic in the last 60 min,
 * and everything that is not the selected node or one of its neighbours (or
 * does not match the filter).
 */
export const DIM_OPACITY = 0.4;
export const EDGE_DIM_OPACITY = 0.25;

/**
 * Stroke dashes. A real edge (paired from spans) is a solid line, a virtual
 * one (service → db/queue/external, inferred from the caller's client spans)
 * is dashed.
 */
export const REAL_DASH = "none";
export const VIRTUAL_DASH = "6 5";

/**
 * What a card's dot says: `ok` (green), `failing` (red: at least 5 % and at
 * least 3 of the recent calls failed), `warn` (amber: at least 5 % failed,
 * but fewer than 3 calls), `idle` (grey: no recent calls), `unknown` (grey:
 * no timing yet).
 */
export type CardStatus = "ok" | "failing" | "warn" | "idle" | "unknown";

/** Status colours, shared by the card dot, the numbers and the edges. */
export const STATUS_COLOR: Record<CardStatus, string> = {
  ok: COLOR.success,
  failing: COLOR.danger,
  warn: COLOR.warning,
  idle: COLOR.dim,
  unknown: COLOR.dim,
};

/** Plain-words name of each status, for the card's accessible label. */
export const STATUS_TEXT: Record<CardStatus, string> = {
  ok: "healthy",
  failing: "failing",
  warn: "errors, but fewer than 3 failed calls",
  idle: "no recent calls",
  unknown: "no timing yet",
};

/** Subtitle of a card by node kind. */
export const KIND_TEXT: Record<NodeKind, string> = {
  service: "service",
  database: "database",
  messaging: "queue",
  external: "external",
};

/** How an edge is coloured: by the state of its calls and of its target. */
export type EdgeTone = "neutral" | "warn" | "failing";

export const EDGE_TONE_COLOR: Record<EdgeTone, string> = {
  neutral: COLOR.dim,
  warn: COLOR.warning,
  failing: COLOR.danger,
};

export interface EdgeVisual {
  strokeWidth: number;
  opacity: number;
  strokeDasharray: string;
}

/**
 * Stroke of one edge: fixed-step width, solid or dashed, a neutral line a
 * little fainter than a coloured one, dimmed when out of focus.
 */
export function edgeVisual(
  e: { calls: number; active: boolean; virtual: boolean },
  tone: EdgeTone = "neutral",
  dimmed = false
): EdgeVisual {
  return {
    strokeWidth: edgeStrokeWidth(e.calls),
    opacity:
      dimmed || !e.active ? EDGE_DIM_OPACITY : tone === "neutral" ? 0.75 : 0.85,
    strokeDasharray: e.virtual ? VIRTUAL_DASH : REAL_DASH,
  };
}

/**
 * An edge turns red when at least this share of its calls error, and at
 * least `EDGE_FAILING_MIN_ERRORS` of them: 1 failure out of 2 calls is not a
 * failing connection (it is amber).
 */
export const EDGE_FAILING_RATE = 0.05;
export const EDGE_FAILING_MIN_ERRORS = 3;

/**
 * Tone of an edge: red when its calls fail or its target is failing; amber
 * when at least 5 % of its calls fail but fewer than 3, or its target is
 * amber; else neutral. The colour follows the target, so the path to a
 * failing database lights up.
 */
export function edgeTone(
  e: { calls: number; errors: number },
  target: CardStatus | null
): EdgeTone {
  const rate = e.calls > 0 ? e.errors / e.calls : 0;
  const share = rate >= EDGE_FAILING_RATE && e.errors >= 1;
  if (target === "failing" || (share && e.errors >= EDGE_FAILING_MIN_ERRORS)) {
    return "failing";
  }
  if (target === "warn" || share) return "warn";
  return "neutral";
}

/**
 * A duration in ms, short: "< 0.1 ms", "0.4 ms", "12 ms", "2.4 s", "12 s",
 * "3.1 min".
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  // Never "0 ms": a call that short still took some time.
  if (ms < 0.05) return "< 0.1 ms";
  if (ms < 1) return `${trim1(ms)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 10) return `${trim1(s)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  return `${trim1(s / 60)} min`;
}

function trim1(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, "");
}

/** A number, short: "0.4", "12", "386", "1.2k", "48k", "3.1M". */
function compact(n: number): string {
  if (n < 9.95) return trim1(n);
  if (n < 999.5) return String(Math.round(n));
  if (n < 9950) return `${trim1(n / 1000)}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${trim1(n / 1_000_000)}M`;
}

/** A whole count, short: "386", "1.2k", "48k", "3.1M". */
export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  return compact(Math.round(n));
}

/**
 * Calls per second as calls per minute, the one unit every card uses, so
 * two cards compare at a glance: "9.8/min", "340/min", "72k/min"; "< 0.1/min"
 * for a trace of traffic, "0/min" for none.
 */
export function formatRate(perSec: number): string {
  if (!Number.isFinite(perSec) || perSec <= 0) return "0/min";
  const perMin = perSec * 60;
  return `${perMin < 0.05 ? "< 0.1" : compact(perMin)}/min`;
}

/** A share 0..1 as a percentage: "7.5%", "12%"; "< 0.1%" for a trace of it. */
export function formatPercent(rate: number): string {
  const p = Math.max(0, Math.min(1, rate)) * 100;
  if (p > 0 && p < 0.05) return "< 0.1%";
  return p < 10 ? `${Math.round(p * 10) / 10}%` : `${Math.round(p)}%`;
}

export interface EdgeLabel {
  /** Calls in the past 60 min: "386", "1.2k". */
  calls: string;
  /** Share of them that failed ("7.5%"), or null when none did. */
  errors: string | null;
}

/**
 * The numbers of an edge, as its screen-reader label reads them: its calls
 * in the past 60 min and, when some failed, their share. Null for an edge
 * with no calls (it is dimmed).
 */
export function edgeLabel(e: {
  calls: number;
  errors: number;
}): EdgeLabel | null {
  if (!Number.isFinite(e.calls) || e.calls < 1) return null;
  return {
    calls: formatCount(e.calls),
    errors: e.errors >= 1 ? formatPercent(e.errors / e.calls) : null,
  };
}
