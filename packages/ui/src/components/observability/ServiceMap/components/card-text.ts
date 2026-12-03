/**
 * What a Service Map card says about a node: three labelled numbers (how
 * busy it is, its average response time, the share of failed calls) and the
 * status its dot shows. The details panel reads the same wording. Pure, so
 * it is unit-tested.
 */
import { FAILING_ERROR_RATE } from "../engine/config.js";
import type { LatencyBasis, NodeKind, NodeLatency } from "../engine/types.js";
import {
  formatDuration,
  formatPercent,
  formatRate,
  KIND_TEXT,
  STATUS_TEXT,
  type CardStatus,
} from "./edge-style.js";

/** Colour of a number: plain, greyed (nothing to report), amber or red. */
export type Tone = "default" | "dim" | "warning" | "danger";

export interface CardRate {
  /** What is counted, the label over the number: "REQ", "CALLS" or "SPANS". */
  label: string;
  /** "9.8/min"; "0/min" when there were no recent calls. */
  value: string;
  /** Read out: "9.8 requests per minute". */
  spoken: string;
}

export interface CardText {
  /** Status of the dot; "unknown" before the first latency answer. */
  status: CardStatus;
  /** Recent calls take clearly longer than usual (the average turns amber). */
  slow: boolean;
  /** How busy the node is over the last 10 min. */
  rate: CardRate;
  /** Average duration of the recent calls ("25 ms"), or "—" when there were none. */
  avg: string;
  /** The usual average ("200 ms") when there is a baseline, else null. */
  usual: string | null;
  /** Share of recent calls that failed ("5.3%"), or "—" when there were none. */
  errors: string;
  errorsTone: Tone;
  /** Why there are no numbers ("no recent calls" …), or null when there are. */
  note: string | null;
}

/** Label over the rate, by what the node's figures measure. */
export const RATE_LABEL: Record<LatencyBasis, string> = {
  requests: "REQ",
  outgoing: "CALLS",
  spans: "SPANS",
  calls: "CALLS",
};

/** What the rate counts, in words. */
export const RATE_NOUN: Record<LatencyBasis, string> = {
  requests: "requests",
  outgoing: "outgoing calls",
  spans: "spans",
  calls: "calls",
};

export const AVG_LABEL = "AVG";
export const ERRORS_LABEL = "ERRORS";

/** Longer wording of each basis, for tooltips and screen readers. */
export const MEASURE_LONG_TEXT: Record<LatencyBasis, string> = {
  requests: "average time from receiving a request to sending the response",
  outgoing: "average time of the calls it makes (it receives none)",
  spans: "average span duration (no incoming or outgoing calls)",
  calls: "average time its callers wait for the response",
};

/** The window a card's numbers cover. */
export const RECENT = "last 10 min";

/** The rate label of a node kind before its first latency answer. */
function defaultBasis(kind: NodeKind): LatencyBasis {
  return kind === "service" ? "requests" : "calls";
}

/**
 * Card wording from a node's latency.
 *
 * - no latency yet → "—" everywhere, status `unknown`
 * - no recent calls → "0/min", "—", "—", status `idle`
 * - at least 5 % and at least 3 recent calls failed → `failing`, errors red
 * - at least 5 % failed, but fewer than 3 calls → `warn`, errors amber
 * - otherwise `ok`; errors are plain, or greyed at 0 %
 *
 * `slow` is set when the recent average is clearly above the usual one,
 * whatever the status: a failing node can be slow too.
 */
export function cardText(
  latency: NodeLatency | null,
  active: boolean,
  kind: NodeKind = "service"
): CardText {
  if (!latency) {
    const basis = defaultBasis(kind);
    return {
      status: "unknown",
      slow: false,
      rate: {
        label: RATE_LABEL[basis],
        value: "—",
        spoken: "",
      },
      avg: "—",
      usual: null,
      errors: "—",
      errorsTone: "dim",
      note: active ? "no timing yet" : "no traffic",
    };
  }
  const { basis, currentMs, usualMs, health } = latency;
  const usual = usualMs === null ? null : formatDuration(usualMs);
  if (currentMs === null || health === "idle") {
    return {
      status: "idle",
      slow: false,
      rate: {
        label: RATE_LABEL[basis],
        value: formatRate(0),
        spoken: "",
      },
      avg: "—",
      usual,
      errors: "—",
      errorsTone: "dim",
      note: "no recent calls",
    };
  }
  const status = cardStatus(latency);
  const rate = formatRate(latency.currentCallsPerSec);
  return {
    status,
    slow: latency.slow,
    rate: {
      label: RATE_LABEL[basis],
      value: rate,
      spoken: spokenRate(rate, basis),
    },
    avg: formatDuration(currentMs),
    usual,
    errors: formatPercent(latency.currentErrorRate),
    errorsTone:
      status === "failing"
        ? "danger"
        : status === "warn"
          ? "warning"
          : latency.currentErrorRate > 0
            ? "default"
            : "dim",
    note: null,
  };
}

/** "9.8/min" read out: "9.8 requests per minute", "1 request per minute". */
function spokenRate(rate: string, basis: LatencyBasis): string {
  const amount = rate.replace("/min", "");
  const noun = RATE_NOUN[basis];
  return `${amount} ${amount === "1" ? noun.replace(/s$/, "") : noun} per minute`;
}

/** The dot's status from a node's recent calls (see `CardStatus`). */
export function cardStatus(latency: NodeLatency | null): CardStatus {
  if (!latency) return "unknown";
  if (latency.currentMs === null || latency.health === "idle") return "idle";
  if (latency.health === "failing") return "failing";
  if (
    latency.currentErrorRate >= FAILING_ERROR_RATE &&
    latency.currentErrors >= 1
  ) {
    return "warn";
  }
  return "ok";
}

export interface StatusLine {
  /** The state in a word or two: "Failing", "Healthy" … */
  state: string;
  tone: "success" | "warning" | "danger" | "dim";
  /** What backs it: "33% of calls failed in the last 10 min". */
  detail: string;
}

/**
 * The details panel's one-line verdict on a node: its state, and the number
 * behind it.
 */
export function statusLine(
  latency: NodeLatency | null,
  active: boolean
): StatusLine {
  const t = cardText(latency, active);
  if (!latency || t.status === "unknown") {
    return {
      state: "No data yet",
      tone: "dim",
      detail: active
        ? "waiting for its first timing"
        : "no traffic in the past 60 min",
    };
  }
  if (t.status === "idle") {
    return { state: "Idle", tone: "dim", detail: `no calls in the ${RECENT}` };
  }
  const failed = `${t.errors} of calls failed in the ${RECENT}`;
  if (t.status === "failing") {
    return { state: "Failing", tone: "danger", detail: failed };
  }
  if (t.status === "warn") {
    const calls = Math.round(latency.currentCalls);
    return {
      state: "Errors",
      tone: "warning",
      detail: `${latency.currentErrors} of ${calls} ${calls === 1 ? "call" : "calls"} failed in the ${RECENT}`,
    };
  }
  if (t.slow && t.usual) {
    return {
      state: "Slower than usual",
      tone: "warning",
      detail: `${t.avg} on average, usually ${t.usual}`,
    };
  }
  return {
    state: "Healthy",
    tone: "success",
    detail:
      latency.currentErrorRate > 0
        ? failed
        : `no failed calls in the ${RECENT}`,
  };
}

/**
 * The card read as one sentence, for screen readers: "checkout, service,
 * failing, 9.8 requests per minute, average time from receiving a request
 * to sending the response 2.4 s, 33% of calls failed, over the last 10 min".
 */
export function cardSummary(n: {
  label: string;
  kind: NodeKind;
  latency: NodeLatency | null;
  active: boolean;
}): string {
  const t = cardText(n.latency, n.active, n.kind);
  const parts = [n.label, KIND_TEXT[n.kind]];
  if (t.note) {
    parts.push(t.note);
    return parts.join(", ");
  }
  parts.push(STATUS_TEXT[t.status]);
  if (t.slow) parts.push("slower than usual");
  parts.push(t.rate.spoken);
  if (n.latency) {
    parts.push(`${MEASURE_LONG_TEXT[n.latency.basis]} ${t.avg}`);
  }
  if (t.slow && t.usual) parts.push(`usually ${t.usual}`);
  parts.push(`${t.errors} of calls failed`);
  return `${parts.join(", ")}, over the ${RECENT}`;
}
