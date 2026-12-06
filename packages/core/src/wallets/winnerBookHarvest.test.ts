import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../db.js";
import type { TopTrader, TopTradersResult } from "../datasources/coingeckoTopTraders.js";
import type { WalletPnlResult } from "../datasources/coingeckoWalletPnl.js";
import {
  analystSpentToday,
  claimCoins,
  claimWallets,
  enqueueBookWallets,
  enqueueGradedCoins,
  HarvestBudget,
  HARVEST_PRIORITY,
  startWinnerBookHarvest,
  storeTopTraders,
  storeWalletPnl,
  winnerBookProgress,
  winnerBookWallets,
} from "./winnerBookHarvest.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-06T12:00:00Z");
/** A distinct valid address per tag: "wbk" + the tag, padded with base58 to 44. */
const addr = (tag: string) => `Wbk${tag}`.padEnd(44, "z").replace(/[0OIl]/g, "1");
const MINTS = {
  won: addr("Won"),
  alerted: addr("Alert"),
  plain: addr("Plain"),
  fresh: addr("Fresh"),
  open: addr("Open"),
};

function trader(wallet: string, buyUsd: number, sellUsd: number): TopTrader {
  return {
    wallet,
    rank: 1,
    realizedPnlUsd: sellUsd - buyUsd,
    unrealizedPnlUsd: null,
    tokenBalance: 0,
    avgBuyPriceUsd: null,
    avgSellPriceUsd: null,
    buyCount: 1,
    sellCount: 1,
    buyTokens: null,
    sellTokens: null,
    buyUsd,
    sellUsd,
    label: null,
    name: null,
    addressType: null,
  };
}

async function clean() {
  await prisma.cgWalletPnlCoin.deleteMany({});
  await prisma.cgWalletPnl.deleteMany({});
  await prisma.cgTopTrader.deleteMany({});
  await prisma.cgTopTraderFetch.deleteMany({});
  await prisma.candidateOutcome.deleteMany({ where: { token: { mintAddress: { startsWith: "Wbk" } } } });
  await prisma.token.deleteMany({ where: { mintAddress: { startsWith: "Wbk" } } });
}

async function outcome(
  mint: string,
  hoursAgo: number,
  opts: { won?: boolean; kind?: string; graded?: boolean } = {},
): Promise<void> {
  const token = await prisma.token.upsert({
    where: { mintAddress: mint },
    create: { mintAddress: mint },
    update: {},
  });
  const anchorAt = new Date(NOW - hoursAgo * HOUR);
  await prisma.candidateOutcome.create({
    data: {
      tokenId: token.id,
      anchorAt,
      anchorPriceUsd: 1,
      anchorMcapUsd: 10_000,
      sampleKind: opts.kind ?? "hourly",
      features: {},
      nextCheckAt: anchorAt,
      peak1hPriceUsd: 1,
      low1hPriceUsd: 1,
      lowBefore2xPriceUsd: 1,
      peak24hPriceUsd: 1,
      finalizedAt: opts.graded === false ? null : new Date(anchorAt.getTime() + HOUR),
      hit2xIn1h: opts.won ?? false,
      disqualified: false,
    },
  });
}

describe.skipIf(!dbAvailable)("winner book harvest", () => {
  beforeEach(clean);
  afterAll(clean);

  it("queues settled graded coins once, winners then alerts, newest first", async () => {
    await outcome(MINTS.plain, 20);
    await outcome(MINTS.won, 30, { won: true });
    await outcome(MINTS.won, 10);
    await outcome(MINTS.alerted, 40, { kind: "emission" });
    await outcome(MINTS.fresh, 2); // not settled yet
    await outcome(MINTS.open, 30, { graded: false }); // not graded
    expect(await enqueueGradedCoins(new Date(NOW))).toBe(3);
    expect(await enqueueGradedCoins(new Date(NOW))).toBe(0);
    const rows = await prisma.cgTopTraderFetch.findMany({ orderBy: { mint: "asc" } });
    expect(Object.fromEntries(rows.map((r) => [r.mint, r.priority]))).toEqual({
      [MINTS.won]: HARVEST_PRIORITY.won2x,
      [MINTS.alerted]: HARVEST_PRIORITY.alerted,
      [MINTS.plain]: HARVEST_PRIORITY.other,
    });
    expect(await claimCoins(2, new Date(NOW))).toEqual([MINTS.won, MINTS.alerted]);
    expect(await claimCoins(5, new Date(NOW))).toEqual([MINTS.plain]);
    expect(await claimCoins(5, new Date(NOW))).toEqual([]);
    // A claim left unfinished for half an hour goes back to the queue.
    expect(await claimCoins(5, new Date(NOW + HOUR))).toHaveLength(3);
  });

  it("stores traders, ranks the book, and records empty and missing coins", async () => {
    for (const m of [MINTS.won, MINTS.alerted, MINTS.plain, MINTS.open]) await outcome(m, 20);
    await enqueueGradedCoins(new Date(NOW));
    await claimCoins(10, new Date(NOW));
    const shark = addr("Shark");
    const fish = addr("Fish");
    await storeTopTraders(MINTS.won, {
      kind: "ok",
      traders: [trader(shark, 100, 300), trader(fish, 100, 50)],
    });
    await storeTopTraders(MINTS.alerted, {
      kind: "ok",
      traders: [trader(shark, 100, 250), trader(fish, 100, 150)],
    });
    await storeTopTraders(MINTS.plain, {
      kind: "ok",
      traders: [trader(shark, 100, 90), trader(fish, 100, 400)],
    });
    await storeTopTraders(MINTS.open, { kind: "ok", traders: [] });
    const book = await winnerBookWallets(10, 3);
    expect(book.map((w) => [w.wallet, w.coins, w.profitable, w.doubled])).toEqual([
      [shark, 3, 2, 2],
      [fish, 3, 2, 1],
    ]);
    expect(book[0]!.realizedPnlUsd).toBeCloseTo(340);
    const progress = await winnerBookProgress();
    expect(progress.traders).toBe(6);
    expect(progress.wallets).toBe(2);
    expect(progress.queue.find((q) => q.status === "empty")?.coins).toBe(1);
    expect(progress.queue.find((q) => q.status === "ok")?.coins).toBe(3);
  });

  it("stops at the day's limit, hands back what it claimed, and rests on a refused key", async () => {
    for (const [i, m] of Object.values(MINTS).entries()) await outcome(m, 20 + i);
    const calls: string[] = [];
    const results: Record<string, TopTradersResult> = {};
    const sleeps: number[] = [];
    let stop: (() => Promise<void>) | null = null;
    const done = new Promise<void>((resolve) => {
      stop = startWinnerBookHarvest({
        apiKey: "k",
        perMinute: 6_000,
        dailyCredits: 13,
        chartReserve: 10, // 3 a day for the harvest
        now: () => NOW,
        readSpent: async () => 0,
        fetch: async (mint) => {
          calls.push(mint);
          return results[mint] ?? { kind: "ok", traders: [trader(addr("Shark"), 1, 3)] };
        },
        sleep: async (ms) => {
          sleeps.push(ms);
          resolve();
          await new Promise((r) => setTimeout(r, 5));
        },
      });
    });
    await done;
    await stop!();
    expect(calls).toHaveLength(3);
    expect(sleeps[0]).toBeGreaterThan(0);
    const states = await prisma.cgTopTraderFetch.groupBy({ by: ["status"], _count: true });
    expect(Object.fromEntries(states.map((s) => [s.status, s._count]))).toEqual({ ok: 3, queued: 2 });

    // A refused key hands its coin back unread and rests.
    calls.length = 0;
    sleeps.length = 0;
    const next = (await prisma.cgTopTraderFetch.findMany({ where: { status: "queued" } })).map((r) => r.mint);
    for (const m of next) results[m] = { kind: "refused", status: 401 };
    const rested = new Promise<void>((resolve) => {
      stop = startWinnerBookHarvest({
        apiKey: "k",
        perMinute: 6_000,
        dailyCredits: 100,
        chartReserve: 0,
        now: () => NOW,
        readSpent: async () => 0,
        fetch: async (mint) => {
          calls.push(mint);
          return results[mint]!;
        },
        sleep: async (ms) => {
          sleeps.push(ms);
          resolve();
          await new Promise((r) => setTimeout(r, 5));
        },
      });
    });
    await rested;
    await stop!();
    expect(calls).toHaveLength(1);
    expect(sleeps[0]).toBe(HOUR);
    expect(await prisma.cgTopTraderFetch.count({ where: { status: "queued", attempts: 0 } })).toBe(2);
  });

  it("counts the Analyst key's whole day, every reader's, and not the paid plan's", async () => {
    const day = new Date(Date.parse("2031-01-02T00:00:00Z"));
    const bucket = new Date(day.getTime() + HOUR);
    const row = (provider: string, credits: number) => ({
      bucket,
      process: "test-wbk",
      provider,
      endpoint: "GET /x",
      feature: "f",
      calls: credits,
      credits,
    });
    await prisma.apiUsage.createMany({
      data: [
        row("coingecko-analyst", 5),
        row("coingecko-overhang", 7),
        row("coingecko-winner-book", 11),
        row("coingecko", 1_000),
      ],
    });
    try {
      expect(await analystSpentToday(day)).toBe(23);
    } finally {
      await prisma.apiUsage.deleteMany({ where: { process: "test-wbk" } });
    }
  });

  it("reads the book's top wallets after the won and alerted coins, before the rest", async () => {
    await outcome(MINTS.won, 20, { won: true });
    await outcome(MINTS.alerted, 21, { kind: "match" });
    await outcome(MINTS.plain, 22);
    const shark = addr("Shark");
    const fish = addr("Fish");
    const order: string[] = [];
    let stop: (() => Promise<void>) | null = null;
    const idle = new Promise<void>((resolve) => {
      stop = startWinnerBookHarvest({
        apiKey: "k",
        perMinute: 6_000,
        dailyCredits: 1_000,
        chartReserve: 0,
        walletPnlTop: 1,
        now: () => NOW,
        readSpent: async () => 0,
        // Both traders are in all three coins' top traders; the shark doubles on two.
        fetch: async (mint) => {
          order.push(`coin:${mint}`);
          return { kind: "ok", traders: [trader(shark, 100, 300), trader(fish, 100, 120)] };
        },
        fetchWallet: async (wallet): Promise<WalletPnlResult> => {
          order.push(`wallet:${wallet}`);
          return {
            kind: "ok",
            pnl: {
              realizedPnlUsd: 5_000,
              unrealizedPnlUsd: 10,
              tokens: 321,
              coins: [
                {
                  mint: MINTS.won,
                  symbol: "W",
                  name: null,
                  realizedPnlUsd: 200,
                  unrealizedPnlUsd: null,
                  avgBuyPriceUsd: null,
                  avgSellPriceUsd: null,
                  buyCount: 1,
                  sellCount: 1,
                  buyTokens: null,
                  sellTokens: null,
                  buyUsd: 100,
                  sellUsd: 300,
                },
              ],
            },
          };
        },
        sleep: async () => {
          resolve();
          await new Promise((r) => setTimeout(r, 5));
        },
      });
    });
    await idle;
    await stop!();
    // With two coins read the book (3 coins at least) is still empty, so the plain coin goes next;
    // the pass after it queues the book's best wallet, the shark (it doubled on all three).
    expect(order).toEqual([
      `coin:${MINTS.won}`,
      `coin:${MINTS.alerted}`,
      `coin:${MINTS.plain}`,
      `wallet:${shark}`,
    ]);
    expect(await enqueueBookWallets(1)).toBe(0);
    expect(await claimWallets(5, new Date(NOW))).toEqual([]);
    const row = await prisma.cgWalletPnl.findUniqueOrThrow({ where: { wallet: shark } });
    expect(row).toMatchObject({
      status: "ok",
      bookRank: 1,
      realizedPnlUsd: 5_000,
      tokens: 321,
      coinsStored: 1,
    });
    expect(await prisma.cgWalletPnlCoin.findMany({ select: { wallet: true, mint: true } })).toEqual([
      { wallet: shark, mint: MINTS.won },
    ]);
    await storeWalletPnl(shark, { kind: "missing" });
    expect(await prisma.cgWalletPnl.findUniqueOrThrow({ where: { wallet: shark } })).toMatchObject({
      status: "missing",
    });
    await storeWalletPnl(shark, {
      kind: "ok",
      pnl: { realizedPnlUsd: 1, unrealizedPnlUsd: null, tokens: 1, coins: [] },
    });
    expect((await winnerBookProgress()).walletPnl).toEqual([{ status: "ok", wallets: 1 }]);
  });

  it("queues the wallets once the alerted coins are read, ahead of the other coins", async () => {
    // Three won coins make the book; a plain coin waits behind the wallet read.
    const won = [addr("WonA"), addr("WonB"), addr("WonC")];
    for (const [i, m] of won.entries()) await outcome(m, 20 + i, { won: true });
    await outcome(MINTS.plain, 30);
    const shark = addr("Shark");
    const order: string[] = [];
    let stop: (() => Promise<void>) | null = null;
    const idle = new Promise<void>((resolve) => {
      stop = startWinnerBookHarvest({
        apiKey: "k",
        perMinute: 6_000,
        dailyCredits: 1_000,
        chartReserve: 0,
        walletPnlTop: 10,
        now: () => NOW,
        readSpent: async () => 0,
        fetch: async (mint) => {
          order.push(`coin:${mint}`);
          return { kind: "ok", traders: [trader(shark, 100, 300)] };
        },
        fetchWallet: async (wallet) => {
          order.push(`wallet:${wallet}`);
          return { kind: "missing" };
        },
        sleep: async () => {
          resolve();
          await new Promise((r) => setTimeout(r, 5));
        },
      });
    });
    await idle;
    await stop!();
    expect(order).toEqual([...won.map((m) => `coin:${m}`), `wallet:${shark}`, `coin:${MINTS.plain}`]);
    expect(await prisma.cgWalletPnl.findUniqueOrThrow({ where: { wallet: shark } })).toMatchObject({
      status: "missing",
    });
  });
});

describe("HarvestBudget", () => {
  it("counts every process's spend at the last read plus its own since, and resets each day", async () => {
    let t = NOW;
    let spent = 5;
    const budget = new HarvestBudget(
      10,
      async () => spent,
      () => t,
    );
    expect(await budget.left()).toBe(5);
    budget.spend();
    budget.spend();
    expect(await budget.left()).toBe(3);
    spent = 9;
    t += 3 * 60_000; // re-read: the store now holds the harvest's own calls
    expect(await budget.left()).toBe(1);
    spent = 0;
    t = Date.parse("2026-12-07T00:00:01Z");
    expect(await budget.left()).toBe(10);
    expect(budget.msToNextDay()).toBe(86_400_000 - 1_000);
  });
});
