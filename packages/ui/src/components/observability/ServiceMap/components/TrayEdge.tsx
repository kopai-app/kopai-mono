/**
 * An edge between two cards of the tray ("Not connected to the map yet").
 *
 * Tray cards sit in rows of fixed slots, so a normal edge (right side of the
 * caller → left side of the callee) runs behind every card in between: only
 * the pieces in the gaps show, and `a → c` looks like `a → b → c`. This edge
 * goes around instead: under the row for two cards of one row, through the
 * gap between rows otherwise. A longer hop dips deeper and leaves the caller
 * a little further out, so hops from one caller nest instead of overlapping.
 */
import { memo } from "react";
import { BaseEdge, type EdgeProps } from "@xyflow/react";
import { TRAY_COL } from "../layout/constants.js";
import { CARD_HEIGHT, CARD_WIDTH } from "./edge-style.js";

/** Depth (px) of the shallowest dip under a row, and what each extra slot adds. */
export const TRAY_DIP_MIN = 14;
export const TRAY_DIP_STEP = 8;
/** Deepest dip: it must stay inside the gap under a tray row. */
export const TRAY_DIP_MAX = 30;
/** How far (px) each extra slot moves a hop's start along the caller's edge. */
export const TRAY_FAN_STEP = 14;
export const TRAY_FAN_MAX = 70;

export interface TrayEdgeGeometry {
  path: string;
  /** Middle of the path. */
  labelX: number;
  labelY: number;
}

/**
 * Path of a tray edge from the centre of the caller's card to the centre of
 * the callee's card (flow units), and its middle. Same row: out of the
 * caller's bottom edge, under the cards between, up into the callee's
 * bottom edge. Other rows: from the edge facing the callee, through the gap
 * between the rows.
 */
export function trayEdgeGeometry(
  source: { x: number; y: number },
  target: { x: number; y: number }
): TrayEdgeGeometry {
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
    return {
      path: `M${sx} ${round(y)}C${sx} ${k} ${round(target.x)} ${k} ${round(target.x)} ${round(y)}`,
      labelX: round((sx + target.x) / 2),
      labelY: round(y + dip),
    };
  }
  const down = target.y > source.y;
  const sy = source.y + (down ? half : -half);
  const ty = target.y + (down ? -half : half);
  const mid = round((sy + ty) / 2);
  return {
    path: `M${round(source.x)} ${round(sy)}C${round(source.x)} ${mid} ${round(target.x)} ${mid} ${round(target.x)} ${round(ty)}`,
    labelX: round((source.x + target.x) / 2),
    labelY: mid,
  };
}

/** The path alone (see `trayEdgeGeometry`). */
export function trayEdgePath(
  source: { x: number; y: number },
  target: { x: number; y: number }
): string {
  return trayEdgeGeometry(source, target).path;
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}

function TrayEdgeImpl({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  style,
  markerEnd,
}: EdgeProps) {
  // The handles are the middle of a card's right (source) and left (target)
  // side; the card centres follow from the fixed card width.
  const g = trayEdgeGeometry(
    { x: sourceX - CARD_WIDTH / 2, y: sourceY },
    { x: targetX + CARD_WIDTH / 2, y: targetY }
  );
  return <BaseEdge id={id} path={g.path} style={style} markerEnd={markerEnd} />;
}

export const TrayEdge = memo(TrayEdgeImpl);
