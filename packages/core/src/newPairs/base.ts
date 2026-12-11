/**
 * New Pairs Base score: 0 to 100 for a graduated token that has gone quiet in a price range
 * (a "base") after its launch move, the shape that often comes before a large run (user ask
 * 2026-12-11, the New Pairs tab). Pure, no I/O. The scoring pass computes it beside the New Pairs
 * score and stores it in scoreParts.base.
 *
 *   base   = the longest stretch, ending at the newest settled point (6 hours back), whose high
 *            stays within 60% of its low, at least 24 hours long. When a recent breakout cut it
 *            short, the look-back steps further back (up to 48 hours) to find the base it left.
 *   score  = 100 × quality × (0.4 + 0.6 × health)
 *   quality = Σ weight × term ÷ Σ weight     over the terms that have data
 *
 * Six terms, each 0 to 1:
 *   accumulation  holders gained over the base while price went nowhere (30%)
 *   length        time in the base, full at 5 days (20%)
 *   tight         the base's high ÷ low, full at 25% or less, zero at 60% (15%)
 *   coil          how much the range has shrunk: the last day's range against the base's first
 *                 half (15%)
 *   dryUp         volume fading: the last 6 hours' rate against the 24-hour rate (10%)
 *   position      where price sits in the range, near the top is better (10%)
 *
 * Health is the New Pairs score's quality × risk with the drawdown left out (score.ts): a coin that
 * fell 85% from its launch peak and then held a range is what this score looks for, so its distance
 * from that peak counts neither in the health nor as a rug. Its distance below the base does:
 * 30% under the base's low and the base is broken.
 *
 * Stages: basing (in the range), coiled (3 days or more and the range shrunk 35% or more),
 * breaking (10% over the base's top), ran (2x the base's midpoint), broken (30% under its low).
 *
 * The weights are a starting point, to be tuned on outcomes once bases have played out.
 */

import { HOUR, lin } from "./score.js";

export type BaseTermKey = "accumulation" | "length" | "tight" | "coil" | "dryUp" | "position";
export type BaseStage = "basing" | "coiled" | "breaking" | "ran" | "broken";

export const BASE_PARAMS = {
  weights: { accumulation: 0.3, length: 0.2, tight: 0.15, coil: 0.15, dryUp: 0.1, position: 0.1 } as Record<
    BaseTermKey,
    number
  >,
  maxWidth: 0.6, // high ÷ low − 1 inside a base
  minHours: 24,
  settleMs: 6 * HOUR, // the newest stretch is judged against the base, not part of it
  maxLookBackMs: 48 * HOUR,
  lookBackStepMs: 6 * HOUR,
  length: { lo: 24, hi: 120 }, // hours
  tight: { lo: 0.25, hi: 0.6 },
  coil: { lo: 0, hi: 0.6 },
  coiledAt: { hours: 72, contraction: 0.35 },
  accumulation: { lo: 0, hi: 1 }, // holder growth over the base, 1 = doubled
  dryUp: { lo: 0, hi: 0.5 },
  position: { lo: 0.3, hi: 0.9 },
  breakout: 1.1, // × the base's high
  ran: 2, // × the base's midpoint
  broken: 0.7, // × the base's low
  healthFloor: 0.4,
};

export interface BasePoint {
  at: number;
  price: number | null;
  holders: number | null;
}

export interface BaseFound {
  startAt: number;
  endAt: number;
  hours: number;
  lo: number;
  hi: number;
}

export interface BaseResult {
  score: number;
  stage: BaseStage;
  startAt: number;
  hours: number;
  lo: number;
  hi: number;
  /** high ÷ low − 1 */
  width: number;
  /** 1 − last day's range ÷ first half's range; null under 48 hours */
  contraction: number | null;
  /** holders at the end ÷ holders at the start − 1 */
  holderGrowth: number | null;
  /** 0 at the base's low, 1 at its high (clamped) */
  position: number;
  /** the latest price ÷ the base's midpoint */
  move: number;
  health: number;
  terms: Partial<Record<BaseTermKey, number>>;
}

const has = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const round = (v: number, d: number) => {
  const p = 10 ** d;
  return Math.round(v * p) / p;
};

/** The trailing stretch ending at index `end` (inclusive) whose high stays within maxWidth of its low. */
function trailing(pts: { at: number; price: number }[], end: number, P = BASE_PARAMS): BaseFound {
  let lo = Infinity;
  let hi = -Infinity;
  let start = end;
  for (let i = end; i >= 0; i--) {
    const p = (pts[i] as { price: number }).price;
    const l = Math.min(lo, p);
    const h = Math.max(hi, p);
    if (h / l - 1 > P.maxWidth) break;
    lo = l;
    hi = h;
    start = i;
  }
  const s = pts[start] as { at: number };
  const e = pts[end] as { at: number };
  return { startAt: s.at, endAt: e.at, hours: (e.at - s.at) / HOUR, lo, hi };
}

/**
 * The base: settled at least `settleMs` ago, at least `minHours` long. Steps back up to
 * `maxLookBackMs` so a base a breakout has just left is still found. Null when there is none.
 */
export function findBase(points: BasePoint[], now: number, P = BASE_PARAMS): BaseFound | null {
  const pts = points
    .filter((p): p is BasePoint & { price: number } => has(p.price) && p.at <= now)
    .sort((a, b) => a.at - b.at);
  if (pts.length < 3) return null;
  for (let back = P.settleMs; back <= P.maxLookBackMs; back += P.lookBackStepMs) {
    let end = -1;
    for (let i = pts.length - 1; i >= 0; i--) {
      if ((pts[i] as BasePoint).at <= now - back) {
        end = i;
        break;
      }
    }
    if (end < 0) return null;
    const b = trailing(pts, end, P);
    if (b.hours >= P.minHours) return b;
  }
  return null;
}

function rangeOf(pts: { at: number; price: number }[], from: number, to: number): number | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    if (p.at < from || p.at > to) continue;
    lo = Math.min(lo, p.price);
    hi = Math.max(hi, p.price);
  }
  return Number.isFinite(lo) && lo > 0 ? hi / lo - 1 : null;
}

function holdersNear(points: BasePoint[], at: number, after: boolean): number | null {
  let best: BasePoint | null = null;
  for (const p of points) {
    if (p.holders == null || !(p.holders > 0)) continue;
    if (after ? p.at >= at && (!best || p.at < best.at) : p.at <= at && (!best || p.at > best.at)) best = p;
  }
  return best ? best.holders : null;
}

export interface BaseInput {
  /** The stored series, any order; price and holders may be missing on some points. */
  points: BasePoint[];
  /** The latest price and holder count (newer than any point). */
  price: number | null;
  holders: number | null;
  /** Jupiter's 6h and 24h volumes (buy + sell), when stored. */
  volume6h?: number | null;
  volume24h?: number | null;
  /** 0..1: the New Pairs quality × risk without the drawdown. */
  health: number;
  now: number;
}

/** Score a token's base, or null when it has none (or its base is broken). */
export function scoreBase(input: BaseInput, P = BASE_PARAMS): BaseResult | null {
  const { now } = input;
  const points = [...input.points];
  if (has(input.price)) points.push({ at: now, price: input.price, holders: input.holders ?? null });
  const b = findBase(points, now, P);
  if (!b) return null;
  const priced = points
    .filter((p): p is BasePoint & { price: number } => has(p.price))
    .sort((a, c) => a.at - c.at);
  const last = (priced[priced.length - 1] as { price: number }).price;
  const mid = (b.lo + b.hi) / 2;
  const move = last / mid;

  let stage: BaseStage;
  let endAt = b.endAt;
  if (last < b.lo * P.broken) stage = "broken";
  else if (last >= mid * P.ran) stage = "ran";
  else if (last > b.hi * P.breakout) stage = "breaking";
  else {
    // Still inside (or near) the range: the base runs to now
    endAt = now;
    stage = "basing";
  }
  if (stage === "broken") return null;
  const hours = (endAt - b.startAt) / HOUR;

  const firstHalf = rangeOf(priced, b.startAt, b.startAt + (endAt - b.startAt) / 2);
  const lastDay = rangeOf(priced, endAt - 24 * HOUR, endAt);
  const contraction =
    hours >= 48 && firstHalf != null && lastDay != null && firstHalf > 0 ? 1 - lastDay / firstHalf : null;
  if (
    stage === "basing" &&
    hours >= P.coiledAt.hours &&
    contraction != null &&
    contraction >= P.coiledAt.contraction
  )
    stage = "coiled";

  const hStart = holdersNear(points, b.startAt, true);
  const hEnd = holdersNear(points, endAt, false);
  const holderGrowth = hStart != null && hEnd != null ? hEnd / hStart - 1 : null;
  const position = Math.max(0, Math.min(1, (Math.min(last, b.hi) - b.lo) / (b.hi - b.lo || 1)));

  const terms: Partial<Record<BaseTermKey, number>> = {
    length: lin(hours, P.length.lo, P.length.hi),
    tight: 1 - lin(b.hi / b.lo - 1, P.tight.lo, P.tight.hi),
    position: lin(position, P.position.lo, P.position.hi),
  };
  if (contraction != null) terms.coil = lin(contraction, P.coil.lo, P.coil.hi);
  if (holderGrowth != null) terms.accumulation = lin(holderGrowth, P.accumulation.lo, P.accumulation.hi);
  if (has(input.volume6h) && has(input.volume24h))
    terms.dryUp = lin(1 - (input.volume6h * 4) / input.volume24h, P.dryUp.lo, P.dryUp.hi);

  let sum = 0;
  let weight = 0;
  for (const [k, v] of Object.entries(terms) as [BaseTermKey, number][]) {
    sum += P.weights[k] * v;
    weight += P.weights[k];
  }
  const health = Math.max(0, Math.min(1, input.health));
  const quality = weight > 0 ? sum / weight : 0;
  return {
    score: round(100 * quality * (P.healthFloor + (1 - P.healthFloor) * health), 1),
    stage,
    startAt: b.startAt,
    hours: round(hours, 1),
    lo: b.lo,
    hi: b.hi,
    width: round(b.hi / b.lo - 1, 3),
    contraction: contraction == null ? null : round(contraction, 3),
    holderGrowth: holderGrowth == null ? null : round(holderGrowth, 3),
    position: round(position, 3),
    move: round(move, 3),
    health: round(health, 3),
    terms: Object.fromEntries(Object.entries(terms).map(([k, v]) => [k, round(v, 2)])),
  };
}
