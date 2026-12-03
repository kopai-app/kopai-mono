import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { getBezierPath, Position } from "@xyflow/react";
import {
  LANE,
  ROUTE_CLEARANCE,
  ROUTE_FAN_MAX,
  ROUTE_HOP_OFFSET,
  ROW,
} from "../layout/constants.js";
import { fixtureFrames, type FixtureName } from "../layout/fixtures.js";
import { layoutFrames, type Point } from "../layout/layout-d.js";
import { CARD_HEIGHT, CARD_WIDTH } from "./edge-style.js";
import { isRoutedMapEdge, mapEdgeFans, mapEdgePath } from "./MapEdge.js";
import {
  insideCard,
  polylineLength,
  samplePath,
} from "../test-utils/path-sample.js";

const W2 = CARD_WIDTH / 2;
const H2 = CARD_HEIGHT / 2;

/** The numbers of a path, in order. */
const nums = (d: string) =>
  (d.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);

/** The map edges of a fixture's last frame (no self-calls, no repeats), and every card. */
function lastFrame(name: FixtureName, move?: (id: string, p: Point) => Point) {
  const frames = fixtureFrames(name);
  const r = layoutFrames(frames).at(-1)!;
  const final = r.positions;
  const positions = new Map(
    [...final].map(([id, p]) => [id, move ? move(id, p) : p])
  );
  const seen = new Set<string>();
  const edges = frames
    .at(-1)!
    .edges.filter((e) => {
      const key = `${e.source}->${e.target}`;
      if (e.source === e.target || seen.has(key)) return false;
      seen.add(key);
      return final.has(e.source) && final.has(e.target);
    })
    .map((e) => ({
      id: `${e.source}->${e.target}`,
      source: e.source,
      target: e.target,
    }));
  const cards = [...positions.values(), ...r.tray.positions.values()];
  return { r, final, positions, edges, cards };
}

/**
 * The routed edges of the frame whose path enters a card: any card but its
 * two ends, or its own two cards past their border.
 */
function blocked(f: ReturnType<typeof lastFrame>): {
  routed: number;
  hits: string[];
} {
  // Offsets come from the laid-out positions, as on the canvas.
  const fans = mapEdgeFans(f.edges, f.final);
  let routed = 0;
  const hits: string[] = [];
  for (const e of f.edges) {
    const a = f.positions.get(e.source)!;
    const b = f.positions.get(e.target)!;
    if (!isRoutedMapEdge(a, b)) continue;
    routed++;
    const d = mapEdgePath(a, b, fans.get(e.id));
    const pts = samplePath(d, 1);
    if (pts.some((p) => f.cards.some((c) => insideCard(p, c)))) {
      hits.push(`${e.id}: ${d}`);
    }
  }
  return { routed, hits };
}

describe("isRoutedMapEdge", () => {
  it("routes a callee in the same column or to the left, not one to the right", () => {
    expect(isRoutedMapEdge({ x: 0, y: 0 }, { x: 348, y: 114 })).toBe(false);
    // The next lane of a column: its left side is 40 px right of the caller.
    expect(isRoutedMapEdge({ x: 0, y: 0 }, { x: LANE, y: 0 })).toBe(false);
    expect(isRoutedMapEdge({ x: 348, y: 0 }, { x: 348, y: -114 })).toBe(true);
    expect(isRoutedMapEdge({ x: 348, y: 0 }, { x: 0, y: 0 })).toBe(true);
    // Cards that touch or overlap side by side (only while sliding).
    expect(isRoutedMapEdge({ x: 0, y: 0 }, { x: CARD_WIDTH, y: 0 })).toBe(true);
  });
});

describe("mapEdgePath", () => {
  it("a callee to the right: React Flow's usual curve between the handles", () => {
    const a = { x: 0, y: 0 };
    const b = { x: 348, y: 228 };
    const [expected] = getBezierPath({
      sourceX: W2,
      sourceY: 0,
      sourcePosition: Position.Right,
      targetX: 348 - W2,
      targetY: 228,
      targetPosition: Position.Left,
    });
    expect(mapEdgePath(a, b)).toBe(expected);
  });

  it("next row of one column: a short line through the row gap, the two directions apart", () => {
    const a = { x: 348, y: 0 };
    const b = { x: 348, y: -ROW };
    const up = nums(mapEdgePath(a, b));
    expect(up).toEqual([
      348 - ROUTE_HOP_OFFSET,
      -H2,
      348 - ROUTE_HOP_OFFSET,
      -ROW + H2,
    ]);
    const down = nums(mapEdgePath(b, a));
    expect(down).toEqual([
      348 + ROUTE_HOP_OFFSET,
      -ROW + H2,
      348 + ROUTE_HOP_OFFSET,
      -H2,
    ]);
  });

  it("any other routed edge leaves the caller's right side and enters the callee's left side from the left", () => {
    const a = { x: 348, y: 0 };
    const b = { x: 0, y: -2 * ROW };
    const d = mapEdgePath(a, b);
    const pts = samplePath(d, 1);
    expect(pts[0]).toEqual({ x: 348 + W2, y: 0 });
    const end = pts.at(-1)!;
    expect(end).toEqual({ x: -W2, y: -2 * ROW });
    // The last stretch is level and comes from the left: the arrowhead
    // points into the callee.
    const before = pts.at(-6)!;
    expect(before.y).toBeCloseTo(end.y, 6);
    expect(before.x).toBeLessThan(end.x);
    // It turns into the gap beside the caller and runs along the gap next
    // to the caller's row, towards the callee.
    const xs = nums(d);
    expect(xs).toContain(348 + W2 + ROUTE_CLEARANCE);
    expect(pts.some((p) => p.y === -ROW / 2)).toBe(true);
  });

  it("a callee in the same row: below the row", () => {
    const pts = samplePath(mapEdgePath({ x: 348, y: 0 }, { x: 0, y: 0 }), 1);
    const lowest = Math.max(...pts.map((p) => p.y));
    expect(lowest).toBe(ROW / 2);
  });

  it("is a finite, non-empty line ending on the callee's border from outside, for any positions (also mid-slide)", () => {
    const coord = fc.double({ min: -5000, max: 5000, noNaN: true });
    const fan = fc.double({
      min: -ROUTE_FAN_MAX,
      max: ROUTE_FAN_MAX,
      noNaN: true,
    });
    fc.assert(
      fc.property(
        coord,
        coord,
        coord,
        coord,
        fan,
        fan,
        (ax, ay, bx, by, out, inn) => {
          const a = { x: ax, y: ay };
          const b = { x: bx, y: by };
          fc.pre(Math.abs(ax - bx) > 1 || Math.abs(ay - by) > 1);
          const d = mapEdgePath(a, b, { out, in: inn });
          expect(d).not.toMatch(/NaN|Infinity/);
          expect(mapEdgePath(a, b, { out, in: inn })).toBe(d);
          const pts = samplePath(d, 1);
          expect(polylineLength(pts)).toBeGreaterThan(1);
          const end = pts.at(-1)!;
          // On the border of the callee's card, reached from outside it.
          expect(insideCard(end, b)).toBe(false);
          expect(insideCard(end, b, -0.05)).toBe(true);
          expect(insideCard(pts.at(-2)!, b)).toBe(false);
        }
      ),
      { numRuns: 500, seed: 20261203 }
    );
  });
});

describe("mapEdgeFans", () => {
  it("spreads the routed edges of one caller, and of one callee, and leaves the others alone", () => {
    const pos = new Map<string, Point>([
      ["hub", { x: 0, y: 0 }],
      ["a", { x: 348, y: 0 }],
      ["b", { x: 348, y: 2 * ROW }],
      ["c", { x: 348, y: -2 * ROW }],
      ["d", { x: 696, y: 0 }],
    ]);
    const edges = [
      { id: "d->a", source: "d", target: "a" },
      { id: "d->b", source: "d", target: "b" },
      { id: "d->c", source: "d", target: "c" },
      { id: "b->a", source: "b", target: "a" },
      { id: "hub->a", source: "hub", target: "a" },
    ];
    const fans = mapEdgeFans(edges, pos);
    expect(fans.has("hub->a")).toBe(false);
    const outs = ["d->a", "d->b", "d->c"].map((id) => fans.get(id)!.out);
    expect(new Set(outs).size).toBe(3);
    const ins = ["d->a", "b->a"].map((id) => fans.get(id)!.in);
    expect(new Set(ins).size).toBe(2);
    for (const f of fans.values()) {
      expect(Math.abs(f.out)).toBeLessThanOrEqual(ROUTE_FAN_MAX);
      expect(Math.abs(f.in)).toBeLessThanOrEqual(ROUTE_FAN_MAX);
    }
    // The same input gives the same offsets, whatever the edge order.
    expect(mapEdgeFans([...edges].reverse(), pos)).toEqual(fans);
    // So no two of d's edges share their path anywhere past the first turn.
    const paths = ["d->a", "d->b", "d->c"].map((id) => {
      const e = edges.find((x) => x.id === id)!;
      return mapEdgePath(pos.get(e.source)!, pos.get(e.target)!, fans.get(id));
    });
    expect(new Set(paths).size).toBe(3);
  });

  it("many edges stay within the gap", () => {
    const pos = new Map<string, Point>([["s", { x: 1000, y: 0 }]]);
    const edges = Array.from({ length: 12 }, (_, i) => {
      pos.set(`t${i}`, { x: 0, y: (i - 6) * ROW });
      return { id: `s->t${i}`, source: "s", target: `t${i}` };
    });
    const outs = [...mapEdgeFans(edges, pos).values()].map((f) => f.out);
    expect(new Set(outs).size).toBe(12);
    expect(Math.max(...outs.map(Math.abs))).toBeLessThanOrEqual(ROUTE_FAN_MAX);
  });
});

describe("routed map edges on real layouts", { timeout: 60_000 }, () => {
  it.each(["shop20", "gen120", "cycles", "gen400"] as FixtureName[])(
    "%s: no routed edge enters a card, its own two past their border included",
    (name) => {
      const { routed, hits } = blocked(lastFrame(name));
      expect(routed).toBeGreaterThan(0);
      expect(hits).toEqual([]);
    }
  );

  it.each([0.25, 0.5, 0.75])(
    "gen120 while the columns right of column 1 slide one lane out (at %s): still clear",
    (k) => {
      const { r } = lastFrame("gen120");
      const f = lastFrame("gen120", (id, p) => {
        const c = r.state!.slots.get(id)!.c;
        return c >= 2 ? { x: p.x + k * LANE, y: p.y } : p;
      });
      const { routed, hits } = blocked(f);
      expect(routed).toBeGreaterThan(0);
      expect(hits).toEqual([]);
    }
  );
});
