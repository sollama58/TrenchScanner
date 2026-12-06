import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { COINGECKO_ANALYST_PROVIDERS, WINNER_BOOK_FEATURE, withApiFeature } from "../apiUsage.js";
import { createLogger } from "../logger.js";
import {
  fetchTopTraders,
  type TopTrader,
  type TopTradersResult,
} from "../datasources/coingeckoTopTraders.js";
import { fetchWalletPnl, type WalletPnlResult } from "../datasources/coingeckoWalletPnl.js";
import { RateGate } from "../datasources/rateGate.js";

const logger = createLogger("winner-book");

/**
 * The winner book's harvest (user ask 2026-12-06, "rebuild it now and make sure we save it so it
 * persists beyond when the key expires"; Winner Book, #6 of the Long Tail hackathon plan): every
 * graded coin's top traders, read once from CoinGecko's Analyst key (it expires 2026-12-31) and
 * stored in CgTopTrader for good. Coins that hit 2x go first, then the ones we alerted on, then
 * the rest, newest first within each.
 *
 * The key also serves the chart's one-second candles and Overhang's readings, so the harvest only
 * spends what they leave: it stops for the day once the key's whole spend, every reader's in every
 * process as ApiUsage counts it, reaches COINGECKO_ANALYST_DAILY_CREDITS less
 * COINGECKO_ANALYST_HARVEST_CHART_RESERVE. Its own calls are counted under their own provider
 * (COINGECKO_WINNER_BOOK_PROVIDER, apiUsage.ts), told from Overhang's by the feature they run under. Run by the API, the only service that holds the key; several instances
 * share the queue through claims.
 *
 * Once the coins that won or were alerted on are read, the book's top wallets get one read each of
 * their lifetime Solana profit (CgWalletPnl, CgWalletPnlCoin; user decision 2026-12-06), before
 * the other graded coins.
 *
 * Recorded only: no model, screen or card reads these rows yet. The book (winnerBookWallets) is
 * read on Admin, and wiring it into the Winners seat is the owner's call once it is measured.
 */

/** A graded row's anchor this old before its coin is queued: its trading has settled. */
const SETTLE_MS = 6 * 3_600_000;
/** The queue is topped up from CandidateOutcome this often. */
const ENQUEUE_EVERY_MS = 3 * 3_600_000;
/** A claim not finished in this long (a restart mid-batch) goes back to the queue. */
const STALE_CLAIM_MS = 30 * 60_000;
/** A failed read is tried again after this long, up to MAX_ATTEMPTS reads. */
const ERROR_RETRY_MS = 60 * 60_000;
const MAX_ATTEMPTS = 3;
const BATCH = 20;
/** Today's spend is re-read from ApiUsage this often. */
const SYNC_EVERY_MS = 2 * 60_000;
const IDLE_MS = 30 * 60_000;
const REFUSED_PAUSE_MS = 60 * 60_000;
const DAY_MS = 86_400_000;
/** The book ranks wallets in at least this many coins' top traders. */
const BOOK_MIN_COINS = 3;

/** Today's credits every process spent on the Analyst key, every reader's, as ApiUsage last counted them. */
export async function analystSpentToday(dayStart: Date): Promise<number> {
  const rows = await prisma.$queryRaw<{ credits: bigint | number | null }[]>(Prisma.sql`
    SELECT SUM("credits") AS credits FROM "ApiUsage"
    WHERE "bucket" >= ${dayStart} AND "provider" IN (${Prisma.join([...COINGECKO_ANALYST_PROVIDERS])})`);
  return Number(rows[0]?.credits ?? 0);
}

/** Queue priorities: higher is read first. */
export const HARVEST_PRIORITY = { won2x: 2, alerted: 1, other: 0 } as const;

/**
 * Queues every coin with a graded CandidateOutcome row (labels written, finalizedAt) whose anchor
 * is SETTLE_MS old, once: at priority won2x when a row won (hit2xIn1h, the goal's 2x, and not
 * disqualified), alerted when a row is an alert's or a filter match's anchor.
 * After the first run, only anchors since a day before the newest queued one are scanned.
 * Returns how many coins were added.
 */
export async function enqueueGradedCoins(now = new Date()): Promise<number> {
  const settled = new Date(now.getTime() - SETTLE_MS);
  return prisma.$executeRaw(Prisma.sql`
    INSERT INTO "CgTopTraderFetch" ("mint", "priority", "lastAnchorAt")
    SELECT t."mintAddress",
           MAX(CASE WHEN c."hit2xIn1h" AND c."disqualified" IS NOT TRUE THEN ${HARVEST_PRIORITY.won2x}
                    WHEN c."sampleKind" IN ('emission', 'match') THEN ${HARVEST_PRIORITY.alerted}
                    ELSE ${HARVEST_PRIORITY.other} END),
           MAX(c."anchorAt")
    FROM "CandidateOutcome" c
    JOIN "Token" t ON t."id" = c."tokenId"
    WHERE c."finalizedAt" IS NOT NULL
      AND c."anchorAt" < ${settled}
      AND c."anchorAt" >= COALESCE(
            (SELECT MAX("lastAnchorAt") FROM "CgTopTraderFetch") - INTERVAL '1 day',
            '-infinity'::timestamp)
    GROUP BY t."mintAddress"
    ON CONFLICT ("mint") DO NOTHING`);
}

/**
 * Puts stale claims and retryable failures back in the queue, then claims up to `n` coins of at
 * least `minPriority`.
 */
export async function claimCoins(n: number, now = new Date(), minPriority = 0): Promise<string[]> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "CgTopTraderFetch" SET "status" = 'queued'
    WHERE ("status" = 'claimed' AND "claimedAt" < ${new Date(now.getTime() - STALE_CLAIM_MS)})
       OR ("status" = 'error' AND "attempts" < ${MAX_ATTEMPTS}
           AND "claimedAt" < ${new Date(now.getTime() - ERROR_RETRY_MS)})`);
  // RETURNING keeps no order: the claimed rows are put back in the queue's.
  const rows = await prisma.$queryRaw<{ mint: string }[]>(Prisma.sql`
    WITH claimed AS (
      UPDATE "CgTopTraderFetch" f
      SET "status" = 'claimed', "claimedAt" = ${now}, "attempts" = f."attempts" + 1
      WHERE f."mint" IN (
        SELECT "mint" FROM "CgTopTraderFetch"
        WHERE "status" = 'queued' AND "priority" >= ${minPriority}
        ORDER BY "priority" DESC, "lastAnchorAt" DESC
        LIMIT ${n}
        FOR UPDATE SKIP LOCKED)
      RETURNING f."mint", f."priority", f."lastAnchorAt")
    SELECT "mint" FROM claimed ORDER BY "priority" DESC, "lastAnchorAt" DESC`);
  return rows.map((r) => r.mint);
}

/** Stores one coin's read: its traders (replacing any earlier copy) and its queue row's end state. */
export async function storeTopTraders(
  mint: string,
  result: Exclude<TopTradersResult, { kind: "refused" }>,
  now = new Date(),
): Promise<void> {
  if (result.kind === "missing") {
    await prisma.cgTopTraderFetch.update({
      where: { mint },
      data: { status: "missing", fetchedAt: now, traders: 0 },
    });
    return;
  }
  const traders: TopTrader[] = result.traders;
  await prisma.$transaction([
    prisma.cgTopTrader.deleteMany({ where: { mint } }),
    prisma.cgTopTrader.createMany({
      data: traders.map((t) => ({ mint, ...t, fetchedAt: now })),
      skipDuplicates: true,
    }),
    prisma.cgTopTraderFetch.update({
      where: { mint },
      data: { status: traders.length > 0 ? "ok" : "empty", fetchedAt: now, traders: traders.length },
    }),
  ]);
}

async function markCoinError(mint: string): Promise<void> {
  await prisma.cgTopTraderFetch.update({ where: { mint }, data: { status: "error" } });
}

/** Hands claimed coins back unread (the key refused, or the harvest is stopping). */
async function releaseCoins(mints: readonly string[]): Promise<void> {
  if (mints.length === 0) return;
  await prisma.cgTopTraderFetch.updateMany({
    where: { mint: { in: [...mints] }, status: "claimed" },
    data: { status: "queued", attempts: { decrement: 1 } },
  });
}

// ---------- the book's top wallets: their lifetime Solana profit ----------

/**
 * Queues the book's top `top` wallets (winnerBookWallets' order) for one lifetime-profit read each
 * (user decision 2026-12-06, "Lifetime PnL of top wallets"), once: nothing is added while any
 * wallet is queued already. Run when the coins that won or were alerted on are read, so the book
 * it ranks from holds them. Returns how many wallets were added.
 */
export async function enqueueBookWallets(top: number): Promise<number> {
  if (top <= 0 || (await prisma.cgWalletPnl.count()) > 0) return 0;
  const wallets = await winnerBookWallets(top, BOOK_MIN_COINS);
  if (wallets.length === 0) return 0;
  const { count } = await prisma.cgWalletPnl.createMany({
    data: wallets.map((w, i) => ({ wallet: w.wallet, bookRank: i + 1 })),
    skipDuplicates: true,
  });
  return count;
}

/** As claimCoins, for the queued wallets, the book's best first. */
export async function claimWallets(n: number, now = new Date()): Promise<string[]> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "CgWalletPnl" SET "status" = 'queued'
    WHERE ("status" = 'claimed' AND "claimedAt" < ${new Date(now.getTime() - STALE_CLAIM_MS)})
       OR ("status" = 'error' AND "attempts" < ${MAX_ATTEMPTS}
           AND "claimedAt" < ${new Date(now.getTime() - ERROR_RETRY_MS)})`);
  const rows = await prisma.$queryRaw<{ wallet: string }[]>(Prisma.sql`
    WITH claimed AS (
      UPDATE "CgWalletPnl" w
      SET "status" = 'claimed', "claimedAt" = ${now}, "attempts" = w."attempts" + 1
      WHERE w."wallet" IN (
        SELECT "wallet" FROM "CgWalletPnl"
        WHERE "status" = 'queued'
        ORDER BY "bookRank"
        LIMIT ${n}
        FOR UPDATE SKIP LOCKED)
      RETURNING w."wallet", w."bookRank")
    SELECT "wallet" FROM claimed ORDER BY "bookRank"`);
  return rows.map((r) => r.wallet);
}

/** Stores one wallet's read: its totals on its queue row and its coins (replacing any earlier copy). */
export async function storeWalletPnl(
  wallet: string,
  result: Exclude<WalletPnlResult, { kind: "refused" }>,
  now = new Date(),
): Promise<void> {
  if (result.kind === "missing") {
    await prisma.cgWalletPnl.update({
      where: { wallet },
      data: { status: "missing", fetchedAt: now, coinsStored: 0 },
    });
    return;
  }
  const { pnl } = result;
  await prisma.$transaction([
    prisma.cgWalletPnlCoin.deleteMany({ where: { wallet } }),
    prisma.cgWalletPnlCoin.createMany({
      data: pnl.coins.map((c) => ({ wallet, ...c, fetchedAt: now })),
      skipDuplicates: true,
    }),
    prisma.cgWalletPnl.update({
      where: { wallet },
      data: {
        status: "ok",
        fetchedAt: now,
        realizedPnlUsd: pnl.realizedPnlUsd,
        unrealizedPnlUsd: pnl.unrealizedPnlUsd,
        tokens: pnl.tokens,
        coinsStored: pnl.coins.length,
      },
    }),
  ]);
}

async function markWalletError(wallet: string): Promise<void> {
  await prisma.cgWalletPnl.update({ where: { wallet }, data: { status: "error" } });
}

async function releaseWallets(wallets: readonly string[]): Promise<void> {
  if (wallets.length === 0) return;
  await prisma.cgWalletPnl.updateMany({
    where: { wallet: { in: [...wallets] }, status: "claimed" },
    data: { status: "queued", attempts: { decrement: 1 } },
  });
}

export interface WinnerBookHarvestOptions {
  apiKey: string;
  perMinute: number;
  /** The key's credits a UTC day, across every process (COINGECKO_ANALYST_DAILY_CREDITS). */
  dailyCredits: number;
  /** Of those, what the harvest leaves to the chart (COINGECKO_ANALYST_HARVEST_CHART_RESERVE). */
  chartReserve: number;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readSpent?: (dayStart: Date) => Promise<number>;
  /** The book's wallets given a lifetime-profit read (COINGECKO_ANALYST_WALLET_PNL_TOP); 0 = none. */
  walletPnlTop?: number;
  fetch?: (mint: string) => Promise<TopTradersResult>;
  fetchWallet?: (wallet: string) => Promise<WalletPnlResult>;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * The day's harvest budget: what the key's day still allows the harvest, from every process's
 * spend as ApiUsage last counted it plus this harvest's calls since.
 */
export class HarvestBudget {
  private day = -1;
  private synced = 0;
  private local = 0;
  private syncedAt = -Infinity;

  constructor(
    private readonly limit: number,
    private readonly readSpent: (dayStart: Date) => Promise<number>,
    private readonly now: () => number,
  ) {}

  async left(): Promise<number> {
    const t = this.now();
    const day = Math.floor(t / DAY_MS) * DAY_MS;
    if (day !== this.day || t - this.syncedAt >= SYNC_EVERY_MS) {
      this.synced = await this.readSpent(new Date(day));
      this.day = day;
      this.local = 0;
      this.syncedAt = t;
    }
    return this.limit - this.synced - this.local;
  }

  spend(): void {
    this.local += 1;
  }

  /** Until the next UTC day. */
  msToNextDay(): number {
    const t = this.now();
    return Math.floor(t / DAY_MS) * DAY_MS + DAY_MS - t;
  }
}

/**
 * Starts the harvest loop. Returns a stop function that ends it after the read in flight and
 * hands back the coins it had claimed.
 */
export function startWinnerBookHarvest(options: WinnerBookHarvestOptions): () => Promise<void> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? abortableSleep;
  const gate = new RateGate({ name: "coingecko-harvest", perMinute: options.perMinute, burst: 1, now });
  const fetchCoin =
    options.fetch ?? ((mint: string) => fetchTopTraders(mint, { apiKey: options.apiKey, gate }));
  const fetchWallet =
    options.fetchWallet ?? ((wallet: string) => fetchWalletPnl(wallet, { apiKey: options.apiKey, gate }));
  const walletTop = options.walletPnlTop ?? 0;
  const budget = new HarvestBudget(
    Math.max(0, options.dailyCredits - options.chartReserve),
    options.readSpent ?? analystSpentToday,
    now,
  );
  const controller = new AbortController();
  const { signal } = controller;
  let lastEnqueue = -Infinity;
  let stored = 0;

  type Read = TopTradersResult | WalletPnlResult;
  interface Work {
    what: "coin" | "wallet";
    keys: string[];
    read: (key: string) => Promise<Read>;
    store: (key: string, result: Exclude<Read, { kind: "refused" }>) => Promise<void>;
    markError: (key: string) => Promise<void>;
    release: (keys: readonly string[]) => Promise<void>;
  }
  const coinWork = (keys: string[]): Work => ({
    what: "coin",
    keys,
    read: fetchCoin,
    store: (k, r) => storeTopTraders(k, r as Exclude<TopTradersResult, { kind: "refused" }>, new Date(now())),
    markError: markCoinError,
    release: releaseCoins,
  });
  const walletWork = (keys: string[]): Work => ({
    what: "wallet",
    keys,
    read: fetchWallet,
    store: (k, r) => storeWalletPnl(k, r as Exclude<WalletPnlResult, { kind: "refused" }>, new Date(now())),
    markError: markWalletError,
    release: releaseWallets,
  });

  /**
   * What to read next: the coins that won or were alerted on, then the book's top wallets (queued
   * once those coins are read), then every other graded coin.
   */
  const nextWork = async (): Promise<Work | null> => {
    const t = new Date(now());
    const first = await claimCoins(BATCH, t, HARVEST_PRIORITY.alerted);
    if (first.length > 0) return coinWork(first);
    if (walletTop > 0) {
      const added = await enqueueBookWallets(walletTop);
      if (added > 0) logger.info("winner book wallets queued for their lifetime profit", { added });
      const wallets = await claimWallets(BATCH, t);
      if (wallets.length > 0) return walletWork(wallets);
    }
    const rest = await claimCoins(BATCH, t, HARVEST_PRIORITY.other);
    return rest.length > 0 ? coinWork(rest) : null;
  };

  const loop = async (): Promise<void> => {
    logger.info("winner book harvest started", {
      perMinute: options.perMinute,
      dayLimit: Math.max(0, options.dailyCredits - options.chartReserve),
      walletTop,
    });
    while (!signal.aborted) {
      if (now() - lastEnqueue >= ENQUEUE_EVERY_MS) {
        const added = await enqueueGradedCoins(new Date(now()));
        lastEnqueue = now();
        if (added > 0) logger.info("winner book coins queued", { added });
      }
      if ((await budget.left()) <= 0) {
        logger.info("winner book harvest resting: the day's share of the Analyst key is spent", { stored });
        await sleep(Math.min(budget.msToNextDay() + 60_000, IDLE_MS), signal);
        continue;
      }
      const work = await nextWork();
      if (!work) {
        await sleep(IDLE_MS, signal);
        continue;
      }
      let i = 0;
      for (; i < work.keys.length && !signal.aborted; i++) {
        if ((await budget.left()) <= 0) break;
        const key = work.keys[i]!;
        budget.spend();
        let result: Read;
        try {
          result = await withApiFeature(WINNER_BOOK_FEATURE, () => work.read(key));
        } catch (err) {
          logger.warn("winner book read failed", { what: work.what, key, error: String(err) });
          await work.markError(key);
          continue;
        }
        if (result.kind === "refused") {
          logger.warn("CoinGecko Analyst key refused the winner book's read; harvest rests", {
            what: work.what,
            status: result.status,
          });
          break;
        }
        await work.store(key, result);
        stored += 1;
        if (stored % 1_000 === 0) logger.info("winner book progress", { stored });
      }
      const unread = work.keys.slice(i);
      await work.release(unread);
      if (unread.length > 0 && !signal.aborted && (await budget.left()) > 0) {
        await sleep(REFUSED_PAUSE_MS, signal);
      }
    }
  };

  const running = loop().catch((err: unknown) => {
    logger.error("winner book harvest stopped on an error", { error: String(err) });
  });
  return async () => {
    controller.abort();
    await running;
  };
}

export interface WinnerBookWallet {
  wallet: string;
  /** Graded coins where it is among the top 50 traders by realized profit. */
  coins: number;
  /** Of those, the coins where its realized profit is positive. */
  profitable: number;
  /** Of those, the coins where it sold at least twice what it bought, in USD. */
  doubled: number;
  realizedPnlUsd: number;
  buyUsd: number;
  /** Whether our own hourly wallet book (WalletRisk) labels it a winner. */
  ourWinner: boolean | null;
  /** Its lifetime realized Solana profit in USD, once its CgWalletPnl read is in. */
  lifetimePnlUsd: number | null;
}

/**
 * The book: wallets ranked by how many graded coins they at least doubled their money on, then by
 * realized profit, among wallets in at least `minCoins` coins' top traders.
 */
export async function winnerBookWallets(limit = 50, minCoins = 3): Promise<WinnerBookWallet[]> {
  const rows = await prisma.$queryRaw<
    {
      wallet: string;
      coins: bigint;
      profitable: bigint;
      doubled: bigint;
      pnl: number | null;
      buy: number | null;
      winner: boolean | null;
      lifetime: number | null;
    }[]
  >(Prisma.sql`
    SELECT b."wallet", b."coins", b."profitable", b."doubled", b."pnl", b."buy", w."winner",
           p."realizedPnlUsd" AS "lifetime"
    FROM (
      SELECT "wallet",
             COUNT(*) AS "coins",
             COUNT(*) FILTER (WHERE "realizedPnlUsd" > 0) AS "profitable",
             COUNT(*) FILTER (WHERE "buyUsd" > 0 AND "sellUsd" >= 2 * "buyUsd") AS "doubled",
             SUM("realizedPnlUsd") AS "pnl",
             SUM("buyUsd") AS "buy"
      FROM "CgTopTrader"
      GROUP BY "wallet"
      HAVING COUNT(*) >= ${minCoins}
    ) b
    LEFT JOIN "WalletRisk" w ON w."wallet" = b."wallet"
    LEFT JOIN "CgWalletPnl" p ON p."wallet" = b."wallet"
    ORDER BY b."doubled" DESC, b."pnl" DESC NULLS LAST
    LIMIT ${limit}`);
  return rows.map((r) => ({
    wallet: r.wallet,
    coins: Number(r.coins),
    profitable: Number(r.profitable),
    doubled: Number(r.doubled),
    realizedPnlUsd: r.pnl ?? 0,
    buyUsd: r.buy ?? 0,
    ourWinner: r.winner,
    lifetimePnlUsd: r.lifetime,
  }));
}

/** The harvest's progress: queue rows by status and priority, and the traders stored. */
export async function winnerBookProgress(): Promise<{
  queue: { status: string; priority: number; coins: number }[];
  traders: number;
  wallets: number;
  walletPnl: { status: string; wallets: number }[];
}> {
  const [queue, counts, walletPnl] = await Promise.all([
    prisma.$queryRaw<{ status: string; priority: number; coins: bigint }[]>(Prisma.sql`
      SELECT "status", "priority", COUNT(*) AS "coins" FROM "CgTopTraderFetch"
      GROUP BY "status", "priority" ORDER BY "priority" DESC, "status"`),
    prisma.$queryRaw<{ traders: bigint; wallets: bigint }[]>(Prisma.sql`
      SELECT COUNT(*) AS "traders", COUNT(DISTINCT "wallet") AS "wallets" FROM "CgTopTrader"`),
    prisma.cgWalletPnl.groupBy({ by: ["status"], _count: true }),
  ]);
  return {
    queue: queue.map((q) => ({ status: q.status, priority: q.priority, coins: Number(q.coins) })),
    traders: Number(counts[0]?.traders ?? 0),
    wallets: Number(counts[0]?.wallets ?? 0),
    walletPnl: walletPnl.map((w) => ({ status: w.status, wallets: w._count })),
  };
}
