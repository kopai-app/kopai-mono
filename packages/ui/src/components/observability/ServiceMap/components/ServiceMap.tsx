/**
 * Service Map container and presentational view (plan §5 step 1).
 *
 * `ServiceMap` subscribes to the tab's shared session (`useServiceMap`) and
 * renders `ServiceMapView`: the header (title and status line), the canvas
 * with its toolbar, notice and legend laid over it, and, while a card is
 * selected, the details panel beside it.
 *
 * The view runs layout D only when the graph's sorted node-id + edge-pair
 * signature (or the hub) changes: a snapshot that only changes counts
 * restyles nodes and edges and never moves anything (the Kiali rule, PR
 * §2.2). The canvas is never cleared during an update (grafana#112117); the
 * last layout stays until the next one is ready.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { NodeDetails, NodeDetailsRequest } from "../engine/details.js";
import type { ServiceMapSnapshot, SnapshotNode } from "../engine/types.js";
import {
  updateLayout,
  type LayoutGraph,
  type LayoutResult,
  type LayoutState,
} from "../layout/layout-d.js";
import { stableJson } from "../session/session-manager.js";
import {
  useServiceMap,
  type UseServiceMapOptions,
} from "../session/use-service-map.js";
import { useColorMode } from "./color-mode.js";
import { DetailPanel, PANEL_WIDTH } from "./DetailPanel.js";
import { COLOR, MAP_THEME } from "./edge-style.js";
import { Legend } from "./Legend.js";
import { errorsServices, ServiceMapCanvas } from "./ServiceMapCanvas.js";
import { ServiceMapHeader, ServiceMapNotice } from "./ServiceMapHeader.js";

/** Sorted node ids, sorted edge pairs and the hub: what layout depends on. */
export function graphSignature(s: ServiceMapSnapshot): string {
  const ids = s.nodes.map((n) => n.id).sort();
  const pairs = s.edges.map((e) => `${e.source}\u0001${e.target}`).sort();
  return `${s.hub ?? ""}\u0002${ids.join("\u0000")}\u0002${pairs.join("\u0000")}`;
}

/** The layout's view of a snapshot. */
export function snapshotGraph(s: ServiceMapSnapshot): LayoutGraph {
  return {
    hub: s.hub,
    nodes: s.nodes.map((n) => ({ id: n.id, spans: n.spans })),
    edges: s.edges.map((e) => ({
      source: e.source,
      target: e.target,
      calls: e.calls,
    })),
  };
}

const EMPTY_LAYOUT: LayoutResult = updateLayout(null, {
  nodes: [],
  edges: [],
  hub: null,
});

export interface LayoutCache {
  key: string;
  result: LayoutResult;
}

/** A place to keep the layout cache that can outlive the component. */
export interface LayoutSlot {
  current: LayoutCache | null;
}

/**
 * Incremental layout keyed by the graph signature. The cache makes the
 * memo idempotent (StrictMode may call it twice): the same key returns the
 * same result, and a new key always builds on the last committed state.
 *
 * With `layoutFrames`, those earlier snapshots are laid out first, in order,
 * so a story can jump straight to frame n with the same anchoring as a live
 * session that saw frames 1…n.
 */
export function useMapLayout(
  snapshot: ServiceMapSnapshot | null,
  layoutFrames?: readonly ServiceMapSnapshot[],
  slot?: LayoutSlot
): LayoutResult {
  const own = useRef<LayoutCache | null>(null);
  const cache: LayoutSlot = slot ?? own;
  const key = useMemo(() => {
    if (!snapshot) return "";
    const head = layoutFrames?.map(graphSignature).join("\u0003") ?? "";
    return `${head}\u0004${graphSignature(snapshot)}`;
  }, [snapshot, layoutFrames]);

  return useMemo(() => {
    if (!snapshot) return EMPTY_LAYOUT;
    const c = cache.current;
    if (c && c.key === key) return c.result;
    let result: LayoutResult;
    if (layoutFrames) {
      let state: LayoutState | null = null;
      for (const f of layoutFrames) {
        state = updateLayout(state, snapshotGraph(f)).state;
      }
      result = updateLayout(state, snapshotGraph(snapshot));
    } else {
      // A restarted engine (hidden longer than M) may choose another hub:
      // lay the new graph out around it instead of the old centre.
      const prev = c?.result.state ?? null;
      const base =
        prev && snapshot.hub !== null && prev.hub !== snapshot.hub
          ? null
          : prev;
      result = updateLayout(base, snapshotGraph(snapshot));
    }
    cache.current = { key, result };
    return result;
    // `key` captures everything layout reads; counts alone never relayout.
  }, [key, cache]);
}

/** True when no two services are connected by a real (span-paired) call. */
export function hasNoServiceCalls(s: ServiceMapSnapshot): boolean {
  const kind = new Map(s.nodes.map((n) => [n.id, n.kind]));
  return !s.edges.some(
    (e) =>
      !e.virtual &&
      e.source !== e.target &&
      kind.get(e.source) === "service" &&
      kind.get(e.target) === "service"
  );
}

export const LOADING_TEXT = "Looking for spans…";
export const EMPTY_TEXT =
  "No spans in the past 60 minutes. Services appear here as soon as traces arrive.";
export const NO_CALLS_HINT =
  "No calls found yet. A line appears when a traced request passes from one service to another, or when a service calls a database, queue or external API.";

/**
 * The hint above the map when it shows no (or no service-to-service) calls,
 * or null when the drawn lines already tell the story.
 */
export function noCallsHint(s: ServiceMapSnapshot): string | null {
  if (s.nodes.length === 0) return null;
  if (!s.edges.some((e) => e.source !== e.target)) return NO_CALLS_HINT;
  const services = s.nodes
    .filter((n) => n.kind === "service")
    .map((n) => n.id)
    .sort();
  if (services.length >= 2 && hasNoServiceCalls(s)) {
    const shown = services.slice(0, 3).join(", ");
    const more = services.length > 3 ? ` and ${services.length - 3} more` : "";
    return `No calls between your services found yet (${shown}${more}). A line appears once one traced request passes through both.`;
  }
  return null;
}

/** Loads the extra numbers of one node (95th percentile, failing operations). */
export type LoadNodeDetails = (
  request: NodeDetailsRequest
) => Promise<NodeDetails>;

export interface ServiceMapViewProps {
  snapshot: ServiceMapSnapshot | null;
  onRetry?: () => void;
  /** Earlier snapshots to lay out first (stories replaying discovery frames). */
  layoutFrames?: readonly ServiceMapSnapshot[];
  /** CSS height of the canvas (default 640 px), or "fill": the whole map fills the rest of the window and the page never scrolls. */
  height?: number | string;
  /**
   * Called with the service name when "Traces" is clicked in the details of
   * a service. Without it the button is not shown.
   */
  onServiceClick?: (service: string) => void;
  /**
   * Called when "Failing traces" is clicked in the details of a node with
   * failed calls, with the service whose failed traces to show: the node's
   * own service, or for a database, queue or external API the service that
   * calls it most. Without it the button is not shown.
   */
  onServiceErrorsClick?: (service: string) => void;
  /** Called with the service name when "Logs" is clicked. Without it the button is not shown. */
  onServiceLogsClick?: (service: string) => void;
  /** Called with the service name when "Metrics" is clicked. Without it the button is not shown. */
  onServiceMetricsClick?: (service: string) => void;
  /**
   * Where the incremental layout is kept. The live map passes its session's
   * slot, so leaving the tab and coming back keeps every node where it was.
   */
  layoutSlot?: LayoutSlot;
  /**
   * Fetches the selected service's 95th percentile and failing operations.
   * Without it those two read "—" and "Not available".
   */
  loadDetails?: LoadNodeDetails;
  /** The node selected when the map first renders (stories, tests). */
  initialSelectedId?: string | null;
  /** When the map last changed (ms since epoch); default: when `snapshot` last changed. */
  updatedAt?: number | null;
}

/** Smallest height the "fill" mode shrinks the whole map section to. */
export const FILL_MIN_HEIGHT = 420;
/** How often the selected node's extra numbers are fetched again. */
export const DETAILS_REFRESH_MS = 30_000;

/**
 * Height that makes `ref`'s element end exactly at the bottom of the window:
 * the window height minus where the element starts and minus the bottom
 * padding and borders of its ancestors. Re-measured on resize and whenever
 * the element moves (something above it changed height: a wrapping tab bar,
 * late fonts), then corrected once if the page still overflows, so the page
 * never scrolls.
 */
export function useFillHeight(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean
): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof window === "undefined") return;
    const topOf = () => el.getBoundingClientRect().top + window.scrollY;
    let lastTop = Number.NaN;
    const measure = () => {
      const top = topOf();
      lastTop = top;
      let below = 0;
      for (
        let n = el.parentElement;
        n && n !== document.documentElement;
        n = n.parentElement
      ) {
        const cs = getComputedStyle(n);
        below +=
          (parseFloat(cs.paddingBottom) || 0) +
          (parseFloat(cs.borderBottomWidth) || 0);
      }
      setHeight(
        Math.max(FILL_MIN_HEIGHT, Math.floor(window.innerHeight - top - below))
      );
    };
    measure();
    window.addEventListener("resize", measure);
    // The page's own size changes when anything on it does; re-measure only
    // when that moved the element, so the map's own height change (and the
    // overflow correction below) never loops.
    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            if (topOf() !== lastTop) measure();
          })
        : null;
    ro?.observe(document.body);
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [ref, enabled]);
  // Anything the ancestors add that the measure missed (margins, siblings
  // below): shrink by exactly the overflow, once per measured height.
  useLayoutEffect(() => {
    if (!enabled || height === null || typeof window === "undefined") return;
    const overflow = document.documentElement.scrollHeight - window.innerHeight;
    if (overflow > 0 && height - overflow >= FILL_MIN_HEIGHT) {
      setHeight(height - overflow);
    }
  }, [enabled, height]);
  return height;
}

/** When `snapshot` last changed (ms since epoch); null before the first one. */
function useChangedAt(snapshot: ServiceMapSnapshot | null): number | null {
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    setAt(snapshot ? Date.now() : null);
  }, [snapshot]);
  return at;
}

/**
 * The extra numbers of the selected node: fetched when a service is
 * selected, and again every `DETAILS_REFRESH_MS` while it stays selected.
 * The last answer stays on screen during a refresh.
 */
export function useNodeDetails(
  load: LoadNodeDetails | undefined,
  node: SnapshotNode | null
): { details: NodeDetails | null; loading: boolean } {
  const service = node && node.kind === "service" ? node.id : null;
  const basis = node?.latency?.basis ?? "requests";
  const [state, setState] = useState<{
    key: string | null;
    details: NodeDetails | null;
    loading: boolean;
  }>({ key: null, details: null, loading: false });
  const key = load && service !== null ? `${service}\u0000${basis}` : null;
  useEffect(() => {
    if (!load || service === null || key === null) return;
    let cancelled = false;
    const run = () => {
      load({ service, basis }).then(
        (details) => {
          if (!cancelled) setState({ key, details, loading: false });
        },
        () => {
          if (!cancelled) {
            setState((s) =>
              s.key === key
                ? { ...s, loading: false }
                : { key, details: null, loading: false }
            );
          }
        }
      );
    };
    setState((s) =>
      s.key === key ? s : { key, details: null, loading: true }
    );
    run();
    const timer = setInterval(run, DETAILS_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [load, service, basis, key]);
  // An answer for another node is never shown for this one.
  return key !== null && state.key === key
    ? { details: state.details, loading: state.loading }
    : { details: null, loading: key !== null };
}

/** True for a field that takes typed text: Escape there belongs to the field. */
function isTextField(target: EventTarget): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

export function ServiceMapView({
  snapshot,
  onRetry,
  layoutFrames,
  height = 640,
  onServiceClick,
  onServiceErrorsClick,
  onServiceLogsClick,
  onServiceMetricsClick,
  layoutSlot,
  loadDetails,
  initialSelectedId = null,
  updatedAt,
}: ServiceMapViewProps) {
  const layout = useMapLayout(snapshot, layoutFrames, layoutSlot);
  const sectionRef = useRef<HTMLElement>(null);
  const colorMode = useColorMode(sectionRef);
  const fill = height === "fill";
  const fillHeight = useFillHeight(sectionRef, fill);
  const changedAt = useChangedAt(snapshot);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId
  );
  const state = snapshot?.scan.state ?? "idle";
  const starting = state === "idle" || state === "seeding";

  const selected = useMemo(
    () =>
      selectedId === null
        ? null
        : (snapshot?.nodes.find((n) => n.id === selectedId) ?? null),
    [snapshot, selectedId]
  );
  // A selected node that is missing from a snapshot is deselected for good:
  // the details never reopen by themselves when it comes back. Before the
  // first snapshot there is nothing to compare with, so the selection stays.
  if (snapshot && selectedId !== null && !selected) setSelectedId(null);
  const { details, loading } = useNodeDetails(loadDetails, selected);
  const errorsServiceOf = useMemo(
    () => (snapshot ? errorsServices(snapshot) : null),
    [snapshot]
  );
  const close = useCallback(() => setSelectedId(null), []);

  // Escape anywhere in this map closes its details, unless something inside
  // the map already used the key (the legend's help, the Find box) or it was
  // typed in a field.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || !selected) return;
    if (e.isDefaultPrevented() || e.nativeEvent.defaultPrevented) return;
    if (isTextField(e.target)) return;
    e.preventDefault();
    setSelectedId(null);
  };

  let body;
  let showsMap = false;
  // Nodes can be known (getServices) before the hub is chosen: nothing can
  // be placed until then, so keep the placeholder rather than a blank canvas.
  const nothingPlaced =
    !!snapshot && snapshot.nodes.length > 0 && layout.state === null;
  const placeholder =
    "flex h-full items-center justify-center px-6 text-center text-[13px]";
  if (!snapshot || (snapshot.nodes.length === 0 && starting) || nothingPlaced) {
    body = (
      <div
        className={`sm-loading animate-pulse ${placeholder}`}
        style={{ color: COLOR.dim }}
        role="status"
      >
        {LOADING_TEXT}
      </div>
    );
  } else if (snapshot.nodes.length === 0) {
    body = (
      <div
        className={`sm-empty ${placeholder}`}
        style={{ color: COLOR.dim }}
        role="status"
      >
        {EMPTY_TEXT}
      </div>
    );
  } else {
    showsMap = true;
    body = (
      <ServiceMapCanvas
        snapshot={snapshot}
        layout={layout}
        height="100%"
        selectedId={selected ? selected.id : null}
        onSelect={setSelectedId}
        colorMode={colorMode}
      />
    );
  }

  return (
    <section
      ref={sectionRef}
      className="sm-root @container relative flex overflow-hidden"
      style={
        {
          ...MAP_THEME[colorMode],
          ...(fill ? { height: fillHeight ?? FILL_MIN_HEIGHT } : {}),
          background: COLOR.bg,
          color: COLOR.text,
        } as CSSProperties
      }
      aria-label="Service map"
      onKeyDown={onKeyDown}
    >
      <div className="sm-main flex min-w-0 flex-1 flex-col">
        <ServiceMapHeader
          snapshot={snapshot}
          updatedAt={updatedAt === undefined ? changedAt : updatedAt}
        />
        <div
          className={`sm-body relative ${fill ? "min-h-0 flex-1" : ""}`}
          style={{
            borderTop: `1px solid ${COLOR.border}`,
            ...(fill ? {} : { height }),
          }}
        >
          {body}
          <div
            className={`pointer-events-none absolute inset-x-0 z-10 flex px-6 ${showsMap ? "top-[62px]" : "top-4"}`}
          >
            <ServiceMapNotice
              snapshot={snapshot}
              onRetry={onRetry}
              hint={snapshot && !starting ? noCallsHint(snapshot) : null}
            />
          </div>
          {showsMap && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10">
              <Legend snapshot={snapshot} />
            </div>
          )}
        </div>
      </div>
      {snapshot && selected && (
        // The panel's own content never sets the map's height: it scrolls
        // inside this box. On a narrow map it lies over the canvas instead
        // of squeezing it.
        <div
          className="sm-panel relative z-20 max-w-full shrink-0 @max-[760px]:absolute @max-[760px]:inset-y-0 @max-[760px]:right-0"
          style={{ width: PANEL_WIDTH }}
        >
          <div className="absolute inset-0">
            <DetailPanel
              snapshot={snapshot}
              node={selected}
              details={details}
              loading={loading}
              onClose={close}
              onSelect={setSelectedId}
              errorsService={errorsServiceOf?.get(selected.id) ?? null}
              onServiceClick={onServiceClick}
              onServiceErrorsClick={onServiceErrorsClick}
              onServiceLogsClick={onServiceLogsClick}
              onServiceMetricsClick={onServiceMetricsClick}
            />
          </div>
        </div>
      )}
    </section>
  );
}

export interface ServiceMapProps extends UseServiceMapOptions {
  /** CSS height of the canvas (default 640 px), or "fill": the whole map fills the rest of the window and the page never scrolls. */
  height?: number | string;
  /** Called with the service name when "Traces" is clicked in a service's details. */
  onServiceClick?: (service: string) => void;
  /** Called with a service name when "Failing traces" is clicked in a node's details. */
  onServiceErrorsClick?: (service: string) => void;
  /** Called with the service name when "Logs" is clicked in a service's details. */
  onServiceLogsClick?: (service: string) => void;
  /** Called with the service name when "Metrics" is clicked in a service's details. */
  onServiceMetricsClick?: (service: string) => void;
}

const clientIds = new WeakMap<object, number>();
let lastClientId = 0;

/**
 * Names the source a map reads from: the client by identity, or the
 * server and its auth by value. The view starts afresh (no selection) when
 * it changes.
 */
function sourceKey({
  client,
  baseUrl,
  headers,
  token,
}: UseServiceMapOptions): string {
  if (client) {
    let id = clientIds.get(client);
    if (id === undefined) {
      id = ++lastClientId;
      clientIds.set(client, id);
    }
    return `client ${id}`;
  }
  return `server ${stableJson([baseUrl ?? "", headers ?? null, token ?? ""])}`;
}

/** The live Service Map: the tab's shared session rendered by `ServiceMapView`. */
export function ServiceMap({
  height,
  onServiceClick,
  onServiceErrorsClick,
  onServiceLogsClick,
  onServiceMetricsClick,
  ...options
}: ServiceMapProps) {
  const { snapshot, retry, layoutSlot, details } = useServiceMap(options);
  return (
    <ServiceMapView
      key={sourceKey(options)}
      snapshot={snapshot}
      onRetry={retry}
      height={height}
      onServiceClick={onServiceClick}
      onServiceErrorsClick={onServiceErrorsClick}
      onServiceLogsClick={onServiceLogsClick}
      onServiceMetricsClick={onServiceMetricsClick}
      layoutSlot={layoutSlot}
      loadDetails={details}
    />
  );
}
