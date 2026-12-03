/**
 * Legend of the Service Map, laid over the bottom of the canvas: what the
 * dot colours mean, what the lines mean, and a "How these
 * numbers are calculated" panel with every window and rule in plain words
 * plus the scan's own figures (spans read, coverage, skipped rows).
 *
 * The three dot states and the line entries are always listed. Two states
 * the map can also show are listed only while a card shows them: a slower
 * than usual average, and a node with no recent calls.
 */
import { useEffect, useId, useRef, useState } from "react";
import {
  FAILING_ERROR_RATE,
  FAILING_MIN_ERRORS,
  M_MS,
  SLOW_MIN_DELTA_MS,
  SLOW_RATIO,
} from "../engine/config.js";
import type { ServiceMapSnapshot } from "../engine/types.js";
import { cardText, RECENT } from "./card-text.js";
import {
  COLOR,
  EDGE_FAILING_MIN_ERRORS,
  EDGE_FAILING_RATE,
} from "./edge-style.js";
import { HelpIcon } from "./icons.js";
import { detailLines } from "./ServiceMapHeader.js";

/** The states beyond the always-listed ones that the legend has to explain. */
export interface LegendContent {
  /** At least one card shows a slower-than-usual average. */
  slow: boolean;
  /** At least one card has a grey dot (no recent calls, no timing, no traffic). */
  quiet: boolean;
}

const NOTHING_EXTRA: LegendContent = { slow: false, quiet: false };

/** Which optional entries this snapshot needs. */
export function legendContent(s: ServiceMapSnapshot): LegendContent {
  let slow = false;
  let quiet = false;
  for (const n of s.nodes) {
    const t = cardText(n.latency, n.active, n.kind);
    if (t.slow) slow = true;
    if (t.status === "idle" || t.status === "unknown") quiet = true;
  }
  return { slow, quiet };
}

const percent = (rate: number) => `${Math.round(rate * 100)}%`;
/** Every number below comes from the constants the map itself uses. */
const PERCENT = percent(FAILING_ERROR_RATE);
const MIN_FAILED = FAILING_MIN_ERRORS;
const EDGE_PERCENT = percent(EDGE_FAILING_RATE);
const EDGE_MIN_FAILED = EDGE_FAILING_MIN_ERRORS;
const WINDOW = `past ${Math.round(M_MS / 60_000)} min`;

export const LEGEND_TEXT = {
  healthy: "Healthy",
  failing: `Failing · ${PERCENT} or more of calls failed, at least ${MIN_FAILED}`,
  warn: `Errors, but fewer than ${MIN_FAILED} failed calls`,
  quiet: "No recent calls",
  slow: "Slower than usual",
  calls: "Calls · thicker = more",
  inferred: "Inferred from the caller",
  help: "How these numbers are calculated",
} as const;

/** The "How these numbers are calculated" panel, in plain words. */
export const HELP_SECTIONS: readonly {
  title: string;
  lines: readonly string[];
}[] = [
  {
    title: `Cards · ${RECENT}`,
    lines: [
      "REQ: requests a service received per minute (its server and consumer spans). CALLS: for a database, queue or external API, the calls services made to it; for a service that receives no requests, the calls it made.",
      `AVG: average response time of those requests or calls. It turns amber when it is at least ${SLOW_RATIO} times the usual average of the ${WINDOW}, and at least ${SLOW_MIN_DELTA_MS} ms slower.`,
      "ERRORS: share of those requests or calls that failed.",
      `Red dot: ${PERCENT} or more failed, and at least ${MIN_FAILED} failed calls. Amber dot: ${PERCENT} or more failed, but fewer than ${MIN_FAILED} failed calls. Grey dot: no calls in the ${RECENT}.`,
    ],
  },
  {
    title: `Lines · ${WINDOW}`,
    lines: [
      "A line shows who calls whom; the arrow points at the service that is called. A thicker line carries more calls.",
      "Select a card to see the numbers of each of its connections: the calls, their average response time and the share that failed.",
      "A solid line is counted from traces that pass through both services. A dashed line is inferred from the caller's outgoing spans (database, queue and external API calls).",
      `A line is red when ${EDGE_PERCENT} or more of its calls failed and at least ${EDGE_MIN_FAILED} failed, or when the card it points to is red. It is amber when ${EDGE_PERCENT} or more failed but fewer than ${EDGE_MIN_FAILED}, or when the card it points to is amber. Otherwise it is grey.`,
    ],
  },
];

function Dot({ color }: { color: string }) {
  return (
    <span
      className="inline-block h-[7px] w-[7px] shrink-0 rounded-full"
      style={{ background: color }}
      aria-hidden="true"
    />
  );
}

const ITEM = "flex shrink-0 items-center gap-[7px]";
const ROW = "flex flex-wrap items-center gap-x-[18px] gap-y-1";

function HelpToggle({ snapshot }: { snapshot?: ServiceMapSnapshot | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!open) return;
    // Escape closes the panel first. The listener runs in the capture phase,
    // before the map's own key handling; marking an Escape pressed inside
    // this map as used keeps it from also closing the details beside it.
    // Pressed elsewhere on the page, it closes the panel and goes on as usual.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      setOpen(false);
      const map = root.current?.closest(".sm-root") ?? root.current;
      if (map && e.target instanceof Node && map.contains(e.target)) {
        e.preventDefault();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);
  return (
    <li ref={root} className="relative shrink-0" data-legend="help">
      <button
        type="button"
        data-testid="sm-details-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="pointer-events-auto flex items-center gap-[5px] rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
        style={{ color: COLOR.muted }}
      >
        <HelpIcon size={13} color={COLOR.dim} />
        {LEGEND_TEXT.help}
      </button>
      {open && (
        <div
          id={id}
          data-testid="sm-details"
          role="region"
          aria-label={LEGEND_TEXT.help}
          className="pointer-events-auto absolute bottom-full left-0 z-30 mb-2 flex max-h-[min(70vh,520px)] w-[420px] max-w-[calc(100vw-48px)] flex-col gap-3 overflow-auto rounded-lg p-4 text-[12px] leading-[18px] shadow-xl"
          style={{
            background: COLOR.surface,
            boxShadow: `0 0 0 1px ${COLOR.border}, 0 12px 32px rgb(0 0 0 / 0.4)`,
            color: COLOR.muted,
          }}
        >
          {HELP_SECTIONS.map((sec) => (
            <section key={sec.title} className="flex flex-col gap-1.5">
              <h3
                className="text-[11px] font-semibold tracking-[0.6px] uppercase"
                style={{ color: COLOR.dim }}
              >
                {sec.title}
              </h3>
              {sec.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </section>
          ))}
          {snapshot && (
            <section className="flex flex-col gap-1.5">
              <h3
                className="text-[11px] font-semibold tracking-[0.6px] uppercase"
                style={{ color: COLOR.dim }}
              >
                This map
              </h3>
              <ul className="flex flex-col gap-1 tabular-nums">
                {detailLines(snapshot).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </li>
  );
}

export interface LegendProps {
  /** The map on screen: decides the optional entries and fills the help panel. */
  snapshot?: ServiceMapSnapshot | null;
}

export function Legend({ snapshot }: LegendProps = {}) {
  const extra = snapshot ? legendContent(snapshot) : NOTHING_EXTRA;
  return (
    <div
      className="sm-legend pointer-events-none flex flex-col gap-1.5 px-6 py-3 text-[11.5px] leading-[14px]"
      style={{ color: COLOR.dim }}
    >
      <ul className={ROW} aria-label="Legend: card states">
        <li className={ITEM} data-legend="ok">
          <Dot color={COLOR.success} />
          {LEGEND_TEXT.healthy}
        </li>
        <li className={ITEM} data-legend="failing">
          <Dot color={COLOR.danger} />
          {LEGEND_TEXT.failing}
        </li>
        <li className={ITEM} data-legend="warn">
          <Dot color={COLOR.warning} />
          {LEGEND_TEXT.warn}
        </li>
        {extra.quiet && (
          <li className={ITEM} data-legend="quiet">
            <Dot color={COLOR.dim} />
            {LEGEND_TEXT.quiet}
          </li>
        )}
        {extra.slow && (
          <li className={ITEM} data-legend="slow">
            <span
              className="text-[10px] font-medium tracking-[0.5px]"
              style={{ color: COLOR.warning }}
              aria-hidden="true"
            >
              AVG
            </span>
            {LEGEND_TEXT.slow}
          </li>
        )}
      </ul>
      <ul className={ROW} aria-label="Legend: lines">
        <li className={ITEM} data-legend="edges">
          <span
            className="inline-block h-0.5 w-[18px]"
            style={{ background: COLOR.dim }}
            aria-hidden="true"
          />
          {LEGEND_TEXT.calls}
        </li>
        <li className={ITEM} data-legend="inferred">
          <span className="flex items-center gap-[3px]" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="inline-block h-0.5 w-1"
                style={{ background: COLOR.dim }}
              />
            ))}
          </span>
          {LEGEND_TEXT.inferred}
        </li>
        <HelpToggle snapshot={snapshot} />
      </ul>
    </div>
  );
}
