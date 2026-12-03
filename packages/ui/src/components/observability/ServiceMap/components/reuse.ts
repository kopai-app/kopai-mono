/**
 * Keeping the objects React Flow already has. The canvas builds every node
 * and edge again from each snapshot, and a snapshot from the worker is a
 * fresh copy, so nothing is ever the same object twice. React Flow and the
 * memoised card compare by identity: without this, one new snapshot, one
 * selection or one animation frame renders every card and line again. Here
 * an item whose content did not change is replaced by the object from the
 * previous build, so only the items that changed render.
 */
import type { NodeLatency } from "../engine/types.js";

function sameNumbers(
  a: readonly (number | null)[],
  b: readonly (number | null)[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/** Same own keys with the same values (`Object.is`). */
export function shallowEqual(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) {
    if (!Object.hasOwn(b, k) || !Object.is(a[k], b[k])) return false;
  }
  return true;
}

/** Two timing summaries that say the same, whichever objects they are. */
export function sameLatency(
  a: NodeLatency | null,
  b: NodeLatency | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.basis === b.basis &&
    a.health === b.health &&
    a.slow === b.slow &&
    Object.is(a.currentMs, b.currentMs) &&
    Object.is(a.usualMs, b.usualMs) &&
    a.currentErrorRate === b.currentErrorRate &&
    a.currentCalls === b.currentCalls &&
    a.currentCallsPerSec === b.currentCallsPerSec &&
    a.currentErrors === b.currentErrors &&
    sameNumbers(a.points, b.points) &&
    sameNumbers(a.errorRates, b.errorRates)
  );
}

/**
 * Same `data` of a node: every field by value, the `latency` summary by its
 * content.
 */
export function sameNodeData(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) {
    if (!Object.hasOwn(b, k)) return false;
    const same =
      k === "latency"
        ? sameLatency(a[k] as NodeLatency | null, b[k] as NodeLatency | null)
        : Object.is(a[k], b[k]);
    if (!same) return false;
  }
  return true;
}

/** What `reuseNode` looks at: where a node is, how big, and its data. */
export interface ReusableNode {
  id: string;
  type?: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  data: Record<string, unknown>;
}

/**
 * The previous node when the next one is the same in every way; else the
 * next one, still carrying the previous `data` object when only its place
 * changed (a card that moves keeps its content).
 */
export function reuseNode<T extends ReusableNode>(prev: T, next: T): T {
  if (prev.type !== next.type) return next;
  if (!sameNodeData(prev.data, next.data)) return next;
  const samePlace =
    prev.position.x === next.position.x &&
    prev.position.y === next.position.y &&
    prev.width === next.width &&
    prev.height === next.height;
  return samePlace ? prev : { ...next, data: prev.data };
}

/** What `reuseEdge` looks at: everything the canvas sets on an edge. */
export interface ReusableEdge {
  id: string;
  type?: string;
  source: string;
  target: string;
  className?: string;
  markerEnd?: unknown;
  ariaLabel?: string;
  style?: object;
  data?: Record<string, unknown>;
}

/** The fan offsets a routed map edge carries in its data, if any. */
function fanOf(
  data: Record<string, unknown> | undefined
): { out: unknown; in: unknown } | null {
  const fan = data?.fan;
  return typeof fan === "object" && fan !== null && "out" in fan && "in" in fan
    ? fan
    : null;
}

/** The previous edge when the next one is the same in every way. */
export function reuseEdge<T extends ReusableEdge>(prev: T, next: T): T {
  const a = fanOf(prev.data);
  const b = fanOf(next.data);
  const same =
    prev.type === next.type &&
    prev.source === next.source &&
    prev.target === next.target &&
    prev.className === next.className &&
    prev.markerEnd === next.markerEnd &&
    prev.ariaLabel === next.ariaLabel &&
    (a === b || (!!a && !!b && a.out === b.out && a.in === b.in)) &&
    shallowEqual(
      (prev.style ?? {}) as Record<string, unknown>,
      (next.style ?? {}) as Record<string, unknown>
    );
  return same ? prev : next;
}

/**
 * `next`, with each item replaced by what `reuse` makes of it and the
 * previous item of the same id. When nothing changed at all (same items in
 * the same order), the previous list itself.
 */
export function reuseList<T extends { id: string }>(
  prev: T[] | null,
  next: T[],
  reuse: (prev: T, next: T) => T
): T[] {
  if (!prev) return next;
  const byId = new Map<string, T>();
  for (const p of prev) byId.set(p.id, p);
  let unchanged = prev.length === next.length;
  const out = next.map((n, i) => {
    const p = byId.get(n.id);
    const item = p ? reuse(p, n) : n;
    if (item !== prev[i]) unchanged = false;
    return item;
  });
  return unchanged ? prev : out;
}
