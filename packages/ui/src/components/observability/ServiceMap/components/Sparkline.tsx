/**
 * The small response-time line on a Service Map card: one point per
 * 5-minute bucket, a gap where a bucket had no calls. The line is always
 * neutral grey (the card's dot and figure carry the status) and smooth. The
 * scale starts
 * at zero and reaches at least twice the median, so a steady service draws a
 * calm line at mid-height and a slowdown a clear step up. For a slow node a
 * dotted line carries the usual level on under the step, so the size of the
 * jump can be read off the chart.
 */
import { memo } from "react";

/** The usual level, drawn dotted from point `from` to the right edge. */
export interface SparklineBaseline {
  value: number;
  from: number;
}

export interface SparklineProps {
  points: readonly (number | null)[];
  width: number;
  height: number;
  baseline?: SparklineBaseline | null;
}

const PAD = 1.5;

/** Top of the y scale: room above the highest point, at least 2 × the median. */
export function sparklineTop(points: readonly (number | null)[]): number {
  const vals = points.filter((p): p is number => p !== null && p >= 0);
  let max = 0;
  for (const p of vals) if (p > max) max = p;
  const sorted = [...vals].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return Math.max(max * 1.1, med * 2) || 1;
}

function scales(n: number, top: number, width: number, height: number) {
  return {
    x: (i: number) => (n <= 1 ? width / 2 : (i / (n - 1)) * width),
    y: (v: number) => PAD + (1 - v / top) * (height - 2 * PAD),
  };
}

interface XY {
  x: number;
  y: number;
}

/**
 * One smooth run through `pts` as cubic Béziers (monotone cubic
 * interpolation, as d3's `curveMonotoneX`): the curve passes through every
 * point and never rises above or dips below the two points it joins, so a
 * step stays a step and no bump appears that the data does not have.
 */
function smoothRun(pts: readonly XY[]): string {
  const first = pts[0] as XY;
  let d = `M${round(first.x)} ${round(first.y)}`;
  if (pts.length === 1) return `${d}h0.01`; // a lone point: a visible dot
  if (pts.length === 2) {
    const b = pts[1] as XY;
    return `${d}L${round(b.x)} ${round(b.y)}`;
  }
  const n = pts.length;
  const h: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i] as XY;
    const b = pts[i + 1] as XY;
    h.push(b.x - a.x);
    slope.push((b.y - a.y) / (b.x - a.x));
  }
  const tan: number[] = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const s0 = slope[i - 1] as number;
    const s1 = slope[i] as number;
    const h0 = h[i - 1] as number;
    const h1 = h[i] as number;
    const mean = (s0 * h1 + s1 * h0) / (h0 + h1);
    tan[i] =
      (Math.sign(s0) + Math.sign(s1)) *
      Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(mean));
  }
  tan[0] = (3 * (slope[0] as number) - (tan[1] as number)) / 2;
  tan[n - 1] = (3 * (slope[n - 2] as number) - (tan[n - 2] as number)) / 2;
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i] as XY;
    const b = pts[i + 1] as XY;
    const dx = (b.x - a.x) / 3;
    d += `C${round(a.x + dx)} ${round(a.y + dx * (tan[i] as number))} ${round(b.x - dx)} ${round(b.y - dx * (tan[i + 1] as number))} ${round(b.x)} ${round(b.y)}`;
  }
  return d;
}

/**
 * SVG path for the points: one smooth run per stretch without gaps (a
 * straight line for a run of two, a dot for a lone point).
 */
export function sparklinePath(
  points: readonly (number | null)[],
  width: number,
  height: number
): string {
  const n = points.length;
  if (n === 0) return "";
  const { x, y } = scales(n, sparklineTop(points), width, height);
  let d = "";
  let run: XY[] = [];
  const flush = () => {
    if (run.length > 0) d += smoothRun(run);
    run = [];
  };
  for (let i = 0; i < n; i++) {
    const p = points[i];
    if (p === null || p === undefined) flush();
    else run.push({ x: x(i), y: y(p) });
  }
  flush();
  return d;
}

/** The dotted usual-level line: `[x1, x2, y]`, or null when there is none. */
export function baselineSegment(
  points: readonly (number | null)[],
  baseline: SparklineBaseline | null | undefined,
  width: number,
  height: number
): [number, number, number] | null {
  const n = points.length;
  if (!baseline || n < 2 || !(baseline.value >= 0)) return null;
  const { x, y } = scales(n, sparklineTop(points), width, height);
  const from = Math.max(0, Math.min(n - 1, baseline.from));
  if (from >= n - 1) return null;
  return [round(x(from)), width, round(y(baseline.value))];
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}

function SparklineImpl({ points, width, height, baseline }: SparklineProps) {
  const d = sparklinePath(points, width, height);
  const base = baselineSegment(points, baseline, width, height);
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="block overflow-visible"
      aria-hidden="true"
    >
      {base && (
        <line
          className="sm-spark-usual"
          x1={base[0]}
          y1={base[2]}
          x2={base[1]}
          y2={base[2]}
          stroke="currentColor"
          strokeOpacity={0.45}
          strokeWidth={1}
          strokeDasharray="1 3"
          strokeLinecap="round"
        />
      )}
      {d && (
        <path
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.25}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export const Sparkline = memo(SparklineImpl);
