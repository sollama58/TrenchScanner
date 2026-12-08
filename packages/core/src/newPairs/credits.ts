import { Prisma, prisma } from "../db.js";

/**
 * New Pairs' Helius credits per UTC day and source (NewPairCreditDay). The feature's daily cap
 * (NEWPAIRS_HELIUS_DAILY_CREDITS, lowered from the admin panel) is checked against this table
 * before every paid call. Recorded before the call's answer is used: a call that fails may still
 * have been billed.
 */

export const utcDay = (ms: number = Date.now()): string => new Date(ms).toISOString().slice(0, 10);

export async function addCredits(source: string, credits: number, now: number = Date.now()): Promise<void> {
  if (!(credits > 0)) return;
  await prisma.$executeRaw`
    INSERT INTO "NewPairCreditDay" ("day", "source", "credits") VALUES (${utcDay(now)}::date, ${source.slice(0, 48)}, ${Math.round(credits)})
    ON CONFLICT ("day", "source") DO UPDATE SET "credits" = "NewPairCreditDay"."credits" + EXCLUDED."credits"`;
}

/** Credits the whole feature (every source) has spent on the UTC day of `now`. */
export async function creditsSpentToday(now: number = Date.now()): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint | null }[]>(
    Prisma.sql`SELECT COALESCE(SUM("credits"), 0)::bigint AS n FROM "NewPairCreditDay" WHERE "day" = ${utcDay(now)}::date`,
  );
  return Number(rows[0]?.n ?? 0);
}
