/**
 * The #simulator page's pure parts (tabs/SimulatorTab.tsx): where a knob sits among the coins the
 * model was fitted on, the colour of that place, its value in words, and the share link that
 * carries the knobs moved.
 *
 * A knob is set by percentile, 0th to 100th of the training coins that have a value (owner ask
 * 2026-12-05), so moving any knob feels the same whatever its unit; the API is sent the value at
 * that percentile. The link carries percentiles, not values, so it still reads the same kind of
 * coin after the hourly refit has moved the values a little.
 */

/** Mirrors apps/api/src/routes/coinSim.ts GET /coin-sim. */
export interface SimKnob {
  knob: string;
  label: string;
  unit: string;
  group: string | null;
  /** Share of the training coins with a value. */
  filled: number;
  /** The value at each whole percentile, 0th to 100th. */
  pcts: number[];
  /** The generic coin's value: the median, or null where most coins have none (unknown). */
  value: number | null;
}

export interface SimSummary {
  model: {
    trainedAt: string;
    rows: number;
    windowFrom: string;
    windowTo: string;
    baseWinPct: number;
    baseStopPct: number;
    withPath: number;
  } | null;
  knobs?: SimKnob[];
  groups?: { group: string; label: string }[];
}

export interface SimBandPoint {
  sec: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface SimPeak {
  p10: number;
  p50: number;
  p90: number;
}

/** Mirrors apps/api/src/routes/coinSim.ts GET /coin-sim/generic. */
export interface SimReading {
  trainedAt: string;
  settings: Record<string, number>;
  bags: { group: string; pct: number }[];
  preBuyers: number | null;
  untouched: {
    winPct: number | null;
    stopPct: number | null;
    peak: SimPeak;
    lookalikes: { winShare: number; stopShare: number; band: SimBandPoint[] };
  };
  withKnobs: {
    winPct: number | null;
    stopPct: number | null;
    peak: SimPeak;
    lookalikes: {
      coins: number;
      winShare: number;
      stopShare: number;
      withPath: number;
      band: SimBandPoint[];
      peak: SimPeak | null;
      traded: { group: string; solIn: number; solOut: number; boughtShare: number }[];
    };
  };
}

/** Where a percentile sits: the middle fifth, the next bands out, or the outer quarters. */
export type SimZone = "mid" | "near" | "edge";

/** 0-25th and 75-100th red, 25-40th and 60-75th yellow, 40-60th green (owner ask 2026-12-05). */
export function simZone(p: number): SimZone {
  if (p < 25 || p > 75) return "edge";
  if (p < 40 || p > 60) return "near";
  return "mid";
}

export const ZONE_WORD: Record<SimZone, string> = {
  mid: "typical",
  near: "uncommon",
  edge: "extreme",
};

/** The value at a whole percentile (clamped to 0..100). */
export function valueAt(pcts: readonly number[], p: number): number {
  const i = Math.max(0, Math.min(100, Math.round(p)));
  return pcts[i] ?? pcts[pcts.length - 1] ?? 0;
}

/**
 * The percentile a value sits at. A value many coins share (a count of 0 on most of them) spans a
 * run of percentiles: the 50th when the run holds it (the generic coin is the median), else the
 * run's middle. A value between two percentiles takes the nearer.
 */
export function pctOf(pcts: readonly number[], value: number): number {
  if (pcts.length === 0) return 50;
  let first = -1;
  let last = -1;
  pcts.forEach((v, i) => {
    if (Math.abs(v - value) <= 1e-9 * Math.max(1, Math.abs(value))) {
      if (first < 0) first = i;
      last = i;
    }
  });
  if (first >= 0) return first <= 50 && last >= 50 ? 50 : Math.round((first + last) / 2);
  let best = 0;
  pcts.forEach((v, i) => {
    if (Math.abs(v - value) < Math.abs(pcts[best]! - value)) best = i;
  });
  return best;
}

/** "1st", "2nd", "3rd", "11th", "62nd". */
export function ordinal(n: number): string {
  const v = Math.round(n);
  const t = v % 100;
  if (t >= 11 && t <= 13) return `${v}th`;
  return `${v}${["th", "st", "nd", "rd"][v % 10] ?? "th"}`;
}

const compactUsd = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return `$${Math.round(v)}`;
};

/** A knob's value in its unit: "12.4%", "$31K", "184", "0.62". */
export function fmtKnob(v: number | null, unit: string): string {
  if (v === null || !Number.isFinite(v)) return "unknown";
  if (unit === "USD") return compactUsd(v);
  if (unit === "% of supply") return `${Number(v.toFixed(Math.abs(v) >= 10 ? 1 : 2))}%`;
  if (unit === "0 to 1") return v.toFixed(2);
  if (Number.isInteger(v)) return v.toLocaleString("en-US");
  return Number(v.toFixed(Math.abs(v) >= 10 ? 1 : 2)).toLocaleString("en-US");
}

/** The page's sections, in order: which knobs each holds (the rest go under "Other"). */
export const KNOB_SECTIONS: { id: string; title: string; note: string; match: (k: SimKnob) => boolean }[] = [
  {
    id: "bags",
    title: "Who holds the supply",
    note: "Each wallet group's bag at the decision. Moving a bag moves its wallets with it.",
    match: (k) => k.group !== null,
  },
  {
    id: "launch",
    title: "Launch and holders",
    note: "How the coin launched and how spread out it is.",
    match: (k) =>
      [
        "devBuySupplyPct",
        "bundledSupplyPct",
        "top10HolderPct",
        "holderCount",
        "blockZeroHeldPct",
        "linkedCreatorPct",
        "mcapUsd",
      ].includes(k.knob),
  },
  {
    id: "kols",
    title: "KOLs",
    note: "Known callers on the coin.",
    match: (k) => k.knob.startsWith("kol"),
  },
  {
    id: "story",
    title: "Narrative",
    note: "TokenSage's read of the coin's story. Unknown on most coins until you set it.",
    match: (k) => k.knob.startsWith("ns"),
  },
];

/** The knobs of each section, in the API's order; a section with none is left out. */
export function knobSections(knobs: readonly SimKnob[]) {
  const used = new Set<string>();
  const out = KNOB_SECTIONS.map((s) => {
    const list = knobs.filter((k) => !used.has(k.knob) && s.match(k));
    list.forEach((k) => used.add(k.knob));
    return { ...s, knobs: list };
  });
  const rest = knobs.filter((k) => !used.has(k.knob));
  if (rest.length > 0) out.push({ id: "other", title: "Other", note: "", match: () => true, knobs: rest });
  return out.filter((s) => s.knobs.length > 0);
}

/** Where each knob starts: the generic coin's percentile, or null when it starts unknown. */
export function startPcts(knobs: readonly SimKnob[]): Record<string, number | null> {
  return Object.fromEntries(knobs.map((k) => [k.knob, k.value === null ? null : pctOf(k.pcts, k.value)]));
}

/** The API's `set` for the knobs moved: knob:value at each one's percentile, in a stable order. */
export function settingsQuery(knobs: readonly SimKnob[], moved: Readonly<Record<string, number>>): string {
  return knobs
    .filter((k) => moved[k.knob] !== undefined)
    .map((k) => `${k.knob}:${valueAt(k.pcts, moved[k.knob]!)}`)
    .join(",");
}

const HASH_RE = /^#?simulator(?:\?(.*))?$/;

/** The knobs a #simulator link carries: `#simulator?k=knob.62,knob.8`, percentiles 0 to 100. */
export function parseSimHash(hash: string): Record<string, number> {
  const m = HASH_RE.exec(hash);
  if (!m?.[1]) return {};
  const k = new URLSearchParams(m[1]).get("k") ?? "";
  const out: Record<string, number> = {};
  for (const part of k.split(",")) {
    const [knob, raw, extra] = part.split(".");
    const p = Number(raw);
    if (!knob || !/^[A-Za-z0-9_]{1,40}$/.test(knob) || raw === undefined || raw === "" || extra !== undefined)
      continue;
    if (!Number.isInteger(p) || p < 0 || p > 100) continue;
    out[knob] = p;
  }
  return out;
}

/** The #simulator hash for the knobs moved (just `#simulator` with none). */
export function simHash(moved: Readonly<Record<string, number>>): string {
  const parts = Object.keys(moved)
    .sort()
    .map((k) => `${k}.${moved[k]}`);
  return parts.length > 0 ? `#simulator?k=${parts.join(",")}` : "#simulator";
}

/** Only the knobs this model has, at a percentile, and not where the knob already starts. */
export function cleanMoved(
  knobs: readonly SimKnob[],
  moved: Readonly<Record<string, number>>,
): Record<string, number> {
  const start = startPcts(knobs);
  const out: Record<string, number> = {};
  for (const k of knobs) {
    const p = moved[k.knob];
    if (p === undefined || start[k.knob] === p) continue;
    out[k.knob] = p;
  }
  return out;
}

/** Points to "+3.1 pts" / "-0.4 pts" / "no change". */
export function deltaPts(now: number | null, before: number | null): string | null {
  if (now === null || before === null) return null;
  const d = Math.round((now - before) * 10) / 10;
  if (d === 0) return "no change";
  return `${d > 0 ? "+" : "-"}${Math.abs(d).toFixed(1)} pts`;
}

/** A path multiple: "1.34x". */
export const mult = (v: number | null | undefined) =>
  v === null || v === undefined ? "–" : `${v >= 10 ? v.toFixed(0) : v.toFixed(2)}x`;

/** Seconds since the decision: "4:30". */
export const clock = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;

/**
 * The chart's y range in log space: from just under the band's lowest 10th percentile to just over
 * its highest 90th, always showing 1x, the -50% stop and the 2x, and never past 0.2x or 12x.
 */
export function yDomain(bands: readonly (readonly SimBandPoint[])[]): { lo: number; hi: number } {
  let min = 0.45;
  let max = 2.2;
  for (const b of bands)
    for (const p of b) {
      min = Math.min(min, p.p10);
      max = Math.max(max, p.p90);
    }
  return { lo: Math.max(0.2, min * 0.9), hi: Math.min(12, max * 1.12) };
}

/** Log-scale ticks inside the range, from a fixed ladder. */
export function yTicks(lo: number, hi: number): number[] {
  return [0.25, 0.5, 1, 2, 3, 5, 10].filter((t) => t >= lo && t <= hi);
}

/**
 * A smooth line through the points (a Catmull-Rom spline as cubic Béziers), so the cloud and the
 * median read as one shape rather than 90 steps. `tension` 0 is straight segments.
 */
export function smoothPath(pts: readonly [number, number][], tension = 0.5, move = true): string {
  if (pts.length === 0) return "";
  const f = (n: number) => Number(n.toFixed(2));
  let d = `${move ? "M" : "L"}${f(pts[0]![0])},${f(pts[0]![1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1[0] + ((p2[0] - p0[0]) / 6) * tension * 2;
    const c1y = p1[1] + ((p2[1] - p0[1]) / 6) * tension * 2;
    const c2x = p2[0] - ((p3[0] - p1[0]) / 6) * tension * 2;
    const c2y = p2[1] - ((p3[1] - p1[1]) / 6) * tension * 2;
    d += ` C${f(c1x)},${f(c1y)} ${f(c2x)},${f(c2y)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d;
}

/** A closed band between an upper and a lower line, both left to right. */
export function bandPath(upper: readonly [number, number][], lower: readonly [number, number][]): string {
  if (upper.length === 0) return "";
  const back = [...lower].reverse();
  return `${smoothPath(upper)} ${smoothPath(back, 0.5, false)} Z`;
}
