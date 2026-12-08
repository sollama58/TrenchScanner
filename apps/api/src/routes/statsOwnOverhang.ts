import { prisma, Prisma } from "@trenchscanner/core";

/**
 * How the on-chain Overhang readings (the scanner's ownOverhangJob.ts, core's
 * wallets/holderOverhang.ts) are doing, for the owner's two questions of 2026-12-08: what a coin's
 * series really costs in Helius credits (the budget was picked "to measure"), and whether the
 * figure agrees with CoinGecko's while the Analyst key lasts. Read-only, from OwnOverhangReading
 * and OverhangReading.
 */

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}
const round = (v: number | null, digits = 3) =>
  v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** digits) / 10 ** digits;

/** Spearman's rank correlation: the two readings are on different scales, so only the order is compared. */
export function rankCorrelation(pairs: readonly (readonly [number, number])[]): number | null {
  if (pairs.length < 3) return null;
  const ranks = (values: number[]) => {
    const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
    const out = new Array<number>(values.length);
    for (let i = 0; i < order.length;) {
      let j = i;
      while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
      for (let k = i; k <= j; k++) out[order[k]![1]] = (i + j) / 2;
      i = j + 1;
    }
    return out;
  };
  const a = ranks(pairs.map((p) => p[0]));
  const b = ranks(pairs.map((p) => p[1]));
  const mean = (a.length - 1) / 2;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < a.length; i++) {
    cov += (a[i]! - mean) * (b[i]! - mean);
    va += (a[i]! - mean) ** 2;
    vb += (b[i]! - mean) ** 2;
  }
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : null;
}

interface SeriesRow {
  mintAddress: string;
  alertAt: Date;
  readings: bigint;
  credits: bigint;
  firstCredits: number | null;
  held: number | null;
  costed: number | null;
  inherited: number | null;
  unknown: number | null;
  overhang0: number | null;
  market0: string | null;
}

export async function buildOwnOverhangReport(days: number, now = Date.now()) {
  const since = new Date(now - days * 86_400_000);
  // One row per call's series: what it cost, and its first reading's cover and figure.
  const series = await prisma.$queryRaw<SeriesRow[]>(Prisma.sql`
    SELECT r."mintAddress", r."alertAt",
           COUNT(*) AS readings,
           SUM(r."credits") AS credits,
           MIN(r."credits") FILTER (WHERE r."minute" = 0) AS "firstCredits",
           MIN(r."heldTokens") FILTER (WHERE r."minute" = 0) AS held,
           MIN(r."costedTokens") FILTER (WHERE r."minute" = 0) AS costed,
           MIN(r."inheritedTokens") FILTER (WHERE r."minute" = 0) AS inherited,
           MIN(r."unknownTokens") FILTER (WHERE r."minute" = 0) AS unknown,
           MIN(r."overhang") FILTER (WHERE r."minute" = 0) AS "overhang0",
           MIN(r."market") FILTER (WHERE r."minute" = 0) AS "market0"
    FROM "OwnOverhangReading" r
    WHERE r."alertAt" >= ${since}
    GROUP BY r."mintAddress", r."alertAt"
  `);
  const byDay = await prisma.$queryRaw<
    { day: Date; coins: bigint; readings: bigint; credits: bigint }[]
  >(Prisma.sql`
    SELECT date_trunc('day', "readAt") AS day,
           COUNT(DISTINCT "mintAddress") AS coins, COUNT(*) AS readings, SUM("credits") AS credits
    FROM "OwnOverhangReading"
    WHERE "readAt" >= ${since}
    GROUP BY 1 ORDER BY 1 DESC
  `);
  const share = (part: (s: SeriesRow) => number | null) =>
    series.flatMap((s) => (s.held && s.held > 0 && part(s) !== null ? [part(s)! / s.held] : []));
  const full = series.filter((s) => Number(s.readings) >= 6);
  const rest = series.flatMap((s) =>
    s.firstCredits !== null && Number(s.readings) > 1
      ? [(Number(s.credits) - s.firstCredits) / (Number(s.readings) - 1)]
      : [],
  );

  const markets: Record<string, number> = {};
  for (const s of series) markets[s.market0 ?? "unrecorded"] = (markets[s.market0 ?? "unrecorded"] ?? 0) + 1;

  // Against CoinGecko's reading at the call, coin by coin.
  const pairs = await prisma.$queryRaw<{ own: number; cg: number }[]>(Prisma.sql`
    SELECT o."overhang" AS own, c."overhang" AS cg
    FROM "OwnOverhangReading" o
    JOIN "OverhangReading" c ON c."mintAddress" = o."mintAddress" AND c."kind" = 'alert' AND c."alertAt" = o."alertAt"
    WHERE o."minute" = 0 AND o."alertAt" >= ${since}
      AND o."overhang" IS NOT NULL AND c."overhang" IS NOT NULL
  `);
  const both = await prisma.$queryRaw<{ ownCosted: number | null; cgBasis: number | null }[]>(Prisma.sql`
    SELECT AVG(o."holdersCosted")::float8 AS "ownCosted", AVG(c."walletsWithBasis")::float8 AS "cgBasis"
    FROM "OwnOverhangReading" o
    JOIN "OverhangReading" c ON c."mintAddress" = o."mintAddress" AND c."kind" = 'alert' AND c."alertAt" = o."alertAt"
    WHERE o."minute" = 0 AND o."alertAt" >= ${since}
  `);

  return {
    since: since.toISOString(),
    days,
    series: series.length,
    readings: series.reduce((n, s) => n + Number(s.readings), 0),
    cost: {
      /** Helius credits, as the job counted them (one per call asked). */
      medianFirstReading: median(series.flatMap((s) => (s.firstCredits === null ? [] : [s.firstCredits]))),
      medianLaterReading: round(median(rest), 1),
      /** A whole series, over the calls that got at least six of their eight readings. */
      fullSeries: full.length,
      medianFullSeries: median(full.map((s) => Number(s.credits))),
      byDay: byDay.map((d) => ({
        day: d.day.toISOString().slice(0, 10),
        coins: Number(d.coins),
        readings: Number(d.readings),
        credits: Number(d.credits),
      })),
    },
    /** Of the tokens the read holders held at the call: with a cost, at a sender's cost, without one. */
    cover: {
      medianCostedShare: round(median(share((s) => s.costed))),
      medianInheritedShare: round(median(share((s) => s.inherited))),
      medianUnknownShare: round(median(share((s) => s.unknown))),
      withRatio: series.filter((s) => s.overhang0 !== null).length,
      /** Series by what priced the first reading, or why nothing did (the job's `market`). */
      markets,
      medianOverhang: round(median(series.flatMap((s) => (s.overhang0 === null ? [] : [s.overhang0])))),
    },
    againstCoinGecko: {
      /** Calls both read with a ratio at the call. */
      pairs: pairs.length,
      rankCorrelation: round(rankCorrelation(pairs.map((p) => [p.own, p.cg] as const))),
      medianOwn: round(median(pairs.map((p) => p.own))),
      medianCoinGecko: round(median(pairs.map((p) => p.cg))),
      /** Wallets each could cost, on the calls both read. */
      meanHoldersCostedOwn: round(both[0]?.ownCosted ?? null, 1),
      meanWalletsWithBasisCoinGecko: round(both[0]?.cgBasis ?? null, 1),
    },
  };
}
