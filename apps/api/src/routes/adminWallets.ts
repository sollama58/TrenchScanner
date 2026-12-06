import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  prisma,
  Prisma,
  KNOWN_DUMPER,
  lastRebuiltAt,
  MIN_LABEL_APPEARANCES,
  RISKY_WALLET_SCORE,
  sideWalletRules,
  STOP_ROLES,
  WINNER,
  winnerBookProgress,
  winnerBookWallets,
  type StopCause,
  type StopRole,
} from "@trenchscanner/core";
import { ADMIN_STALE_ON_ERROR_MS, SharedCache } from "../sharedCache.js";
/** Admin reports answer with a stale copy on a failed fill only while it is recent (ADMIN_STALE_ON_ERROR_MS). */
const ADMIN_CACHE = { maxStaleOnErrorMs: ADMIN_STALE_ON_ERROR_MS };

/**
 * The Admin "Wallets" section (brief: notes/hit-catch-2026-10-13/wallet-risk-brief.md): the
 * riskiest wallets by their composite score (WalletRisk, rebuilt hourly by the trainer), one
 * wallet's coins, one coin's holders and first buyers with their scores, and what led the stops
 * over the last day (CandidateOutcome.stopCause, from the trade tape). Behind the admin wallet
 * check (registered under its preHandler in server.ts), read-only.
 */

const OVERVIEW_CACHE_MS = 60_000;
const DAY_MS = 24 * 3_600_000;

const address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "not a Solana address");
const walletSchema = z.object({ wallet: address });
const mintSchema = z.object({ mint: address });
const listSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  minCoins: z.coerce.number().int().min(2).max(50).default(3),
});

export interface StopCauseSummary {
  hours: number;
  stops: number;
  /** Stops each role led (the largest share of the SOL sold). */
  led: Record<StopRole, number>;
  /** Each role's mean share of the selling, across the stops. */
  meanShare: Record<StopRole, number>;
  medianSellers: number | null;
}

/** Exported for tests. */
export function summarizeStopCauses(causes: readonly StopCause[], hours: number): StopCauseSummary {
  const led = Object.fromEntries(STOP_ROLES.map((r) => [r, 0])) as Record<StopRole, number>;
  const sum = Object.fromEntries(STOP_ROLES.map((r) => [r, 0])) as Record<StopRole, number>;
  const counted = causes.filter((c) => c.lead !== null);
  for (const c of counted) {
    led[c.lead!] += 1;
    for (const r of STOP_ROLES) sum[r] += c.shares[r] ?? 0;
  }
  const sellers = causes.map((c) => c.sellers).sort((a, b) => a - b);
  return {
    hours,
    stops: causes.length,
    led,
    meanShare: Object.fromEntries(
      STOP_ROLES.map((r) => [
        r,
        counted.length > 0 ? Math.round((sum[r] / counted.length) * 1000) / 1000 : 0,
      ]),
    ) as Record<StopRole, number>,
    medianSellers: sellers.length > 0 ? sellers[Math.floor(sellers.length / 2)]! : null,
  };
}

async function buildOverview(limit: number, minCoins: number) {
  const now = Date.now();
  const since = new Date(now - DAY_MS);
  const [wallets, winners, risky, winnerCount, newest, tapes, tapes24h, causes] = await Promise.all([
    prisma.walletRisk.findMany({
      where: { appearances: { gte: minCoins } },
      orderBy: [{ score: "desc" }, { appearances: "desc" }],
      take: limit,
    }),
    // The win side (user ask 2026-10-13): the wallets labelled winners, best record first.
    prisma.walletRisk.findMany({
      where: { appearances: { gte: minCoins }, winner: true },
      orderBy: [{ winScore: "desc" }, { wins: "desc" }, { appearances: "desc" }],
      take: limit,
    }),
    prisma.walletRisk.count({ where: { score: { gte: RISKY_WALLET_SCORE } } }),
    prisma.walletRisk.count({ where: { winner: true } }),
    prisma.walletRisk.findFirst({ orderBy: { computedAt: "desc" }, select: { computedAt: true } }),
    prisma.tokenTradeTape.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.tokenTradeTape.groupBy({
      by: ["status", "source"],
      where: { readAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.candidateOutcome.findMany({
      where: { anchorAt: { gte: since }, stopCause: { not: Prisma.DbNull } },
      select: { stopCause: true },
    }),
  ]);
  return {
    // The last rebuild: the job rewrites only rows whose figures changed, so the newest row can be older.
    computedAt: newest ? await lastRebuiltAt("wallet-risk", newest.computedAt) : null,
    scoredWallets: await prisma.walletRisk.count(),
    riskyWallets: risky,
    riskyScore: RISKY_WALLET_SCORE,
    winnerWallets: winnerCount,
    winnerRule: {
      minWins: WINNER.minWins,
      lowerBoundVsMarket: WINNER.lowerBoundVsMarket,
      minCoins: MIN_LABEL_APPEARANCES,
    },
    dumperRule: {
      minDumps: KNOWN_DUMPER.minDumps,
      minRate: KNOWN_DUMPER.minRate,
      minCoins: MIN_LABEL_APPEARANCES,
    },
    tapes: Object.fromEntries(tapes.map((t) => [t.status, t._count._all])),
    tapes24h: tapes24h.map((t) => ({ status: t.status, source: t.source, count: t._count._all })),
    stopCauses: summarizeStopCauses(
      causes.map((c) => c.stopCause as unknown as StopCause).filter((c) => c && c.v === 1),
      24,
    ),
    wallets: wallets.map(walletRow),
    winners: winners.map(walletRow),
  };
}

const walletRow = (w: {
  wallet: string;
  score: number;
  appearances: number;
  dumps: number;
  fastExits: number;
  snipes: number;
  wins: number;
  earlyWins: number;
  winScore: number;
  dumper: boolean;
  winner: boolean;
  sniper: boolean;
  medianSupplyPct: number | null;
  solIn: number;
  solOut: number;
  lastSeenAt: Date;
}) => ({
  wallet: w.wallet,
  score: w.score,
  appearances: w.appearances,
  dumps: w.dumps,
  fastExits: w.fastExits,
  snipes: w.snipes,
  wins: w.wins,
  earlyWins: w.earlyWins,
  winScore: w.winScore,
  dumper: w.dumper,
  winner: w.winner,
  sniper: w.sniper,
  medianSupplyPct: w.medianSupplyPct,
  solIn: w.solIn,
  solOut: w.solOut,
  lastSeenAt: w.lastSeenAt,
});

const roleList = (a: {
  isCreator: boolean;
  firstBuyerRank: number | null;
  launchSniper: boolean;
  top10AtAnchor: boolean;
  fastExit: boolean;
  dumpedIntoStop: boolean;
}) =>
  [
    a.isCreator && "creator",
    a.launchSniper && "sniper",
    a.firstBuyerRank !== null && `buyer #${a.firstBuyerRank}`,
    a.top10AtAnchor && "top 10",
    a.fastExit && "fast exit",
    a.dumpedIntoStop && "sold into stop",
  ].filter((r): r is string => typeof r === "string");

async function walletDetail(wallet: string) {
  const [risk, cohort, activity] = await Promise.all([
    prisma.walletRisk.findUnique({ where: { wallet } }),
    // The recurring cohort it is in (the hourly cohort book, 2026-11-01); null when in none.
    prisma.walletCohort.findUnique({ where: { wallet } }),
    prisma.tokenWalletActivity.findMany({
      where: { wallet },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { token: { select: { mintAddress: true, symbol: true, tradeTape: true } } },
    }),
  ]);
  const outcomeIds = activity.map((a) => a.token.tradeTape?.outcomeId).filter((id): id is string => !!id);
  const outcomes = new Map(
    (
      await prisma.candidateOutcome.findMany({
        where: { id: { in: outcomeIds } },
        select: { id: true, hit2xIn1h: true, disqualified: true, stoppedAt: true, peak1hReturnPct: true },
      })
    ).map((o) => [o.id, o]),
  );
  // The Wallet Score stays hidden (user ask 2026-10-16): it is a model input, not a reading.
  const shown = risk ? (({ walletScore: _hidden, walletScoreV2: _hiddenV2, ...rest }) => rest)(risk) : null;
  return {
    wallet,
    risk: shown,
    cohort: cohort
      ? { id: cohort.cohortId, size: cohort.size, coins: cohort.coins, creatorCoins: cohort.creatorCoins }
      : null,
    coins: activity.map((a) => {
      const o = a.token.tradeTape?.outcomeId ? outcomes.get(a.token.tradeTape.outcomeId) : undefined;
      return {
        mint: a.token.mintAddress,
        symbol: a.token.symbol,
        reason: a.token.tradeTape?.reason ?? null,
        anchorAt: a.token.tradeTape?.anchorAt ?? null,
        outcome: o ? (o.hit2xIn1h && !o.disqualified ? "win" : o.stoppedAt ? "stop" : "fizzle") : null,
        solIn: a.solIn,
        solOut: a.solOut,
        boughtPct: a.boughtPct,
        heldPctAtAnchor: a.heldPctAtAnchor,
        dumpSol: a.dumpSol,
        roles: roleList(a),
      };
    }),
  };
}

async function coinDetail(mint: string) {
  const token = await prisma.token.findUnique({
    where: { mintAddress: mint },
    select: { id: true, symbol: true, tradeTape: true },
  });
  if (!token) return null;
  const activity = await prisma.tokenWalletActivity.findMany({
    where: {
      tokenId: token.id,
      OR: [
        { top10AtAnchor: true },
        { firstBuyerRank: { not: null } },
        { isCreator: true },
        { dumpedIntoStop: true },
      ],
    },
  });
  const scores = new Map(
    (
      await prisma.walletRisk.findMany({
        where: { wallet: { in: activity.map((a) => a.wallet) } },
        select: { wallet: true, score: true, appearances: true, winScore: true, dumper: true, winner: true },
      })
    ).map((w) => [w.wallet, w]),
  );
  const ref = token.tradeTape?.outcomeId
    ? await prisma.candidateOutcome.findUnique({
        where: { id: token.tradeTape.outcomeId },
        select: { stopCause: true, hit2xIn1h: true, stoppedAt: true },
      })
    : null;
  return {
    mint,
    symbol: token.symbol,
    tape: token.tradeTape,
    stopCause: ref?.stopCause ?? null,
    wallets: activity
      .map((a) => ({
        wallet: a.wallet,
        score: scores.get(a.wallet)?.score ?? null,
        winScore: scores.get(a.wallet)?.winScore ?? null,
        dumper: scores.get(a.wallet)?.dumper ?? false,
        winner: scores.get(a.wallet)?.winner ?? false,
        coins: scores.get(a.wallet)?.appearances ?? null,
        firstBuyerRank: a.firstBuyerRank,
        heldPctAtAnchor: a.heldPctAtAnchor,
        boughtPct: a.boughtPct,
        solIn: a.solIn,
        solOut: a.solOut,
        dumpSol: a.dumpSol,
        roles: roleList(a),
      }))
      .sort((a, b) => (b.heldPctAtAnchor ?? 0) - (a.heldPctAtAnchor ?? 0)),
  };
}

/** The most bots and removed labels the "Bots and removed sides" view lists, newest first. */
const BOTS_LIMIT = 500;

/**
 * The "Bots and removed sides" view (user ask 2026-10-17): the wallets the Side Wallet Checker reads
 * as bots (SideWalletBot) and the KOL side labels taken from or kept from them (KolSideLabelRemoval),
 * both written hourly by the worker's kolSideWalletsJob.ts, with the KOLs named from the roster.
 */
async function sideBots() {
  const [bots, removals, botCount, removalCount] = await Promise.all([
    prisma.sideWalletBot.findMany({ orderBy: [{ computedAt: "desc" }, { wallet: "asc" }], take: BOTS_LIMIT }),
    prisma.kolSideLabelRemoval.findMany({
      orderBy: [{ lastAt: "desc" }, { wallet: "asc" }],
      take: BOTS_LIMIT,
    }),
    prisma.sideWalletBot.count(),
    prisma.kolSideLabelRemoval.count(),
  ]);
  const kolWallets = [...new Set([...bots.flatMap((b) => b.kols), ...removals.map((r) => r.kolWallet)])];
  const kolNames = new Map(
    (
      await prisma.kolWallet.findMany({
        where: { wallet: { in: kolWallets } },
        select: { wallet: true, name: true, twitter: true },
      })
    ).map((k) => [k.wallet, k.name ?? (k.twitter ? `@${k.twitter}` : null)]),
  );
  const removedOf = new Map<string, number>();
  for (const r of removals) removedOf.set(r.wallet, (removedOf.get(r.wallet) ?? 0) + 1);
  const newest = bots[0]?.computedAt ?? null;
  const rules = sideWalletRules();
  return {
    computedAt: await lastRebuiltAt("kol-side-wallets", newest),
    rules: { bot: rules.bot, likelyBot: rules.likelyBot, holdDays: rules.holdDays },
    botCount,
    removalCount,
    bots: bots.map((b) => ({
      wallet: b.wallet,
      reason: b.reason,
      coins30d: b.coins30d,
      coinShare: b.coinShare,
      kols: b.kols.map((wallet) => ({ wallet, name: kolNames.get(wallet) ?? null })),
      removedLabels: removedOf.get(b.wallet) ?? 0,
      firstSeenAt: b.firstSeenAt,
      computedAt: b.computedAt,
    })),
    removals: removals.map((r) => ({
      wallet: r.wallet,
      kolWallet: r.kolWallet,
      kolName: kolNames.get(r.kolWallet) ?? null,
      reason: r.reason,
      held: r.held,
      pct: r.pct,
      shared: r.shared,
      kolCoins: r.kolCoins,
      hours: r.hours,
      transfers: r.transfers,
      firstAt: r.firstAt,
      lastAt: r.lastAt,
    })),
  };
}

export async function registerAdminWalletRoutes(app: FastifyInstance) {
  const bots = new SharedCache<Awaited<ReturnType<typeof sideBots>>>(OVERVIEW_CACHE_MS, ADMIN_CACHE);
  app.get("/wallets/bots", async () => bots.get(sideBots));

  // The winner book (user ask 2026-12-06): the harvest's progress and the wallets ranked from
  // CoinGecko's top traders of every graded coin (core's wallets/winnerBookHarvest.ts).
  const book = new SharedCache<{
    progress: Awaited<ReturnType<typeof winnerBookProgress>>;
    wallets: Awaited<ReturnType<typeof winnerBookWallets>>;
  }>(OVERVIEW_CACHE_MS, ADMIN_CACHE);
  app.get("/wallets/winner-book", async () =>
    book.get(async () => {
      const [progress, wallets] = await Promise.all([winnerBookProgress(), winnerBookWallets(100, 3)]);
      return { progress, wallets };
    }),
  );

  const overview = new Map<string, SharedCache<Awaited<ReturnType<typeof buildOverview>>>>();
  app.get("/wallets", async (request, reply) => {
    const parsed = listSchema.safeParse(request.query);
    if (!parsed.success)
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    const key = `${parsed.data.limit}:${parsed.data.minCoins}`;
    let cache = overview.get(key);
    if (!cache) {
      if (overview.size > 16) overview.clear();
      cache = new SharedCache(OVERVIEW_CACHE_MS, ADMIN_CACHE);
      overview.set(key, cache);
    }
    return cache.get(() => buildOverview(parsed.data.limit, parsed.data.minCoins));
  });

  app.get("/wallets/coin/:mint", async (request, reply) => {
    const parsed = mintSchema.safeParse(request.params);
    if (!parsed.success)
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    const out = await coinDetail(parsed.data.mint);
    if (!out) return reply.code(404).send({ error: "no such coin" });
    return out;
  });

  app.get("/wallets/:wallet", async (request, reply) => {
    const parsed = walletSchema.safeParse(request.params);
    if (!parsed.success)
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    return walletDetail(parsed.data.wallet);
  });
}
