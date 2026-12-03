import { describe, expect, it } from "vitest";
import { TRAY_COL, TRAY_ROW } from "../layout/constants.js";
import { CARD_HEIGHT, CARD_WIDTH } from "./edge-style.js";
import { needsTrayRoute } from "./ServiceMapCanvas.js";
import {
  TRAY_DIP_MAX,
  TRAY_DIP_MIN,
  TRAY_DIP_STEP,
  trayEdgeGeometry,
  trayEdgePath,
} from "./TrayEdge.js";

/** The numbers of a path, in order. */
const nums = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);

/** Lowest point of a `M x y C x k x k x y` dip: 3/4 of the control depth. */
function dipOf(d: string): number {
  const [, y0, , k] = nums(d);
  return ((k as number) - (y0 as number)) * 0.75;
}

describe("needsTrayRoute", () => {
  const at = (slot: number, row = 0) => ({
    x: slot * TRAY_COL,
    y: row * TRAY_ROW,
  });

  it("leaves a caller and its callee in the next slot to the right alone", () => {
    expect(needsTrayRoute(at(0), at(1))).toBe(false);
  });

  it("routes around for every other pair", () => {
    expect(needsTrayRoute(at(0), at(2))).toBe(true); // a card in between
    expect(needsTrayRoute(at(1), at(0))).toBe(true); // right to left
    expect(needsTrayRoute(at(0), at(1, 1))).toBe(true); // another row
  });
});

describe("trayEdgePath", () => {
  it("same row: leaves and enters through the bottom edges, under the cards", () => {
    const d = trayEdgePath({ x: 0, y: 0 }, { x: 2 * TRAY_COL, y: 0 });
    const [x0, y0, , , , , x1, y1] = nums(d);
    expect(x0).toBe(0);
    expect(x1).toBe(2 * TRAY_COL);
    expect(y0).toBe(CARD_HEIGHT / 2);
    expect(y1).toBe(CARD_HEIGHT / 2);
    expect(dipOf(d)).toBeCloseTo(TRAY_DIP_MIN + TRAY_DIP_STEP, 1);
  });

  it("hops from one caller fan out: a longer hop starts further from the callee", () => {
    const start = (slots: number) =>
      nums(trayEdgePath({ x: 0, y: 0 }, { x: slots * TRAY_COL, y: 0 }))[0];
    expect(start(2)).toBe(0);
    expect(start(3)).toBeLessThan(start(2) as number);
    expect(start(4)).toBeLessThan(start(3) as number);
    // Mirrored for a callee on the left; never off the card.
    const left = nums(
      trayEdgePath({ x: 0, y: 0 }, { x: -3 * TRAY_COL, y: 0 })
    )[0];
    expect(left).toBeGreaterThan(0);
    expect(Math.abs(start(60) as number)).toBeLessThan(CARD_WIDTH / 2);
  });

  it("a longer hop dips deeper, up to the room under a row", () => {
    const hop = (slots: number) =>
      dipOf(trayEdgePath({ x: 0, y: 0 }, { x: slots * TRAY_COL, y: 0 }));
    expect(hop(3)).toBeGreaterThan(hop(2));
    expect(hop(40)).toBeCloseTo(TRAY_DIP_MAX, 1);
    // The deepest dip stays above the next row's cards.
    expect(TRAY_DIP_MAX).toBeLessThan(TRAY_ROW - CARD_HEIGHT);
  });

  it("other rows: runs through the gap between the rows", () => {
    const down = nums(
      trayEdgePath({ x: 0, y: 0 }, { x: TRAY_COL, y: TRAY_ROW })
    );
    expect(down[1]).toBe(CARD_HEIGHT / 2); // caller's bottom edge
    expect(down[7]).toBe(TRAY_ROW - CARD_HEIGHT / 2); // callee's top edge
    const up = nums(trayEdgePath({ x: 0, y: TRAY_ROW }, { x: TRAY_COL, y: 0 }));
    expect(up[1]).toBe(TRAY_ROW - CARD_HEIGHT / 2); // caller's top edge
    expect(up[7]).toBe(CARD_HEIGHT / 2); // callee's bottom edge
  });

  it("puts the label at the middle of the detour, clear of the cards", () => {
    // Same row: at the bottom of the dip, halfway between the two ends.
    const under = trayEdgeGeometry({ x: 0, y: 0 }, { x: 2 * TRAY_COL, y: 0 });
    expect(under.labelX).toBe(TRAY_COL);
    expect(under.labelY).toBeCloseTo(CARD_HEIGHT / 2 + dipOf(under.path), 1);
    expect(under.labelY).toBeGreaterThan(CARD_HEIGHT / 2);
    // Other rows: in the gap between the rows.
    const down = trayEdgeGeometry({ x: 0, y: 0 }, { x: TRAY_COL, y: TRAY_ROW });
    expect(down.labelX).toBe(TRAY_COL / 2);
    expect(down.labelY).toBe(TRAY_ROW / 2);
  });
});
