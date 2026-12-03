/**
 * One node of the Service Map (React Flow custom node): a card.
 *
 *   ● checkout-api      service    status dot, name, kind
 *   REQ       AVG       ERRORS     a label over every number:
 *   9.8/min   25 ms     5.3%       recent requests per minute (calls, for a
 *                                  database, queue or external API), recent
 *                                  average response time, share of recent
 *                                  calls that failed
 *
 * Every card has the same size whatever the node's kind or traffic, so the
 * layout never depends on load. The dot is green when the node is healthy,
 * red when its recent calls fail (at least 5 % and at least 3), amber when
 * at least 5 % fail but fewer than 3 calls, grey when there were no recent
 * calls or no timing yet. The error share takes the dot's colour (plain
 * below 5 %, greyed at 0 %); a failing card also gets a red border. A node
 * whose calls take clearly longer than usual shows its average in amber.
 *
 * Clicking a card selects it: it gets a bright border, everything that is
 * not connected to it is dimmed, and the details panel opens. A node with no
 * traffic in the past 60 min is dimmed too.
 *
 * Below `CARD_DETAIL_MIN_ZOOM` the card shows only its dot and a larger name,
 * so the map stays readable when zoomed out.
 *
 * Every card is a keyboard button: it takes focus, and Enter or Space
 * selects it like a click does (through `NodeSelectContext`).
 */
import { createContext, memo, useContext, type KeyboardEvent } from "react";
import {
  Handle,
  Position,
  useStore,
  type Node,
  type NodeProps,
  type ReactFlowState,
} from "@xyflow/react";
import type { NodeKind, NodeLatency } from "../engine/types.js";
import { cardDetailVisible } from "../layout/viewport.js";
import {
  AVG_LABEL,
  cardSummary,
  cardText,
  ERRORS_LABEL,
  MEASURE_LONG_TEXT,
  RATE_NOUN,
  RECENT,
  type Tone,
} from "./card-text.js";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  COLOR,
  DIM_OPACITY,
  KIND_TEXT,
  STATUS_COLOR,
} from "./edge-style.js";

export interface ServiceNodeData extends Record<string, unknown> {
  /** Display name (service name, or "postgres · orders" for a virtual node). */
  label: string;
  kind: NodeKind;
  spans: number;
  errorRate: number;
  active: boolean;
  /** Recent timing; null until the first latency aggregate answers. */
  latency: NodeLatency | null;
  hub: boolean;
  /** The selected node: bright border, its details are open. */
  selected: boolean;
  /** Out of focus: not connected to the selected node, or filtered out. */
  dimmed: boolean;
  /** In the "Not connected to the map yet" tray. */
  inTray: boolean;
}

export type ServiceFlowNode = Node<ServiceNodeData, "service">;

/** The canvas's handler for selecting a node (click, Enter or Space). */
export const NodeSelectContext = createContext<
  ((id: string) => void) | undefined
>(undefined);

const selectDetail = (s: ReactFlowState) => cardDetailVisible(s.transform[2]);

export const TONE_COLOR: Record<Tone, string> = {
  default: COLOR.text,
  dim: COLOR.dim,
  warning: COLOR.warning,
  danger: COLOR.danger,
};

function ServiceNodeImpl({ id, data }: NodeProps<ServiceFlowNode>) {
  const detail = useStore(selectDetail);
  const onSelect = useContext(NodeSelectContext);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    onSelect?.(id);
  };
  const text = cardText(data.latency, data.active, data.kind);
  const statusColor = STATUS_COLOR[text.status];
  const basis = data.latency?.basis ?? "requests";
  const failing = text.status === "failing";
  const classes = [
    "sm-node nokey relative box-border flex cursor-pointer flex-col rounded-lg text-left transition-[border-color,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400",
    `sm-kind-${data.kind}`,
    `sm-status-${text.status}`,
    data.hub ? "sm-hub" : "",
    data.selected ? "sm-selected" : "",
    data.dimmed ? "sm-out-of-focus" : "",
    data.active ? "" : "sm-dim",
  ]
    .filter(Boolean)
    .join(" ");
  // A 1 px border, 1.5 px when selected: drawn as an inset shadow, so the
  // card's content never shifts between the two.
  const border = data.selected
    ? `inset 0 0 0 1.5px color-mix(in srgb, ${COLOR.text} 55%, transparent)`
    : `inset 0 0 0 1px ${
        failing
          ? `color-mix(in srgb, ${COLOR.danger} 50%, transparent)`
          : COLOR.cardBorder
      }`;

  // The card fades over a backing in the canvas colour, so a dimmed card
  // still hides the lines that pass behind it.
  return (
    <div
      className="sm-node-wrap rounded-lg"
      style={{ width: CARD_WIDTH, height: CARD_HEIGHT, background: COLOR.bg }}
    >
      <div
        className={classes}
        style={{
          width: CARD_WIDTH,
          height: CARD_HEIGHT,
          padding: "10px 12px",
          gap: 8,
          background: COLOR.surface,
          boxShadow: border,
          color: COLOR.text,
          opacity: data.dimmed || !data.active ? DIM_OPACITY : 1,
        }}
        data-testid={`sm-node-${data.label}`}
        data-active={data.active ? "true" : "false"}
        data-status={text.status}
        data-selected={data.selected ? "true" : "false"}
        role="button"
        tabIndex={0}
        aria-pressed={data.selected}
        aria-label={`${cardSummary(data)}: ${data.selected ? "hide" : "show"} details`}
        onKeyDown={onKeyDown}
      >
        {detail ? (
          <>
            <div className="flex h-4 w-full items-center gap-2">
              <StatusDot color={statusColor} />
              <span
                className="sm-label min-w-0 flex-1 truncate text-[13px] leading-4 font-medium"
                title={data.label}
              >
                {data.label}
              </span>
              <span
                className="sm-kind shrink-0 text-[11px] leading-4"
                style={{ color: COLOR.dim }}
              >
                {KIND_TEXT[data.kind]}
              </span>
            </div>
            <div className="sm-stats flex w-full gap-1">
              <Stat
                name="sm-rate"
                label={text.rate.label}
                value={text.rate.value}
                title={`${RATE_NOUN[basis]} per minute, ${RECENT}`}
              />
              <Stat
                name="sm-avg"
                label={AVG_LABEL}
                value={text.avg}
                title={
                  text.slow && text.usual
                    ? `slower than usual (${text.usual}): ${MEASURE_LONG_TEXT[basis]}, ${RECENT}`
                    : `${MEASURE_LONG_TEXT[basis]}, ${RECENT}`
                }
                color={text.slow ? COLOR.warning : undefined}
              />
              <Stat
                name="sm-errors"
                label={ERRORS_LABEL}
                value={text.errors}
                title={`share of calls that failed, ${RECENT}`}
                color={TONE_COLOR[text.errorsTone]}
              />
            </div>
          </>
        ) : (
          <div className="flex h-full items-center gap-2.5">
            <StatusDot color={statusColor} size={14} />
            <span className="sm-label min-w-0 truncate text-[24px] leading-7 font-medium">
              {data.label}
            </span>
          </div>
        )}
        <Handle
          type="target"
          position={Position.Left}
          isConnectable={false}
          className="sm-handle"
          style={{ opacity: 0, left: 0, border: 0, width: 1, height: 1 }}
        />
        <Handle
          type="source"
          position={Position.Right}
          isConnectable={false}
          className="sm-handle"
          style={{ opacity: 0, right: 0, border: 0, width: 1, height: 1 }}
        />
      </div>
    </div>
  );
}

/**
 * One labelled number of a card: a small label in capitals over the value.
 * `name` is the class of the value, so tests and styles can reach it.
 */
function Stat({
  name,
  label,
  value,
  title,
  color,
}: {
  name: string;
  label: string;
  value: string;
  title: string;
  color?: string;
}) {
  return (
    <div className="sm-stat flex min-w-0 flex-1 flex-col gap-0.5" title={title}>
      <span
        className="sm-stat-label truncate text-[10px] leading-3 font-medium tracking-[0.5px]"
        style={{ color: COLOR.dim }}
      >
        {label}
      </span>
      <span
        className={`${name} truncate text-[13px] leading-4 font-medium tabular-nums`}
        style={color ? { color } : undefined}
      >
        {value}
      </span>
    </div>
  );
}

export function StatusDot({
  color,
  size = 7,
}: {
  color: string;
  size?: number;
}) {
  return (
    <span
      className="sm-status inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, background: color }}
      aria-hidden="true"
    />
  );
}

export const ServiceNode = memo(ServiceNodeImpl);
