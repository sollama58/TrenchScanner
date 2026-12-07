/**
 * New Pairs pruning: once a day, tokens past the 14-day window leave. A token that was listed
 * (active and scored) first gets one NewPairArchive row: its marks at 1, 3, 7 and 14 days, its
 * last score and market figures, first and peak market cap, and whether it rugged or was hidden.
 * Then the token row is deleted, and its points and holder samples go with it (cascade). Archive
 * rows and credit days are kept 180 days. One transaction, so a token never goes without its
 * archive row.
 */

import { prisma } from "../db.js";
import { DAY, HOUR } from "./score.js";
import { utcDay } from "./credits.js";

export const WINDOW_MS = 14 * DAY;
// Past 14 days by this much before a token goes: the scoring pass has then stored its 14-day mark
export const GRACE_MS = 2 * HOUR;
export const ARCHIVE_KEEP_MS = 180 * DAY;

export async function pruneNewPairs({ now = Date.now() } = {}) {
  const cutoff = new Date(now - WINDOW_MS - GRACE_MS);
  const at = new Date(now);
  const [archived, deleted] = await prisma.$transaction([
    prisma.$executeRaw`
      INSERT INTO "NewPairArchive" ("mint", "detector", "launchpad", "name", "symbol", "graduatedAt", "archivedAt", "marks",
        "finalScore", "finalHolders", "finalMcap", "finalLiquidity", "firstMcap", "peakMcap", "rugged", "hidden", "unlistedReason")
      SELECT t."mint", t."detector", t."launchpad", t."name", t."symbol", t."graduatedAt", ${at}, t."marks",
        t."score", t."holderCount", t."mcap", t."liquidity",
        (SELECT p."mcap" FROM "NewPairPoint" p WHERE p."tokenId" = t."id" AND p."mcap" IS NOT NULL ORDER BY p."at" LIMIT 1),
        t."peakMcap", t."rugged", t."hidden", t."unlistedReason"
      FROM "NewPairToken" t
      WHERE t."graduatedAt" < ${cutoff} AND t."status" = 'active' AND t."score" IS NOT NULL
      ON CONFLICT ("mint") DO UPDATE SET
        "archivedAt" = EXCLUDED."archivedAt", "marks" = EXCLUDED."marks", "finalScore" = EXCLUDED."finalScore",
        "finalHolders" = EXCLUDED."finalHolders", "finalMcap" = EXCLUDED."finalMcap", "finalLiquidity" = EXCLUDED."finalLiquidity",
        "firstMcap" = EXCLUDED."firstMcap", "peakMcap" = EXCLUDED."peakMcap", "rugged" = EXCLUDED."rugged",
        "hidden" = EXCLUDED."hidden", "unlistedReason" = EXCLUDED."unlistedReason"`,
    prisma.$executeRaw`DELETE FROM "NewPairToken" WHERE "graduatedAt" < ${cutoff}`,
  ]);
  const expired = await prisma.newPairArchive.deleteMany({
    where: { archivedAt: { lt: new Date(now - ARCHIVE_KEEP_MS) } },
  });
  const credits =
    await prisma.$executeRaw`DELETE FROM "NewPairCreditDay" WHERE "day" < ${utcDay(now - ARCHIVE_KEEP_MS)}::date`;
  return { archived, deleted, archiveExpired: expired.count, creditDaysExpired: credits };
}
