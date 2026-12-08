/**
 * New Pairs marks: as a listed token passes 1, 3, 7 and 14 days since bonding, the
 * scoring pass stores what the scorer saw (the features, the score, holders, market cap
 * and liquidity) in NewPairToken.marks, copied to NewPairArchive when the token ages out.
 * The features are stored, not just the score, so another weight set can be scored
 * against the same history later. Ported from HolDEX (newPairReplay.js) on 2026-12-07;
 * the replay report itself stays there until the archive here has history.
 */

import { DAY, HOUR, type Features } from "./score.js";

export const MARK_DAYS = [1, 3, 7, 14] as const;
// A token first scored long after a mark does not get that mark filled in with late data
export const MARK_TOLERANCE_MS = 12 * HOUR;

export type Marks = Partial<Record<string, unknown>>;

/** The marks a token of this age should get now: passed, not yet stored, and not too late. */
export function dueMarks(ageMs: number, marks: Marks | null | undefined = {}): number[] {
  return MARK_DAYS.filter((d) => ageMs >= d * DAY && ageMs < d * DAY + MARK_TOLERANCE_MS && !marks?.[d]);
}

/** Features as stored: numbers to 4 significant digits, nothing null. Keeps a mark near 400 bytes. */
export function compactFeatures(f: Features | Record<string, unknown>): Record<string, number | true> {
  const out: Record<string, number | true> = {};
  for (const [k, v] of Object.entries(f ?? {})) {
    if (typeof v === "boolean") {
      if (v) out[k] = true;
      continue;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    out[k] = v === 0 ? 0 : Number(v.toPrecision(4));
  }
  return out;
}

export interface Mark {
  at: number;
  ageH: number;
  score: number | null;
  rugged: boolean;
  holders: number | null;
  mcap: number | null;
  liquidity: number | null;
  f: Record<string, number | true>;
}

/** One mark, from what the scoring pass has in hand. */
export function buildMark(m: {
  at: number;
  ageMs: number;
  score: number | null;
  rugged: boolean;
  features: Features;
  holders: number | null;
  mcap: number | null;
  liquidity: number | null;
}): Mark {
  return {
    at: m.at,
    ageH: Math.round((m.ageMs / HOUR) * 10) / 10,
    score: m.score,
    rugged: !!m.rugged,
    holders: m.holders ?? null,
    mcap: m.mcap ?? null,
    liquidity: m.liquidity ?? null,
    f: compactFeatures(m.features),
  };
}
