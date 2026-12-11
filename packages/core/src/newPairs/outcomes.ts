/**
 * New Pairs base outcomes: the training data for a runner model (owner's go-ahead 2026-12-11,
 * "keep series + extend + backfill"). While a token is in a base (base.ts, stage basing or coiled),
 * the scoring pass stores a snapshot at most every 6 hours: what the Base score saw, the New Pairs
 * features, and the price. Each snapshot then waits for its outcome:
 *
 *   win      the price reached 2x the base's midpoint (RUN_MULTIPLE) first
 *   loss     the price fell under half the base's low (FLOOR_MULTIPLE) first
 *   expired  neither within 7 days (HORIZON_MS); a model reads it as "did not run"
 *   gone     the token left New Pairs before either (deleted under the floors); "did not run"
 *
 * The scoring pass resolves the open snapshots of every token it scores, from the latest price
 * (every ~10 minutes while the token is above the floors, hourly under them), so a spike between
 * two reads can be missed; the prune pass expires and closes out the rest. A token with an open
 * snapshot is kept, and refreshed hourly, past New Pairs' 14 days up to 30 (prune.ts), so a base
 * that forms late still gets its full 7 days. Snapshots are taken until day 23 for the same reason.
 *
 * Mirrors the alert goal's "2x before -50%" (curation/labels.ts) on a multi-day clock.
 */

import { prisma } from "../db.js";
import { compactFeatures } from "./replay.js";
import { DAY, HOUR, type Features } from "./score.js";
import type { BaseResult } from "./base.js";

export const SNAPSHOT_EVERY_MS = 6 * HOUR;
export const HORIZON_MS = 7 * DAY;
export const SNAPSHOT_MAX_AGE_MS = 23 * DAY;
export const TRACK_MAX_AGE_MS = 30 * DAY;
export const RUN_MULTIPLE = 2;
export const FLOOR_MULTIPLE = 0.5;
export const SNAPSHOT_STAGES = ["basing", "coiled"] as const;

export type Outcome = "open" | "win" | "loss" | "expired" | "gone";

export interface OpenSnapshot {
  at: number;
  baseLow: number;
  baseHigh: number;
  maxPrice: number | null;
  minPrice: number | null;
}

/**
 * One snapshot after a new price: its running high and low, and its outcome when it has one.
 * Pure. A price at or over the run line wins even when the same read is also under the floor.
 */
export function judgeSnapshot(
  s: OpenSnapshot,
  price: number | null,
  now: number,
): {
  outcome: Outcome;
  maxPrice: number | null;
  minPrice: number | null;
  maxMove: number | null;
  minMove: number | null;
} {
  const ok = price != null && Number.isFinite(price) && price > 0;
  const maxPrice = ok ? Math.max(s.maxPrice ?? price, price) : s.maxPrice;
  const minPrice = ok ? Math.min(s.minPrice ?? price, price) : s.minPrice;
  const mid = (s.baseLow + s.baseHigh) / 2;
  const move = (p: number | null) => (p != null && mid > 0 ? Math.round((p / mid) * 1000) / 1000 : null);
  let outcome: Outcome = "open";
  if (ok && price >= mid * RUN_MULTIPLE) outcome = "win";
  else if (ok && price <= s.baseLow * FLOOR_MULTIPLE) outcome = "loss";
  else if (now - s.at >= HORIZON_MS) outcome = "expired";
  return { outcome, maxPrice, minPrice, maxMove: move(maxPrice), minMove: move(minPrice) };
}

/** A token's base and what the scoring pass saw, as the scoring pass hands it over. */
export interface SnapshotInput {
  mint: string;
  ageMs: number;
  base: BaseResult | null;
  score: number | null;
  features: Features;
  price: number | null;
  mcap: number | null;
  liquidity: number | null;
  holders: number | null;
}

/**
 * Store a snapshot for each token in a base that has none in the last 6 hours, then resolve the open
 * snapshots of every token handed in. @returns counts for the job's heartbeat
 */
export async function recordBaseOutcomes(tokens: SnapshotInput[], now: number) {
  const tally = { snapshots: 0, resolved: 0, wins: 0 };
  if (tokens.length === 0) return tally;
  const mints = tokens.map((t) => t.mint);
  const at = new Date(now);

  const recent = await prisma.$queryRaw<{ mint: string }[]>`
    SELECT DISTINCT "mint" FROM "NewPairBaseSnapshot"
    WHERE "mint" = ANY(${mints}) AND "at" > ${new Date(now - SNAPSHOT_EVERY_MS)}`;
  const skip = new Set(recent.map((r) => r.mint));
  const fresh = tokens.filter(
    (t) =>
      t.base &&
      (SNAPSHOT_STAGES as readonly string[]).includes(t.base.stage) &&
      t.ageMs < SNAPSHOT_MAX_AGE_MS &&
      t.price != null &&
      t.price > 0 &&
      !skip.has(t.mint),
  );
  if (fresh.length) {
    const rows = fresh.map((t) => {
      const b = t.base as BaseResult;
      return {
        mint: t.mint,
        ageHours: Math.round((t.ageMs / HOUR) * 10) / 10,
        stage: b.stage,
        baseScore: b.score,
        score: t.score,
        price: t.price,
        mcap: t.mcap,
        liquidity: t.liquidity,
        holders: t.holders,
        low: b.lo,
        high: b.hi,
        features: { base: { ...b, terms: b.terms }, f: compactFeatures(t.features) },
      };
    });
    tally.snapshots = await prisma.$executeRaw`
      INSERT INTO "NewPairBaseSnapshot" ("mint", "at", "ageHours", "stage", "baseScore", "newPairScore", "price", "mcap",
        "liquidity", "holders", "baseLow", "baseHigh", "features", "maxPrice", "minPrice")
      SELECT r."mint", ${at}, r."ageHours", r."stage", r."baseScore", r."score", r."price", r."mcap", r."liquidity", r."holders",
        r."low", r."high", r."features", r."price", r."price"
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r("mint" text, "ageHours" double precision, "stage" text,
        "baseScore" double precision, "score" double precision, "price" double precision, "mcap" double precision,
        "liquidity" double precision, "holders" int, "low" double precision, "high" double precision, "features" jsonb)`;
  }

  const price = new Map(tokens.map((t) => [t.mint, t.price]));
  const open = await prisma.$queryRaw<
    {
      id: bigint;
      mint: string;
      at: Date;
      baseLow: number;
      baseHigh: number;
      maxPrice: number | null;
      minPrice: number | null;
    }[]
  >`SELECT "id", "mint", "at", "baseLow", "baseHigh", "maxPrice", "minPrice" FROM "NewPairBaseSnapshot"
    WHERE "outcome" = 'open' AND "mint" = ANY(${mints}) AND "at" < ${at}`;
  const updates = open.map((s) => {
    const j = judgeSnapshot({ ...s, at: s.at.getTime() }, price.get(s.mint) ?? null, now);
    if (j.outcome !== "open") tally.resolved++;
    if (j.outcome === "win") tally.wins++;
    return { id: s.id.toString(), ...j };
  });
  if (updates.length)
    await prisma.$executeRaw`
      UPDATE "NewPairBaseSnapshot" s SET "maxPrice" = r."maxPrice", "minPrice" = r."minPrice", "maxMove" = r."maxMove",
        "minMove" = r."minMove", "outcome" = r."outcome",
        "outcomeAt" = CASE WHEN r."outcome" <> 'open' THEN ${at} ELSE NULL END
      FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS r("id" bigint, "maxPrice" double precision,
        "minPrice" double precision, "maxMove" double precision, "minMove" double precision, "outcome" text)
      WHERE s."id" = r."id"`;
  return tally;
}

/**
 * The prune pass's part: open snapshots past the horizon expire, and those whose token has left New
 * Pairs are closed as gone. Rows are kept 180 days, like the archive.
 */
export async function closeBaseOutcomes(now: number, keepMs: number) {
  const at = new Date(now);
  const expired = await prisma.$executeRaw`
    UPDATE "NewPairBaseSnapshot" SET "outcome" = 'expired', "outcomeAt" = ${at}
    WHERE "outcome" = 'open' AND "at" <= ${new Date(now - HORIZON_MS)}`;
  const gone = await prisma.$executeRaw`
    UPDATE "NewPairBaseSnapshot" s SET "outcome" = 'gone', "outcomeAt" = ${at}
    WHERE s."outcome" = 'open' AND NOT EXISTS (SELECT 1 FROM "NewPairToken" t WHERE t."mint" = s."mint")`;
  const dropped =
    await prisma.$executeRaw`DELETE FROM "NewPairBaseSnapshot" WHERE "at" < ${new Date(now - keepMs)}`;
  return { expired, gone, dropped };
}
