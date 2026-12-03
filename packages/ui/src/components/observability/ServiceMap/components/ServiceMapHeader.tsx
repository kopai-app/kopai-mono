/**
 * Service Map header and notice (R2-1, R2-4, Q11, Q16, PR §5.4): the title
 * with a plain status line (state, node count, how fresh the map is), and a
 * one-line notice for the last error (Retry), the incomplete warning or a
 * hint. The scan's own figures (spans, coverage,
 * delay, every diagnostics counter) are `detailLines`, shown by the legend's
 * "How these numbers are calculated" panel.
 */
import { useEffect, useState } from "react";
import { DELAY_MS, EDGE_CAP, NODE_CAP, POLL_MS } from "../engine/config.js";
import { formatCoverage } from "../engine/engine.js";
import type { ServiceMapSnapshot, StopReason } from "../engine/types.js";
import { COLOR } from "./edge-style.js";

const n = (v: number) => v.toLocaleString("en-US");
const secs = (ms: number) => n(Math.max(1, Math.round(ms / 1000)));

/** Why the scan did not read the whole window, in plain words. */
const PARTIAL_WHY: Partial<Record<StopReason, string>> = {
  budget: "request limit reached",
  error: "a request failed",
};

function partialWhy(s: ServiceMapSnapshot): string | null {
  const { stopReason } = s.scan;
  return (stopReason && PARTIAL_WHY[stopReason]) || null;
}

/** "4 s", "2 min": how long ago, rounded down. */
export function agoText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
}

/** How many nodes are services (not databases, queues or external APIs). */
function servicesText(s: ServiceMapSnapshot): string {
  const count = s.nodes.filter((node) => node.kind === "service").length;
  return `${n(count)} ${count === 1 ? "service" : "services"}`;
}

/** The scan state in words, as the status line starts. */
const STATE_TEXT = {
  starting: "Looking for spans…",
  scanning: "Reading older spans…",
  probing: "Checking unconnected services…",
  catchingUp: "Catching up",
  live: "Live",
  paused: "Paused while the tab is hidden",
} as const;

/**
 * The status line beside the title, as its pieces (joined with " · "):
 * "Live · 10 services · updated 4 s ago · refreshes every 10 s", "Catching
 * up · 42 s behind · 10 services", "Reading older spans… · covers 6 of 60
 * min · 10 services" … Empty when the scan failed (the notice says so).
 * `updatedAgoMs`: how long ago the map last changed, when known.
 */
export function statusParts(
  s: ServiceMapSnapshot,
  updatedAgoMs: number | null = null
): string[] {
  const { state, behindMs } = s.scan;
  const services = s.nodes.length > 0 ? servicesText(s) : null;
  const keep = (parts: (string | null)[]) =>
    parts.filter((p): p is string => !!p);
  switch (state) {
    case "idle":
    case "seeding":
      return keep([STATE_TEXT.starting, services]);
    case "scanning":
      return keep([STATE_TEXT.scanning, formatCoverage(s), services]);
    case "probing":
      return keep([STATE_TEXT.probing, services]);
    case "live": {
      if (behindMs > 0) {
        return keep([
          STATE_TEXT.catchingUp,
          `${secs(behindMs)} s behind`,
          services,
        ]);
      }
      const why = partialWhy(s);
      return keep([
        STATE_TEXT.live,
        services,
        why ? `${formatCoverage(s)} (${why})` : null,
        updatedAgoMs === null ? null : `updated ${agoText(updatedAgoMs)} ago`,
        `refreshes every ${secs(POLL_MS)} s`,
      ]);
    }
    case "paused":
      return keep([STATE_TEXT.paused, services]);
    case "error":
      return [];
  }
}

/** The status line as one string, or null when there is none. */
export function scanStatusText(
  s: ServiceMapSnapshot,
  updatedAgoMs: number | null = null
): string | null {
  const parts = statusParts(s, updatedAgoMs);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * What the screen reader hears: only the state in words, plus why the scan
 * stopped early when it did ("Live · request limit reached"). It leaves out
 * the coverage, the count, the delay and "updated … ago", which change on
 * almost every snapshot, so it is announced again only when the state or the
 * reason changes. Empty when the scan failed (the notice announces that).
 */
export function spokenStatus(s: ServiceMapSnapshot | null): string {
  const plain = (t: string) => t.replace(/…$/, "");
  if (!s) return plain(STATE_TEXT.starting);
  const { state, behindMs } = s.scan;
  let words: string;
  switch (state) {
    case "idle":
    case "seeding":
      words = STATE_TEXT.starting;
      break;
    case "scanning":
      words = STATE_TEXT.scanning;
      break;
    case "probing":
      words = STATE_TEXT.probing;
      break;
    case "live":
      words = behindMs > 0 ? STATE_TEXT.catchingUp : STATE_TEXT.live;
      break;
    case "paused":
      words = STATE_TEXT.paused;
      break;
    case "error":
      return "";
  }
  const why = partialWhy(s);
  return why ? `${plain(words)} · ${why}` : plain(words);
}

/** Only the non-zero counters: "312 calls could not be attributed · 18 duplicate spans skipped". Empty when all are zero. */
export function diagnosticsText(s: ServiceMapSnapshot): string {
  const d = s.diagnostics;
  const unattributed = d.lateUnpaired + d.clientNoPeer;
  const parts: string[] = [];
  if (unattributed > 0)
    parts.push(`${n(unattributed)} calls could not be attributed`);
  if (d.dupes > 0) parts.push(`${n(d.dupes)} duplicate spans skipped`);
  if (d.dropped > 0) parts.push(`${n(d.dropped)} dropped (buffer full)`);
  if (d.badTimestamp > 0) parts.push(`${n(d.badTimestamp)} bad timestamps`);
  return parts.join(" · ");
}

/** Q16 / PD-5 / seed truncation: why the map may be missing parts. */
export function incompleteText(s: ServiceMapSnapshot): string[] {
  const d = s.diagnostics;
  const out: string[] = [];
  if (d.nodeCapHit)
    out.push(`Map incomplete: more than ${n(NODE_CAP)} services`);
  if (d.edgesDropped > 0)
    out.push(`Map incomplete: more than ${n(EDGE_CAP)} connections`);
  if (d.seedTruncated)
    out.push(
      "Map incomplete: the overview query hit its row limit, some databases and APIs may be missing"
    );
  if (d.latencyTruncated)
    out.push(
      "Timing incomplete: the timing query hit its row limit, so some cards may be missing numbers"
    );
  return out;
}

function windowText(s: ServiceMapSnapshot): string {
  return `past ${Math.round(s.coverage.windowMs / 60_000)} min`;
}

/** The lines of the Details panel, in plain words. */
export function detailLines(s: ServiceMapSnapshot): string[] {
  const d = s.diagnostics;
  const cov = formatCoverage(s);
  const why = partialWhy(s);
  return [
    `Built from ${n(s.spansInWindow)} spans in the ${windowText(s)}`,
    `${cov.charAt(0).toUpperCase()}${cov.slice(1)}${why ? ` (partial: ${why})` : ""}`,
    `New spans appear after a ${secs(DELAY_MS)} s delay, checked every ${secs(POLL_MS)} s`,
    `${n(d.lateUnpaired + d.clientNoPeer)} calls could not be attributed: the other side was never seen, or the call names no target`,
    `${n(d.dupes)} duplicate spans skipped: repeated rows were ignored`,
    `${n(d.dropped)} dropped: the internal buffer was full`,
    `${n(d.badTimestamp)} bad timestamps: spans with an impossible timestamp`,
  ];
}

export interface ServiceMapHeaderProps {
  snapshot: ServiceMapSnapshot | null;
  /** When the map last changed (ms since epoch), for "updated 4 s ago". */
  updatedAt?: number | null;
}

/** The current time, re-read every second while `enabled`. */
function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [enabled]);
  return now;
}

/**
 * The page header: the title and, beside it, a dot (green while live) and
 * the one-line status. One fixed height; the status truncates with "…"
 * instead of wrapping, so the canvas below never moves.
 */
export function ServiceMapHeader({
  snapshot,
  updatedAt = null,
}: ServiceMapHeaderProps) {
  const live = snapshot?.scan.state === "live";
  const now = useNow(live && updatedAt !== null);
  const status = snapshot
    ? scanStatusText(
        snapshot,
        updatedAt === null ? null : Math.max(0, now - updatedAt)
      )
    : STATE_TEXT.starting;
  return (
    <header className="sm-header flex h-[58px] shrink-0 items-center gap-[14px] px-6">
      <h2
        className="shrink-0 text-[20px] leading-6 font-semibold tracking-[-0.2px]"
        style={{ color: COLOR.text }}
      >
        Service map
      </h2>
      {status && (
        <p
          className="flex min-w-0 items-center gap-[7px] text-[12.5px] leading-[15px] tabular-nums"
          style={{ color: COLOR.dim }}
        >
          <span
            className="sm-live-dot inline-block h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: live ? COLOR.success : COLOR.dim }}
            aria-hidden="true"
          />
          <span
            data-testid="sm-summary"
            className="min-w-0 truncate"
            title={status}
          >
            {status}
          </span>
        </p>
      )}
      {/* Only the state (and why the scan stopped early) is announced, not
        the counts and times that change with nearly every snapshot. */}
      <span className="sr-only" aria-live="polite" data-testid="sm-live-status">
        {spokenStatus(snapshot)}
      </span>
    </header>
  );
}

export interface ServiceMapNoticeProps {
  snapshot: ServiceMapSnapshot | null;
  onRetry?: () => void;
  /** A one-line hint (e.g. no calls between services yet). */
  hint?: string | null;
}

const NOTICE =
  "sm-notice pointer-events-auto flex h-7 max-w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-[12px] whitespace-nowrap";
const CLIP = "min-w-0 overflow-hidden text-ellipsis whitespace-nowrap";

/**
 * One line laid over the top of the canvas, under the toolbar, showing the
 * most important of: the last error (with Retry), why the map may be
 * incomplete, or a hint. Nothing when there is nothing to say. The graph
 * below is always kept. The diagnostics counters are in the legend's "How
 * these numbers are calculated" panel (`detailLines`).
 */
export function ServiceMapNotice({
  snapshot,
  onRetry,
  hint,
}: ServiceMapNoticeProps) {
  if (!snapshot) return null;
  const surface = {
    background: COLOR.surface,
    boxShadow: `inset 0 0 0 1px ${COLOR.border}`,
  };
  const incomplete = incompleteText(snapshot);
  if (snapshot.scan.state === "error" || snapshot.error !== null) {
    return (
      <div
        role="alert"
        className={NOTICE}
        style={{ ...surface, color: COLOR.danger }}
        title={snapshot.error ?? undefined}
      >
        <span className="shrink-0 font-medium">Couldn't load more spans</span>
        {snapshot.error && (
          <span className={CLIP} style={{ color: COLOR.muted }}>
            ({snapshot.error})
          </span>
        )}
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded px-2 leading-5 font-medium hover:brightness-125"
          style={{
            color: COLOR.text,
            boxShadow: `inset 0 0 0 1px ${COLOR.border}`,
          }}
        >
          Retry
        </button>
      </div>
    );
  }
  if (incomplete.length > 0) {
    return (
      <p
        role="status"
        className={`${NOTICE} font-medium`}
        style={{ ...surface, color: COLOR.warning }}
        title={incomplete.join("\n")}
      >
        {incomplete.map((t, i) => (
          <span
            key={t}
            className={i === incomplete.length - 1 ? CLIP : "shrink-0"}
            data-testid="sm-incomplete"
          >
            {t}
          </span>
        ))}
      </p>
    );
  }
  if (hint) {
    return (
      <p
        role="note"
        className={`${NOTICE} sm-hint`}
        style={{ ...surface, color: COLOR.muted }}
        title={hint}
      >
        <span className={CLIP}>{hint}</span>
      </p>
    );
  }
  return null;
}
