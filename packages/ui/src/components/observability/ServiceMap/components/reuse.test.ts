import { describe, expect, it } from "vitest";
import { summarizeLatency } from "../engine/latency.js";
import type { NodeLatency } from "../engine/types.js";
import {
  reuseEdge,
  reuseList,
  reuseNode,
  sameLatency,
  sameNodeData,
  shallowEqual,
} from "./reuse.js";

const slot = (calls: number, avgMs: number, errors = 0) => ({
  calls,
  durMs: calls * avgMs,
  errors,
});

/** A summary as the worker sends it: a copy, never the same object. */
function latency(avgMs = 40): NodeLatency {
  return structuredClone(
    summarizeLatency([slot(10, 20), slot(10, 20), slot(10, 20), slot(4, avgMs)])
  );
}

function node(over: Partial<ReturnType<typeof baseNode>> = {}) {
  return { ...baseNode(), ...over };
}

function baseNode() {
  return {
    id: "cart",
    type: "service",
    position: { x: 10, y: 20 },
    width: 220,
    height: 74,
    data: {
      label: "cart",
      active: true,
      latency: latency() as NodeLatency | null,
      selected: false,
      dimmed: false,
    } as Record<string, unknown>,
  };
}

function edge(over: Partial<ReturnType<typeof baseEdge>> = {}) {
  return { ...baseEdge(), ...over };
}

function baseEdge() {
  return {
    id: "a->b",
    type: "map",
    source: "a",
    target: "b",
    className: "sm-edge sm-edge-neutral",
    markerEnd: "sm-1-arrow-neutral",
    ariaLabel: "a to b: 12 calls in the past 60 min",
    style: { stroke: "#888", strokeWidth: 1.5, opacity: 0.75 } as object,
    data: { fan: { out: 4, in: -4 } } as Record<string, unknown> | undefined,
  };
}

describe("shallowEqual", () => {
  it("compares own keys by value", () => {
    expect(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "x" })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(shallowEqual({ a: undefined }, { b: undefined })).toBe(false);
    expect(shallowEqual({ a: NaN }, { a: NaN })).toBe(true);
  });
});

describe("sameLatency", () => {
  it("is true for two copies of one summary", () => {
    const a = latency();
    const b = latency();
    expect(a).not.toBe(b);
    expect(sameLatency(a, b)).toBe(true);
    expect(sameLatency(null, null)).toBe(true);
  });

  it("is false when any number, flag or point differs", () => {
    const a = latency();
    expect(sameLatency(a, null)).toBe(false);
    expect(sameLatency(null, a)).toBe(false);
    expect(sameLatency(a, latency(41))).toBe(false);
    expect(sameLatency(a, { ...latency(), slow: !a.slow })).toBe(false);
    expect(sameLatency(a, { ...latency(), health: "failing" })).toBe(false);
    expect(sameLatency(a, { ...latency(), currentErrors: 2 })).toBe(false);
    expect(
      sameLatency(a, { ...latency(), points: [...a.points.slice(1), 1] })
    ).toBe(false);
    expect(
      sameLatency(a, { ...latency(), errorRates: a.errorRates.slice(1) })
    ).toBe(false);
  });

  it("tells every field of the summary apart", () => {
    // A field added to NodeLatency must be compared here too: changing any
    // one field of a copy makes it a different summary.
    const a = latency();
    for (const key of Object.keys(a) as (keyof NodeLatency)[]) {
      const v = a[key];
      const other: unknown = Array.isArray(v)
        ? [...v, 1]
        : typeof v === "number"
          ? v + 1
          : typeof v === "boolean"
            ? !v
            : v === null
              ? 1
              : `${String(v)}-other`;
      expect(sameLatency(a, { ...latency(), [key]: other }), key).toBe(false);
    }
  });
});

describe("sameNodeData", () => {
  it("compares the latency by content and the rest by value", () => {
    const a = baseNode().data;
    expect(sameNodeData(a, baseNode().data)).toBe(true);
    expect(sameNodeData(a, { ...baseNode().data, dimmed: true })).toBe(false);
    expect(sameNodeData(a, { ...baseNode().data, latency: latency(99) })).toBe(
      false
    );
    expect(sameNodeData(a, { ...baseNode().data, latency: null })).toBe(false);
    expect(sameNodeData(a, { ...baseNode().data, extra: 1 })).toBe(false);
  });
});

describe("reuseNode", () => {
  it("keeps the previous node when nothing changed", () => {
    const prev = node();
    expect(reuseNode(prev, node())).toBe(prev);
  });

  it("keeps the previous data when only the place changed", () => {
    const prev = node();
    const next = node({ position: { x: 11, y: 20 } });
    const out = reuseNode(prev, next);
    expect(out).not.toBe(prev);
    expect(out.position).toEqual({ x: 11, y: 20 });
    expect(out.data).toBe(prev.data);
  });

  it("takes the next node when its data, size or type changed", () => {
    const prev = node();
    const selected = node({ data: { ...baseNode().data, selected: true } });
    expect(reuseNode(prev, selected)).toBe(selected);
    const wider = node({ width: 300 });
    expect(reuseNode(prev, wider)).not.toBe(prev);
    const band = node({ type: "trayBand" });
    expect(reuseNode(prev, band)).toBe(band);
  });
});

describe("reuseEdge", () => {
  it("keeps the previous edge when nothing changed", () => {
    const prev = edge();
    expect(reuseEdge(prev, edge())).toBe(prev);
    const plain = edge({ data: undefined });
    expect(reuseEdge(plain, edge({ data: undefined }))).toBe(plain);
  });

  it("takes the next edge when anything the canvas sets changed", () => {
    const prev = edge();
    const changes: Partial<ReturnType<typeof baseEdge>>[] = [
      { type: "tray" },
      { source: "c" },
      { target: "c" },
      { className: "sm-edge sm-edge-failing" },
      { markerEnd: "sm-1-arrow-failing" },
      { ariaLabel: "a to b: 13 calls in the past 60 min" },
      { style: { stroke: "#888", strokeWidth: 2, opacity: 0.75 } },
      { style: { stroke: "#888", strokeWidth: 1.5 } },
      { data: { fan: { out: 5, in: -4 } } },
      { data: { fan: { out: 4, in: 0 } } },
      { data: undefined },
    ];
    for (const change of changes) {
      const next = edge(change);
      expect(reuseEdge(prev, next), JSON.stringify(change)).toBe(next);
    }
  });
});

describe("reuseList", () => {
  const item = (id: string, v = 0) => ({ id, v });
  const reuse = (p: { id: string; v: number }, n: { id: string; v: number }) =>
    p.v === n.v ? p : n;

  it("returns the next list when there is no previous one", () => {
    const next = [item("a")];
    expect(reuseList(null, next, reuse)).toBe(next);
  });

  it("returns the previous list itself when nothing changed", () => {
    const prev = [item("a"), item("b")];
    expect(reuseList(prev, [item("a"), item("b")], reuse)).toBe(prev);
  });

  it("keeps unchanged items and takes changed, new and reordered ones", () => {
    const prev = [item("a"), item("b"), item("c")];
    const changed = reuseList(
      prev,
      [item("a"), item("b", 1), item("c")],
      reuse
    );
    expect(changed).not.toBe(prev);
    expect(changed[0]).toBe(prev[0]);
    expect(changed[1]).not.toBe(prev[1]);
    expect(changed[2]).toBe(prev[2]);

    const added = reuseList(
      prev,
      [...prev.map((p) => item(p.id)), item("d")],
      reuse
    );
    expect(added).toHaveLength(4);
    expect(added.slice(0, 3)).toEqual(prev);
    expect(added[0]).toBe(prev[0]);

    const removed = reuseList(prev, [item("a"), item("c")], reuse);
    expect(removed).toEqual([prev[0], prev[2]]);
    expect(removed[1]).toBe(prev[2]);

    const reordered = reuseList(prev, [item("b"), item("a"), item("c")], reuse);
    expect(reordered).not.toBe(prev);
    expect(reordered[0]).toBe(prev[1]);
    expect(reordered[1]).toBe(prev[0]);
  });
});
