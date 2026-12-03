/**
 * An edge between two cards of the tray ("Not connected to the map yet").
 *
 * Tray cards sit in rows of fixed slots, so a normal edge (right side of the
 * caller → left side of the callee) runs behind every card in between: only
 * the pieces in the gaps show, and `a → c` looks like `a → b → c`. This edge
 * goes around instead: under the row for two cards of one row; through the
 * gap between the rows for two neighbouring rows; for rows further apart,
 * along the gap next to the caller's row to the gap between two slots, along
 * that gap (between the cards of every row in between) to the gap next to
 * the callee's row, and into the callee. A longer hop dips deeper and leaves
 * the caller a little further out, so hops from one caller nest instead of
 * overlapping.
 */
import { memo } from "react";
import { BaseEdge, type EdgeProps } from "@xyflow/react";
import { TRAY_COL, TRAY_ROW } from "../layout/constants.js";
import { round, roundedPath } from "./edge-route.js";
import { CARD_HEIGHT, CARD_WIDTH } from "./edge-style.js";

/** Depth (px) of the shallowest dip under a row, and what each extra slot adds. */
export const TRAY_DIP_MIN = 14;
export const TRAY_DIP_STEP = 8;
/** Deepest dip: it must stay inside the gap under a tray row. */
export const TRAY_DIP_MAX = 30;
/** How far (px) each extra slot moves a hop's start along the caller's edge. */
export const TRAY_FAN_STEP = 14;
export const TRAY_FAN_MAX = 70;
/**
 * Rows further apart: how far (px) the line between two slots runs from the
 * middle of that gap, at most; a callee more slots away runs further out.
 */
export const TRAY_GAP_FAN = 8;

/**
 * Path of a tray edge between the card centred on `source` and the one
 * centred on `target` (flow units). Same row: out of the caller's bottom
 * edge, under the cards between, up into the callee's bottom edge.
 * Neighbouring rows: from the edge facing the callee, through the gap
 * between the rows. Rows further apart: around the cards of the rows in
 * between, through the gap between two slots.
 */
export function trayEdgePath(
  source: { x: number; y: number },
  target: { x: number; y: number }
): string {
  const half = CARD_HEIGHT / 2;
  if (Math.abs(source.y - target.y) < 1) {
    const y = source.y + half;
    const slots = Math.max(
      1,
      Math.round(Math.abs(target.x - source.x) / TRAY_COL)
    );
    const dip = Math.min(
      TRAY_DIP_MAX,
      TRAY_DIP_MIN + TRAY_DIP_STEP * (slots - 1)
    );
    // A longer hop leaves a little further from the callee, so hops from one
    // caller fan out as nested arcs instead of sharing their first stretch.
    const away = target.x > source.x ? -1 : 1;
    const sx = round(
      source.x + away * Math.min(TRAY_FAN_MAX, TRAY_FAN_STEP * (slots - 2))
    );
    // A cubic with vertical tangents reaches 3/4 of its control depth.
    const k = round(y + dip / 0.75);
    return `M${sx} ${round(y)}C${sx} ${k} ${round(target.x)} ${k} ${round(target.x)} ${round(y)}`;
  }
  const v = target.y > source.y ? 1 : -1;
  const sy = source.y + v * half;
  const ty = target.y - v * half;
  if (Math.abs(target.y - source.y) < 1.5 * TRAY_ROW) {
    const mid = round((sy + ty) / 2);
    return `M${round(source.x)} ${round(sy)}C${round(source.x)} ${mid} ${round(target.x)} ${mid} ${round(target.x)} ${round(ty)}`;
  }
  // Rows further apart: the gap between the caller's slot and the next slot
  // towards the callee (the one on the right for a callee in the same slot).
  const dx = target.x - source.x;
  const side = dx < -1 ? -1 : 1;
  const slots = Math.min(2, Math.round(Math.abs(dx) / TRAY_COL));
  const xv = source.x + side * (TRAY_COL / 2 + (slots - 1) * TRAY_GAP_FAN);
  const g1 = source.y + (v * TRAY_ROW) / 2;
  const g2 = target.y - (v * TRAY_ROW) / 2;
  return roundedPath([
    { x: source.x, y: sy },
    { x: source.x, y: g1 },
    { x: xv, y: g1 },
    { x: xv, y: g2 },
    { x: target.x, y: g2 },
    { x: target.x, y: ty },
  ]);
}

function TrayEdgeImpl({
  sourceX,
  sourceY,
  targetX,
  targetY,
  style,
  markerEnd,
}: EdgeProps) {
  // The handles are the middle of a card's right (source) and left (target)
  // side; the card centres follow from the fixed card width.
  const path = trayEdgePath(
    { x: sourceX - CARD_WIDTH / 2, y: sourceY },
    { x: targetX + CARD_WIDTH / 2, y: targetY }
  );
  return <BaseEdge path={path} style={style} markerEnd={markerEnd} />;
}

export const TrayEdge = memo(TrayEdgeImpl);
