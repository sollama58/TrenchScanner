import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  liveBuyersOf,
  liveBuyersOn,
  liveFlagsOf,
  liveLaunchBagsOf,
  livePageOf,
  liveBuyerMixOn,
  liveCohortOn,
  liveRecentBuyersHoldOn,
  liveSameSizeGroupOn,
  liveTradeShapeOn,
  liveWalletScoreOf,
  liveWalletScoreOn,
  liveWindowFlowOf,
  livePageCount,
  MAX_ENTRIES,
  readLiveTape,
  resetLiveTape,
  STREAM_COVERAGE_MS,
  streamPageUsable,
  takeLiveTapeStats,
} from "./liveTape.js";
import type { StreamTapePage, TapeTrade } from "@trenchscanner/core";

const SOL = 1_000_000_000;
const MINT = "Mint1111111111111111111111111111111111111111";
// Real on-curve addresses: program accounts are left out of the tape.
const RISKY = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const OTHER = "bwamJzztZsepfkteWRChggmXuiiCQvpLqPietdNfSXa";

function buyTx(wallet: string, sol: number, atSec: number) {
  return {
    blockTime: atSec,
    meta: {
      err: null,
      preBalances: [5 * SOL],
      postBalances: [5 * SOL - sol * SOL],
      preTokenBalances: [],
      postTokenBalances: [
        { accountIndex: 1, mint: MINT, owner: wallet, uiTokenAmount: { amount: "1000000000", decimals: 6 } },
      ],
    },
    transaction: { signatures: [`sig-${atSec}`], message: { accountKeys: [wallet, "ata"] } },
  };
}

function fakeHelius() {
  return {
    gtfaUsable: true,
    getMintTransactionsPage: vi.fn(async () => ({
      status: "ok" as const,
      txs: [buyTx(RISKY, 2, 1_700_000_100)],
      paginationToken: null,
    })),
  };
}

/** The mints whose page was read, in order. */
const readMints = (helius: ReturnType<typeof fakeHelius>): unknown[] =>
  (helius.getMintTransactionsPage.mock.calls as unknown[][]).map((c) => c[0]);

describe("live tape", () => {
  beforeEach(() => resetLiveTape());
  const lookup = (w: string) => (w === RISKY ? { score: 90, dumps: 0 } : undefined);

  it("reads the newest page of the first coins due, and reads flagged buys from it", async () => {
    const helius = fakeHelius();
    await readLiveTape([MINT, "other", "third"], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 1000 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(2);
    expect(helius.getMintTransactionsPage).toHaveBeenCalledWith(MINT, { newest: true });
    expect(liveFlagsOf(MINT, lookup, 2000)).toMatchObject({ flaggedBuyers: 1, flaggedBuySol: 2 });
    expect(takeLiveTapeStats()).toMatchObject({ pages: 2, credits: 20 });

    // Not due again yet: no call.
    await readLiveTape([MINT], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 30_000 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(2);
  });

  it("holds at most MAX_ENTRIES pages, and none not refreshed for an hour", async () => {
    // 2026-12-03: pages off the stream and the logs never checked the cap and none aged out, so
    // every coin ever queued kept its page and the scanner went over its memory limit.
    const helius = { ...fakeHelius(), gtfaUsable: false };
    const page: StreamTapePage = {
      trades: [{ wallet: RISKY, side: "buy", sol: 1, tokens: 1, atMs: 500, tx: "s-1" }],
      sinceMs: 0,
      complete: true,
      bonding: true,
    };
    const mints = Array.from({ length: MAX_ENTRIES + 100 }, (_, i) => `mint-${i}`);
    const opts = { maxPages: 2, refreshMs: 60_000, streamed: () => page };
    await readLiveTape(mints, helius, { ...opts, nowMs: 1000 });
    expect(livePageCount()).toBe(MAX_ENTRIES);
    // The newest kept, the first queued gone.
    expect(livePageOf(mints.at(-1)!, 1000)).toBeDefined();
    expect(livePageOf(mints[0]!, 1000)).toBeUndefined();

    // Half an hour on, one coin still queued: the rest stay (a re-read when they come back).
    await readLiveTape(["mint-2099"], helius, { ...opts, nowMs: 1000 + 30 * 60_000 });
    expect(livePageCount()).toBe(MAX_ENTRIES);
    // Past an hour without a refresh they go; the coin refreshed half an hour ago stays.
    await readLiveTape(["fresh"], helius, { ...opts, nowMs: 1000 + 61 * 60_000 });
    expect(livePageCount()).toBe(2);
  });

  it("takes a bonding coin's page off the trade stream, every cycle, and pays Helius only past graduation", async () => {
    const helius = fakeHelius();
    const streamTrade = (wallet: string, atMs: number): TapeTrade => ({
      wallet,
      side: "buy",
      sol: 3,
      tokens: 1_000,
      atMs,
      tx: `stream-${atMs}`,
    });
    const page: StreamTapePage = {
      trades: [streamTrade(RISKY, 500)],
      sinceMs: 0,
      complete: true,
      bonding: true,
    };
    const streamed = vi.fn((mint: string) => (mint === MINT ? page : null));
    const opts = { maxPages: 2, refreshMs: 60_000, streamed };
    await readLiveTape([MINT, "other"], helius, { ...opts, nowMs: 1000 });
    // The bonding coin's page came off the stream; the other coin's from Helius.
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(1);
    expect(helius.getMintTransactionsPage).toHaveBeenCalledWith("other", { newest: true });
    expect(liveFlagsOf(MINT, lookup, 2000)).toMatchObject({ flaggedBuyers: 1, flaggedBuySol: 3 });
    expect(takeLiveTapeStats()).toMatchObject({ pages: 1, credits: 10, streamed: 1 });

    // Not due by age, but the stream's page is free and the block's: taken again, with its new trade.
    page.trades.push(streamTrade(OTHER, 1500));
    await readLiveTape([MINT], helius, { ...opts, nowMs: 2000 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(1);
    expect(liveBuyersOf(MINT, 2500).sort()).toEqual([OTHER, RISKY].sort());

    // Graduated: the stream's page is the pool's now, so the next due read is Helius's.
    page.bonding = false;
    await readLiveTape([MINT], helius, { ...opts, nowMs: 3000 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(1);
    await readLiveTape([MINT], helius, { ...opts, nowMs: 70_000 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(2);
    expect(helius.getMintTransactionsPage).toHaveBeenLastCalledWith(MINT, { newest: true });
  });

  it("stands a stream page in for Helius only when it says as much as a page would", () => {
    const trades = (n: number): TapeTrade[] =>
      Array.from({ length: n }, (_, i) => ({
        wallet: `w${i}`,
        side: "buy",
        sol: 1,
        tokens: 1,
        atMs: i,
        tx: `t${i}`,
      }));
    const now = 20 * 60_000;
    // Its whole history, a full page's worth, or long enough followed.
    expect(
      streamPageUsable({ trades: trades(1), sinceMs: now - 1000, complete: true, bonding: true }, now),
    ).toBe(true);
    expect(
      streamPageUsable({ trades: trades(100), sinceMs: now - 1000, complete: false, bonding: true }, now),
    ).toBe(true);
    expect(
      streamPageUsable(
        { trades: trades(5), sinceMs: now - STREAM_COVERAGE_MS, complete: false, bonding: true },
        now,
      ),
    ).toBe(true);
    // Joined late, thin and short: Helius's page says more.
    expect(
      streamPageUsable({ trades: trades(5), sinceMs: now - 60_000, complete: false, bonding: true }, now),
    ).toBe(false);
    // Past graduation: Helius, whatever the page holds.
    expect(streamPageUsable({ trades: trades(100), sinceMs: 0, complete: true, bonding: false }, now)).toBe(
      false,
    );
  });

  it("counts a failed page, but no credits for it", async () => {
    const helius = fakeHelius();
    helius.getMintTransactionsPage.mockResolvedValueOnce({ status: "failed" } as never);
    await readLiveTape([MINT, "other"], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 1000 });
    expect(takeLiveTapeStats()).toMatchObject({ pages: 1, failed: 1, credits: 10 });
  });

  it("reads a coin with no page before re-reading one that has a page", async () => {
    const helius = fakeHelius();
    await readLiveTape([MINT], helius, { maxPages: 1, refreshMs: 60_000, nowMs: 0 });
    // MINT is due for a re-read and first in priority, but "fresh" has no page yet.
    await readLiveTape([MINT, "fresh"], helius, { maxPages: 1, refreshMs: 60_000, nowMs: 61_000 });
    expect(helius.getMintTransactionsPage).toHaveBeenLastCalledWith("fresh", { newest: true });
    // With room for both (and a minute's budget back), both are read.
    await readLiveTape([MINT, "third"], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 122_000 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(4);
  });

  it("keeps a quiet coin's page instead of re-reading it (user decision 2026-10-20)", async () => {
    const helius = fakeHelius();
    const lastTrade = { at: 0 };
    const opts = {
      maxPages: 2,
      refreshMs: 60_000,
      quietSince: (_m: string, since: number) => lastTrade.at <= since,
    };
    await readLiveTape([MINT], helius, { ...opts, nowMs: 1000 });
    // Due, but no trade since the page: kept, and as of now, so it doesn't go stale.
    await readLiveTape([MINT], helius, { ...opts, nowMs: 61_000 });
    await readLiveTape([MINT], helius, { ...opts, nowMs: 20 * 60_000 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(1);
    expect(livePageOf(MINT, 21 * 60_000)).toBeDefined();
    // A trade since: read again once due.
    lastTrade.at = 20 * 60_000 + 1;
    await readLiveTape([MINT], helius, { ...opts, nowMs: 21 * 60_000 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(2);
  });

  it("is unknown without the scores or once the page is stale", async () => {
    await readLiveTape([MINT], fakeHelius(), { maxPages: 1, refreshMs: 60_000, nowMs: 0 });
    expect(liveFlagsOf(MINT, undefined, 1)).toBeNull();
    expect(liveFlagsOf(MINT, lookup, 16 * 60_000)).toBeNull();
  });

  it("reads the buyers' Wallet Score off the page, leaving out wallets on the coin's own tape", async () => {
    await readLiveTape([MINT], fakeHelius(), { maxPages: 1, refreshMs: 60_000, nowMs: 0 });
    const scored = (w: string) => (w === RISKY ? { score: 90, dumps: 0, walletScore: 0.4 } : undefined);
    expect(liveBuyersOf(MINT, 1)).toEqual([RISKY]);
    expect(liveWalletScoreOf(MINT, scored, undefined, 1)).toEqual({
      walletScoreRecentBuyersMean: 0.4,
      walletScoreRecentBuyersScored: 1,
    });
    expect(liveWalletScoreOf(MINT, scored, new Set([RISKY]), 1)).toEqual({
      walletScoreRecentBuyersMean: null,
      walletScoreRecentBuyersScored: 0,
    });
    expect(liveWalletScoreOf(MINT, undefined, undefined, 1)).toBeNull();
    expect(liveWalletScoreOf(MINT, scored, undefined, 16 * 60_000)).toBeNull();
  });

  it("reads the same-size group and the buyers' hold time off a page, unknown without one", () => {
    const buy = (wallet: string, sol: number, atMs: number): TapeTrade => ({
      wallet,
      side: "buy",
      sol,
      tokens: 1,
      atMs,
      tx: `${wallet}-${atMs}`,
    });
    const page = {
      atMs: 20_000,
      complete: false,
      trades: [
        buy("a", 0.25, 10_100),
        buy("b", 0.25, 10_200),
        buy("c", 0.25, 10_900),
        buy(RISKY, 1.25, 12_000),
      ],
    };
    expect(liveSameSizeGroupOn(page)).toEqual({ sameSizeGroupWallets: 3, sameSizeGroupSolShare: 0.375 });
    expect(liveSameSizeGroupOn(undefined)).toBeNull();
    const book = (w: string) =>
      w === RISKY
        ? { score: 90, dumps: 0, medianHoldSec: 90 }
        : w === "a"
          ? { score: 10, dumps: 0, medianHoldSec: 210 }
          : undefined;
    expect(liveRecentBuyersHoldOn(page, book, undefined)).toBe(150);
    // The coin's own tape rows are left out, as for the Wallet Score.
    expect(liveRecentBuyersHoldOn(page, book, new Set([RISKY]))).toBe(210);
    expect(liveRecentBuyersHoldOn(page, undefined, undefined)).toBeNull();
    expect(liveRecentBuyersHoldOn(undefined, book, undefined)).toBeNull();
    // The cohort reading, against the cohort book, with the coin's creator in cohort `a`.
    const cohorts = (w: string) =>
      w === "a" || w === "dev" ? { cohortId: "a", size: 4, creatorCoins: 0 } : undefined;
    expect(liveCohortOn(page, cohorts, "dev")).toEqual({
      cohortRecentBuyersPct: 25,
      cohortRecentMaxSize: 4,
      cohortCreatorLinked: 1,
    });
    expect(liveCohortOn(page, cohorts, null)?.cohortCreatorLinked).toBe(0);
    expect(liveCohortOn(page, undefined, null)).toBeNull();
    expect(liveCohortOn(undefined, cohorts, null)).toBeNull();
    // The buyer mix, against the web book and the wallet book: `a` is a web wallet, RISKY is on the
    // wallet book untyped (thin), everyone else is new. Unknown without the page or either book.
    const webs = (w: string) => (w === "a" || w === "dev" ? { webId: "a", creatorTied: false } : undefined);
    const known = (w: string) => (w === RISKY ? {} : undefined);
    const mix = liveBuyerMixOn(page, webs, known, "dev");
    // (One token a buy here: the bags round to 0% of a Pump.fun supply.)
    expect(mix).toMatchObject({
      mixWebBuyers: 1,
      mixWebSolIn: 0.25,
      mixWebCount: 1,
      mixDevInWeb: 1,
      mixPageBuyers: 4,
      mixPageComplete: 0,
      mixBagWebPct: 0,
    });
    expect(liveBuyerMixOn(page, undefined, known, null)).toBeNull();
    expect(liveBuyerMixOn(page, webs, undefined, null)).toBeNull();
    expect(liveBuyerMixOn(undefined, webs, known, null)).toBeNull();
  });

  it("scores the page it was handed, whose buyers the own-tape read saw, when a newer page lands after", async () => {
    await readLiveTape([MINT], fakeHelius(), { maxPages: 1, refreshMs: 60_000, nowMs: 0 });
    const scored = (w: string) =>
      w === RISKY || w === OTHER ? { score: 50, dumps: 0, walletScore: 0.4 } : undefined;
    const page = livePageOf(MINT, 1);
    const ownTape = new Set(liveBuyersOn(page));
    // A newer page with a new buyer lands between the own-tape read and the score.
    const later = fakeHelius();
    later.getMintTransactionsPage.mockResolvedValue({
      status: "ok",
      txs: [buyTx(OTHER, 1, 1_700_000_200)],
      paginationToken: null,
    });
    await readLiveTape([MINT], later, { maxPages: 1, refreshMs: 0, nowMs: 60_002 });
    expect(liveBuyersOf(MINT, 60_003)).toEqual([OTHER]);
    expect(liveWalletScoreOn(page, scored, ownTape)).toEqual({
      walletScoreRecentBuyersMean: null,
      walletScoreRecentBuyersScored: 0,
    });
    expect(livePageOf(MINT, 17 * 60_000)).toBeUndefined();
  });

  it("holds the cycle and the fast scans to one budget of maxPages a minute (audit 2026-10-27, DA-8)", async () => {
    const helius = fakeHelius();
    const opts = { maxPages: 15, refreshMs: 60_000 };
    const coins = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    // The cycle takes the minute's 15; two fast scans 10 s and 20 s later get only what has refilled.
    await readLiveTape(coins("cycle", 40), helius, { ...opts, nowMs: 0 });
    await readLiveTape(["fastA"], helius, { ...opts, nowMs: 10_000 });
    await readLiveTape(["fastB"], helius, { ...opts, nowMs: 20_000 });
    expect(takeLiveTapeStats().pages).toBe(17);
    // The next cycle gets the rest of the minute, not another 15 on top of the fast scans'.
    await readLiveTape(coins("next", 40), helius, { ...opts, nowMs: 60_000 });
    expect(takeLiveTapeStats().pages).toBe(13);
    // Over the two minutes: 30 pages, 15 a minute.
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(30);
  });

  it("gives back a page Helius did not bill", async () => {
    const helius = fakeHelius();
    helius.getMintTransactionsPage.mockResolvedValueOnce({ status: "failed" } as never);
    await readLiveTape(["a", "b"], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 0 });
    // One billed, one failed and given back: one page left in the minute.
    await readLiveTape(["c", "d"], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 1 });
    expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(3);
  });

  it("reads a coin's 5m order flow off its page, as of when it was read, until it is five minutes old", async () => {
    const readAt = 1_700_000_160_000;
    await readLiveTape([MINT], fakeHelius(), { maxPages: 1, refreshMs: 60_000, nowMs: readAt });
    // The page is the coin's whole history: one 2 SOL buy, a minute before the read.
    expect(liveWindowFlowOf(MINT, readAt + 60_000)).toMatchObject({
      uniqueBuyers5m: 1,
      avgBuySol5m: 2,
      newBuyerShare5m: 1,
      tradesPerMin5m: 1,
    });
    expect(liveWindowFlowOf(MINT, readAt + 6 * 60_000)).toBeNull();
    expect(liveWindowFlowOf("other", readAt)).toBeNull();
  });

  // Program audit 2026-11-28, card 4: the trade shape is as of the page's read, stamped with how
  // old the page was at the decision (half the study's gain sat in the last five seconds).
  it("reads the trade shape off the page and stamps it with the page's age", async () => {
    const readAt = 1_700_000_160_000;
    await readLiveTape([MINT], fakeHelius(), { maxPages: 1, refreshMs: 60_000, nowMs: readAt });
    // The whole history is one 2 SOL buy, a minute before the read.
    expect(liveTradeShapeOn(livePageOf(MINT, readAt), readAt + 7_000)).toMatchObject({
      shapeAgeSec: 7,
      shapeTrades: 1,
      shapeWholeHistory: 1,
      shapeSecSinceTrade: 60,
      shapeBuys1m: 1,
      shapeBuys30s: 0,
      shapeMedBuySol1m: 2,
      shapeSoldOutShare: 0,
      shapeTop5HoldShare: 1,
    });
    // A page read more than five minutes before the decision says nothing about the last minute.
    expect(liveTradeShapeOn(livePageOf(MINT, readAt), readAt + 6 * 60_000)).toBeNull();
    expect(liveTradeShapeOn(undefined, readAt)).toBeNull();
  });

  it("reads the launch's bags off a page that is the coin's whole history, with the dev off the profile", async () => {
    const readAt = 1_700_000_160_000;
    await readLiveTape([MINT], fakeHelius(), { maxPages: 1, refreshMs: 60_000, nowMs: readAt });
    // The whole history is one buy by RISKY: the dev when the profile says so, else an early buyer.
    expect(liveLaunchBagsOf(MINT, RISKY, readAt)).toEqual({
      earlyBuyerCount: 0,
      earlyBuyerHoldPct: 0,
      earlyBuyerSoldShare: null,
      devSoldShare: 0,
    });
    const noDev = liveLaunchBagsOf(MINT, undefined, readAt);
    expect(noDev).toMatchObject({ earlyBuyerCount: 1, earlyBuyerSoldShare: 0, devSoldShare: null });
    // 1,000 whole tokens of the 1B supply.
    expect(noDev!.earlyBuyerHoldPct).toBeCloseTo(1e-4, 8);
    // A page with an older page behind it says nothing about the launch; nor does a stale one.
    const partial = {
      gtfaUsable: true,
      getMintTransactionsPage: vi.fn(async () => ({
        status: "ok" as const,
        txs: [buyTx(OTHER, 1, 1_700_000_200)],
        paginationToken: "more" as string | null,
      })),
    };
    // A minute on, so the page budget has room again.
    await readLiveTape([MINT], partial, { maxPages: 1, refreshMs: 0, nowMs: readAt + 60_000 });
    expect(liveLaunchBagsOf(MINT, RISKY, readAt + 60_001)).toBeNull();
    expect(liveLaunchBagsOf("other", RISKY, readAt)).toBeNull();
  });

  describe("with the logs feed", () => {
    const logsTrade = (wallet: string, atMs: number, tx = `log-${atMs}`): TapeTrade => ({
      wallet,
      side: "buy",
      sol: 4,
      tokens: 1_000,
      atMs,
      tx,
    });
    function fakeLogs(coveredSince: number | null, trades: TapeTrade[]) {
      const feed = {
        covered: coveredSince,
        trades,
        follow: vi.fn(),
        coveredSince: vi.fn(() => feed.covered),
        tradesSince: vi.fn((_mint: string, since: number) => feed.trades.filter((t) => t.atMs >= since)),
      };
      return feed;
    }

    it("keeps a page current from the logs instead of reading it again", async () => {
      const helius = fakeHelius();
      const logs = fakeLogs(null, []);
      const opts = { maxPages: 2, refreshMs: 60_000, logs };
      await readLiveTape([MINT], helius, { ...opts, nowMs: 1000 });
      // The page budget, 2 pages at 10 credits, is the feed's ceiling in credits a minute (DS-2).
      expect(logs.follow).toHaveBeenCalledWith([MINT], 1000, 20);
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(1);

      // Covered since before the page was read: due by age, but brought up to now from the logs,
      // the trade already on the page (its signature) not taken twice.
      logs.covered = 500;
      logs.trades = [logsTrade(RISKY, 1_700_000_100_000, "sig-1700000100"), logsTrade(OTHER, 65_000)];
      await readLiveTape([MINT], helius, { ...opts, nowMs: 70_000 });
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(1);
      const page = livePageOf(MINT, 70_000);
      expect(page?.atMs).toBe(70_000);
      expect(page?.trades.map((t) => t.wallet)).toEqual([OTHER, RISKY]);
      expect(takeLiveTapeStats()).toMatchObject({ pages: 1, fromLogs: 1 });
    });

    it("reads the page again when the logs' cover started after it", async () => {
      const helius = fakeHelius();
      const logs = fakeLogs(null, []);
      const opts = { maxPages: 2, refreshMs: 60_000, logs };
      await readLiveTape([MINT], helius, { ...opts, nowMs: 1000 });
      // A reconnect: covered again only since after the page, so trades may have fallen between.
      logs.covered = 5_000;
      await readLiveTape([MINT], helius, { ...opts, nowMs: 70_000 });
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(2);
    });

    it("reads a contender's first page on the reserve when the logs have taken the budget", async () => {
      const helius = fakeHelius();
      const logs = { ...fakeLogs(null, []), takeCredits: vi.fn(() => 1_000) };
      const opts = { maxPages: 4, refreshMs: 60_000, logs };
      const first = { mints: new Set(["b", "c", "d", "e"]), pages: 2 };
      // The logs alone are over the ceiling: no page off the shared budget. Of the four contenders
      // with no page, the reserve reads two; "a" is not about to be decided on and waits.
      await readLiveTape(["a", "b", "c", "d", "e"], helius, { ...opts, nowMs: 0, first });
      expect(readMints(helius)).toEqual(["b", "c"]);
      expect(takeLiveTapeStats()).toMatchObject({ pages: 2, firstPages: 2 });
      // Half a minute refills one: the next contender without a page, never a re-read.
      await readLiveTape(["a", "b", "c", "d", "e"], helius, { ...opts, nowMs: 30_000, first });
      expect(readMints(helius)).toEqual(["b", "c", "d"]);
      // Without the reserve, nothing more is read.
      await readLiveTape(["a", "e"], helius, { ...opts, nowMs: 90_000 });
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(3);
    });

    it("leaves the reserve alone while the shared budget reaches the contenders, and gives back an unbilled page", async () => {
      const helius = fakeHelius();
      const first = { mints: new Set(["a", "b", "c"]), pages: 1 };
      await readLiveTape(["a", "b"], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 0, first });
      expect(takeLiveTapeStats()).toMatchObject({ pages: 2, firstPages: 0 });
      // The shared budget is spent: "c" comes off the reserve, and a page Helius did not serve
      // goes back to it for the next call.
      helius.getMintTransactionsPage.mockResolvedValueOnce({ status: "failed" } as never);
      await readLiveTape(["a", "b", "c"], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 1, first });
      expect(takeLiveTapeStats()).toMatchObject({ pages: 0, failed: 1, firstPages: 0 });
      await readLiveTape(["a", "b", "c"], helius, { maxPages: 2, refreshMs: 60_000, nowMs: 2, first });
      expect(takeLiveTapeStats()).toMatchObject({ pages: 1, firstPages: 1 });
    });

    it("pays the logs' credits out of the page budget, a page per 10 credits", async () => {
      const helius = fakeHelius();
      const logs = { ...fakeLogs(null, []), takeCredits: vi.fn(() => 20) };
      await readLiveTape(["a", "b", "c", "d"], helius, { maxPages: 4, refreshMs: 60_000, nowMs: 0, logs });
      // 20 credits of logs is 2 of the minute's 4 pages.
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(2);

      // A minute on, logs worth more than a minute's pages leave none, and the debt stops at a minute.
      logs.takeCredits.mockReturnValue(1_000);
      await readLiveTape(["e"], helius, { maxPages: 4, refreshMs: 60_000, nowMs: 60_000, logs });
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(2);
      logs.takeCredits.mockReturnValue(0);
      await readLiveTape(["e"], helius, { maxPages: 4, refreshMs: 60_000, nowMs: 90_000, logs });
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(2);
      await readLiveTape(["e"], helius, { maxPages: 4, refreshMs: 60_000, nowMs: 150_000, logs });
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(3);
    });

    it("builds a page from the logs alone once they cover what a page would", async () => {
      const helius = fakeHelius();
      const logs = fakeLogs(0, [logsTrade(RISKY, 2_000)]);
      const opts = { maxPages: 2, refreshMs: 60_000, logs };
      // A minute of cover and one trade: not yet a page's worth, so Helius is read.
      await readLiveTape([MINT], helius, { ...opts, nowMs: 60_000 });
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(1);

      resetLiveTape();
      await readLiveTape(["fresh"], helius, { ...opts, nowMs: STREAM_COVERAGE_MS });
      expect(helius.getMintTransactionsPage).toHaveBeenCalledTimes(1);
      expect(livePageOf("fresh", STREAM_COVERAGE_MS)).toEqual({
        atMs: STREAM_COVERAGE_MS,
        trades: [logsTrade(RISKY, 2_000)],
        complete: false,
      });
      expect(takeLiveTapeStats()).toMatchObject({ pages: 0, fromLogs: 1 });
    });
  });
});
