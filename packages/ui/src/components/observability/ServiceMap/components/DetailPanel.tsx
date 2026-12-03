/**
 * The details panel of the Service Map: opens beside the canvas when a card
 * is selected and says, top to bottom,
 *
 * - which node it is, its state in one line, and where to look next
 *   (failing traces or traces, logs, metrics);
 * - its numbers: the card's three plus the 95th percentile;
 * - its error rate over the past 60 min against the 5 % line;
 * - what it calls and what calls it (click a row to move to that node);
 * - for a service, the operations with failed calls.
 *
 * The card's numbers come from the snapshot. The 95th percentile and the
 * failing operations are fetched for the selected node only (`details`).
 */
import type { ReactNode } from "react";
import { FAILING_ERROR_RATE } from "../engine/config.js";
import type { NodeDetails } from "../engine/details.js";
import type {
  ServiceMapSnapshot,
  SnapshotEdge,
  SnapshotNode,
} from "../engine/types.js";
import {
  AVG_LABEL,
  cardText,
  ERRORS_LABEL,
  MEASURE_LONG_TEXT,
  RATE_NOUN,
  RECENT,
  statusLine,
  type Tone,
} from "./card-text.js";
import {
  COLOR,
  edgeTone,
  formatCount,
  formatDuration,
  formatPercent,
  KIND_TEXT,
  STATUS_COLOR,
  type EdgeTone,
} from "./edge-style.js";
import {
  ActivityIcon,
  ChartColumnIcon,
  CloseIcon,
  ScrollTextIcon,
} from "./icons.js";
import { StatusDot, TONE_COLOR } from "./ServiceNode.js";

/** Panel width (px), its left border included. */
export const PANEL_WIDTH = 336;
/** Width of the panel's content: the panel minus its 20 px side padding. */
const CONTENT_WIDTH = PANEL_WIDTH - 40;
const CHART_HEIGHT = 48;

const LINE_TONE_COLOR = {
  success: COLOR.success,
  warning: COLOR.warning,
  danger: COLOR.danger,
  dim: COLOR.dim,
} as const;

const SHARE_COLOR: Record<EdgeTone, string> = {
  neutral: COLOR.muted,
  warn: COLOR.warning,
  failing: COLOR.danger,
};

/** "1 call", "241 calls", "1.6k calls". */
export function callsText(calls: number): string {
  return `${formatCount(calls)} ${Math.round(calls) === 1 ? "call" : "calls"}`;
}

export interface NeighbourRow {
  id: string;
  label: string;
  calls: number;
  /** The neighbour's own recent average, or null when unknown. */
  avgMs: number | null;
  /** Share of the calls that failed, or null when none did. */
  failed: string | null;
  tone: EdgeTone;
}

function neighbourRows(
  snapshot: ServiceMapSnapshot,
  edges: readonly SnapshotEdge[],
  other: (e: SnapshotEdge) => string
): NeighbourRow[] {
  const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
  return edges
    .map((e) => {
      const node = byId.get(other(e));
      return {
        id: other(e),
        label: node?.label ?? other(e),
        calls: e.calls,
        avgMs: node?.latency?.currentMs ?? null,
        failed:
          e.errors >= 1 && e.calls > 0
            ? formatPercent(e.errors / e.calls)
            : null,
        tone: edgeTone(e, null),
      };
    })
    .sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label));
}

/** What the node calls, most calls first (no self-calls). */
export function callsTo(
  snapshot: ServiceMapSnapshot,
  nodeId: string
): NeighbourRow[] {
  return neighbourRows(
    snapshot,
    snapshot.edges.filter((e) => e.source === nodeId && e.target !== nodeId),
    (e) => e.target
  );
}

/** What calls the node, most calls first (no self-calls). */
export function calledBy(
  snapshot: ServiceMapSnapshot,
  nodeId: string
): NeighbourRow[] {
  return neighbourRows(
    snapshot,
    snapshot.edges.filter((e) => e.target === nodeId && e.source !== nodeId),
    (e) => e.source
  );
}

export interface ErrorRateShape {
  /** SVG path of the line; "" when no bucket had calls. */
  path: string;
  /** y of the threshold line. */
  thresholdY: number;
  /** Centre of the newest point, or null when there is none. */
  last: { x: number; y: number } | null;
  /** Highest rate in the window (0..1). */
  peak: number;
}

/**
 * Geometry of the error-rate chart: one point per 5-minute bucket, joined
 * across buckets without calls. The scale starts at 0 and ends a little
 * above the highest rate, never below twice the threshold, so the 5 % line
 * sits in the lower half and a failing service rises clearly above it.
 */
export function errorRateShape(
  rates: readonly (number | null)[],
  width: number,
  height: number,
  threshold: number = FAILING_ERROR_RATE
): ErrorRateShape {
  const n = rates.length;
  let peak = 0;
  for (const r of rates) if (r !== null && r > peak) peak = r;
  const top = Math.max(peak * 1.1, threshold * 2);
  const pad = 3;
  const x = (i: number) =>
    n <= 1 ? width - pad : (i / (n - 1)) * (width - pad);
  const y = (v: number) => round(height - (v / top) * (height - pad));
  let path = "";
  let last: { x: number; y: number } | null = null;
  for (let i = 0; i < n; i++) {
    const r = rates[i];
    if (r === null || r === undefined) continue;
    const p = { x: round(x(i)), y: y(r) };
    path += `${path ? "L" : "M"}${p.x} ${p.y}`;
    last = p;
  }
  // A lone point: a visible dot's worth of line.
  if (path && !path.includes("L")) path += "h0.01";
  return { path, thresholdY: y(threshold), last, peak };
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}

export interface DetailPanelProps {
  snapshot: ServiceMapSnapshot;
  node: SnapshotNode;
  /** The fetched extras; null while loading or when there are none. */
  details: NodeDetails | null;
  /** True while the extras are being fetched for the first time. */
  loading?: boolean;
  onClose(): void;
  /** Called with a neighbour's id when its row is clicked. */
  onSelect(id: string): void;
  /**
   * The service whose failed traces "Failing traces" opens: the node itself
   * for a service, the service that calls it most otherwise.
   */
  errorsService?: string | null;
  onServiceClick?: (service: string) => void;
  onServiceErrorsClick?: (service: string) => void;
  onServiceLogsClick?: (service: string) => void;
  onServiceMetricsClick?: (service: string) => void;
}

export function DetailPanel({
  snapshot,
  node,
  details,
  loading = false,
  onClose,
  onSelect,
  errorsService = null,
  onServiceClick,
  onServiceErrorsClick,
  onServiceLogsClick,
  onServiceMetricsClick,
}: DetailPanelProps) {
  const text = cardText(node.latency, node.active, node.kind);
  const line = statusLine(node.latency, node.active);
  const basis = node.latency?.basis ?? "requests";
  const isService = node.kind === "service";
  const hasErrors = text.status === "failing" || text.status === "warn";
  const out = callsTo(snapshot, node.id);
  const inn = calledBy(snapshot, node.id);

  const actions: ReactNode[] = [];
  if (hasErrors && onServiceErrorsClick && errorsService) {
    actions.push(
      <Action
        key="errors"
        primary
        icon={<ActivityIcon size={13} color={COLOR.icon} />}
        label="Failing traces"
        title={
          errorsService === node.id
            ? `Traces of ${node.label} with a failed span, past 60 min`
            : `Traces of ${errorsService} (its top caller) with a failed span, past 60 min`
        }
        onClick={() => onServiceErrorsClick(errorsService)}
      />
    );
  } else if (isService && onServiceClick) {
    actions.push(
      <Action
        key="traces"
        primary
        icon={<ActivityIcon size={13} color={COLOR.icon} />}
        label="Traces"
        onClick={() => onServiceClick(node.id)}
      />
    );
  }
  if (isService && onServiceLogsClick) {
    actions.push(
      <Action
        key="logs"
        icon={<ScrollTextIcon size={13} color={COLOR.dim} />}
        label="Logs"
        onClick={() => onServiceLogsClick(node.id)}
      />
    );
  }
  if (isService && onServiceMetricsClick) {
    actions.push(
      <Action
        key="metrics"
        icon={<ChartColumnIcon size={13} color={COLOR.dim} />}
        label="Metrics"
        onClick={() => onServiceMetricsClick(node.id)}
      />
    );
  }

  const p95 =
    details?.p95Ms !== null && details?.p95Ms !== undefined
      ? formatDuration(details.p95Ms)
      : "—";
  const p95Title = !isService
    ? "95th percentile: not measured for a database, queue or external API"
    : loading
      ? "95th percentile: loading…"
      : `95th percentile response time, ${RECENT}`;

  return (
    <aside
      className="sm-panel-details flex h-full shrink-0 flex-col gap-[18px] overflow-y-auto px-5 py-4"
      style={{
        width: PANEL_WIDTH,
        background: COLOR.bg,
        boxShadow: `inset 1px 0 0 ${COLOR.border}`,
        color: COLOR.text,
      }}
      aria-label={`Details of ${node.label}`}
      data-testid="sm-details-panel"
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <StatusDot color={STATUS_COLOR[text.status]} size={8} />
          <h3
            className="min-w-0 flex-1 truncate text-[15px] leading-[18px] font-semibold"
            title={node.label}
          >
            {node.label}
          </h3>
          <span
            className="shrink-0 text-[11.5px] leading-[14px]"
            style={{ color: COLOR.dim }}
          >
            {KIND_TEXT[node.kind]}
          </span>
          <button
            type="button"
            aria-label="Close details"
            onClick={onClose}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] hover:bg-white/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          >
            <CloseIcon size={14} color={COLOR.icon} />
          </button>
        </div>
        <p
          className="sm-status-line text-[12.5px] leading-[15px]"
          style={{ color: COLOR.muted }}
        >
          <span
            className="font-medium"
            style={{ color: LINE_TONE_COLOR[line.tone] }}
          >
            {line.state}
          </span>
          {` · ${line.detail}`}
        </p>
        {actions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {actions}
          </div>
        )}
      </div>

      <div className="flex gap-2">
        <PanelStat
          label={text.rate.label}
          value={text.rate.value}
          title={`${RATE_NOUN[basis]} per minute, ${RECENT}`}
        />
        <PanelStat
          label={AVG_LABEL}
          value={text.avg}
          title={
            text.slow && text.usual
              ? `slower than usual (${text.usual}): ${MEASURE_LONG_TEXT[basis]}, ${RECENT}`
              : `${MEASURE_LONG_TEXT[basis]}, ${RECENT}`
          }
          color={text.slow ? COLOR.warning : undefined}
        />
        <PanelStat label="P95" value={p95} title={p95Title} name="sm-p95" />
        <PanelStat
          label={ERRORS_LABEL}
          value={text.errors}
          title={`share of calls that failed, ${RECENT}`}
          color={TONE_COLOR[text.errorsTone]}
        />
      </div>

      <ErrorRateChart
        rates={node.latency?.errorRates ?? []}
        tone={text.errorsTone}
      />

      <Section
        title="CALLS TO"
        meta={`${out.length} ${out.length === 1 ? "dependency" : "dependencies"}`}
        name="sm-calls-to"
      >
        {out.length === 0 ? (
          <Empty>No outgoing calls in this window</Empty>
        ) : (
          out.map((r) => (
            <Row
              key={r.id}
              name={r.label}
              onClick={() => onSelect(r.id)}
              title={`${r.label}: ${callsText(r.calls)} from ${node.label} in the past 60 min${r.avgMs === null ? "" : `; its average response time is ${formatDuration(r.avgMs)}`}`}
            >
              <Val>
                {callsText(r.calls)}
                {r.avgMs === null ? "" : ` · ${formatDuration(r.avgMs)}`}
              </Val>
              {r.failed && <Val color={SHARE_COLOR[r.tone]}>· {r.failed}</Val>}
            </Row>
          ))
        )}
      </Section>

      <Section title="CALLED BY" meta={String(inn.length)} name="sm-called-by">
        {inn.length === 0 ? (
          <Empty>No instrumented callers in this window</Empty>
        ) : (
          inn.map((r) => (
            <Row
              key={r.id}
              name={r.label}
              onClick={() => onSelect(r.id)}
              title={`${r.label}: ${callsText(r.calls)} to ${node.label} in the past 60 min`}
            >
              <Val>{callsText(r.calls)}</Val>
              {r.failed && <Val color={SHARE_COLOR[r.tone]}>· {r.failed}</Val>}
            </Row>
          ))
        )}
      </Section>

      {isService && (
        <Section
          title="FAILING OPERATIONS"
          meta="past 60 min"
          name="sm-operations"
        >
          {!details?.operations ? (
            <Empty>{loading ? "Loading…" : "Not available"}</Empty>
          ) : details.operations.length === 0 ? (
            <Empty>No failed operations in this window</Empty>
          ) : (
            details.operations.map((op) => (
              <Row key={op.name} name={op.name} title={op.name}>
                <Val>{callsText(op.calls)}</Val>
                <Val color={COLOR.danger}>
                  · {formatPercent(op.calls > 0 ? op.errors / op.calls : 0)}
                </Val>
              </Row>
            ))
          )}
        </Section>
      )}
    </aside>
  );
}

function Action({
  icon,
  label,
  title,
  primary = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  title?: string;
  primary?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] leading-[15px] font-medium hover:brightness-125 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
      style={
        primary
          ? {
              background: COLOR.surface,
              boxShadow: `inset 0 0 0 1px ${COLOR.border}`,
              color: COLOR.text,
            }
          : { color: COLOR.muted }
      }
    >
      {icon}
      {label}
    </button>
  );
}

function PanelStat({
  label,
  value,
  title,
  color,
  name,
}: {
  label: string;
  value: string;
  title: string;
  color?: string;
  name?: string;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-[3px]" title={title}>
      <span
        className="truncate text-[10px] leading-3 font-medium tracking-[0.5px]"
        style={{ color: COLOR.dim }}
      >
        {label}
      </span>
      <span
        className={`${name ?? ""} truncate text-[15px] leading-[18px] font-medium tabular-nums`}
        style={color ? { color } : undefined}
      >
        {value}
      </span>
    </div>
  );
}

function SectionTitle({ title, meta }: { title: string; meta: string }) {
  return (
    <div
      className="flex items-center justify-between gap-2 text-[11px] leading-[13px]"
      style={{ color: COLOR.dim }}
    >
      <h4 className="font-semibold tracking-[0.6px]">{title}</h4>
      <span className="truncate">{meta}</span>
    </div>
  );
}

function Section({
  title,
  meta,
  name,
  children,
}: {
  title: string;
  meta: string;
  name: string;
  children: ReactNode;
}) {
  return (
    <section className={`${name} flex flex-col gap-1`}>
      <SectionTitle title={title} meta={meta} />
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <p
      className="pt-0.5 text-[12.5px] leading-[15px]"
      style={{ color: COLOR.dim }}
    >
      {children}
    </p>
  );
}

function Row({
  name,
  title,
  onClick,
  children,
}: {
  name: string;
  title?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  const content = (
    <>
      <span className="min-w-0 truncate text-[12.5px] leading-[15px]">
        {name}
      </span>
      <span className="flex shrink-0 items-center gap-1 tabular-nums">
        {children}
      </span>
    </>
  );
  const cls =
    "sm-row flex w-full items-center justify-between gap-3 py-1.5 text-left";
  return onClick ? (
    <button
      type="button"
      className={`${cls} rounded-sm hover:brightness-125 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400`}
      title={title}
      onClick={onClick}
    >
      {content}
    </button>
  ) : (
    <div className={cls} title={title}>
      {content}
    </div>
  );
}

function Val({ color, children }: { color?: string; children: ReactNode }) {
  return (
    <span
      className="text-[12px] leading-[15px]"
      style={{ color: color ?? COLOR.muted }}
    >
      {children}
    </span>
  );
}

const CHART_TONE: Record<Tone, string> = {
  default: COLOR.muted,
  dim: COLOR.dim,
  warning: COLOR.warning,
  danger: COLOR.danger,
};

function ErrorRateChart({
  rates,
  tone,
}: {
  rates: readonly (number | null)[];
  tone: Tone;
}) {
  const shape = errorRateShape(rates, CONTENT_WIDTH, CHART_HEIGHT);
  const color = CHART_TONE[tone];
  const threshold = `${Math.round(FAILING_ERROR_RATE * 100)}%`;
  return (
    <section className="sm-error-rate flex flex-col gap-2.5">
      <SectionTitle
        title="ERROR RATE"
        meta={`past 60 min · ${threshold} threshold`}
      />
      <div
        className="relative"
        style={{ height: CHART_HEIGHT }}
        role="img"
        aria-label={
          shape.path
            ? `Error rate over the past 60 min, highest ${formatPercent(shape.peak)}; the line marks ${threshold}`
            : "No calls in the past 60 min"
        }
      >
        {shape.path ? (
          <svg
            width={CONTENT_WIDTH}
            height={CHART_HEIGHT}
            viewBox={`0 0 ${CONTENT_WIDTH} ${CHART_HEIGHT}`}
            className="block overflow-visible"
            aria-hidden="true"
          >
            <line
              x1={0}
              x2={CONTENT_WIDTH}
              y1={shape.thresholdY}
              y2={shape.thresholdY}
              style={{ stroke: COLOR.border }}
              strokeWidth={1}
            />
            <path
              d={shape.path}
              fill="none"
              style={{ stroke: color }}
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {shape.last && (
              <circle
                cx={shape.last.x}
                cy={shape.last.y}
                r={3}
                style={{ fill: color }}
              />
            )}
          </svg>
        ) : (
          <p
            className="flex h-full items-center text-[12.5px]"
            style={{ color: COLOR.dim }}
          >
            No calls in the past 60 min
          </p>
        )}
      </div>
      <div
        className="flex justify-between text-[10.5px] leading-[13px]"
        style={{ color: COLOR.dim }}
      >
        <span>60 min ago</span>
        <span>now</span>
      </div>
    </section>
  );
}
