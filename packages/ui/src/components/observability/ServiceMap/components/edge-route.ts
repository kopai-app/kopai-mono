/**
 * Shared drawing of the routed edges (`MapEdge`, `TrayEdge`): a route is a
 * list of corner points through the free space between cards, joined by
 * straight lines with rounded corners.
 */
import { ROUTE_CORNER } from "../layout/constants.js";
import type { Point } from "../layout/layout-d.js";

/** Rounds to 2 decimals, so paths stay short and stable. */
export function round(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Drops repeated points and the middle one of three points on one straight
 * line in one direction: neither would add a corner.
 */
function corners(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < 0.01) continue;
    const prev = out[out.length - 2];
    if (prev && last) {
      const ax = last.x - prev.x;
      const ay = last.y - prev.y;
      const bx = p.x - last.x;
      const by = p.y - last.y;
      if (Math.abs(ax * by - ay * bx) < 0.01 && ax * bx + ay * by > 0) {
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

/**
 * SVG path through `points`: straight lines, each corner rounded with a
 * radius of at most `radius` and at most half of either line it joins, so
 * the curve stays inside the corner and never overlaps the next one.
 */
export function roundedPath(
  points: readonly Point[],
  radius = ROUTE_CORNER
): string {
  const pts = corners(points);
  const first = pts[0];
  if (!first) return "";
  const xy = (p: Point) => `${round(p.x)} ${round(p.y)}`;
  let d = `M${xy(first)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1] as Point;
    const p = pts[i] as Point;
    const b = pts[i + 1] as Point;
    const lin = Math.hypot(p.x - a.x, p.y - a.y);
    const lout = Math.hypot(b.x - p.x, b.y - p.y);
    const k = Math.min(radius, lin / 2, lout / 2);
    const p1 = {
      x: p.x - ((p.x - a.x) / lin) * k,
      y: p.y - ((p.y - a.y) / lin) * k,
    };
    const p2 = {
      x: p.x + ((b.x - p.x) / lout) * k,
      y: p.y + ((b.y - p.y) / lout) * k,
    };
    d += `L${xy(p1)}Q${xy(p)} ${xy(p2)}`;
  }
  const last = pts[pts.length - 1] as Point;
  if (pts.length > 1) d += `L${xy(last)}`;
  return d;
}
