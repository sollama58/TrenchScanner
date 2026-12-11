/**
 * New Pairs pruning: once an hour, tokens past the 14-day window leave. A token that was listed
 * (active and scored) first gets one NewPairArchive row: its marks at 1, 3, 7 and 14 days, its
 * last score and market figures, first and peak market cap, and whether it rugged or was hidden.
 * Then the token row is deleted, and its points and holder samples go with it (cascade). Archive
 * rows, base snapshots and credit days are kept 180 days. One transaction, so a token never goes
 * without its archive row.
 *
 * Runner-model data (owner's go-ahead 2026-12-11, outcomes.ts): a token with an open base snapshot
 * stays until its outcome is in, up to 30 days, and a token that had a snapshot takes its series
 * (every 3 hours) into the archive.
 */

import { Prisma, prisma } from "../db.js";
import { DAY, HOUR } from "./score.js";
import { utcDay } from "./credits.js";
import { closeBaseOutcomes, TRACK_MAX_AGE_MS } from "./outcomes.js";

export const WINDOW_MS = 14 * DAY;
// Past 14 days by this much before a token goes: the scoring pass has then stored its 14-day mark
export const GRACE_MS = 2 * HOUR;
export const ARCHIVE_KEEP_MS = 180 * DAY;

export async function pruneNewPairs({ now = Date.now() } = {}) {
  const cutoff = new Date(now - WINDOW_MS - GRACE_MS);
  const at = new Date(now);
  // Past 14 days, and not waiting on a base's outcome (or past 30 days whatever it waits on)
  const leaving = Prisma.sql`t."graduatedAt" < ${cutoff} AND (t."graduatedAt" < ${new Date(now - TRACK_MAX_AGE_MS - GRACE_MS)}
    OR NOT EXISTS (SELECT 1 FROM "NewPairBaseSnapshot" s WHERE s."mint" = t."mint" AND s."outcome" = 'open'))`;
  const [archived, deleted] = await prisma.$transaction([
    prisma.$executeRaw`
      INSERT INTO "NewPairArchive" ("mint", "detector", "launchpad", "name", "symbol", "graduatedAt", "archivedAt", "marks",
        "finalScore", "finalHolders", "finalMcap", "finalLiquidity", "firstMcap", "peakMcap", "rugged", "hidden", "unlistedReason", "series")
      SELECT t."mint", t."detector", t."launchpad", t."name", t."symbol", t."graduatedAt", ${at}, t."marks",
        t."score", t."holderCount", t."mcap", t."liquidity",
        (SELECT p."mcap" FROM "NewPairPoint" p WHERE p."tokenId" = t."id" AND p."mcap" IS NOT NULL ORDER BY p."at" LIMIT 1),
        t."peakMcap", t."rugged", t."hidden", t."unlistedReason",
        CASE WHEN EXISTS (SELECT 1 FROM "NewPairBaseSnapshot" s WHERE s."mint" = t."mint") THEN (
          SELECT jsonb_build_object(
            't', jsonb_agg(round((extract(epoch FROM b."at" - t."graduatedAt") / 3600)::numeric, 2) ORDER BY b."at"),
            'p', jsonb_agg(b."priceUsd" ORDER BY b."at"), 'h', jsonb_agg(b."holderCount" ORDER BY b."at"))
          FROM (SELECT DISTINCT ON (date_bin('3 hours', p."at", t."graduatedAt")) p."at", p."priceUsd", p."holderCount"
                FROM "NewPairPoint" p WHERE p."tokenId" = t."id"
                ORDER BY date_bin('3 hours', p."at", t."graduatedAt"), p."at" DESC) b
        ) END
      FROM "NewPairToken" t
      WHERE ${leaving} AND t."status" = 'active' AND t."score" IS NOT NULL
      ON CONFLICT ("mint") DO UPDATE SET
        "archivedAt" = EXCLUDED."archivedAt", "marks" = EXCLUDED."marks", "finalScore" = EXCLUDED."finalScore",
        "finalHolders" = EXCLUDED."finalHolders", "finalMcap" = EXCLUDED."finalMcap", "finalLiquidity" = EXCLUDED."finalLiquidity",
        "firstMcap" = EXCLUDED."firstMcap", "peakMcap" = EXCLUDED."peakMcap", "rugged" = EXCLUDED."rugged",
        "hidden" = EXCLUDED."hidden", "unlistedReason" = EXCLUDED."unlistedReason", "series" = EXCLUDED."series"`,
    prisma.$executeRaw`DELETE FROM "NewPairToken" t WHERE ${leaving}`,
  ]);
  const outcomes = await closeBaseOutcomes(now, ARCHIVE_KEEP_MS);
  const expired = await prisma.newPairArchive.deleteMany({
    where: { archivedAt: { lt: new Date(now - ARCHIVE_KEEP_MS) } },
  });
  const credits =
    await prisma.$executeRaw`DELETE FROM "NewPairCreditDay" WHERE "day" < ${utcDay(now - ARCHIVE_KEEP_MS)}::date`;
  return {
    archived,
    deleted,
    archiveExpired: expired.count,
    creditDaysExpired: credits,
    outcomesExpired: outcomes.expired,
    outcomesGone: outcomes.gone,
    snapshotsDropped: outcomes.dropped,
  };
}
