import { describe, expect, it } from "vitest";
import { TRAY_COL, TRAY_ROW } from "../layout/constants.js";
import type { Point } from "../layout/layout-d.js";
import { CARD_HEIGHT, CARD_WIDTH } from "./edge-style.js";
import { mapEdgePath } from "./MapEdge.js";
import { insideCard, samplePath } from "../test-utils/path-sample.js";
import { needsTrayRoute } from "./ServiceMapCanvas.js";
import {
  TRAY_DIP_MAX,
  TRAY_DIP_MIN,
  TRAY_DIP_STEP,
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

  it("rows further apart: around the cards of the rows between, never through them", () => {
    // Hub plus 9 unconnected services, 4 slots per row: t0 calls t8, two
    // rows down in the same slot. The middle row's card is t4.
    const t0 = { x: -4, y: 174 };
    const t4 = { x: -4, y: 174 + TRAY_ROW };
    const t8 = { x: -4, y: 174 + 2 * TRAY_ROW };
    const pts = samplePath(trayEdgePath(t0, t8), 1);
    expect(pts.some((p) => insideCard(p, t4))).toBe(false);
    // From the caller's bottom edge into the callee's top edge.
    expect(pts[0]).toEqual({ x: t0.x, y: t0.y + CARD_HEIGHT / 2 });
    expect(pts.at(-1)).toEqual({ x: t8.x, y: t8.y - CARD_HEIGHT / 2 });
    // Up: from the top edge into the bottom edge.
    const back = samplePath(trayEdgePath(t8, t0), 1);
    expect(back[0]).toEqual({ x: t8.x, y: t8.y - CARD_HEIGHT / 2 });
    expect(back.at(-1)).toEqual({ x: t0.x, y: t0.y + CARD_HEIGHT / 2 });
    expect(back.some((p) => insideCard(p, t4))).toBe(false);
  });

  it("hops from one caller to one row but different slots part before the callees", () => {
    const from = { x: 0, y: 0 };
    const near = trayEdgePath(from, { x: TRAY_COL, y: 2 * TRAY_ROW });
    const far = trayEdgePath(from, { x: 3 * TRAY_COL, y: 2 * TRAY_ROW });
    // The line between the slots (the 4th corner) is not shared.
    expect(nums(near)[8]).not.toBe(nums(far)[8]);
  });
});

describe("tray edges between any two tray cards", () => {
  /** A tray of 4 slots × 4 rows, centred anywhere (the tray moves as a block). */
  const PER_ROW = 4;
  const ROWS = 4;
  const origin = { x: -382, y: 503 };
  const cards: Point[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let s = 0; s < PER_ROW; s++) {
      cards.push({ x: origin.x + s * TRAY_COL, y: origin.y + r * TRAY_ROW });
    }
  }

  it("never enter a card, whatever the rows, slots or direction", () => {
    let pairs = 0;
    const kinds = new Set<string>();
    for (const a of cards) {
      for (const b of cards) {
        if (a === b) continue;
        pairs++;
        // What the canvas draws: around, or the usual curve to the next slot.
        const d = needsTrayRoute(a, b) ? trayEdgePath(a, b) : mapEdgePath(a, b);
        const rows = Math.round(Math.abs(b.y - a.y) / TRAY_ROW);
        const slots = Math.round((b.x - a.x) / TRAY_COL);
        kinds.add(`${rows}:${Math.sign(slots)}:${Math.sign(b.y - a.y)}`);
        const bad = samplePath(d, 1).find((p) =>
          cards.some((c) => insideCard(p, c))
        );
        expect(bad, `${JSON.stringify(a)} → ${JSON.stringify(b)}: ${d}`).toBe(
          undefined
        );
        expect(d).not.toMatch(/NaN|Infinity/);
      }
    }
    expect(pairs).toBe(cards.length * (cards.length - 1));
    // Rows 0 to 3 apart, same slot and both sides, up and down.
    for (const rows of [2, 3]) {
      for (const side of [-1, 0, 1]) {
        for (const dir of [-1, 1])
          expect(kinds).toContain(`${rows}:${side}:${dir}`);
      }
    }
  });
});
