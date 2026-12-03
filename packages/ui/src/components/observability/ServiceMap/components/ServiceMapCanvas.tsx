/**
 * The Service Map canvas (React Flow, plan §5 step 2).
 *
 * - Positions come from layout D; nodes are not draggable or connectable.
 * - `onlyRenderVisibleElements` keeps pan and zoom cheap on large maps.
 * - The initial viewport (`initialViewport`: fit ≤ 100 %, or centred on the
 *   hub when the fit would be < 0.4) is applied once, when the map first has
 *   something to show. After that only the Fit button and Find move the view
 *   (PR P16), so the map never jumps under the user. One exception: when the
 *   canvas changes size (window resize, the details panel opening) and the
 *   user has not panned or zoomed since the initial view or the last Fit,
 *   that view is applied again for the new size.
 * - A toolbar lies over the top of the canvas: Find (⌘K), the filters with
 *   their counts, and the zoom control (−, the zoom level, +, Fit). On a
 *   narrow canvas the filters are left out and Find narrows.
 * - A Q19 block shift moves already-placed nodes; that change is tweened over
 *   300 ms with requestAnimationFrame, and applied at once under
 *   `prefers-reduced-motion`.
 * - Every node is a card of one fixed size (`CARD_WIDTH` × `CARD_HEIGHT`).
 *   Clicking a card selects it (click it again, or the empty canvas, to
 *   deselect): everything not connected to it is dimmed. A filter dims
 *   everything that does not match it the same way.
 * - Edges are solid (real) or dashed (inferred), end in an arrowhead at the
 *   callee, and take the colour of their state: red when their calls fail or
 *   their target is failing, amber for a few failures.
 * - An edge carries no numbers: on a busy map they would cover it. The
 *   calls, response time and failed share of each connection are in the
 *   details panel of the node at either end.
 * - An edge between two tray cards goes around the cards between them
 *   (`TrayEdge`), so it never reads as a chain through them. On the map, an
 *   edge whose callee is not to the right of its caller is routed through
 *   the gaps between the cards (`MapEdge`), so no card hides it.
 * - Service nodes carry their size and handles, so React Flow never has to
 *   measure them again when the node objects are rebuilt (every snapshot and
 *   tween frame): they stay visible and their edges stay drawn.
 * - The toolbar comes before the nodes in tab order. Every node is a button
 *   (Enter or Space selects it).
 */
import {
  memo,
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Background,
  BackgroundVariant,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  type Edge,
  type EdgeTypes,
  type NodeTypes,
  type ReactFlowState,
} from "@xyflow/react";
import type {
  NodeKind,
  ServiceMapSnapshot,
  SnapshotNode,
} from "../engine/types.js";
import {
  FIT_PAD_X,
  FIT_PAD_Y,
  MIN_ZOOM_FLOOR,
  TRAY_COL,
} from "../layout/constants.js";
import type { Bounds, LayoutResult, Point } from "../layout/layout-d.js";
import { initialViewport, type Size } from "../layout/viewport.js";
import { cardStatus } from "./card-text.js";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  COLOR,
  EDGE_TONE_COLOR,
  edgeLabel,
  edgeTone,
  edgeVisual,
  MAP_THEME,
  type CardStatus,
  type EdgeTone,
  type MapColorMode,
} from "./edge-style.js";
import { FindBox, type FindItem } from "./FindBox.js";
import { MinusIcon, PlusIcon } from "./icons.js";
import { MapEdge, mapEdgeFans } from "./MapEdge.js";
import {
  NodeSelectContext,
  ServiceNode,
  type ServiceFlowNode,
  type ServiceNodeData,
} from "./ServiceNode.js";
import { TrayBandNode, type TrayBandFlowNode } from "./TrayBandNode.js";
import { reuseEdge, reuseList, reuseNode } from "./reuse.js";
import { TrayEdge } from "./TrayEdge.js";

/** Arrowhead size (px at zoom 1; it scales with the zoom, not the line width). */
export const ARROW_SIZE = 8;
export const TRAY_BAND_ID = "__service-map-tray-band__";
export const MAX_ZOOM = 2;
/** Duration of the Q19 block-shift tween and of Fit/Find view moves. */
export const SHIFT_TWEEN_MS = 300;

const nodeTypes: NodeTypes = {
  service: ServiceNode,
  trayBand: TrayBandNode,
};

const edgeTypes: EdgeTypes = { tray: TrayEdge, map: MapEdge };

const selectZoomPercent = (s: ReactFlowState) =>
  Math.round(s.transform[2] * 100);

type FlowNode = ServiceFlowNode | TrayBandFlowNode;

/**
 * A card's two connection points, the middle of its left and right side.
 * Said up front, with the fixed size: React Flow keeps the node initialized
 * when its object is rebuilt, instead of hiding it until measured.
 */
const CARD_HANDLES: NonNullable<ServiceFlowNode["handles"]> = [
  {
    type: "target",
    position: Position.Left,
    x: 0,
    y: CARD_HEIGHT / 2 - 0.5,
    width: 1,
    height: 1,
  },
  {
    type: "source",
    position: Position.Right,
    x: CARD_WIDTH - 1,
    y: CARD_HEIGHT / 2 - 0.5,
    width: 1,
    height: 1,
  },
];
/** The tray band has no handles; said up front for the same reason. */
const NO_HANDLES: NonNullable<TrayBandFlowNode["handles"]> = [];

/**
 * `built`, with every item that did not change replaced by the object of
 * the previous render (see `reuse.ts`), so React Flow renders only what
 * changed.
 */
function useReused<T extends { id: string }>(
  built: T[],
  reuse: (prev: T, next: T) => T
): T[] {
  const prevRef = useRef<T[] | null>(null);
  const out = useMemo(
    () => reuseList(prevRef.current, built, reuse),
    [built, reuse]
  );
  useEffect(() => {
    prevRef.current = out;
  }, [out]);
  return out;
}

/** What the toolbar's filter keeps in focus. */
export type MapFilter = "all" | "failing" | NodeKind;

export const FILTER_LABEL: Record<MapFilter, string> = {
  all: "All",
  failing: "Failing",
  service: "Services",
  database: "Databases",
  messaging: "Queues",
  external: "External",
};

/** The filters in toolbar order. Databases are listed only when there are some. */
const FILTER_ORDER: readonly MapFilter[] = [
  "all",
  "failing",
  "service",
  "database",
  "messaging",
  "external",
];

export function matchesFilter(n: SnapshotNode, filter: MapFilter): boolean {
  if (filter === "all") return true;
  if (filter === "failing") return cardStatus(n.latency) === "failing";
  return n.kind === filter;
}

/** How many nodes each filter keeps. */
export function filterCounts(
  snapshot: ServiceMapSnapshot
): Record<MapFilter, number> {
  const out: Record<MapFilter, number> = {
    all: snapshot.nodes.length,
    failing: 0,
    service: 0,
    database: 0,
    messaging: 0,
    external: 0,
  };
  for (const n of snapshot.nodes) {
    out[n.kind]++;
    if (cardStatus(n.latency) === "failing") out.failing++;
  }
  return out;
}

/** The filters the toolbar shows for these counts. */
export function visibleFilters(counts: Record<MapFilter, number>): MapFilter[] {
  return FILTER_ORDER.filter((f) => f !== "database" || counts.database > 0);
}

/**
 * The nodes that stay bright, or null when all do: the selected node and
 * everything it calls or is called by; else, under a filter, the nodes that
 * match it.
 */
export function focusSet(
  snapshot: ServiceMapSnapshot,
  selectedId: string | null,
  filter: MapFilter
): Set<string> | null {
  if (selectedId !== null && snapshot.nodes.some((n) => n.id === selectedId)) {
    const out = new Set<string>([selectedId]);
    for (const e of snapshot.edges) {
      if (e.source === selectedId) out.add(e.target);
      if (e.target === selectedId) out.add(e.source);
    }
    return out;
  }
  if (filter === "all") return null;
  const out = new Set<string>();
  for (const n of snapshot.nodes) if (matchesFilter(n, filter)) out.add(n.id);
  return out;
}

export interface ServiceMapCanvasProps {
  snapshot: ServiceMapSnapshot;
  layout: LayoutResult;
  /** CSS height of the canvas (default 640 px). */
  height?: number | string;
  /** The selected node, or null. */
  selectedId?: string | null;
  /** Called with a node's id when it is selected, null when deselected. */
  onSelect?: (id: string | null) => void;
  /** The theme the map sits in (default dark). */
  colorMode?: MapColorMode;
}

/** True when the user asked the OS for reduced motion. */
export function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

/** Find box width on a canvas wide enough for the whole toolbar. */
const FIND_MAX_WIDTH = 224;
const FIND_MIN_WIDTH = 120;
/** The toolbar's side padding (2 × 24), its gaps and the zoom control. */
const FIND_RESERVE = 200;
/** Narrowest canvas on which the filters are shown beside Find and zoom. */
const FILTERS_MIN_CANVAS = 820;

/** Find box width for a canvas this wide: 224 px, less on a narrow canvas. */
export function findBoxWidth(canvasWidth: number): number {
  return Math.max(
    FIND_MIN_WIDTH,
    Math.min(FIND_MAX_WIDTH, Math.floor(canvasWidth - FIND_RESERVE))
  );
}

/** True when the canvas is wide enough for the filters. */
export function filtersFit(canvasWidth: number): boolean {
  return canvasWidth >= FILTERS_MIN_CANVAS;
}

/** Every rendered node position: map nodes and tray nodes. */
export function allPositions(layout: LayoutResult): Map<string, Point> {
  const out = new Map<string, Point>(layout.positions);
  for (const [id, p] of layout.tray.positions) out.set(id, p);
  return out;
}

/**
 * Viewport that shows the whole map (the Fit button). Never zooms past
 * 100 %, and never below `minZoom`.
 */
export function fitAllViewport(
  bounds: Bounds,
  size: Size,
  minZoom: number
): { x: number; y: number; zoom: number } {
  const W = Math.max(1, size.width);
  const H = Math.max(1, size.height);
  const w = bounds.maxX - bounds.minX + 2 * FIT_PAD_X;
  const h = bounds.maxY - bounds.minY + 2 * FIT_PAD_Y;
  const zoom = Math.max(minZoom, Math.min(1, W / w, H / h));
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return { x: W / 2 - cx * zoom, y: H / 2 - cy * zoom, zoom };
}

/** Only edges whose two endpoints are on the canvas (grafana#133391); no self-loops. */
export function renderableEdges(
  snapshot: ServiceMapSnapshot,
  positions: ReadonlyMap<string, Point>
): ServiceMapSnapshot["edges"] {
  return snapshot.edges.filter(
    (e) =>
      e.source !== e.target &&
      positions.has(e.source) &&
      positions.has(e.target)
  );
}

/**
 * True when an edge between two tray cards must go around the cards (the
 * `tray` edge type): every pair except a caller with its callee in the next
 * slot to the right, where the normal straight edge crosses nothing.
 */
export function needsTrayRoute(source: Point, target: Point): boolean {
  const sameRow = Math.abs(source.y - target.y) < 1;
  const nextSlot = Math.abs(target.x - source.x - TRAY_COL) < 1;
  return !(sameRow && nextSlot);
}

/**
 * For every node, the service whose failed traces the details panel's
 * "Failing traces" button opens: the node itself for a service; for a
 * database, queue or external API the
 * service connected to it with the most calls (ties by name), because the
 * failed calls are that service's spans.
 */
export function errorsServices(
  snapshot: ServiceMapSnapshot
): Map<string, string> {
  const kind = new Map(snapshot.nodes.map((n) => [n.id, n.kind]));
  const out = new Map<string, string>();
  const best = new Map<string, { service: string; calls: number }>();
  for (const n of snapshot.nodes) if (n.kind === "service") out.set(n.id, n.id);
  for (const e of snapshot.edges) {
    for (const [node, other] of [
      [e.target, e.source],
      [e.source, e.target],
    ] as const) {
      if (kind.get(node) === "service" || kind.get(other) !== "service") {
        continue;
      }
      const b = best.get(node);
      if (
        !b ||
        e.calls > b.calls ||
        (e.calls === b.calls && other < b.service)
      ) {
        best.set(node, { service: other, calls: e.calls });
      }
    }
  }
  for (const [node, b] of best) out.set(node, b.service);
  return out;
}

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * Positions on screen. When already-shown nodes change position (a Q19
 * block shift), they are tweened from where they are drawn now to the new
 * target over 300 ms; new nodes appear at their target at once.
 */
export function useTweenedPositions(
  target: ReadonlyMap<string, Point>
): ReadonlyMap<string, Point> {
  const [shown, setShown] = useState<ReadonlyMap<string, Point>>(target);
  const drawnRef = useRef<ReadonlyMap<string, Point>>(target);

  useLayoutEffect(() => {
    const from = drawnRef.current;
    const moved: { id: string; a: Point; b: Point }[] = [];
    for (const [id, b] of target) {
      const a = from.get(id);
      if (a && (Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5)) {
        moved.push({ id, a, b });
      }
    }
    if (
      moved.length === 0 ||
      prefersReducedMotion() ||
      typeof requestAnimationFrame !== "function"
    ) {
      drawnRef.current = target;
      setShown(target);
      return;
    }
    let raf = 0;
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      const t = Math.min(1, (now - start) / SHIFT_TWEEN_MS);
      const k = easeOutCubic(t);
      const frame = new Map(target);
      for (const m of moved) {
        frame.set(m.id, {
          x: m.a.x + (m.b.x - m.a.x) * k,
          y: m.a.y + (m.b.y - m.a.y) * k,
        });
      }
      drawnRef.current = frame;
      setShown(frame);
      if (t < 1) raf = requestAnimationFrame(step);
      else drawnRef.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  return shown;
}

function measure(el: HTMLElement | null): Size {
  return {
    width: el?.offsetWidth || el?.clientWidth || 800,
    height: el?.offsetHeight || el?.clientHeight || 600,
  };
}

/** A control of the toolbar: the design's 30 px high bordered surface. */
const CONTROL_STYLE: CSSProperties = {
  background: COLOR.surface,
  boxShadow: `inset 0 0 0 1px ${COLOR.border}`,
};

function Filters({
  counts,
  value,
  onChange,
}: {
  counts: Record<MapFilter, number>;
  value: MapFilter;
  onChange(f: MapFilter): void;
}) {
  return (
    <div
      className="sm-filters flex shrink-0 gap-0.5 rounded-md p-0.5"
      style={CONTROL_STYLE}
      role="group"
      aria-label="Filter the map"
    >
      {visibleFilters(counts).map((f) => {
        const on = f === value;
        return (
          <button
            key={f}
            type="button"
            data-filter={f}
            aria-pressed={on}
            onClick={() => onChange(f)}
            className="flex items-center gap-[5px] rounded px-2.5 py-[5px] text-[12px] leading-[15px] font-medium hover:brightness-125 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
            style={{
              background: on ? COLOR.border : "transparent",
              color: on ? COLOR.text : COLOR.muted,
            }}
          >
            {FILTER_LABEL[f]}
            <span
              className="text-[11px] font-normal tabular-nums"
              style={{ color: COLOR.dim }}
            >
              {counts[f].toLocaleString("en-US")}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function CanvasInner({
  snapshot,
  layout,
  height = 640,
  selectedId = null,
  onSelect,
  colorMode = "dark",
}: ServiceMapCanvasProps) {
  const rf = useReactFlow<FlowNode, Edge>();
  // React Flow builds its pattern and aria ids from the flow id (default
  // "1"); a unique one keeps several maps on a page apart. The arrowheads
  // use it too.
  const flowId = `sm-${useId().replace(/[^\w-]/g, "")}`;
  const boxRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [minZoom, setMinZoom] = useState(MIN_ZOOM_FLOOR);
  const [filter, setFilter] = useState<MapFilter>("all");
  const appliedRef = useRef(false);
  /**
   * Which view follows a resize: the initial view or the last Fit, until the
   * user pans or zooms (then null: the view stays where the user put it).
   */
  const autoViewRef = useRef<"initial" | "fit" | null>("initial");
  const [size, setSize] = useState<Size | null>(null);

  const target = useMemo(() => allPositions(layout), [layout]);
  const shown = useTweenedPositions(target);
  const hubPos = snapshot.hub ? (target.get(snapshot.hub) ?? null) : null;
  const trayIds = useMemo(() => new Set(layout.tray.ids), [layout]);

  // Canvas size, kept up to date (window resize, a dashboard's grid, the
  // details panel opening beside it).
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => {
      const next = measure(el);
      setSize((prev) =>
        prev && prev.width === next.width && prev.height === next.height
          ? prev
          : next
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Initial viewport, applied once (and the zoom floor, kept up to date).
  // After a resize, the automatic view (initial or Fit) is applied again for
  // the new size while the user has not moved the view.
  const appliedSizeRef = useRef<Size | null>(null);
  useEffect(() => {
    if (!ready || !layout.bounds) return;
    const box = size ?? measure(boxRef.current);
    const iv = initialViewport(layout.bounds, box, hubPos);
    setMinZoom(iv.minZoom);
    if (!appliedRef.current) {
      appliedRef.current = true;
      appliedSizeRef.current = box;
      void rf.setViewport({ x: iv.x, y: iv.y, zoom: iv.zoom });
      return;
    }
    const last = appliedSizeRef.current;
    if (last && last.width === box.width && last.height === box.height) return;
    appliedSizeRef.current = box;
    const auto = autoViewRef.current;
    if (auto === "initial") {
      void rf.setViewport({ x: iv.x, y: iv.y, zoom: iv.zoom });
    } else if (auto === "fit") {
      void rf.setViewport(fitAllViewport(layout.bounds, box, iv.minZoom));
    }
  }, [ready, layout.bounds, hubPos, rf, size]);

  const counts = useMemo(() => filterCounts(snapshot), [snapshot]);
  // A filter whose chip is gone (the last database left the map): back to All.
  const activeFilter = visibleFilters(counts).includes(filter) ? filter : "all";
  const focus = useMemo(
    () => focusSet(snapshot, selectedId, activeFilter),
    [snapshot, selectedId, activeFilter]
  );
  const hasSelection = selectedId !== null && !!focus && focus.has(selectedId);

  const builtNodes = useMemo<FlowNode[]>(() => {
    const out: FlowNode[] = [];
    const band = layout.tray.band;
    if (band) {
      out.push({
        id: TRAY_BAND_ID,
        type: "trayBand",
        position: { x: band.x, y: band.y },
        origin: [0, 0],
        data: {
          count: layout.tray.count,
          width: band.width,
          height: band.height,
        },
        width: band.width,
        height: band.height,
        handles: NO_HANDLES,
        zIndex: -1,
        draggable: false,
        selectable: false,
        focusable: false,
      });
    }
    const w = CARD_WIDTH;
    const h = CARD_HEIGHT;
    for (const n of snapshot.nodes) {
      const p = shown.get(n.id) ?? target.get(n.id);
      if (!p) continue;
      const data: ServiceNodeData = {
        label: n.label,
        kind: n.kind,
        active: n.active,
        latency: n.latency ?? null,
        hub: n.id === snapshot.hub,
        selected: hasSelection && n.id === selectedId,
        dimmed: !!focus && !focus.has(n.id),
      };
      out.push({
        id: n.id,
        type: "service",
        position: p,
        data,
        width: w,
        height: h,
        handles: CARD_HANDLES,
        draggable: false,
        selectable: false,
        connectable: false,
        // The card is its own button (ServiceNode).
        focusable: false,
      });
    }
    return out;
  }, [snapshot, layout, shown, target, selectedId, hasSelection, focus]);
  const nodes = useReused(builtNodes, reuseNode);

  const statusOf = useMemo(() => {
    const m = new Map<string, CardStatus>();
    for (const n of snapshot.nodes) m.set(n.id, cardStatus(n.latency));
    return m;
  }, [snapshot]);

  const zoomPercent = useStore(selectZoomPercent);

  const builtEdges = useMemo<Edge[]>(() => {
    const shownEdges = renderableEdges(snapshot, target);
    const mapOnly = shownEdges.filter(
      (e) => !trayIds.has(e.source) && !trayIds.has(e.target)
    );
    const fans = mapEdgeFans(mapOnly, target);
    return shownEdges.map((e) => {
      const tone = edgeTone(e, statusOf.get(e.target) ?? null);
      // Out of focus: not an edge of the selected node, or neither end
      // matches the filter.
      const dimmed = hasSelection
        ? e.source !== selectedId && e.target !== selectedId
        : !!focus && !focus.has(e.source) && !focus.has(e.target);
      const v = edgeVisual(e, tone, dimmed);
      const a = target.get(e.source);
      const b = target.get(e.target);
      const around =
        trayIds.has(e.source) &&
        trayIds.has(e.target) &&
        !!a &&
        !!b &&
        needsTrayRoute(a, b);
      // The numbers are read out only: the line itself carries none.
      const numbers = e.active ? edgeLabel(e) : null;
      const fan = fans.get(e.id);
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        // A tray edge that must go around; any other edge picks its own
        // route each frame from where its two cards are drawn.
        ...(around
          ? { type: "tray" }
          : { type: "map", ...(fan ? { data: { fan } } : {}) }),
        className: [
          "sm-edge",
          `sm-edge-${tone}`,
          e.active ? "" : "sm-edge-dim",
          dimmed ? "sm-edge-out-of-focus" : "",
          e.virtual ? "sm-edge-virtual" : "",
        ]
          .filter(Boolean)
          .join(" "),
        style: {
          stroke: EDGE_TONE_COLOR[tone],
          strokeWidth: v.strokeWidth,
          strokeLinecap: "round",
          opacity: v.opacity,
          strokeDasharray: v.strokeDasharray,
        },
        // The arrowhead says who calls whom.
        markerEnd: `${flowId}-arrow-${tone}`,
        focusable: false,
        selectable: false,
        ariaLabel: `${e.source} to ${e.target}: ${e.calls.toLocaleString("en-US")} calls in the past 60 min${numbers?.errors ? `, ${numbers.errors} failed` : ""}`,
      };
    });
  }, [
    snapshot,
    target,
    selectedId,
    hasSelection,
    focus,
    statusOf,
    trayIds,
    flowId,
  ]);
  const edges = useReused(builtEdges, reuseEdge);

  const findItems = useMemo<FindItem[]>(
    () =>
      snapshot.nodes.flatMap((n) => {
        const p = target.get(n.id);
        return p
          ? [
              {
                id: n.id,
                label: n.label,
                kind: n.kind,
                x: p.x,
                y: p.y,
                inTray: trayIds.has(n.id),
              },
            ]
          : [];
      }),
    [snapshot, target, trayIds]
  );

  const duration = () => (prefersReducedMotion() ? 0 : SHIFT_TWEEN_MS);

  // Find selects the node (its details open) and brings it to the centre.
  const onFind = useCallback(
    (item: FindItem) => {
      autoViewRef.current = null;
      onSelect?.(item.id);
      void rf.setCenter(item.x, item.y, {
        zoom: Math.max(rf.getZoom(), 1),
        duration: duration(),
      });
    },
    [rf, onSelect]
  );

  // A click (or Enter / Space) on the selected card deselects it. Every card
  // gets `toggle` (through `NodeSelectContext` and React Flow's node click),
  // so it must stay the same function when the selection changes: it reads
  // the selection as it is at the click.
  const selectionRef = useRef({ onSelect, selectedId });
  useEffect(() => {
    selectionRef.current = { onSelect, selectedId };
  }, [onSelect, selectedId]);
  const toggle = useCallback((id: string) => {
    const now = selectionRef.current;
    now.onSelect?.(id === now.selectedId ? null : id);
  }, []);
  const onNodeClick = useCallback(
    (_: unknown, node: FlowNode) => {
      if (node.type === "service") toggle(node.id);
    },
    [toggle]
  );
  const onPaneClick = useCallback(() => {
    if (selectedId !== null) onSelect?.(null);
  }, [onSelect, selectedId]);

  const onFit = useCallback(() => {
    if (!layout.bounds) return;
    autoViewRef.current = "fit";
    void rf.setViewport(
      fitAllViewport(layout.bounds, measure(boxRef.current), minZoom),
      { duration: duration() }
    );
  }, [rf, layout.bounds, minZoom]);

  const width = (size ?? measure(boxRef.current)).width;
  const showFilters = filtersFit(width);
  const zoomButton =
    "flex h-7 w-[30px] items-center justify-center rounded-md hover:brightness-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400";

  return (
    <div
      ref={boxRef}
      className="sm-canvas relative w-full overflow-hidden"
      style={
        {
          ...MAP_THEME[colorMode],
          height,
          background: COLOR.bg,
        } as CSSProperties
      }
    >
      {/* The arrowheads: one per edge colour, sized in px (not line widths). */}
      <svg className="pointer-events-none absolute h-0 w-0" aria-hidden="true">
        <defs>
          {(Object.keys(EDGE_TONE_COLOR) as EdgeTone[]).map((tone) => (
            <marker
              key={tone}
              id={`${flowId}-arrow-${tone}`}
              viewBox={`0 0 ${ARROW_SIZE} ${ARROW_SIZE}`}
              markerWidth={ARROW_SIZE}
              markerHeight={ARROW_SIZE}
              refX={ARROW_SIZE}
              refY={ARROW_SIZE / 2}
              orient="auto-start-reverse"
              markerUnits="userSpaceOnUse"
            >
              <path
                d={`M0 0l${ARROW_SIZE} ${ARROW_SIZE / 2}-${ARROW_SIZE} ${ARROW_SIZE / 2}z`}
                style={{ fill: EDGE_TONE_COLOR[tone] }}
              />
            </marker>
          ))}
        </defs>
      </svg>
      {/* The toolbar sits before the canvas in the DOM, so it comes first in
        tab order. Only its controls take clicks; the gaps pan the map. */}
      <div className="sm-toolbar pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2 px-6 py-4">
        <div className="pointer-events-auto flex min-w-0 items-center gap-2">
          <FindBox
            width={findBoxWidth(width)}
            items={findItems}
            onFind={onFind}
          />
          {showFilters && (
            <Filters
              counts={counts}
              value={activeFilter}
              onChange={setFilter}
            />
          )}
        </div>
        <div
          className="sm-zoom pointer-events-auto flex h-[30px] shrink-0 items-center rounded-md px-px"
          style={CONTROL_STYLE}
        >
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => {
              autoViewRef.current = null;
              void rf.zoomOut({ duration: duration() });
            }}
            className={zoomButton}
          >
            <MinusIcon size={14} color={COLOR.icon} />
          </button>
          <span
            className="sm-zoom-level min-w-8 text-center text-[12px] leading-[15px] tabular-nums"
            style={{ color: COLOR.muted }}
            aria-label={`Zoom ${zoomPercent}%`}
          >
            {zoomPercent}%
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => {
              autoViewRef.current = null;
              void rf.zoomIn({ duration: duration() });
            }}
            className={zoomButton}
          >
            <PlusIcon size={14} color={COLOR.icon} />
          </button>
          <span
            className="h-4 w-px shrink-0"
            style={{ background: COLOR.border }}
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={onFit}
            className="flex h-7 items-center rounded-md px-2.5 text-[12.5px] leading-[15px] font-medium hover:brightness-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
            style={{ color: COLOR.text }}
          >
            Fit
          </button>
        </div>
      </div>
      <NodeSelectContext.Provider value={toggle}>
        <ReactFlow<FlowNode, Edge>
          id={flowId}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          nodeOrigin={[0.5, 0.5]}
          onInit={() => setReady(true)}
          onlyRenderVisibleElements
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          edgesFocusable={false}
          nodesFocusable={false}
          // Nothing is movable, and cards are their own buttons: no "press
          // Enter to select" hint.
          disableKeyboardA11y
          minZoom={minZoom}
          maxZoom={MAX_ZOOM}
          colorMode={colorMode}
          zoomOnDoubleClick={false}
          onNodeClick={onNodeClick}
          onPaneClick={onPaneClick}
          onMoveStart={(event) => {
            // A pan or zoom by the user (programmatic moves have no event).
            if (event) autoViewRef.current = null;
          }}
          proOptions={{ hideAttribution: true }}
          style={{ background: "transparent" }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={24}
            size={1.5}
            color="var(--sm-dot)"
            bgColor={COLOR.bg}
          />
        </ReactFlow>
      </NodeSelectContext.Provider>
    </div>
  );
}

function ServiceMapCanvasImpl(props: ServiceMapCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

export const ServiceMapCanvas = memo(ServiceMapCanvasImpl);
