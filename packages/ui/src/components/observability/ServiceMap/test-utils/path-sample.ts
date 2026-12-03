/**
 * Test helper: points along an SVG edge path, to check where a line runs.
 * Reads the absolute M, L, Q and C commands the edges draw. Not exported
 * from the package index.
 */
import type { Point } from "../layout/layout-d.js";
import { CARD_HEIGHT, CARD_WIDTH } from "../components/edge-style.js";

const ARITY: Record<string, number> = { M: 1, L: 1, Q: 2, C: 3 };

/** Points along `d`, about `step` px apart, ends included. */
export function samplePath(d: string, step = 2): Point[] {
  const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const out: Point[] = [];
  let cur: Point | null = null;
  let i = 0;
  const num = () => {
    const t = tokens[i++];
    const v = Number(t);
    if (t === undefined || !Number.isFinite(v)) {
      throw new Error(`bad number "${t}" in "${d}"`);
    }
    return v;
  };
  while (i < tokens.length) {
    const cmd = tokens[i++] as string;
    const arity = ARITY[cmd];
    if (arity === undefined) throw new Error(`unsupported "${cmd}" in "${d}"`);
    const pts: Point[] = [];
    for (let k = 0; k < arity; k++) pts.push({ x: num(), y: num() });
    if (cmd === "M") {
      cur = pts[0] as Point;
      out.push(cur);
      continue;
    }
    if (!cur) throw new Error(`"${d}" does not start with M`);
    const ctrl = [cur, ...pts];
    let len = 0;
    for (let k = 1; k < ctrl.length; k++) {
      const a = ctrl[k - 1] as Point;
      const b = ctrl[k] as Point;
      len += Math.hypot(b.x - a.x, b.y - a.y);
    }
    const n = Math.max(1, Math.ceil(len / step));
    for (let s = 1; s <= n; s++) out.push(bezierAt(ctrl, s / n));
    cur = pts[pts.length - 1] as Point;
  }
  return out;
}

/** de Casteljau: the point at `t` of a line, quadratic or cubic. */
function bezierAt(ctrl: readonly Point[], t: number): Point {
  let p = [...ctrl];
  while (p.length > 1) {
    const next: Point[] = [];
    for (let k = 1; k < p.length; k++) {
      const a = p[k - 1] as Point;
      const b = p[k] as Point;
      next.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
    p = next;
  }
  return p[0] as Point;
}

/** True when `p` is strictly inside the card centred on `c` (its border is outside). */
export function insideCard(p: Point, c: Point, eps = 0.01): boolean {
  return (
    Math.abs(p.x - c.x) < CARD_WIDTH / 2 - eps &&
    Math.abs(p.y - c.y) < CARD_HEIGHT / 2 - eps
  );
}

/** Length of the line through `pts`. */
export function polylineLength(pts: readonly Point[]): number {
  let len = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1] as Point;
    const b = pts[k] as Point;
    len += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return len;
}
