/**
 * The New Pairs tab (apps/api routes/newPairs.ts, core newPairs/): shapes and pure
 * display helpers, unit-tested in newPairs.test.ts.
 */

export const NEW_PAIR_WINDOWS = ["3d", "7d", "14d"] as const;
export type NewPairWindow = (typeof NEW_PAIR_WINDOWS)[number];

/** Mirrors core newPairs/read.ts NewPairRow. */
export interface NewPairRow {
  rank?: number | null;
  mint: string;
  name: string | null;
  symbol: string | null;
  logo: string | null;
  launchpad: string | null;
  graduatedAt: string;
  score: number | null;
  scoreState: "holders_pending" | "holders_stale" | "full";
  confidence: number | null;
  risk: number | null;
  price: number | null;
  marketCap: number | null;
  liquidity: number | null;
  volume24h: number | null;
  priceChange24h: number | null;
  drawdown: number | null;
  holders: number | null;
  holdersChange24h: number | null;
  top10Pct: number | null;
  top50Pct: number | null;
  devPct: number | null;
  retention12h: number | null;
  flags: string[];
  rugged: boolean;
  /** Absent from an API older than the Base score. */
  base?: NewPairBase | null;
}

export type BaseStage = "basing" | "coiled" | "breaking" | "ran";
export type BaseTerm = "accumulation" | "length" | "tight" | "coil" | "dryUp" | "position";

/** Mirrors core newPairs/read.ts NewPairBase (base.ts). */
export interface NewPairBase {
  score: number;
  stage: BaseStage;
  startedAt: string;
  hours: number;
  low: number;
  high: number;
  width: number;
  contraction: number | null;
  holderGrowth: number | null;
  position: number;
  move: number;
  health: number;
  terms: Partial<Record<BaseTerm, number>>;
}

/** GET /new-pairs. */
export interface NewPairList {
  window: NewPairWindow;
  view?: "score" | "base";
  /** view=base: how many coins are at each stage over the whole window. */
  stages?: Record<BaseStage, number>;
  baseWeights?: Record<BaseTerm, number>;
  /** view=base: base snapshots by outcome, the runner model's training data (core outcomes.ts). */
  outcomes?: Record<"open" | "win" | "loss" | "expired" | "gone", number>;
  scoredAt: string | null;
  total: number;
  rugged: number;
  shown: number;
  floors: { marketCap: number; liquidity: number };
  tokens: NewPairRow[];
}

/** GET /new-pairs/:mint. */
export interface NewPairDetail {
  token: NewPairRow;
  topHolders: {
    sampledAt: string | null;
    previousSampledAt: string | null;
    holders: { rank: number; wallet: string; pct: number | null; changePct: number | null; isNew: boolean }[];
    exited: string[];
  };
  samples: {
    at: string;
    holders: number | null;
    top10Pct: number | null;
    top50Pct: number | null;
    devPct: number | null;
    retention12h: number | null;
  }[];
  series: { t: number; holders: number | null; marketCap: number | null; price?: number | null }[];
}

const LAUNCHPADS: Readonly<Record<string, string>> = {
  pumpfun: "Pump.fun",
  "meteora-dbc": "Meteora DBC",
  launchlab: "LaunchLab",
};

/** A detector id (pumpfun) or the stored launchpad label (Pump.fun, Bags) as shown. */
export function launchpadName(id: string | null): string {
  return (id && (LAUNCHPADS[id] ?? id)) || "Other";
}

/** A token's age from its graduation: "45m", "7h", "3d 4h". */
export function ageText(graduatedAt: string, now = Date.now()): string {
  const ms = Math.max(0, now - Date.parse(graduatedAt));
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

const FLAG_TEXT: Readonly<Record<string, string>> = {
  rugged: "Rugged",
  wash: "Volume looks washed",
  sybil: "Look-alike holder wallets",
  whale: "Whale-heavy",
  bundle: "Bundled supply",
};

/** A risk flag as words; an unknown flag reads as itself. */
export function flagText(flag: string): string {
  return FLAG_TEXT[flag] ?? flag;
}

/** What the score rests on, for its tooltip. */
export function scoreNote(row: Pick<NewPairRow, "scoreState" | "confidence">): string {
  const conf = row.confidence != null ? ` Confidence ${Math.round(row.confidence * 100)}%.` : "";
  if (row.scoreState === "holders_pending")
    return `Market data only: the top-holder check has not run yet.${conf}`;
  if (row.scoreState === "holders_stale") return `The top-holder check is over a day old.${conf}`;
  return `Market and top-holder data.${conf}`;
}

export const BASE_STAGES: readonly BaseStage[] = ["basing", "coiled", "breaking", "ran"];

export const STAGE_TEXT: Readonly<Record<BaseStage, { label: string; note: string }>> = {
  basing: { label: "Basing", note: "Holding a range after its launch move" },
  coiled: { label: "Coiled", note: "Three days or more in the range, and the range is shrinking" },
  breaking: { label: "Breaking out", note: "10% or more over the top of its base" },
  ran: { label: "Ran", note: "2x or more off the middle of its base" },
};

/** The Base score's terms, in words, with what each reads (core newPairs/base.ts). */
export const BASE_TERM_TEXT: Readonly<Record<BaseTerm, { label: string; note: string }>> = {
  accumulation: { label: "Holders grew in the base", note: "New holders while price went nowhere." },
  length: { label: "Days in the base", note: "Longer bases build more fuel. Full marks at 5 days." },
  tight: { label: "Range tightness", note: "High to low inside the base. Full marks at 25% or less." },
  coil: { label: "Range shrinking", note: "The last day's range against the base's first half." },
  dryUp: { label: "Volume drying up", note: "The last 6 hours' volume against the day's pace." },
  position: { label: "Near the top", note: "Price pressing the top of its range." },
};

/** Hours as "18h" or "4.3d". */
export function baseLength(hours: number): string {
  return hours < 24 ? `${Math.round(hours)}h` : `${(hours / 24).toFixed(1)}d`;
}

export interface BaseChartPoint {
  t: number;
  price: number;
  holders: number | null;
}

/**
 * The New Pairs tab's chart geometry: the price on a log scale and holders on their own linear
 * scale, in a w × h box, with the base as a rectangle. Pure, so it is tested without a DOM.
 */
export function baseChart(
  points: BaseChartPoint[],
  base: Pick<NewPairBase, "startedAt" | "low" | "high" | "stage" | "hours"> | null,
  { w, h, pad = 4, fromPeak = false }: { w: number; h: number; pad?: number; fromPeak?: boolean },
): {
  price: string;
  holders: string | null;
  box: { x: number; y: number; w: number; h: number } | null;
  last: { x: number; y: number } | null;
} {
  let pts = points.filter((p) => p.price > 0).sort((a, b) => a.t - b.t);
  if (fromPeak && pts.length > 2) {
    let peak = 0;
    pts.forEach((p, i) => {
      if (p.price > (pts[peak] as BaseChartPoint).price) peak = i;
    });
    pts = pts.slice(Math.max(0, peak - 1));
  }
  const first = pts[0];
  const end = pts[pts.length - 1];
  if (!first || !end || pts.length < 2) return { price: "", holders: null, box: null, last: null };
  const t0 = first.t;
  const span = end.t - t0 || 1;
  const prices = pts.map((p) => Math.log(p.price));
  if (base) prices.push(Math.log(base.low), Math.log(base.high));
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const x = (t: number) => pad + ((t - t0) / span) * (w - 2 * pad);
  const y = (v: number) => pad + (1 - (Math.log(v) - lo) / (hi - lo || 1)) * (h - 2 * pad);
  const path = (list: { x: number; y: number }[]) =>
    list.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("");
  const held = pts.filter(
    (p): p is BaseChartPoint & { holders: number } => p.holders != null && p.holders > 0,
  );
  let holders: string | null = null;
  if (held.length >= 2) {
    const hl = Math.min(...held.map((p) => p.holders));
    const hh = Math.max(...held.map((p) => p.holders));
    holders = path(
      held.map((p) => ({ x: x(p.t), y: pad + (1 - (p.holders - hl) / (hh - hl || 1)) * (h - 2 * pad) })),
    );
  }
  let box = null;
  if (base) {
    const bs = Math.max(t0, Date.parse(base.startedAt));
    const be = Math.min(end.t, Date.parse(base.startedAt) + base.hours * 3_600_000);
    box = {
      x: x(bs),
      y: y(base.high),
      w: Math.max(0, x(be) - x(bs)),
      h: Math.max(1, y(base.low) - y(base.high)),
    };
  }
  return {
    price: path(pts.map((p) => ({ x: x(p.t), y: y(p.price) }))),
    holders,
    box,
    last: { x: x(end.t), y: y(end.price) },
  };
}

/** The runner model's line: how many bases have played out, and how many of those ran. */
export function outcomeNote(o: NewPairList["outcomes"]): string {
  if (!o) return "Each base that plays out becomes a training example.";
  const done = o.win + o.loss + o.expired + o.gone;
  if (done === 0)
    return `${o.open.toLocaleString()} base${o.open === 1 ? "" : "s"} being followed, none played out yet.`;
  return `${done.toLocaleString()} base${done === 1 ? " has" : "s have"} played out, ${o.win.toLocaleString()} ran 2x (${Math.round((o.win / done) * 100)}%). ${o.open.toLocaleString()} still being followed.`;
}
