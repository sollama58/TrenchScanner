import { KOL_MAINS, SIDE_GAP_MINUTES, normalizeKolName, prisma, sideWalletRules } from "@trenchscanner/core";

/**
 * The Side Wallet Checker's figures for a cloud session (/stats/ops/side-wallets, user ask
 * 2026-12-08: "Cupsey's wallets, I see 0 but it should be a lot and used to be a lot"). A session
 * has the STATS_API_TOKEN but no database and no sign-in wallet, so it could not see why a KOL's
 * lists were empty. Read-only. The wallets here are KOLs and the on-chain wallets that bought
 * alongside them, the same data the free checker shows every signed-in user; no user's sign-in or
 * tracked wallets are read.
 */

const DAY_MS = 86_400_000;
/** Co-buyers listed per KOL: enough to see the near misses under the list cutoffs. */
const CANDIDATES = 40;
/** The fewest coins in common for a co-buyer to be listed here (the lists ask for 5 to 25). */
const CANDIDATE_MIN_SHARED = 3;
const LABELS_LISTED = 60;

/** Every KOL's stored list sizes and label counts, busiest first, and the labels as a whole. */
export async function sideWalletSummary(limit: number) {
  const [rows, labelCounts, labelMix] = await Promise.all([
    prisma.$queryRaw<
      {
        wallet: string;
        name: string | null;
        mainWallet: string | null;
        coins24h: number;
        coins7d: number;
        coins30d: number;
        s24: number;
        s7: number;
        s30: number;
        likelyBots: number;
        computedAt: Date;
      }[]
    >`
      SELECT s."wallet", k."name", k."mainWallet", s."coins24h", s."coins7d", s."coins30d",
             COALESCE(jsonb_array_length(s."sides"->'24h'), 0)::int AS s24,
             COALESCE(jsonb_array_length(s."sides"->'7d'), 0)::int AS s7,
             COALESCE(jsonb_array_length(s."sides"->'30d'), 0)::int AS s30,
             COALESCE(jsonb_array_length(s."sides"->'likelyBots'), 0)::int AS "likelyBots",
             s."computedAt"
      FROM "KolSideWallets" s
      LEFT JOIN "KolWallet" k ON k."wallet" = s."wallet"
      ORDER BY s."coins30d" DESC, s."wallet"
      LIMIT ${limit}`,
    prisma.kolPossibleSide.groupBy({ by: ["kolWallet"], _count: { _all: true } }),
    prisma.$queryRaw<
      { hours: number; transfer: boolean; highConfidence: boolean; rulesVersion: number; n: bigint }[]
    >`
      SELECT "hours", ("transfers" > 0) AS transfer, "highConfidence", "rulesVersion", COUNT(*) AS n
      FROM "KolPossibleSide"
      GROUP BY 1, 2, 3, 4
      ORDER BY 1, 2, 3, 4`,
  ]);
  const labels = new Map(labelCounts.map((r) => [r.kolWallet, r._count._all]));
  return {
    rules: sideWalletRules(),
    labels: labelMix.map((r) => ({ ...r, n: Number(r.n) })),
    kols: rows.map((r) => ({ ...r, labels: labels.get(r.wallet) ?? 0 })),
  };
}

/** One KOL: its group, its coins, the wallets that bought alongside it (near misses too), its labels. */
export async function sideWalletKolReport(kol: string) {
  const own = await prisma.kolWallet.findUnique({ where: { wallet: kol } });
  const main = own?.mainWallet ?? kol;
  const group = await prisma.kolWallet.findMany({
    where: { OR: [{ wallet: main }, { mainWallet: main }] },
    select: {
      wallet: true,
      name: true,
      twitter: true,
      source: true,
      mainWallet: true,
      seenAt: true,
      firstSeenAt: true,
      lastTradeAt: true,
    },
  });
  const groupWallets = [...new Set([main, ...group.map((g) => g.wallet)])];
  // Roster rows that look like the same KOL but are not in its group (a missed Known Side).
  const mainDef = KOL_MAINS.find((m) => m.wallet === main);
  const names = new Set(
    [own?.name, ...(mainDef?.names ?? [])].map((n) => normalizeKolName(n)).filter((n) => n.length >= 3),
  );
  const lookalikes = names.size
    ? await prisma.kolWallet.findMany({
        where: {
          wallet: { notIn: groupWallets },
          OR: [...names].map((n) => ({ name: { contains: n, mode: "insensitive" as const } })),
        },
        select: { wallet: true, name: true, twitter: true, mainWallet: true, seenAt: true },
        take: 20,
      })
    : [];

  const now = Date.now();
  const since30 = new Date(now - 30 * DAY_MS);
  const since7 = new Date(now - 7 * DAY_MS);
  const since24 = new Date(now - DAY_MS);
  const gapSeconds = SIDE_GAP_MINUTES * 60;

  const [stored, buys, candidates, labels, removals, funded, bots] = await Promise.all([
    prisma.kolSideWallets.findUnique({ where: { wallet: main } }),
    // Each group wallet's buys: on a read tape (what the lists count) and on any tape row at all.
    prisma.$queryRaw<
      {
        wallet: string;
        taped24: bigint;
        taped7: bigint;
        taped30: bigint;
        any30: bigint;
        lastBuyAt: Date | null;
      }[]
    >`
      SELECT a."wallet",
             COUNT(*) FILTER (WHERE t."tokenId" IS NOT NULL AND a."firstBuyAt" >= ${since24}) AS taped24,
             COUNT(*) FILTER (WHERE t."tokenId" IS NOT NULL AND a."firstBuyAt" >= ${since7}) AS taped7,
             COUNT(*) FILTER (WHERE t."tokenId" IS NOT NULL) AS taped30,
             COUNT(*) AS any30,
             MAX(a."firstBuyAt") AS "lastBuyAt"
      FROM "TokenWalletActivity" a
      LEFT JOIN "TokenTradeTape" t ON t."tokenId" = a."tokenId" AND t."status" IN ('done', 'partial')
      WHERE a."wallet" = ANY(${groupWallets}) AND a."buys" > 0 AND a."firstBuyAt" >= ${since30}
      GROUP BY a."wallet"`,
    // The wallets that first bought the KOL's coins within the gap, as the hourly job pairs them,
    // without its % and roster cutoffs: the near misses and the roster wallets show here too.
    prisma.$queryRaw<
      {
        side: string;
        s7: bigint;
        s30: bigint;
        gap30: number | null;
        own7: bigint | null;
        own30: bigint | null;
        rosterName: string | null;
        onRoster: boolean;
        botReason: string | null;
      }[]
    >`
      WITH kol AS (
        SELECT a."tokenId", MIN(a."firstBuyAt") AS "firstBuyAt"
        FROM "TokenWalletActivity" a
        JOIN "TokenTradeTape" t ON t."tokenId" = a."tokenId" AND t."status" IN ('done', 'partial')
        WHERE a."wallet" = ANY(${groupWallets}) AND a."buys" > 0 AND a."firstBuyAt" >= ${since30}
        GROUP BY a."tokenId"
      ), pair AS (
        SELECT o."wallet" AS side, kol."firstBuyAt" AS at,
               EXTRACT(EPOCH FROM (o."firstBuyAt" - kol."firstBuyAt")) AS gap
        FROM kol
        JOIN "TokenWalletActivity" o
          ON o."tokenId" = kol."tokenId"
         AND o."wallet" <> ALL(${groupWallets})
         AND o."buys" > 0
         AND o."firstBuyAt" BETWEEN kol."firstBuyAt" - make_interval(secs => ${gapSeconds})
                                AND kol."firstBuyAt" + make_interval(secs => ${gapSeconds})
      ), top AS (
        SELECT side,
               COUNT(*) FILTER (WHERE at >= ${since7}) AS s7,
               COUNT(*) AS s30,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY gap) AS gap30
        FROM pair
        GROUP BY side
        HAVING COUNT(*) >= ${CANDIDATE_MIN_SHARED}
        ORDER BY COUNT(*) DESC
        LIMIT ${CANDIDATES}
      ), own AS (
        SELECT a."wallet",
               COUNT(*) FILTER (WHERE a."firstBuyAt" >= ${since7}) AS own7,
               COUNT(*) AS own30
        FROM "TokenWalletActivity" a
        JOIN "TokenTradeTape" t ON t."tokenId" = a."tokenId" AND t."status" IN ('done', 'partial')
        WHERE a."wallet" IN (SELECT side FROM top) AND a."buys" > 0 AND a."firstBuyAt" >= ${since30}
        GROUP BY a."wallet"
      )
      SELECT top.side, top.s7, top.s30, top.gap30, own.own7, own.own30,
             k."name" AS "rosterName", (k."wallet" IS NOT NULL) AS "onRoster", b."reason" AS "botReason"
      FROM top
      LEFT JOIN own ON own."wallet" = top.side
      LEFT JOIN "KolWallet" k ON k."wallet" = top.side
      LEFT JOIN "SideWalletBot" b ON b."wallet" = top.side
      ORDER BY top.s30 DESC`,
    prisma.kolPossibleSide.findMany({
      where: { kolWallet: { in: groupWallets } },
      orderBy: [{ computedAt: "desc" }],
      take: LABELS_LISTED,
    }),
    prisma.kolSideLabelRemoval.findMany({
      where: { kolWallet: { in: groupWallets } },
      orderBy: { lastAt: "desc" },
      take: LABELS_LISTED,
    }),
    prisma.walletFunder.count({
      where: { funder: { in: groupWallets }, status: "found", wallet: { notIn: groupWallets } },
    }),
    prisma.sideWalletBot.findMany({
      where: { kols: { hasSome: groupWallets } },
      select: { wallet: true, reason: true, coins30d: true, coinShare: true, computedAt: true },
    }),
  ]);
  const labelCount = await prisma.kolPossibleSide.count({ where: { kolWallet: { in: groupWallets } } });

  const storedSides = (stored?.sides ?? {}) as Record<string, unknown[]>;
  const kolCoins = {
    "7d": stored?.coins7d ?? 0,
    "30d": stored?.coins30d ?? 0,
  };
  return {
    kol,
    main,
    rules: sideWalletRules(),
    group,
    lookalikes,
    stored: stored
      ? {
          coins: { "24h": stored.coins24h, "7d": stored.coins7d, "30d": stored.coins30d },
          computedAt: stored.computedAt,
          sides: Object.fromEntries(
            ["24h", "7d", "30d"].map((w) => [w, (storedSides[w] ?? []).slice(0, 20)]),
          ),
          sideCounts: Object.fromEntries(["24h", "7d", "30d"].map((w) => [w, (storedSides[w] ?? []).length])),
          likelyBots: storedSides.likelyBots ?? [],
        }
      : null,
    buys: buys.map((b) => ({
      wallet: b.wallet,
      taped24: Number(b.taped24),
      taped7: Number(b.taped7),
      taped30: Number(b.taped30),
      any30: Number(b.any30),
      lastBuyAt: b.lastBuyAt,
    })),
    candidates: candidates.map((c) => {
      const s7 = Number(c.s7);
      const s30 = Number(c.s30);
      const own7 = Number(c.own7 ?? 0);
      const own30 = Number(c.own30 ?? 0);
      return {
        wallet: c.side,
        shared7d: s7,
        shared30d: s30,
        pctOfKol7d: kolCoins["7d"] ? Math.round((s7 / kolCoins["7d"]) * 1000) / 10 : null,
        pctOfKol30d: kolCoins["30d"] ? Math.round((s30 / kolCoins["30d"]) * 1000) / 10 : null,
        ownCoins7d: own7,
        ownCoins30d: own30,
        // Its own coins bought alongside this KOL: a side wallet buys what its owner buys.
        loyalty30d: own30 ? Math.round((s30 / own30) * 1000) / 10 : null,
        medianGapSec: c.gap30 === null ? null : Math.round(c.gap30),
        onRoster: c.onRoster,
        rosterName: c.rosterName,
        botReason: c.botReason,
      };
    }),
    labels: { count: labelCount, latest: labels },
    removals,
    funded,
    bots,
  };
}

/** The most KOLs the summary lists. */
export const SIDE_SUMMARY_MAX = 400;
