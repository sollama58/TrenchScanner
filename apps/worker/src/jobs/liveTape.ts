import {
  buyerMixReading,
  chainLaunchBags,
  chainTradeShape,
  chainWindowFlow,
  cohortReading,
  createLogger,
  liveFlags,
  liveTraders,
  recentBuyersHoldMean,
  sameSizeGroupReading,
  STREAM_PAGE_TRADES,
  tradesFromChainTransactionsPriced,
  walletScoreReading,
  winnerFollowReading,
  type BuyerMixFeatures,
  type CohortReading,
  type CohortRow,
  type HeliusClient,
  type LaunchBags,
  type LiveFlagsReading,
  type LiveTraderCounts,
  type SameSizeGroupReading,
  type ScoredWallet,
  type SolPriceLookup,
  type StreamTapePage,
  type TapeTrade,
  type TradeFlowFeatures,
  type TradeShapeFeatures,
  type WalletScoreReading,
  type WebBookEntry,
  type WinnerFollowReading,
} from "@trenchscanner/core";

const logger = createLogger("live-tape");

/**
 * The live tape: each coin close to a call has its newest page of trades read from Helius (one
 * 10-credit getTransactionsForAddress, up to 100 trades), so the flagged wallets trading it
 * (core's wallets/liveFlags.ts) are known before the decision, not half an hour after it as on
 * the post-call trade tape. User decision 2026-10-13: Helius, for coins close to a call.
 *
 * Contenders and alerts held for a wallet figure come first, as in the wallet stage. A coin's
 * page is read again once it is LIVE_TAPE_REFRESH_SECONDS old, unless the trade stream says the
 * coin has not traded since (user decision 2026-10-20 (Helius audit)), and at most
 * LIVE_TAPE_PAGES_PER_CYCLE pages go out a minute: that cap is the credit ceiling. The cycle and
 * the entry fast path's scans draw on one page budget (pageBudget) refilled at that many a minute,
 * so 15 means 15 however many fast scans run; read per call, each fast scan's pages came on top of
 * the cycle's (audit 2026-10-27, DA-8: 18 pages in one heartbeat under a cap of 15).
 *
 * A coin still on its bonding curve takes its page from the PumpPortal trade stream instead
 * (user decision 2026-10-24: "PumpPortal while bonding, Helius after"): the worker already
 * follows every band coin's trades there, so the page costs nothing and is as fresh as the last
 * block. The stream's page stands in for Helius's only where it says as much: the coin's whole
 * history (its launch was seen, no stream gap since), a full page's worth of trades, or at least
 * STREAM_COVERAGE_MS of following. Once the coin graduates, or the stream can't vouch for it,
 * Helius is read as before.
 *
 * PumpPortal streams trades only to a paid key, which the scanner doesn't have, so on 2026-11-02
 * no page came off it. The chain's own logs (tapeLogsFeed.ts, user decision 2026-11-02) now carry
 * each followed coin's trades on the Helius socket: a page they have covered since it was read is
 * brought up to now from them instead of read again, and a coin they have covered as long as a
 * stream page must is given a page from them alone. Helius pages remain for the rest.
 */

/** A stream page short of a full page or the coin's whole history must cover at least this long. */
export const STREAM_COVERAGE_MS = 15 * 60_000;

/** A page older than this says nothing about now: the reading is unknown again. */
const MAX_PAGE_AGE_MS = 15 * 60_000;
/** What Helius bills for one getTransactionsForAddress page. */
export const PAGE_CREDITS = 10;
/** Most coins a page is kept for; the least recently refreshed go first past it (putPage). */
export const MAX_ENTRIES = 2_000;
/**
 * A page not refreshed for this long is dropped (prunePages). It says nothing about now after
 * MAX_PAGE_AGE_MS already; an hour keeps a coin that steps out of the queue for a few cycles on
 * its old page (a re-read, not a first read, when it comes back) without holding every coin ever
 * queued.
 */
const PAGE_KEEP_MS = 4 * MAX_PAGE_AGE_MS;

/**
 * A coin's newest page: its trades, and whether they are its whole history (no older page).
 * Insertion-ordered by refresh (putPage), so the oldest are first.
 */
const pages = new Map<string, { atMs: number; trades: TapeTrade[]; complete: boolean }>();

/**
 * Keeps `mint`'s page as its newest, and drops the least recently refreshed past MAX_ENTRIES.
 *
 * Why: on 2026-12-03 the scanner kept going over its memory limit. Only a page read from Helius
 * checked MAX_ENTRIES, and dropped one coin when it did; the pages taken from the trade stream and
 * the chain's logs (most of them since 2026-11-24, every cycle for every queued coin, up to
 * MAX_EXTENDED_TRADES trades each) never did, and no page was ever dropped for age, so every coin
 * the tape ever queued kept its page for the life of the process.
 */
function putPage(mint: string, page: { atMs: number; trades: TapeTrade[]; complete: boolean }): void {
  pages.delete(mint);
  pages.set(mint, page);
  while (pages.size > MAX_ENTRIES) {
    const oldest = pages.keys().next().value;
    if (oldest === undefined) break;
    pages.delete(oldest);
  }
}

/** Drops the pages not refreshed within PAGE_KEEP_MS (the map is in refresh order). */
function prunePages(nowMs: number): void {
  for (const [mint, page] of pages) {
    if (nowMs - page.atMs <= PAGE_KEEP_MS) break;
    pages.delete(mint);
  }
}

/** How many coins the tape holds a page for. Visible for tests. */
export function livePageCount(): number {
  return pages.size;
}
let pagesRead = 0;
/**
 * The page budget the cycle and the fast scans share: a bucket holding at most a minute's pages,
 * refilled continuously at that rate, so a fast scan between two cycles takes its page out of the
 * next cycle's share rather than adding one. A page that goes unbilled (not served, or failed)
 * goes back in.
 */
const pageBudget = { tokens: Number.NaN, atMs: 0 };

/** Takes up to `want` pages from the shared budget of `perMinute` a minute; returns how many it got. */
function takePages(want: number, perMinute: number, nowMs: number): number {
  if (Number.isNaN(pageBudget.tokens)) {
    pageBudget.tokens = perMinute;
    pageBudget.atMs = nowMs;
  }
  const elapsed = Math.max(0, nowMs - pageBudget.atMs);
  pageBudget.tokens = Math.min(perMinute, pageBudget.tokens + (elapsed * perMinute) / 60_000);
  pageBudget.atMs = Math.max(pageBudget.atMs, nowMs);
  const got = Math.max(0, Math.min(want, Math.floor(pageBudget.tokens)));
  pageBudget.tokens -= got;
  return got;
}

/**
 * Charges the logs feed's credits to the page budget, at a page's 10 credits, so pages and logs
 * together stay under LIVE_TAPE_PAGES_PER_CYCLE's ceiling. The budget may go into debt (no pages
 * until it is paid off) but at most a minute's worth: past it the logs alone are over the ceiling
 * and a deeper debt would only starve the pages for longer after they quiet down. The feed itself
 * keeps under the ceiling by letting its costliest coins go (tapeLogsFeed.ts follow(); audit
 * 2026-11-02, DS-2): this charge alone never bounded the logs, only the pages.
 */
function chargeLogs(credits: number, perMinute: number, nowMs: number): void {
  if (!(credits > 0)) return;
  takePages(0, perMinute, nowMs);
  pageBudget.tokens = Math.max(-perMinute, pageBudget.tokens - credits / PAGE_CREDITS);
}

/** A page taken from the budget that Helius did not bill. */
function returnPage(perMinute: number): void {
  pageBudget.tokens = Math.min(perMinute, pageBudget.tokens + 1);
}

/**
 * The first pages of the coins about to be decided on (LIVE_TAPE_FIRST_PAGES_PER_CYCLE): a bucket
 * of its own, refilled at that many a minute, which the logs' credits are not charged to. The logs
 * take about nine tenths of the shared budget (90 of its 100 credits in the cycle sampled on
 * 2026-12-03: 70 coins queued, 10 on the logs, one page read), so a coin that turned contender
 * waited cycles for its first page and was decided on without one: the tape's readings were
 * missing on 22-35% of decisions from 2026-11-28, against 14-18% before the logs grew (Helius audit
 * 2026-12-03). Only a contender with no page at all, that the shared budget did not reach this
 * call, draws on it; re-reads stay on the shared budget.
 */
const firstBudget = { tokens: Number.NaN, atMs: 0 };

function takeFirstPages(want: number, perMinute: number, nowMs: number): number {
  if (!(perMinute > 0)) return 0;
  if (Number.isNaN(firstBudget.tokens)) {
    firstBudget.tokens = perMinute;
    firstBudget.atMs = nowMs;
  }
  const elapsed = Math.max(0, nowMs - firstBudget.atMs);
  firstBudget.tokens = Math.min(perMinute, firstBudget.tokens + (elapsed * perMinute) / 60_000);
  firstBudget.atMs = Math.max(firstBudget.atMs, nowMs);
  const got = Math.max(0, Math.min(want, Math.floor(firstBudget.tokens)));
  firstBudget.tokens -= got;
  return got;
}
/** Pages read on the first-page reserve since the last call. */
let firstPagesRead = 0;
let pagesFailed = 0;
/** Coins whose page came off the trade stream since the last call: no Helius page for them. */
let streamed = 0;
/** Pages kept current from the logs feed since the last call, instead of read again. */
let fromLogs = 0;

/**
 * The chain's own trades for the coins the tape follows (tapeLogsFeed.ts, LIVE_TAPE_LOGS_MAX_COINS),
 * set once by the worker; null runs the tape on Helius pages alone, as before.
 */
export interface LogsTrades {
  /** `creditsPerMinute`: the ceiling on the followed coins' logs over the last minute (the page budget). */
  follow(mints: readonly string[], now: number, creditsPerMinute?: number): void;
  coveredSince(mint: string, now: number): number | null;
  tradesSince(mint: string, sinceMs: number): TapeTrade[];
  /** Helius credits the feed's logs cost since the last call, charged to the page budget. */
  takeCredits?(): number;
  /** The feed's own counts for the heartbeat (coins followed and covered, trades read). */
  takeStats?(now?: number): {
    logsCoins: number;
    logsCovered: number;
    logsTrades: number;
    logsCapped: number;
    logsCredits: number;
    logsDropped?: number;
    logsShadow?: Record<string, number>;
  };
}
let logsFeed: LogsTrades | null = null;

/** Hands the live tape the logs feed (worker index.ts), or null to stop using one. */
export function setLiveTapeLogs(feed: LogsTrades | null): void {
  logsFeed = feed;
}

/**
 * A logs trade's second-rounded clock against a page's millisecond one: trades this close before a
 * page's read are taken again from the feed (and de-duplicated by signature) so none falls between.
 */
const LOGS_OVERLAP_MS = 2_000;
/** Most trades a page extended from the logs keeps; past it the page is no longer the whole history. */
const MAX_EXTENDED_TRADES = 500;

/** `page` with the feed's trades since it was read, de-duplicated by signature, as of `now`. */
function extendPage(
  page: { atMs: number; trades: TapeTrade[]; complete: boolean },
  newer: readonly TapeTrade[],
  now: number,
): { atMs: number; trades: TapeTrade[]; complete: boolean } {
  const have = new Set(page.trades.map((t) => `${t.tx}:${t.wallet}:${t.side}`));
  const trades = [...page.trades];
  for (const t of newer) {
    const id = `${t.tx}:${t.wallet}:${t.side}`;
    if (have.has(id)) continue;
    have.add(id);
    trades.push(t);
  }
  trades.sort((a, b) => a.atMs - b.atMs);
  const over = trades.length - MAX_EXTENDED_TRADES;
  if (over > 0) trades.splice(0, over);
  return { atMs: now, trades, complete: page.complete && over <= 0 };
}

/**
 * Pages read and failed since the last call, for the scan's heartbeat: 10 credits a page read.
 * A failed page costs nothing, as Helius bills no failed getTransactionsForAddress answer.
 */
export function takeLiveTapeStats(): {
  pages: number;
  failed: number;
  credits: number;
  coins: number;
  streamed: number;
  fromLogs: number;
  /** Of `pages`, those read on the contenders' first-page reserve. */
  firstPages: number;
  logsCoins?: number;
  logsCovered?: number;
  logsTrades?: number;
  logsCapped?: number;
  logsCredits?: number;
  logsDropped?: number;
  /** The transaction-stream measurement's running totals (tapeTxShadow.ts). */
  logsShadow?: Record<string, number>;
} {
  const out = {
    pages: pagesRead,
    failed: pagesFailed,
    credits: PAGE_CREDITS * pagesRead,
    coins: pages.size,
    streamed,
    fromLogs,
    firstPages: firstPagesRead,
    ...logsFeed?.takeStats?.(),
  };
  firstPagesRead = 0;
  pagesRead = 0;
  pagesFailed = 0;
  streamed = 0;
  fromLogs = 0;
  return out;
}

/**
 * Whether a stream page can stand in for a Helius page: the coin is still bonding (Helius after),
 * and the page says as much as Helius's newest page would - the coin's whole history, a full
 * page's worth, or at least STREAM_COVERAGE_MS of following.
 */
export function streamPageUsable(page: StreamTapePage, nowMs: number): boolean {
  if (!page.bonding) return false;
  return (
    page.complete || page.trades.length >= STREAM_PAGE_TRADES || nowMs - page.sinceMs >= STREAM_COVERAGE_MS
  );
}

/** Test hook. */
export function resetLiveTape(): void {
  pages.clear();
  pageBudget.tokens = Number.NaN;
  firstBudget.tokens = Number.NaN;
  logsFeed = null;
  takeLiveTapeStats();
}

/**
 * Reads the newest page for the first of `mints` (priority order) whose page is missing or older
 * than `refreshMs`, the missing ones first, as many as the shared budget of `maxPages` a minute has
 * left (pageBudget). A page due whose coin `quietSince` says has had no trade since
 * it was read is still the coin's newest: it is kept, as of now, so it doesn't age out of
 * livePageOf while the coin stays quiet. Never rejects.
 */
export async function readLiveTape(
  mints: readonly string[],
  helius: Pick<HeliusClient, "getMintTransactionsPage" | "gtfaUsable">,
  opts: {
    maxPages: number;
    refreshMs: number;
    nowMs?: number;
    /** Prices the coins a trade was paid in other than SOL (a coin-paired launch's quote coin). */
    solPrices?: SolPriceLookup;
    /** Whether a mint has had no trade since then, as far as the trade stream can vouch. */
    quietSince?: (mint: string, sinceMs: number) => boolean;
    /** A mint's newest trades off the trade stream (PumpPortalStream.recentTrades), when it can vouch for them. */
    streamed?: (mint: string) => StreamTapePage | null | undefined;
    /** The chain's logs for these coins (tapeLogsFeed.ts); defaults to the one setLiveTapeLogs gave. */
    logs?: LogsTrades | null;
    /**
     * The coins about to be decided on, and how many first pages a minute they may take past the
     * shared budget (firstBudget).
     */
    first?: { mints: ReadonlySet<string>; pages: number };
  },
): Promise<void> {
  if (opts.maxPages <= 0) return;
  const now = opts.nowMs ?? Date.now();
  prunePages(now);
  const logs = opts.logs !== undefined ? opts.logs : logsFeed;
  // The page budget, in credits a minute, is the feed's ceiling too (DS-2).
  logs?.follow(mints, now, opts.maxPages * PAGE_CREDITS);
  if (logs?.takeCredits) chargeLogs(logs.takeCredits(), opts.maxPages, now);
  const missing: string[] = [];
  const stale: string[] = [];
  for (const m of mints) {
    // A bonding coin's page comes off the stream, every cycle, for nothing: the stream's trades
    // are the block's, so the page is never stale, and Helius is kept for after graduation. Read
    // through a Helius stand-down too, as nothing is asked of Helius for it.
    const fromStream = opts.streamed?.(m);
    if (fromStream && streamPageUsable(fromStream, now)) {
      putPage(m, { atMs: now, trades: fromStream.trades, complete: fromStream.complete });
      streamed += 1;
      continue;
    }
    const page = pages.get(m);
    // The logs have carried every trade since before this page was read: the page is brought up
    // to now from them instead of being read again. Without a page, the logs alone stand in once
    // they say as much as a page would (a full page's worth, or STREAM_COVERAGE_MS of cover).
    const coveredSince = logs?.coveredSince(m, now) ?? null;
    if (logs && coveredSince !== null) {
      if (page && coveredSince <= page.atMs) {
        putPage(m, extendPage(page, logs.tradesSince(m, page.atMs - LOGS_OVERLAP_MS), now));
        fromLogs += 1;
        continue;
      }
      if (!page) {
        const trades = logs.tradesSince(m, coveredSince);
        if (trades.length >= STREAM_PAGE_TRADES || now - coveredSince >= STREAM_COVERAGE_MS) {
          putPage(m, { atMs: now, trades: [...trades].sort((a, b) => a.atMs - b.atMs), complete: false });
          fromLogs += 1;
          continue;
        }
      }
    }
    if (!helius.gtfaUsable) continue;
    if (!page) missing.push(m);
    else if (now - page.atMs < opts.refreshMs) continue;
    else if (!opts.quietSince?.(m, page.atMs)) stale.push(m);
    else putPage(m, { ...page, atMs: now });
  }
  // A coin with no page yet goes before a re-read: without one its decision has no winner or
  // flagged-wallet reading at all (and the Winners seat skips it), where a re-read only makes a
  // reading fresher. Most decisions are a coin's first (2026-10-23 thread "Winners model signal").
  const queued = [...missing, ...stale];
  const due = queued.slice(0, takePages(queued.length, opts.maxPages, now));
  // The contenders with no page that the shared budget left waiting: on the reserve.
  const first = opts.first;
  const waiting = first ? missing.slice(due.length).filter((m) => first.mints.has(m)) : [];
  const reserved = new Set(waiting.slice(0, takeFirstPages(waiting.length, first?.pages ?? 0, now)));
  const giveBack = (mint: string) => {
    if (reserved.has(mint)) firstBudget.tokens = Math.min(first?.pages ?? 0, firstBudget.tokens + 1);
    else returnPage(opts.maxPages);
  };
  await Promise.all(
    [...due, ...reserved].map(async (mint) => {
      let billed = false;
      try {
        const page = await helius.getMintTransactionsPage(mint, { newest: true });
        if (page.status !== "ok") {
          if (page.status === "failed") pagesFailed += 1;
          giveBack(mint);
          return;
        }
        pagesRead += 1;
        if (reserved.has(mint)) firstPagesRead += 1;
        billed = true;
        pages.delete(mint);
        const { trades } = await tradesFromChainTransactionsPriced(mint, page.txs, opts.solPrices);
        putPage(mint, { atMs: now, trades, complete: page.paginationToken === null });
      } catch (err) {
        pagesFailed += 1;
        if (!billed) giveBack(mint);
        logger.warn("live tape page failed", { mint, error: String(err) });
      }
    }),
  );
}

/** A coin's newest page as livePageOf hands it out. */
export type LiveTapePage = Readonly<{ atMs: number; trades: readonly TapeTrade[]; complete: boolean }>;

/**
 * A coin's recent page, or undefined without one. readLiveTape replaces a coin's page (deleting
 * it while the new one is priced) while a cycle runs, so the scan takes each candidate's page
 * once and hands the same page to every reading of the cycle (the own-tape buyers and the Wallet
 * Score especially: read apart, a new page's buyers could escape the own-tape exclusion).
 */
export function livePageOf(mint: string, nowMs = Date.now()): LiveTapePage | undefined {
  const page = pages.get(mint);
  return page && nowMs - page.atMs <= MAX_PAGE_AGE_MS ? page : undefined;
}

/** How many wallets matching `is` traded in a coin's recent page, or null without a recent page. */
export function liveTradersOf(
  mint: string,
  is: ((wallet: string) => boolean) | undefined,
  nowMs = Date.now(),
): LiveTraderCounts | null {
  return liveTradersOn(livePageOf(mint, nowMs), is);
}

/** liveTradersOf on a page already taken (livePageOf). */
export function liveTradersOn(
  page: LiveTapePage | undefined,
  is: ((wallet: string) => boolean) | undefined,
): LiveTraderCounts | null {
  if (!is || !page) return null;
  return liveTraders(page.trades, is);
}

/** The flagged-wallet reading for a coin, or null without a recent page or the risk scores. */
export function liveFlagsOf(
  mint: string,
  lookup: ((wallet: string) => ScoredWallet | undefined) | undefined,
  nowMs = Date.now(),
): LiveFlagsReading | null {
  return liveFlagsOn(livePageOf(mint, nowMs), lookup);
}

/** liveFlagsOf on a page already taken (livePageOf). */
export function liveFlagsOn(
  page: LiveTapePage | undefined,
  lookup: ((wallet: string) => ScoredWallet | undefined) | undefined,
): LiveFlagsReading | null {
  if (!lookup || !page) return null;
  return liveFlags(page.trades, lookup);
}

/** The wallets buying in a coin's recent page, or none without one (for the own-tape read). */
export function liveBuyersOf(mint: string, nowMs = Date.now()): string[] {
  return liveBuyersOn(livePageOf(mint, nowMs));
}

/** liveBuyersOf on a page already taken (livePageOf). */
export function liveBuyersOn(page: LiveTapePage | undefined): string[] {
  if (!page) return [];
  return [...new Set(page.trades.filter((t) => t.side === "buy").map((t) => t.wallet))];
}

/**
 * The hidden Wallet Score of the wallets buying in a coin's recent page (core's
 * walletScoreReading), or null without a recent page or the scores. Wallets in `ownTape` (rows
 * on this coin's own tape already in the scores) are left out.
 */
export function liveWalletScoreOf(
  mint: string,
  lookup: ((wallet: string) => ScoredWallet | undefined) | undefined,
  ownTape: { has(wallet: string): boolean } | null | undefined,
  nowMs = Date.now(),
): WalletScoreReading | null {
  return liveWalletScoreOn(livePageOf(mint, nowMs), lookup, ownTape);
}

/** liveWalletScoreOf on a page already taken (livePageOf): the page whose buyers `ownTape` was read for. */
export function liveWalletScoreOn(
  page: LiveTapePage | undefined,
  lookup: ((wallet: string) => ScoredWallet | undefined) | undefined,
  ownTape: { has(wallet: string): boolean } | null | undefined,
): WalletScoreReading | null {
  if (!lookup || !page) return null;
  return walletScoreReading(page.trades, (wallet) => lookup(wallet)?.walletScore, ownTape);
}

/**
 * The same-second, same-size buy group on a page already taken (core's sameSizeGroupReading), or
 * null without one. A complete page starts at the launch, whose second is block zero's.
 */
export function liveSameSizeGroupOn(page: LiveTapePage | undefined): SameSizeGroupReading | null {
  if (!page) return null;
  return sameSizeGroupReading(page.trades, page.complete);
}

/**
 * The mean median hold time of a page's buyers that have one on the wallet book (core's
 * recentBuyersHoldMean), or null without the page or the book. Wallets in `ownTape` are left out,
 * as for the Wallet Score: their hold on this coin is already in their median.
 */
export function liveRecentBuyersHoldOn(
  page: LiveTapePage | undefined,
  lookup: ((wallet: string) => ScoredWallet | undefined) | undefined,
  ownTape: { has(wallet: string): boolean } | null | undefined,
): number | null {
  if (!lookup || !page) return null;
  return recentBuyersHoldMean(page.trades, (wallet) => lookup(wallet)?.medianHoldSec, ownTape);
}

/**
 * The recurring-cohort reading of a page's buyers (core's cohortReading) against the cohort book,
 * or null without the page or before the book's first load. `creator` is the coin's creator when known.
 */
export function liveCohortOn(
  page: LiveTapePage | undefined,
  lookup: ((wallet: string) => Pick<CohortRow, "cohortId" | "size" | "creatorCoins"> | undefined) | undefined,
  creator: string | null | undefined,
): CohortReading | null {
  if (!lookup || !page) return null;
  return cohortReading(page.trades, lookup, creator);
}

/**
 * The buyer mix of a page's trades (core's buyerMixReading; coin simulator study 2026-12-03,
 * recorded only): the bag each wallet group holds off the page and the webs' totals, read against
 * the web book (webBook.ts) and the wallet book (a wallet on it with no type is thin, one off it is
 * new). Null without the page or before either book's first load. `creator` is the coin's creator
 * when known.
 */
export function liveBuyerMixOn(
  page: LiveTapePage | undefined,
  webLookup: ((wallet: string) => WebBookEntry | undefined) | undefined,
  walletLookup: ((wallet: string) => unknown) | undefined,
  creator: string | null | undefined,
): BuyerMixFeatures | null {
  if (!page || !webLookup || !walletLookup) return null;
  return buyerMixReading(
    page.trades,
    webLookup,
    (wallet) => walletLookup(wallet) !== undefined,
    page.complete,
    creator,
  );
}

/**
 * The newest buyers read through the clean winner wallets' records (core's winnerFollowReading,
 * learner inputs; the Winners seat still requires the tape), or null without the coin's recent page
 * (livePageOf) or the wallet book. Wallets in
 * `ownTape` (rows on this coin's own tape already in the book) count as buyers but are read as
 * unknown.
 */
export function liveWinnerFollowOn(
  page: LiveTapePage | undefined,
  lookup: ((wallet: string) => ScoredWallet | undefined) | undefined,
  ownTape: { has(wallet: string): boolean } | null | undefined,
): WinnerFollowReading | null {
  if (!lookup || !page) return null;
  return winnerFollowReading(page.trades, lookup, ownTape);
}

/** A window reading older than this is no longer the last five minutes. */
const MAX_WINDOW_PAGE_AGE_MS = 5 * 60_000;

/**
 * The 5m order flow read from a coin's recent page (core's chainWindowFlow), for a coin the
 * PumpPortal stream doesn't carry trades for: a Stonks coin, and on the stream's free tier
 * (launches and graduations only) every coin - model audit 2026-10-26, §16. Null without a page
 * read in the last five minutes. Read as of when the page was read.
 */
export function liveWindowFlowOf(mint: string, nowMs = Date.now()): TradeFlowFeatures | null {
  const page = pages.get(mint);
  if (!page || nowMs - page.atMs > MAX_WINDOW_PAGE_AGE_MS) return null;
  return chainWindowFlow(page.trades, page.atMs, page.complete);
}

/**
 * The second-level trade shape just before a decision (core's chainTradeShape; program audit
 * 2026-11-28, card 4), read as of when the page was read and stamped with the page's age at `nowMs`
 * (the decision): the study found half the gain in the last five seconds, so training has to see
 * how old the reading was when it was used. Null without a page read in the last five minutes.
 */
export function liveTradeShapeOn(
  page: LiveTapePage | undefined,
  nowMs = Date.now(),
): TradeShapeFeatures | null {
  if (!page || nowMs - page.atMs > MAX_WINDOW_PAGE_AGE_MS) return null;
  return {
    ...chainTradeShape(page.trades, page.atMs, page.complete),
    shapeAgeSec: Math.max(0, Math.round((nowMs - page.atMs) / 1_000)),
  };
}

/**
 * The launch's bags (early buyers, dev) read from a coin's recent page when it is the coin's whole
 * history (core's chainLaunchBags), for a coin whose launch the PumpPortal stream saw no trades of
 * (its free tier; model audit 2026-10-26, §16). `creator` is the coin's creator wallet off the
 * on-chain profile, unknown without which the dev's bag stays null. Null without a recent page
 * (livePageOf) or on a page with an older page behind it.
 */
export function liveLaunchBagsOf(
  mint: string,
  creator: string | null | undefined,
  nowMs = Date.now(),
): LaunchBags | null {
  const page = livePageOf(mint, nowMs);
  if (!page) return null;
  return chainLaunchBags(page.trades, creator, page.complete);
}
