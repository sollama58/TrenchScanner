/**
 * The Live tab's market bar: the answers of GET {base}/market/prices and {base}/market/trench
 * (apps/api/src/marketBar.ts), and the arithmetic the bar shows on them.
 */

export interface MarketPrice {
  symbol: string;
  mint: string;
  priceUsd: number | null;
  change6hPct: number | null;
  change24hPct: number | null;
  imageUrl: string | null;
}

export interface MarketPrices {
  prices: MarketPrice[];
  computedAt: string;
}

export interface TrenchStats {
  runners: number | null;
  volumeUsd: number | null;
  hit2xPct: number | null;
  hit4xPct: number | null;
  hit10xPct: number | null;
  avgReturnPct: number | null;
  rejectedPct: number | null;
}

export interface TrenchWindow {
  from: string;
  to: string;
  stats: TrenchStats;
  samples: {
    graded: number;
    tenXGraded: number;
    returns: number;
    screened: number;
    volumeTokens: number | null;
  };
}

export interface TrenchAnswer {
  windowHours: number;
  minSample: number;
  current: TrenchWindow;
  compare: (TrenchWindow & { hoursAgo: number })[];
  computedAt: string;
}

/**
 * GET {base}/market/trench/week: the Lighthouse's market weather. The bar's answer compared further
 * back (2, 6, 24, 48, 72 and 168 hours), and the week as back-to-back windows of the same length,
 * oldest first: the week-ago window to the current one.
 */
export interface TrenchWeekAnswer extends TrenchAnswer {
  seriesHours: number;
  series: { from: string; to: string; stats: TrenchStats; graded: number }[];
}

/** "2h", "48h", "1w": a comparison's short name. */
export function agoLabel(hoursAgo: number): string {
  if (hoursAgo % 168 === 0) return hoursAgo === 168 ? "1w" : `${hoursAgo / 168}w`;
  return `${hoursAgo}h`;
}

/** "2 hours", "3 days", "a week": a comparison in words. */
export function agoWords(hoursAgo: number): string {
  if (hoursAgo === 168) return "a week";
  if (hoursAgo >= 48 && hoursAgo % 24 === 0) return `${hoursAgo / 24} days`;
  return hoursAgo === 1 ? "an hour" : `${hoursAgo} hours`;
}

/** The stats the bar shows (volume is still answered, but the bar counts runners instead). */
export type StatKey = Exclude<keyof TrenchStats, "volumeUsd">;

/**
 * How a stat is read and compared. "count" moves by its difference in units; a rate or a return
 * by its difference in percentage points. `inverse`: a rise is bad news (more rugs rejected).
 */
export interface StatSpec {
  key: StatKey;
  label: string;
  kind: "count" | "rate" | "return";
  inverse?: boolean;
  title: string;
}

export const TRENCH_STATS: readonly StatSpec[] = [
  {
    key: "runners",
    label: "Runners",
    kind: "count",
    // The win is 2x inside 15 minutes before a 50% drop (curation/labels.ts). These tooltips said
    // "within the hour", from the columns' old names (program audit 2026-11-28, WB-61).
    title:
      "Screened tokens that doubled within 15 minutes of their moment, before a 50% drop, counted once each, over the window",
  },
  {
    key: "hit2xPct",
    label: "2x rate",
    kind: "rate",
    title: "Share of the screened calls graded so far that doubled within 15 minutes, before a 50% drop",
  },
  {
    key: "hit4xPct",
    label: "4x rate",
    kind: "rate",
    title: "Share of graded screened calls that reached 4x within 30 minutes",
  },
  {
    key: "hit10xPct",
    label: "10x rate",
    kind: "rate",
    title: "Share of screened calls that reached 10x within an hour",
  },
  {
    key: "avgReturnPct",
    label: "Avg return",
    kind: "return",
    title: "Mean simulated return per screened call under the exit plan",
  },
  {
    key: "rejectedPct",
    label: "Rejected",
    kind: "rate",
    inverse: true,
    title: "Share of the tokens first scanned in the window that failed the safety screen",
  },
];

export interface StatDelta {
  /** The change: runners for "count", percentage points otherwise. Null when either side is unknown. */
  value: number | null;
  unit: "" | "pt";
  /** up/down/flat by sign; "good"/"bad" by what the stat means (flat and unknown are neither). */
  dir: "up" | "down" | "flat" | null;
  tone: "good" | "bad" | null;
}

/** Changes smaller than this (in the stat's own unit) read as flat. */
const FLAT = { count: 0.5, rate: 0.05, return: 0.05 } as const;

export function statDelta(spec: StatSpec, now: number | null, then: number | null): StatDelta {
  const unit = spec.kind === "count" ? "" : "pt";
  if (now === null || then === null) return { value: null, unit, dir: null, tone: null };
  const value = now - then;
  if (Math.abs(value) < FLAT[spec.kind]) return { value, unit, dir: "flat", tone: null };
  const dir = value > 0 ? "up" : "down";
  const goodWhenUp = !spec.inverse;
  return { value, unit, dir, tone: (dir === "up") === goodWhenUp ? "good" : "bad" };
}

/** The delta as the bar prints it: "3", "3.4pt", "0.6pt" (sign shown by the arrow). */
export function deltaText(d: StatDelta): string {
  if (d.value === null) return "–";
  const abs = Math.abs(d.value);
  if (d.unit === "") return Math.round(abs).toLocaleString("en-US");
  return `${abs >= 10 ? abs.toFixed(0) : abs.toFixed(1)}pt`;
}

/** A stat's value as the bar prints it. */
export function statText(spec: StatSpec, v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "–";
  if (spec.kind === "count") return Math.round(v).toLocaleString("en-US");
  if (spec.kind === "return") {
    const t = Math.abs(v) >= 10 ? Math.abs(v).toFixed(0) : Math.abs(v).toFixed(1);
    return Number(t) === 0 ? "0%" : `${v > 0 ? "+" : "-"}${t}%`;
  }
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)}%`;
}

/** A ticker's USD price: whole dollars for BTC, cents for SOL, four significant figures below $1. */
export function priceText(v: number | null): string {
  if (v === null || !Number.isFinite(v) || v <= 0) return "–";
  if (v >= 1000) return `$${Math.round(v).toLocaleString("en-US")}`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toPrecision(4)}`;
}

/**
 * A trend line through `values` across a `w` x `h` box (y down), broken where a value is unknown:
 * the line as one SVG path ("M..L..M.."), the area under each unbroken run closed to the box's
 * floor, and the scale. Counts sit on a zero floor; rates and returns are scaled to their own
 * range, padded so the line never touches the edges. A lone point between gaps draws as a
 * dot-length segment, so it still shows. `range`, when given, widens the scale to cover it, so two
 * lines over one box (a raw series and its average) can share a scale.
 */
export function sparkPath(
  values: readonly (number | null)[],
  w: number,
  h: number,
  zeroFloor = false,
  range?: readonly [number, number],
): {
  d: string;
  area: string;
  lo: number;
  hi: number;
  y: (v: number) => number;
  x: (i: number) => number;
} {
  const known = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (range) known.push(...range.filter((v) => Number.isFinite(v)));
  let lo = known.length ? Math.min(...known) : 0;
  let hi = known.length ? Math.max(...known) : 1;
  if (zeroFloor) lo = Math.min(0, lo);
  if (hi - lo < 1e-9) {
    hi += 1;
    lo -= zeroFloor && lo === 0 ? 0 : 1;
  }
  const pad = h * 0.1;
  const x = (i: number) => (values.length > 1 ? (i / (values.length - 1)) * w : w / 2);
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo)) * (h - pad * 2);
  const runs: [string, string][][] = [];
  let run: [string, string][] | null = null;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      run = null;
      return;
    }
    if (!run) runs.push((run = []));
    run.push([x(i).toFixed(1), y(v).toFixed(1)]);
  });
  const d = runs
    .map(
      (r) =>
        r.map(([px, py], i) => `${i ? "L" : "M"}${px} ${py}`).join("") + (r.length === 1 ? "l0.01 0" : ""),
    )
    .join("");
  const floor = h.toFixed(1);
  const area = runs
    .filter((r) => r.length > 1)
    .map(
      (r) =>
        `${r.map(([px, py], i) => `${i ? "L" : "M"}${px} ${py}`).join("")}L${r.at(-1)![0]} ${floor}L${r[0]![0]} ${floor}Z`,
    )
    .join("");
  return { d, area, lo, hi, x, y };
}

/**
 * The trailing mean of the known values over the last `n` points, each point's own included. A
 * point with nothing known in its window stays unknown, so gaps in the data stay gaps.
 */
export function trailingMean(values: readonly (number | null)[], n: number): (number | null)[] {
  return values.map((_, i) => {
    let sum = 0;
    let k = 0;
    for (let j = Math.max(0, i - n + 1); j <= i; j++) {
      const v = values[j];
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        sum += v;
        k++;
      }
    }
    return k ? sum / k : null;
  });
}
