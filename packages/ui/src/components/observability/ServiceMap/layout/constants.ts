/** Layout D geometry (plan §2.2, PR §5.5). All values are in flow units (px at zoom 1). */

/**
 * Spacing is sized for the 220 × 74 node cards (components/edge-style.ts).
 * Vertical distance between two rows of one lane: a card and a 40 px gap.
 */
export const ROW = 114;
/** Width of one lane inside a column: a card and a 40 px gap. */
export const LANE = 260;
/**
 * Gap between two neighbouring columns (room for the edge curves): with one
 * lane each, two columns are 348 px apart, 128 px between their cards.
 */
export const COL_GAP = 88;
/** Horizontal distance between two tray slots. */
export const TRAY_COL = 252;
/**
 * Vertical distance between two tray rows. Cards are 74 px tall, so 44 px
 * stay free under each row for connecting lines; the band ends 16 px below
 * the last row's cards plus that gap.
 */
export const TRAY_ROW = 118;
/**
 * Gap between the lowest row in use and the first tray row. It is added on
 * top of one ROW: first tray row y = (maxRow + 1) * ROW + TRAY_GAP.
 */
export const TRAY_GAP = 60;
/** Height of the tray band's title strip, above the first tray row's cards. */
export const TRAY_BAND_HEAD = 71;
/**
 * A routed edge (one whose callee is not to the right of its caller) runs
 * this far from the card side it passes: the middle of the narrowest gap
 * beside a card, the 40 px between two lanes of one column.
 */
export const ROUTE_CLEARANCE = 20;
/** Corner radius of a routed edge. */
export const ROUTE_CORNER = 8;
/**
 * Routed edges that leave (or enter) one card are spread this far apart,
 * and at most this far either side of the middle of the gap, so they do
 * not lie on top of each other.
 */
export const ROUTE_FAN_STEP = 5;
export const ROUTE_FAN_MAX = 10;
/**
 * A callee one row above or below its caller, in the same column, is
 * reached by a short line through the row gap, this far right of the card
 * centres going down and this far left going up, so the two directions of
 * one pair stay apart.
 */
export const ROUTE_HOP_OFFSET = 12;
/** The tray always has at least this many slots per row. */
export const TRAY_MIN_PER_ROW = 4;

/** Lanes hold K = clamp(ceil(sqrt(N)), K_MIN, K_MAX) rows. */
export const K_MIN = 6;
export const K_MAX = 14;
/** Lane penalty in the row score `|r − dRow| + LANE_PENALTY × lane`. */
export const LANE_PENALTY = 2.5;

/** Below this whole-graph fit scale the view opens centred on the hub. */
export const MIN_FIT_SCALE = 0.4;
/** Zoom used when the view opens centred on the hub. */
export const HUB_ZOOM = 0.8;
/** Smallest minZoom the canvas ever gets. */
export const MIN_ZOOM_FLOOR = 0.05;
/**
 * Below this zoom a card shows only its status dot and a larger name: its
 * numbers would render under ~7 px.
 */
export const CARD_DETAIL_MIN_ZOOM = 0.55;
/**
 * Padding added around the node centres when fitting: half a card plus a
 * margin; top and bottom, the margin also clears the toolbar and the legend
 * that lie over the canvas.
 */
export const FIT_PAD_X = 142;
export const FIT_PAD_Y = 108;
