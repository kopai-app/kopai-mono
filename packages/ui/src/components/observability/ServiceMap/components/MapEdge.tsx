/**
 * An edge between two cards on the map (not the tray).
 *
 * A callee to the right of its caller gets React Flow's usual curve, from the
 * middle of the caller's right side to the middle of the callee's left side.
 * Any other callee (same column, or to the left: a cycle, or a callee that
 * also has a shorter path) would be reached by a curve that runs behind the
 * opaque cards. Such an edge is routed through the free space instead:
 *
 * - a callee one row above or below in the same column: a short line from
 *   the caller's top or bottom side through the gap between the two rows;
 * - any other: out of the caller's right side into the gap beside it, along
 *   the gap between the caller's row and the next row towards the callee,
 *   down or up the gap left of the callee's column, and into the callee's
 *   left side.
 *
 * Map cards sit on a grid of rows `ROW` apart, and every card has at least
 * 40 px free on each side, so those gaps are free whatever the columns'
 * x (also while columns slide during a block shift).
 */
import { memo } from "react";
import {
  BaseEdge,
  getBezierPath,
  Position,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import {
  ROUTE_CLEARANCE,
  ROUTE_CORNER,
  ROUTE_FAN_MAX,
  ROUTE_FAN_STEP,
  ROUTE_HOP_OFFSET,
  ROW,
} from "../layout/constants.js";
import type { Point } from "../layout/layout-d.js";
import { round, roundedPath } from "./edge-route.js";
import { CARD_HEIGHT, CARD_WIDTH } from "./edge-style.js";

/** How far (px) a routed edge is moved off the middle of the gaps it uses. */
export interface EdgeFan {
  /** Beside and below or above the caller. */
  out: number;
  /** Beside the callee. */
  in: number;
}

export type MapEdgeData = { fan?: EdgeFan };
export type MapFlowEdge = Edge<MapEdgeData, "map">;

const NO_FAN: EdgeFan = { out: 0, in: 0 };

/**
 * True when the edge from the card centred on `source` to the one centred
 * on `target` is routed: the callee's left side is not to the right of the
 * caller's right side.
 */
export function isRoutedMapEdge(source: Point, target: Point): boolean {
  return target.x - source.x <= CARD_WIDTH;
}

/** True when a routed edge is a short hop to the next row of one column. */
function isRowHop(source: Point, target: Point): boolean {
  const dy = Math.abs(target.y - source.y);
  return (
    Math.abs(target.x - source.x) < CARD_WIDTH / 2 &&
    dy > CARD_HEIGHT + ROUTE_CORNER &&
    dy < 1.5 * ROW
  );
}

/**
 * Path of a map edge between the cards centred on `source` and `target`
 * (flow units). `fan` moves a routed edge off the middle of its gaps.
 */
export function mapEdgePath(
  source: Point,
  target: Point,
  fan: EdgeFan = NO_FAN
): string {
  const sx = source.x + CARD_WIDTH / 2;
  const tx = target.x - CARD_WIDTH / 2;
  if (!isRoutedMapEdge(source, target)) {
    return getBezierPath({
      sourceX: sx,
      sourceY: source.y,
      sourcePosition: Position.Right,
      targetX: tx,
      targetY: target.y,
      targetPosition: Position.Left,
    })[0];
  }
  const half = CARD_HEIGHT / 2;
  const down = target.y > source.y;
  if (isRowHop(source, target)) {
    const v = down ? 1 : -1;
    const off = v * ROUTE_HOP_OFFSET;
    const x0 = round(source.x + off);
    const x1 = round(target.x + off);
    const y0 = round(source.y + v * half);
    const y1 = round(target.y - v * half);
    if (x0 === x1) return `M${x0} ${y0}L${x1} ${y1}`;
    const mid = round((y0 + y1) / 2);
    return `M${x0} ${y0}C${x0} ${mid} ${x1} ${mid} ${x1} ${y1}`;
  }
  // Below the caller's row when the callee is in the same row.
  const side = target.y < source.y ? -1 : 1;
  const xs = sx + ROUTE_CLEARANCE + fan.out;
  const yc = source.y + (side * ROW) / 2 + fan.out;
  const xt = tx - ROUTE_CLEARANCE - fan.in;
  return roundedPath([
    { x: sx, y: source.y },
    { x: xs, y: source.y },
    { x: xs, y: yc },
    { x: xt, y: yc },
    { x: xt, y: target.y },
    { x: tx, y: target.y },
  ]);
}

/** `count` offsets, evenly spread around 0 and at most `ROUTE_FAN_MAX` from it. */
function spread(count: number): number[] {
  if (count <= 1) return [0];
  const step = Math.min(ROUTE_FAN_STEP, (2 * ROUTE_FAN_MAX) / (count - 1));
  return Array.from({ length: count }, (_, i) =>
    round((i - (count - 1) / 2) * step)
  );
}

/**
 * Offsets of the routed map edges, by edge id: the routed edges leaving one
 * card get distinct `out` offsets and those entering one card distinct `in`
 * offsets, ordered by the other end's position (then id), so they do not
 * lie on top of each other. Edges that are not routed get none.
 */
export function mapEdgeFans(
  edges: readonly { id: string; source: string; target: string }[],
  positions: ReadonlyMap<string, Point>
): Map<string, EdgeFan> {
  /** A routed edge seen from one of its ends: its id and its other end. */
  type End = { id: string; other: Point };
  const outs = new Map<string, End[]>();
  const ins = new Map<string, End[]>();
  const push = (m: Map<string, End[]>, k: string, v: End) => {
    const list = m.get(k);
    if (list) list.push(v);
    else m.set(k, [v]);
  };
  for (const e of edges) {
    const a = positions.get(e.source);
    const b = positions.get(e.target);
    if (!a || !b || !isRoutedMapEdge(a, b) || isRowHop(a, b)) continue;
    push(outs, e.source, { id: e.id, other: b });
    push(ins, e.target, { id: e.id, other: a });
  }
  const order = (p: End, q: End) =>
    p.other.y - q.other.y ||
    p.other.x - q.other.x ||
    (p.id < q.id ? -1 : p.id > q.id ? 1 : 0);
  const fans = new Map<string, EdgeFan>();
  const fanOf = (id: string) => {
    let f = fans.get(id);
    if (!f) {
      f = { out: 0, in: 0 };
      fans.set(id, f);
    }
    return f;
  };
  for (const list of outs.values()) {
    const offs = spread(list.length);
    list.sort(order);
    for (let i = 0; i < list.length; i++) {
      fanOf((list[i] as End).id).out = offs[i] as number;
    }
  }
  for (const list of ins.values()) {
    const offs = spread(list.length);
    list.sort(order);
    for (let i = 0; i < list.length; i++) {
      fanOf((list[i] as End).id).in = offs[i] as number;
    }
  }
  return fans;
}

function MapEdgeImpl({
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  style,
  markerEnd,
}: EdgeProps<MapFlowEdge>) {
  // The handles are the middle of a card's right (source) and left (target)
  // side; the card centres follow from the fixed card width.
  const path = mapEdgePath(
    { x: sourceX - CARD_WIDTH / 2, y: sourceY },
    { x: targetX + CARD_WIDTH / 2, y: targetY },
    data?.fan
  );
  return <BaseEdge path={path} style={style} markerEnd={markerEnd} />;
}

export const MapEdge = memo(MapEdgeImpl);
