import {
  prisma,
  createLogger,
  HttpError,
  Prisma,
  keepWalletRow,
  walletTrades,
  orderTrades,
  pumpFunCursorBefore,
  stopCauseOf,
  summarizeTape,
  tradesFromChainTransactions,
  tradesFromChainTransactionsPriced,
  TAPE_WINDOW_AFTER_ANCHOR_MS,
  takeLaunchTapeSeed,
  resetLaunchTapeSeeds,
  markTapeTrades,
  type HeliusClient,
  type PumpFunClient,
  type SolPriceLookup,
  type TapeTrade,
  type ChainTx,
} from "@trenchscanner/core";
import { createHash } from "node:crypto";
import type { JobRunMeta } from "../scheduler.js";
import { saveChainCandles, type TapeCandleSink } from "./chainCandles.js";
import {
  resetClosingState,
  runClosingLane,
  type ClosingCounts,
  type ClosingHelius,
  type MarketCapLookup,
} from "./tradeTapeClosing.js";

const logger = createLogger("trade-tape");

/**
 * The trade tape of called coins (brief: notes/hit-catch-2026-10-13/wallet-risk-brief.md, part 1).
 *
 * For every coin a seat called, and a sample of uncalled decision moments for comparison, this
 * reads every trade from the launch to 30 minutes past the call once the call's row is final, and
 * stores what each wallet did in the coin (TokenWalletActivity) and, for each stopped call, who
 * sold between the call and the stop (CandidateOutcome.stopCause). It runs on the scanner worker,
 * the service that holds the Helius key (on the trainer, which has none, it fell back to Pump.fun
 * alone and the backlog never drained), behind the scan: no decision waits on it.
 *
 * Two sources, each its own lane, run side by side:
 *  - Helius getTransactionsForAddress on the mint, oldest first (10 credits a page of 100), the
 *    main source (user decision 2026-10-13, over the cost below): every coin, newest call first, so
 *    new calls are read within minutes and the backlog with what is left.
 *    TRADE_TAPE_HELIUS_PAGES_PER_RUN caps the pages a one-minute run (20 since 2026-10-22, was 30).
 *    A full read averages 20+ pages a coin (2026-10-13 sample of 26 called coins: median ~700
 *    trades, a quarter over 4,000), so at ~600 called coins a day this is ~125k+ credits a day at
 *    the old 30, and about a third less at 20 when the budget stays full. A coin past
 *    HELIUS_MAX_PAGES_PER_COIN is left to Pump.fun at once (BUSY_SOURCE), and stays Pump.fun's.
 *  - Pump.fun's trade API, free but quick to answer 429: read backwards from the end of the window
 *    (a cursor at a timestamp skips everything after it), spaced calls a run
 *    (TRADE_TAPE_PUMPFUN_CALLS_PER_RUN), paused for a minute on a 429. Coins Helius couldn't read,
 *    the oldest of the backlog (working from the other end), and one coin in SAMPLE_EVERY from the
 *    uncalled sample. Without Helius it takes every coin. The Helius lane reads uncalled samples
 *    from the launch too, when no call waits, up to HELIUS_SAMPLES_PER_DAY (user decision
 *    2026-11-01).
 * Each lane works one coin at a time and carries it over to the next run until it's read, and a
 * shutdown saves the lanes' reads (TradeTapeProgress) for the next process to finish.
 *
 * When no coin is left for Helius to read from the launch, its spare pages are read newest first
 * from the window's end (audit 2026-10-19: the lane sat idle in half its runs while ~580 busy
 * coins waited on Pump.fun's few calls a minute and mostly aged out unread), up to
 * HELIUS_NEWEST_MAX_PAGES a coin, stored as partial like Pump.fun's capped reads, or as a whole
 * tape when the read meets the launch side the hand-off had already read. These reads take at most
 * a fifth of the run's pages (HELIUS_NEWEST_SHARE), go to the coins in this order, and have their
 * own slot, so a new call is read from its launch first, with the whole budget, while one of them
 * is part read (user decision 2026-10-20, Helius audit):
 *  1. coins a user is trading (a TradingPosition opened within LOOKBACK_MS), anchored at the first
 *     position's first buy (openedAt);
 *  2. the busy called coins (BUSY_SOURCE), oldest first (Pump.fun takes the newest);
 *  3. coins a narrow filter matched in the last NARROW_SPAN_MS (a Match, anchored at matchedAt): one
 *     that matched fewer distinct coins in that span than NARROW_SHARE of the coins with a decision
 *     moment (CandidateOutcome "event"). A broad filter's matches are left out.
 * The traded and matched coins are new to the tape (reason "traded" or "matched"): read once their
 * window has closed, only while they have no tape and no call (a call reads its coin from the
 * launch, and takes over a tape read for these), with no outcome row (no stop cause; roles at the
 * anchor). The wallet scores leave their tapes out (walletRiskJob.ts tapeOutcomesJoinSql).
 */

/** Called coins this far back are read (the backlog goes to Pump.fun). */
const LOOKBACK_MS = 10 * 24 * 3_600_000;
const DAY_MS = 24 * 3_600_000;
/** Calls within this long of a coin's first call share its tape (and get a stop cause from it). */
const SHARED_CALL_SPAN_MS = 2 * 3_600_000;
/** A window is read this long after it closes, so the indexers have the last trades. */
const SETTLE_MS = 2 * 60_000;
/** 10,000 transactions, 1,000 credits: past it a coin is left to Pump.fun. */
export const HELIUS_MAX_PAGES_PER_COIN = 100;
/**
 * A coin is left to Pump.fun as soon as its read is clearly headed past HELIUS_MAX_PAGES_PER_COIN
 * (user decision 2026-10-17): from HELIUS_ESTIMATE_AFTER_PAGES pages on, the pages its window
 * still needs are estimated at the pace of the last HELIUS_ESTIMATE_SPAN_PAGES, and a read headed
 * for HELIUS_BUSY_MARGIN times the cap goes now. Reaching the cap first cost 1,000 credits a busy
 * coin, all thrown away (2,400 credits for 1 tape on the morning of 10-17). Trading slows after
 * the launch, so the pace overstates what is left: the estimate waits until the launch's burst is
 * read (a coin this far in has 1,000 trades, above the median 700), and the margin keeps a coin that
 * would have just made it on Helius. One handed off by mistake still gets a whole tape from Pump.fun,
 * which reads back to the launch when it has under 6,000 trades.
 */
export const HELIUS_ESTIMATE_AFTER_PAGES = 10;
const HELIUS_ESTIMATE_SPAN_PAGES = 5;
export const HELIUS_BUSY_MARGIN = 2;
/**
 * Pages a newest-first Helius read of a busy coin takes before it is stored as partial: 2,000
 * trades back from the window's end, 200 credits. 30 (3,000 trades) until the Helius credit audit
 * of 2026-12-15 (owner decision "20 pages a coin, 4 a run"): with HELIUS_NEWEST_SHARE the lane reads
 * as many coins a day as before (4 / 20 = 6 / 30) for two thirds of the credits, about 22k a day.
 */
export const HELIUS_NEWEST_MAX_PAGES = 20;
/**
 * Newest-first reads take at most one page in this many of the lane's run (rounded down: 20 pages a
 * run, at most 4). 3 (at most 6) from the user decision of 2026-10-20 (Helius audit) until the
 * Helius credit audit of 2026-12-15; see HELIUS_NEWEST_MAX_PAGES. The rest stays the from-launch
 * reads', which take only what is waiting, so the pages this frees are not spent elsewhere.
 */
export const HELIUS_NEWEST_SHARE = 5;
/** Pages a run's newest-first reads may take, of the lane's `pagesPerRun`. */
export const heliusNewestPagesPerRun = (pagesPerRun: number) => Math.floor(pagesPerRun / HELIUS_NEWEST_SHARE);
/** A filter is narrow when it matched fewer distinct coins over this span... */
const NARROW_SPAN_MS = 24 * 3_600_000;
/** ...than this share of the distinct coins with a decision moment ("event") over it. */
export const NARROW_SHARE = 0.05;
/** Traded or matched coins asked for at a time (newest first). */
const NEWEST_PICK_LIMIT = 50;
/**
 * Hand-offs whose launch-side pages are kept for the newest-first read to meet (a few hundred KB
 * each). One that meets them makes a whole tape of the two halves.
 */
const MAX_KEPT_HANDOFFS = 20;
/** Pump.fun calls on one coin before it is stored as partial (6,000 trades). */
const PUMPFUN_MAX_CALLS_PER_COIN = 60;
// 8 s: no 429 in 21 runs at 12 s (audit 2026-10-19), and the swap host's shared budget is 240 a minute.
const PUMPFUN_SPACING_MS = 8_000;
const PUMPFUN_PAUSE_ON_429_MS = 60_000;
/**
 * How long the Pump.fun lane stands down after its trades route answers 410 Gone, before one coin
 * asks again. Pump.fun retired the route on 2026-11-16 (program audit 2026-11-28, owner decision
 * "Fix it, and read the backlog"). Until this, the lane went on taking called coins: each failed
 * in one call and was shelved for a day (RETRY_UNKNOWN_COIN_MS), a busy coin the moment Helius
 * handed it on, so Helius never read them. On 11-27 it had taped 232 called coins and 1,355 sat
 * failed (1,102 "pumpfun", 202 "helius:busy", 51 "helius:failed"), and the winner-follow inputs the
 * tape feeds had halved. With the lane down every called coin is Helius's: from the launch, or
 * newest first once it is too busy; the shelved coins come back as their retry times pass.
 */
export const PUMPFUN_GONE_MS = 6 * 3_600_000;
/** Of every this many coins the Pump.fun lane starts, one is an uncalled sample. */
const SAMPLE_EVERY = 4;
/** While more called coins than this wait, the Pump.fun lane takes no uncalled sample. */
const SAMPLE_PAUSE_PENDING = 100;
/**
 * Uncalled samples the Helius lane reads from the launch a day, when no called coin waits for it
 * (user decision 2026-11-01, data-uses evaluation: 298 sample tapes in three weeks left every
 * wallet label conditioned on "a seat called it"). About 20 pages a coin, ~10k credits a day.
 */
export const HELIUS_SAMPLES_PER_DAY = 50;
/**
 * Where a mint falls in [0, 1), fixed for good: the first four bytes of its SHA-256. The Helius
 * lane reads the called coins under TradeTapeOptions.heliusCalledShare (see inHeliusShare), so the
 * same coins are always in or out, whichever process or run picks them.
 */
export function mintShareSlot(mint: string): number {
  return createHash("sha256").update(mint).digest().readUInt32BE(0) / 2 ** 32;
}

/**
 * Whether the Helius lane reads a called coin (Helius efficiency audit 2026-11-21, owner decision
 * "Closing cap and half the tapes"): one in its share, or one a user traded or a narrow filter
 * matched (keep), whatever its slot. The rest wait on Pump.fun's lane, which is free.
 */
const inHeliusShare = (c: TapeCoin, share: number, keep: ReadonlySet<string>) =>
  share >= 1 || keep.has(c.tokenId) || mintShareSlot(c.mint) < share;

/**
 * Of these called coins, the ones a user is trading or traded (TradingPosition) or a narrow filter
 * matched over NARROW_SPAN_MS (as pendingMatchedCoins): kept on the Helius lane outside its share.
 */
export async function keptCalledCoins(tokenIds: string[], nowMs: number): Promise<Set<string>> {
  if (tokenIds.length === 0) return new Set();
  const since = new Date(nowMs - NARROW_SPAN_MS);
  const rows = await prisma.$queryRaw<{ tokenId: string }[]>`
    WITH events AS (
      SELECT COUNT(DISTINCT co."tokenId") AS n FROM "CandidateOutcome" co
      WHERE co."sampleKind" = 'event' AND co."anchorAt" >= ${since} AND co."anchorAt" <= ${new Date(nowMs)}
    ), broad AS (
      SELECT m."filterId" FROM "Match" m
      WHERE m."matchedAt" >= ${since} AND m."matchedAt" <= ${new Date(nowMs)}
      GROUP BY m."filterId"
      HAVING COUNT(DISTINCT m."tokenId") >= ${NARROW_SHARE} * (SELECT n FROM events)
    )
    SELECT t.id AS "tokenId" FROM "Token" t
    WHERE t.id IN (${Prisma.join(tokenIds)})
      AND (
        EXISTS (
          SELECT 1 FROM "TradingPosition" p
          WHERE p."mint" = t."mintAddress" AND p."openedAt" >= ${new Date(nowMs - LOOKBACK_MS)}
        )
        OR EXISTS (
          SELECT 1 FROM "Match" m
          WHERE m."tokenId" = t.id AND m."matchedAt" >= ${since}
            AND m."filterId" NOT IN (SELECT "filterId" FROM broad)
        )
      )`;
  return new Set(rows.map((r) => r.tokenId));
}

/** The TradeTapeProgress lane a busy coin's kept launch side is saved under (see keepHandoff). */
const HANDOFF_LANE_PREFIX = "handoff:";
const RETRY_FAILED_MS = 30 * 60_000;
const RETRY_UNKNOWN_COIN_MS = 24 * 3_600_000;
/**
 * The failed source of a coin too busy for Helius (audit 2026-10-17). It is handed to Pump.fun on
 * the next run (it waited a day behind RETRY_UNKNOWN_COIN_MS before, and the busy coins are the
 * ones that ran), and keeps this mark through Pump.fun's own failures: marked "pumpfun", the coin
 * went back to Helius, which read its pages from the launch again only to drop them again.
 */
const BUSY_SOURCE = "helius:busy";
/**
 * The failed source of a coin Helius failed on twice: from the launch after a first "helius"
 * failure, or newest first as a busy coin. Left to Pump.fun for good. A first failure is mostly a
 * slow page, so it gets one more Helius read after RETRY_FAILED_MS (it went to Pump.fun's queue at
 * once before, audit 2026-10-19).
 */
const HELIUS_GAVE_UP = "helius:failed";
/** Whether Helius has failed a coin: Pump.fun takes these first. */
const heliusFailed = (c: TapeCoin) =>
  c.failedSource === "helius" || c.failedSource === BUSY_SOURCE || c.failedSource === HELIUS_GAVE_UP;
/** Whether Helius reads a coin from its launch. */
const heliusFromLaunch = (c: TapeCoin) => c.failedSource !== BUSY_SOURCE && c.failedSource !== HELIUS_GAVE_UP;

export interface TapeCoin {
  tokenId: string;
  mint: string;
  /** "traded" and "matched": a coin read newest first for a user's trade or narrow filter. */
  reason: "called" | "sample" | "traded" | "matched";
  /**
   * The reference row: roles at its anchor; and every row the tape gives a stop cause. Null, with
   * no rows, for a traded or matched coin: roles at anchorAtMs, no stop cause.
   */
  refOutcomeId: string | null;
  anchorAtMs: number;
  outcomeIds: string[];
  windowEndMs: number;
  /** The source whose read failed last time, when one did. */
  failedSource?: string | null;
}

interface Progress {
  coin: TapeCoin;
  trades: TapeTrade[];
  calls: number;
  cursor: string | undefined;
  errors: number;
  launch: { atMs: number | null; creator: string | null } | null;
  /** Helius: whether the first page was read (it holds the launch). */
  started: boolean;
  /** Helius: each page's newest trade time, for the pace (see HELIUS_ESTIMATE_AFTER_PAGES). */
  pageEnds?: number[];
  /** Helius: a busy coin's read, newest first from the window's end. */
  newest?: boolean;
  /** Helius: whether a sample's busy probe was read (TRADE_TAPE_SAMPLE_PROBE). */
  probed?: boolean;
}

/** The launch-side read a busy coin's hand-off already paid for (see MAX_KEPT_HANDOFFS). */
interface Handoff {
  trades: TapeTrade[];
  launch: { atMs: number | null; creator: string | null } | null;
  /** The newest trade time it read through. */
  throughMs: number;
}

/** Transactions in one getMintTransactionsPage page (core's LAUNCH_TX_PAGE). */
const HELIUS_PAGE_TXS = 100;

/**
 * Whether a mint's first 1,000 transactions' block times (getMintSignatureTimes, oldest first) make
 * it busy by the rule the from-launch read applies at page HELIUS_ESTIMATE_AFTER_PAGES: the same
 * transactions end the same ten pages of 100, so the same pace and the same answer, for one
 * 10-credit page instead of ten (Helius credit audit 2026-12-15: ~25-35 busy samples a day, each
 * read ~10 pages and handed off to a newest-first lane that takes only called coins).
 */
export function probeLooksBusy(timesMs: readonly number[], windowEndMs: number): boolean {
  const pageEnds: number[] = [];
  for (let i = HELIUS_PAGE_TXS - 1; i < timesMs.length; i += HELIUS_PAGE_TXS) pageEnds.push(timesMs[i]!);
  if (pageEnds.length < HELIUS_ESTIMATE_AFTER_PAGES) return false;
  const ends = pageEnds.slice(0, HELIUS_ESTIMATE_AFTER_PAGES);
  if (ends[ends.length - 1]! > windowEndMs) return false;
  const left = heliusPagesLeft(ends, windowEndMs);
  return left !== null && ends.length + left > HELIUS_MAX_PAGES_PER_COIN * HELIUS_BUSY_MARGIN;
}

/** Pages a Helius read still needs to reach its window's end, at the pace of its last pages. */
export function heliusPagesLeft(pageEnds: readonly number[], windowEndMs: number): number | null {
  if (pageEnds.length <= HELIUS_ESTIMATE_SPAN_PAGES) return null;
  const last = pageEnds[pageEnds.length - 1]!;
  const from = pageEnds[pageEnds.length - 1 - HELIUS_ESTIMATE_SPAN_PAGES]!;
  // Block times are whole seconds: a span under one reads as one.
  const msPerPage = Math.max(1_000, last - from) / HELIUS_ESTIMATE_SPAN_PAGES;
  return Math.max(0, windowEndMs - last) / msPerPage;
}

interface LaneState {
  /** Helius from the launch. */
  helius: Progress | null;
  /** Helius newest first (HELIUS_NEWEST_SHARE): its own slot, so a new call never waits on it. */
  heliusNewest: Progress | null;
  pumpFun: Progress | null;
  pumpFunPausedUntil: number;
  /** Until when the Pump.fun lane stands down: its trades route answered 410 (PUMPFUN_GONE_MS). */
  pumpFunGoneUntil: number;
  coinsStarted: number;
}

const state: LaneState = {
  helius: null,
  heliusNewest: null,
  pumpFun: null,
  pumpFunPausedUntil: 0,
  pumpFunGoneUntil: 0,
  coinsStarted: 0,
};
const handoffs = new Map<string, Handoff>();
/** Hand-off rows loaded from TradeTapeProgress this process; loaded once per run (restoreHandoffs). */
let handoffsRestored = false;

/** Test hook. */
export function resetTradeTapeState(): void {
  state.helius = null;
  state.heliusNewest = null;
  state.pumpFun = null;
  state.pumpFunPausedUntil = 0;
  state.pumpFunGoneUntil = 0;
  state.coinsStarted = 0;
  handoffs.clear();
  handoffsRestored = false;
  heliusSamplesToday = null;
  resetLaunchTapeSeeds();
}

/**
 * How long a launch-buyer seed may start a tape. The pages themselves do not go stale. The
 * pagination token is what ages out: past this, the tape reads from the launch itself.
 */
const LAUNCH_SEED_MAX_AGE_MS = 6 * 3_600_000;

const LANES = ["helius", "heliusNewest", "pumpFun"] as const;
type Lane = (typeof LANES)[number];
/** Whether a lane other than `lane` has the coin open. */
const heldElsewhere = (tokenId: string, lane: Lane) =>
  LANES.some((l) => l !== lane && state[l]?.coin.tokenId === tokenId);

/**
 * Saves the lanes' reads in progress, for the next process's first run (restoreProgress): a deploy
 * mid-read cost a busy Pump.fun read up to 15 runs and a Helius read up to 1,000 credits, started
 * again from the first page. Called by the worker's shutdown once the jobs have settled, and after
 * every run with `keepOthers` so a crash or a kill without shutdown loses at most a run (audit
 * 2026-10-19, H2a): a lane's saved row for another coin is then left alone, since in a deploy it is
 * the old process's read, waiting for this lane to free up (restoreProgress).
 */
export async function saveTradeTapeProgress(opts: { keepOthers?: boolean } = {}): Promise<number> {
  let saved = 0;
  for (const lane of LANES) {
    const p = state[lane];
    if (!p) continue;
    if (opts.keepOthers) {
      const row = await prisma.tradeTapeProgress.findUnique({ where: { lane }, select: { tokenId: true } });
      if (row && row.tokenId !== p.coin.tokenId) continue;
    }
    const data = p as unknown as Prisma.InputJsonValue;
    await prisma.tradeTapeProgress.upsert({
      where: { lane },
      create: { lane, tokenId: p.coin.tokenId, data },
      update: { tokenId: p.coin.tokenId, data, savedAt: new Date() },
    });
    saved += 1;
  }
  return saved;
}

/**
 * Takes a saved read back into its idle lane while its coin still waits (`waiting`, or for a traded
 * or matched coin, while it has no tape), and drops one whose coin no longer does. Asked every run,
 * not only the first: in a deploy the new process starts before the old one saves, and its lanes
 * may be busy then.
 */
async function restoreProgress(waiting: TapeCoin[]): Promise<void> {
  // The lanes' rows only. The hand-offs share the table and are kept LOOKBACK_MS (each up to a few
  // hundred KB of trades, read one at a time by takeHandoff). Read with the lanes, every run, they
  // filled the scanner's heap by ~600 MB every minute or two and took it over its memory limit
  // (2026-12-03: restarts every 2-8 minutes, heap 750+ MB at each trade-tape run).
  const rows = await prisma.tradeTapeProgress.findMany({
    where: { NOT: { lane: { startsWith: HANDOFF_LANE_PREFIX } } },
  });
  const done: string[] = [];
  for (const row of rows) {
    const saved = row.data as unknown as Progress;
    // A newest-first read saved from the one Helius slot before it had two.
    const lane = saved.newest && row.lane === "helius" ? "heliusNewest" : LANES.find((l) => l === row.lane);
    let coin = waiting.find((c) => c.tokenId === row.tokenId);
    if (
      !coin &&
      (saved.coin?.reason === "traded" || saved.coin?.reason === "matched") &&
      !(await prisma.tokenTradeTape.findUnique({
        where: { tokenId: row.tokenId },
        select: { tokenId: true },
      }))
    )
      coin = saved.coin;
    if (!lane || !coin) {
      done.push(row.lane);
      continue;
    }
    if (state[lane] || heldElsewhere(coin.tokenId, lane)) continue;
    state[lane] = { ...saved, coin };
    done.push(row.lane);
  }
  if (done.length > 0) await prisma.tradeTapeProgress.deleteMany({ where: { lane: { in: done } } });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Helius gave-ups to read once more from the launch (TRADE_TAPE_RETRY_GAVE_UP_WINDOW, this run's
 * opts.retryGaveUp): a coin marked HELIUS_GAVE_UP inside the window is "helius" again, so one more
 * from-launch read; failing again marks it HELIUS_GAVE_UP at that later time, outside the window.
 */
let retryGaveUp: { fromMs: number; toMs: number } | null = null;

/** A tape's failed source, for a called coin: none from a done read, or a traded or matched one's. */
const failedSourceOf = (
  t: { reason: string; status: string; source: string | null; readAt?: Date | null } | null,
) => {
  if (!(t?.status === "failed" && t.reason !== "traded" && t.reason !== "matched")) return null;
  const at = t.readAt?.getTime();
  if (
    t.source === HELIUS_GAVE_UP &&
    retryGaveUp &&
    at !== undefined &&
    at >= retryGaveUp.fromMs &&
    at <= retryGaveUp.toMs
  )
    return "helius";
  return t.source;
};

/**
 * Called coins whose window has closed and whose tape isn't read, newest first. A tape read for a
 * user's trade or match (no outcome row, maybe partial) gives way to the call's.
 */
export async function pendingCalledCoins(nowMs: number): Promise<TapeCoin[]> {
  const alerts = await prisma.curatedAlert.findMany({
    where: {
      createdAt: { gte: new Date(nowMs - LOOKBACK_MS) },
      candidateOutcomeId: { not: null },
      token: {
        OR: [
          { tradeTape: { is: null } },
          { tradeTape: { is: { status: "failed", retryAt: { lte: new Date(nowMs) } } } },
          { tradeTape: { is: { reason: { in: ["traded", "matched"] } } } },
        ],
      },
    },
    select: {
      tokenId: true,
      token: {
        select: {
          mintAddress: true,
          tradeTape: { select: { reason: true, status: true, source: true, readAt: true } },
        },
      },
      candidateOutcome: { select: { id: true, anchorAt: true, finalizedAt: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 3_000,
  });
  const byToken = new Map<
    string,
    { mint: string; failedSource: string | null; rows: { id: string; anchorAtMs: number; final: boolean }[] }
  >();
  for (const a of alerts) {
    if (!a.candidateOutcome) continue;
    const entry = byToken.get(a.tokenId) ?? {
      mint: a.token.mintAddress,
      failedSource: failedSourceOf(a.token.tradeTape),
      rows: [],
    };
    if (!entry.rows.some((r) => r.id === a.candidateOutcome!.id)) {
      entry.rows.push({
        id: a.candidateOutcome.id,
        anchorAtMs: a.candidateOutcome.anchorAt.getTime(),
        final: a.candidateOutcome.finalizedAt !== null,
      });
    }
    byToken.set(a.tokenId, entry);
  }
  const out: TapeCoin[] = [];
  for (const [tokenId, { mint, failedSource, rows }] of byToken) {
    rows.sort((a, b) => a.anchorAtMs - b.anchorAtMs);
    const first = rows[0]!;
    const shared = rows.filter((r) => r.anchorAtMs - first.anchorAtMs <= SHARED_CALL_SPAN_MS);
    const windowEndMs = shared[shared.length - 1]!.anchorAtMs + TAPE_WINDOW_AFTER_ANCHOR_MS;
    if (windowEndMs + SETTLE_MS > nowMs || shared.some((r) => !r.final)) continue;
    out.push({
      tokenId,
      mint,
      reason: "called",
      refOutcomeId: first.id,
      anchorAtMs: first.anchorAtMs,
      outcomeIds: shared.map((r) => r.id),
      windowEndMs,
      failedSource,
    });
  }
  return out.sort((a, b) => b.anchorAtMs - a.anchorAtMs);
}

/** One uncalled decision moment whose window has closed, picked at random from the newest. */
export async function pendingSampleCoin(nowMs: number): Promise<TapeCoin | null> {
  const rows = await prisma.$queryRaw<{ id: string; tokenId: string; anchorAt: Date; mintAddress: string }[]>`
    SELECT co.id, co."tokenId", co."anchorAt", t."mintAddress"
    FROM "CandidateOutcome" co JOIN "Token" t ON t.id = co."tokenId"
    WHERE co."sampleKind" = 'event'
      AND co."finalizedAt" IS NOT NULL
      AND co."anchorAt" >= ${new Date(nowMs - LOOKBACK_MS)}
      AND co."anchorAt" <= ${new Date(nowMs - TAPE_WINDOW_AFTER_ANCHOR_MS - SETTLE_MS)}
      AND NOT EXISTS (SELECT 1 FROM "CuratedAlert" a WHERE a."tokenId" = co."tokenId")
      AND NOT EXISTS (SELECT 1 FROM "TokenTradeTape" tt WHERE tt."tokenId" = co."tokenId")
    ORDER BY co."anchorAt" DESC
    LIMIT 200`;
  if (rows.length === 0) return null;
  const r = rows[Math.floor(Math.random() * rows.length)]!;
  return {
    tokenId: r.tokenId,
    mint: r.mintAddress,
    reason: "sample",
    refOutcomeId: r.id,
    anchorAtMs: r.anchorAt.getTime(),
    outcomeIds: [r.id],
    windowEndMs: r.anchorAt.getTime() + TAPE_WINDOW_AFTER_ANCHOR_MS,
  };
}

/** A traded or matched coin from its query's row. */
const newestCoin = (
  reason: "traded" | "matched",
  r: { tokenId: string; mintAddress: string; anchorAt: Date },
): TapeCoin => ({
  tokenId: r.tokenId,
  mint: r.mintAddress,
  reason,
  refOutcomeId: null,
  anchorAtMs: r.anchorAt.getTime(),
  outcomeIds: [],
  windowEndMs: r.anchorAt.getTime() + TAPE_WINDOW_AFTER_ANCHOR_MS,
});

/**
 * Coins a user is trading (a real position: TradingPosition, the trading bot's, one row a user and
 * coin), with no tape and no call, whose window from the first position's first buy has closed;
 * newest first. TradingPosition is small (the bot's positions), so read without an index.
 */
export async function pendingTradedCoins(nowMs: number): Promise<TapeCoin[]> {
  const rows = await prisma.$queryRaw<{ tokenId: string; mintAddress: string; anchorAt: Date }[]>`
    SELECT t.id AS "tokenId", t."mintAddress", MIN(p."openedAt") AS "anchorAt"
    FROM "TradingPosition" p JOIN "Token" t ON t."mintAddress" = p."mint"
    WHERE p."openedAt" >= ${new Date(nowMs - LOOKBACK_MS)}
      AND NOT EXISTS (SELECT 1 FROM "CuratedAlert" a WHERE a."tokenId" = t.id)
      AND NOT EXISTS (SELECT 1 FROM "TokenTradeTape" tt WHERE tt."tokenId" = t.id)
    GROUP BY t.id, t."mintAddress"
    HAVING MIN(p."openedAt") <= ${new Date(nowMs - TAPE_WINDOW_AFTER_ANCHOR_MS - SETTLE_MS)}
    ORDER BY MIN(p."openedAt") DESC
    LIMIT ${NEWEST_PICK_LIMIT}`;
  return rows.map((r) => newestCoin("traded", r));
}

/**
 * Coins a narrow filter matched over the last NARROW_SPAN_MS (see NARROW_SHARE), with no tape and no
 * call, whose window from the first such match has closed; newest first. On the indexed matchedAt
 * and (sampleKind, anchorAt).
 */
export async function pendingMatchedCoins(nowMs: number): Promise<TapeCoin[]> {
  const since = new Date(nowMs - NARROW_SPAN_MS);
  const rows = await prisma.$queryRaw<{ tokenId: string; mintAddress: string; anchorAt: Date }[]>`
    WITH events AS (
      SELECT COUNT(DISTINCT co."tokenId") AS n FROM "CandidateOutcome" co
      WHERE co."sampleKind" = 'event' AND co."anchorAt" >= ${since} AND co."anchorAt" <= ${new Date(nowMs)}
    ), broad AS (
      SELECT m."filterId" FROM "Match" m
      WHERE m."matchedAt" >= ${since} AND m."matchedAt" <= ${new Date(nowMs)}
      GROUP BY m."filterId"
      HAVING COUNT(DISTINCT m."tokenId") >= ${NARROW_SHARE} * (SELECT n FROM events)
    )
    SELECT t.id AS "tokenId", t."mintAddress", MIN(m."matchedAt") AS "anchorAt"
    FROM "Match" m JOIN "Token" t ON t.id = m."tokenId"
    WHERE m."matchedAt" >= ${since}
      AND m."filterId" NOT IN (SELECT "filterId" FROM broad)
      AND NOT EXISTS (SELECT 1 FROM "CuratedAlert" a WHERE a."tokenId" = t.id)
      AND NOT EXISTS (SELECT 1 FROM "TokenTradeTape" tt WHERE tt."tokenId" = t.id)
    GROUP BY t.id, t."mintAddress"
    HAVING MIN(m."matchedAt") <= ${new Date(nowMs - TAPE_WINDOW_AFTER_ANCHOR_MS - SETTLE_MS)}
    ORDER BY MIN(m."matchedAt") DESC
    LIMIT ${NEWEST_PICK_LIMIT}`;
  return rows.map((r) => newestCoin("matched", r));
}

/** A row's stop on the grade training reads: its rule-4 re-grade when it has one. */
export function stoppedAtOf(row: { stoppedAt: Date | null; rule4Grade: Prisma.JsonValue }): Date | null {
  const r4 = row.rule4Grade;
  if (r4 && typeof r4 === "object" && !Array.isArray(r4)) {
    const v = (r4 as Record<string, unknown>).stoppedAt;
    if (typeof v !== "string") return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return row.stoppedAt;
}

async function markFailed(coin: TapeCoin, source: string, calls: number, retryMs: number, nowMs: number) {
  const data = {
    outcomeId: coin.refOutcomeId,
    anchorAt: new Date(coin.anchorAtMs),
    reason: coin.reason,
    status: "failed",
    source,
    windowEnd: new Date(coin.windowEndMs),
    calls,
    readAt: new Date(nowMs),
    retryAt: new Date(nowMs + retryMs),
  };
  await prisma.tokenTradeTape.upsert({
    where: { tokenId: coin.tokenId },
    create: { tokenId: coin.tokenId, ...data },
    update: data,
  });
}

/** A tape's closing read undone (tradeTapeClosing.ts), for a tape stored over another. */
const NOT_CLOSED = {
  closeStatus: null,
  closeRetryAt: null,
  closedThrough: null,
  closeTrades: null,
  closeCalls: null,
};

/** Builds the per-wallet rows and the stop causes from a finished read, and stores them. */
export async function storeTape(
  coin: TapeCoin,
  read: {
    trades: TapeTrade[];
    complete: boolean;
    launchAtMs: number | null;
    creator: string | null;
    source: "helius" | "pumpfun";
    calls: number;
  },
  nowMs: number,
): Promise<{ wallets: number; stopCauses: number }> {
  const trades = orderTrades(read.trades).filter((t) => t.atMs <= coin.windowEndMs);
  // None for a traded or matched coin: roles at its anchor, no stop cause.
  const outcomes =
    coin.outcomeIds.length === 0
      ? []
      : await prisma.candidateOutcome.findMany({
          where: { id: { in: coin.outcomeIds } },
          select: { id: true, anchorAt: true, stoppedAt: true, rule4Grade: true },
        });
  const ref = outcomes.find((o) => o.id === coin.refOutcomeId);
  const refStop = ref ? stoppedAtOf(ref) : null;
  const summaries = summarizeTape(trades, {
    anchorAtMs: coin.anchorAtMs,
    stoppedAtMs: refStop?.getTime() ?? null,
    complete: read.complete,
    launchAtMs: read.launchAtMs,
    creator: read.creator,
  });
  const byWallet = new Map(summaries.map((s) => [s.wallet, s]));
  const kept = summaries.filter(keepWalletRow);
  const tradesOf = walletTrades(trades);
  const causes: { id: string; cause: Prisma.InputJsonValue }[] = [];
  for (const o of outcomes) {
    const stop = stoppedAtOf(o);
    if (!stop || stop.getTime() > coin.windowEndMs) continue;
    const cause = stopCauseOf(trades, byWallet, {
      anchorAtMs: o.anchorAt.getTime(),
      stoppedAtMs: stop.getTime(),
      complete: read.complete,
    });
    causes.push({ id: o.id, cause: cause as unknown as Prisma.InputJsonValue });
  }
  const tape = {
    outcomeId: coin.refOutcomeId,
    anchorAt: new Date(coin.anchorAtMs),
    reason: coin.reason,
    status: read.complete ? "done" : "partial",
    source: read.source,
    windowEnd: new Date(coin.windowEndMs),
    launchAt: read.launchAtMs !== null ? new Date(read.launchAtMs) : null,
    creator: read.creator,
    trades: trades.length,
    wallets: kept.length,
    calls: read.calls,
    readAt: new Date(nowMs),
    retryAt: null,
  };
  const date = (ms: number | null) => (ms === null ? null : new Date(ms));
  await prisma.$transaction(
    async (tx) => {
      await tx.tokenTradeTape.upsert({
        where: { tokenId: coin.tokenId },
        create: { tokenId: coin.tokenId, ...tape },
        // A call's tape over a traded or matched one is closed afresh (tradeTapeClosing.ts).
        update: { ...tape, ...NOT_CLOSED },
      });
      if (read.creator) {
        await tx.token.updateMany({
          where: { id: coin.tokenId, creator: null },
          data: { creator: read.creator },
        });
      }
      await tx.tokenWalletActivity.deleteMany({ where: { tokenId: coin.tokenId } });
      for (let i = 0; i < kept.length; i += 1_000) {
        await tx.tokenWalletActivity.createMany({
          data: kept.slice(i, i + 1_000).map((w) => ({
            tokenId: coin.tokenId,
            wallet: w.wallet,
            buys: w.buys,
            sells: w.sells,
            solIn: w.solIn,
            solOut: w.solOut,
            tokensBought: w.tokensBought,
            tokensSold: w.tokensSold,
            firstBuyAt: date(w.firstBuyAtMs),
            firstSellAt: date(w.firstSellAtMs),
            heldAtAnchor: w.heldAtAnchor,
            heldPctAtAnchor: w.heldPctAtAnchor,
            boughtPct: w.boughtPct,
            isCreator: w.isCreator,
            firstBuyerRank: w.firstBuyerRank,
            launchSniper: w.launchSniper,
            top10AtAnchor: w.top10AtAnchor,
            fastExit: w.fastExit,
            dumpedIntoStop: w.dumpedIntoStop,
            dumpSol: w.dumpSol,
            trades: (tradesOf.get(w.wallet) ?? []) as unknown as Prisma.InputJsonValue,
            createdAt: new Date(nowMs),
          })),
          skipDuplicates: true,
        });
      }
      for (const c of causes) {
        await tx.candidateOutcome.update({ where: { id: c.id }, data: { stopCause: c.cause } });
      }
    },
    // maxWait as the scanner's other write transactions have it: at Prisma's 2 s default, a pool
    // stall during a scan burst failed the store, and the next run re-read the coin from page one.
    { maxWait: 10_000, timeout: 30_000 },
  );
  return { wallets: kept.length, stopCauses: causes.length };
}

export interface TradeTapeDeps {
  helius: Pick<HeliusClient, "getMintTransactionsPage" | "gtfaUsable" | "takeCallStats"> &
    Partial<Pick<HeliusClient, "getPoolVaultsBatch" | "getMintSignatureTimes">>;
  pumpFun: Pick<PumpFunClient, "coinTrades" | "coinOrigin">;
  /** Prices the coins a trade was paid in other than SOL (a coin-paired launch's quote coin). */
  solPrices?: SolPriceLookup;
  /** The closing read's calls (tradeTapeClosing.ts); without them it doesn't run. */
  closingHelius?: ClosingHelius;
  /** Current market caps, for the closing read's "still dead?". */
  marketCaps?: MarketCapLookup;
  /**
   * Where a read's trades are saved as candles (core's tapeCandles.ts, user decision 2026-10-23):
   * SOL's USD price, and the store's write. Without it no candles are saved.
   */
  candles?: TapeCandleSink;
}

export interface TradeTapeOptions {
  heliusPagesPerRun: number;
  /**
   * TRADE_TAPE_SAMPLE_PROBE: an uncalled sample's Helius read starts with one signatures page, and
   * a sample that page shows busy (probeLooksBusy) is marked busy without reading its launch side.
   */
  sampleProbe?: boolean;
  /**
   * TRADE_TAPE_RETRY_GAVE_UP_WINDOW: called coins Helius gave up on (HELIUS_GAVE_UP) inside this
   * span get one more read from the launch. For an outage that failed every read in it: 12-12's
   * credits-out left 299 called coins marked given up, and no lane reads those (Helius credit
   * audit 2026-12-15).
   */
  retryGaveUp?: { fromMs: number; toMs: number } | null;
  /** Uncalled samples the Helius lane may start a day (HELIUS_SAMPLES_PER_DAY in production); 0 or absent: none. */
  heliusSamplesPerDay?: number;
  /**
   * The share of called coins the Helius lane reads, by mintShareSlot (TRADE_TAPE_HELIUS_CALLED_SHARE);
   * traded and narrow-matched coins are read whatever their slot. 1 or absent: every called coin.
   */
  heliusCalledShare?: number;
  pumpFunCallsPerRun: number;
  /** Helius credits a run for closing reads (tradeTapeClosing.ts); 0 or absent: none. */
  closingCreditsPerRun?: number;
  /** LOW_CAP_MCAP_USD: under it a taped coin past its tracking window is closed. 0: none is. */
  lowCapMcapUsd?: number;
  spacingMs?: number;
  now?: () => number;
}

interface RunCounts {
  done: number;
  partial: number;
  failed: number;
  wallets: number;
  stopCauses: number;
  heliusPages: number;
  pumpFunCalls: number;
  throttled: number;
  /** Coins left to Pump.fun as too busy for Helius (BUSY_SOURCE), also counted in failed. */
  handedOff: number;
  /** Of heliusPages, the newest-first reads' (at most a fifth, HELIUS_NEWEST_SHARE). */
  heliusNewestPages: number;
  /** Coins whose from-launch read started on a launch-buyer seed (launchTapeSeed.ts): its hit rate. */
  seeded: number;
  /** Uncalled samples the Helius lane started this run (HELIUS_SAMPLES_PER_DAY). */
  sampled: number;
  /** Samples' busy probes read (TRADE_TAPE_SAMPLE_PROBE), and the samples they found busy. */
  sampleProbes: number;
  probedBusy: number;
  /** Candle store rows saved from the reads' trades (tapeCandles.ts), and saves that failed. */
  candleRows: number;
  candleFailed: number;
}

async function finish(
  p: Progress,
  source: "helius" | "pumpfun",
  complete: boolean,
  counts: RunCounts,
  nowMs: number,
) {
  if (p.trades.length === 0) {
    await markFailed(
      p.coin,
      source === "pumpfun" ? pumpFunFailSource(p.coin) : source,
      p.calls,
      RETRY_UNKNOWN_COIN_MS,
      nowMs,
    );
    counts.failed += 1;
    return;
  }
  const stored = await storeTape(
    p.coin,
    {
      trades: p.trades,
      complete,
      launchAtMs: p.launch?.atMs ?? null,
      creator: p.launch?.creator ?? null,
      source,
      calls: p.calls,
    },
    nowMs,
  );
  counts[complete ? "done" : "partial"] += 1;
  counts.wallets += stored.wallets;
  counts.stopCauses += stored.stopCauses;
  if (source === "helius") {
    const first = p.trades.reduce((min, t) => Math.min(min, t.atMs), Infinity);
    const from = complete ? Math.min(p.launch?.atMs ?? first, first) : first;
    await saveTapeCandles(p.coin.mint, p.trades, { from, to: Math.min(p.coin.windowEndMs, nowMs) }, counts);
  }
}

/** Set for a run from its deps: where the reads' candles go (TradeTapeDeps.candles). */
/** TRADE_TAPE_SAMPLE_PROBE for this run (runTradeTapeJob's opts.sampleProbe). */
let sampleProbeOn = false;
let candleSink: (TapeCandleSink & { helius: TradeTapeDeps["helius"] }) | null = null;

/**
 * Saves a read's marked trades over `cover` as candles (chainCandles.ts). Never throws: candles are
 * a by-product.
 */
async function saveTapeCandles(
  mint: string,
  trades: TapeTrade[],
  cover: { from: number; to: number },
  counts: RunCounts,
) {
  const sink = candleSink;
  if (!sink) return;
  try {
    counts.candleRows += (await saveChainCandles(mint, trades, cover, sink, sink.helius)).length;
  } catch (err) {
    counts.candleFailed += 1;
    logger.warn("trade tape candles not saved", { mint, error: String(err) });
  }
}

/**
 * The traded and matched coins a run's newest-first reads may pick. The traded are asked before the
 * lanes start (a small table), so the lane's first pick doesn't wait on a query while the Pump.fun
 * lane picks the same busy coin; the matched once a run, when reached.
 */
interface NewestPicks {
  traded: TapeCoin[];
  matched?: TapeCoin[];
}

/**
 * The next coin to read newest first, in the order of user decision 2026-10-20 (file header), taken
 * off its list at once (the Pump.fun lane picks from `called` alongside).
 */
async function nextNewestCoin(
  called: TapeCoin[],
  picks: NewestPicks,
  nowMs: number,
  ours: (c: TapeCoin) => boolean,
) {
  const take = (list: TapeCoin[], coin: TapeCoin | undefined) => {
    if (coin) list.splice(list.indexOf(coin), 1);
    return coin;
  };
  const free = (c: TapeCoin) => !heldElsewhere(c.tokenId, "heliusNewest");
  const traded = take(picks.traded, picks.traded.find(free));
  if (traded) return traded;
  // Oldest first: Pump.fun takes the newest.
  const busy = take(
    called,
    [...called].reverse().find((c) => c.failedSource === BUSY_SOURCE && ours(c) && free(c)),
  );
  if (busy) return busy;
  picks.matched ??= await pendingMatchedCoins(nowMs);
  return take(picks.matched, picks.matched.find(free)) ?? null;
}

/**
 * Starts a from-launch read on the pages the launch-buyer read already paid for.
 * "done": those pages already cover the window, and the tape is stored. A Progress: the
 * next page continues from the seed's token. Null: no usable seed.
 *
 * The launch read ran while the coin was young, so a seed without a token is only the history up
 * to that read. It covers the window only when its newest page already reaches past the window's
 * end; otherwise it is dropped and the tape reads from the launch, as a stored tape cut at the
 * launch read's time would miss every later trader.
 */
async function seedFromLaunchBuyers(
  deps: TradeTapeDeps,
  coin: TapeCoin,
  counts: RunCounts,
  now: () => number,
): Promise<Progress | "done" | null> {
  const seed = takeLaunchTapeSeed(coin.mint, LAUNCH_SEED_MAX_AGE_MS, now());
  if (!seed) return null;
  const parsed = await tradesFromChainTransactionsPriced(coin.mint, seed.txs, deps.solPrices);
  markTapeTrades(coin.mint, seed.txs, parsed.trades);
  const lastAtMs = seed.pageEnds.length > 0 ? seed.pageEnds[seed.pageEnds.length - 1]! : 0;
  const coversWindow = lastAtMs > coin.windowEndMs;
  if (seed.paginationToken === null && !coversWindow) return null;
  const more = seed.paginationToken !== null && !coversWindow;
  const progress: Progress = {
    coin,
    trades: parsed.trades,
    calls: seed.pages,
    cursor: more ? seed.paginationToken! : undefined,
    errors: 0,
    launch: parsed.launch,
    started: true,
    pageEnds: [...seed.pageEnds],
  };
  if (more) {
    counts.seeded += 1;
    return progress;
  }
  if (parsed.trades.length === 0) return null;
  counts.seeded += 1;
  await finish(progress, "helius", parsed.launch !== null, counts, now());
  return "done";
}

/** Samples the Helius lane started in the last day, counted once a run (TokenTradeTape rows). */
let heliusSamplesToday: { atMs: number; count: number } | null = null;

/** An uncalled sample for the Helius lane, while under the day's quota and no other lane has it. */
async function heliusSampleCoin(nowMs: number, samplesPerDay: number): Promise<TapeCoin | null> {
  if (!heliusSamplesToday || nowMs - heliusSamplesToday.atMs > 60_000) {
    heliusSamplesToday = {
      atMs: nowMs,
      count: await prisma.tokenTradeTape.count({
        where: {
          reason: "sample",
          source: { in: ["helius", BUSY_SOURCE, HELIUS_GAVE_UP] },
          readAt: { gte: new Date(nowMs - DAY_MS) },
        },
      }),
    };
  }
  if (heliusSamplesToday.count >= samplesPerDay) return null;
  const coin = await pendingSampleCoin(nowMs);
  if (!coin || heldElsewhere(coin.tokenId, "helius")) return null;
  heliusSamplesToday.count += 1;
  return coin;
}

async function runHeliusLane(
  deps: TradeTapeDeps,
  called: TapeCoin[],
  picks: NewestPicks,
  pagesPerRun: number,
  samplesPerDay: number,
  ours: (c: TapeCoin) => boolean,
  counts: RunCounts,
  now: () => number,
) {
  let budget = pagesPerRun;
  // From the launch, newest first (`called` is), so new calls are read within minutes and the
  // backlog with what's left of the budget.
  while (budget > 0 && deps.helius.gtfaUsable) {
    if (!state.helius) {
      const coin = called.find((c) => heliusFromLaunch(c) && ours(c) && !heldElsewhere(c.tokenId, "helius"));
      if (!coin) break;
      called.splice(called.indexOf(coin), 1);
      const seeded = await seedFromLaunchBuyers(deps, coin, counts, now);
      if (seeded === "done") continue;
      state.helius = seeded ?? {
        coin,
        trades: [],
        calls: 0,
        cursor: undefined,
        errors: 0,
        launch: null,
        started: false,
      };
    }
    budget -= 1;
    if (!(await readHeliusPage(deps, "helius", counts, now))) return;
  }
  // Then the spare pages, newest first from the window's end, up to a fifth of the run's.
  let newest = Math.min(budget, heliusNewestPagesPerRun(pagesPerRun));
  while (newest > 0 && deps.helius.gtfaUsable) {
    if (!state.heliusNewest) {
      const coin = await nextNewestCoin(called, picks, now(), ours);
      if (!coin) break;
      state.heliusNewest = {
        coin,
        trades: [],
        calls: 0,
        cursor: undefined,
        errors: 0,
        launch: null,
        started: false,
        newest: true,
      };
    }
    newest -= 1;
    budget -= 1;
    if (!(await readHeliusPage(deps, "heliusNewest", counts, now))) return;
  }
  // Then, with what is left, an uncalled sample from the launch, up to the day's quota: after the
  // calls and the newest-first reads, so a sample never takes a page a call or a busy coin needed.
  while (budget > 0 && samplesPerDay > 0 && deps.helius.gtfaUsable) {
    if (!state.helius) {
      const coin = await heliusSampleCoin(now(), samplesPerDay);
      if (!coin) return;
      counts.sampled += 1;
      state.helius = {
        coin,
        trades: [],
        calls: 0,
        cursor: undefined,
        errors: 0,
        launch: null,
        started: false,
      };
    }
    budget -= 1;
    if (!(await readHeliusPage(deps, "helius", counts, now))) return;
  }
}

/** Reads one page of a Helius slot's coin. False: the lane stops for this run. */
async function readHeliusPage(
  deps: TradeTapeDeps,
  lane: "helius" | "heliusNewest",
  counts: RunCounts,
  now: () => number,
): Promise<boolean> {
  const p = state[lane]!;
  // An uncalled sample: one signatures page first, and one it shows busy is not read at all (its
  // launch side would be handed off to a lane that takes only called coins). TRADE_TAPE_SAMPLE_PROBE.
  if (sampleProbeOn && !p.newest && !p.started && !p.probed && p.coin.reason === "sample") {
    p.probed = true;
    const probe = deps.helius.getMintSignatureTimes
      ? await deps.helius.getMintSignatureTimes(p.coin.mint, {
          untilBlockTime: Math.floor(p.coin.windowEndMs / 1000),
        })
      : null;
    if (probe) {
      counts.heliusPages += 1;
      counts.sampleProbes += 1;
    }
    if (probe?.status === "ok" && probe.more && probeLooksBusy(probe.timesMs, p.coin.windowEndMs)) {
      await markFailed(p.coin, BUSY_SOURCE, 1, 0, now());
      counts.failed += 1;
      counts.probedBusy += 1;
      state[lane] = null;
    }
    if (probe) return true;
  }
  const page = await deps.helius.getMintTransactionsPage(p.coin.mint, {
    paginationToken: p.cursor,
    untilBlockTime: Math.floor(p.coin.windowEndMs / 1000),
    ...(p.newest ? { newest: true } : {}),
  });
  counts.heliusPages += 1;
  if (p.newest) counts.heliusNewestPages += 1;
  p.calls += 1;
  if (page.status === "unsupported") {
    state[lane] = null;
    return false;
  }
  if (page.status === "failed") {
    p.errors += 1;
    if (p.errors >= 3) {
      const source = p.newest || p.coin.failedSource === "helius" ? HELIUS_GAVE_UP : "helius";
      await markFailed(p.coin, source, p.calls, RETRY_FAILED_MS, now());
      counts.failed += 1;
      state[lane] = null;
      return true;
    }
    // The coin is carried over and the page asked again next run: asked again at once, a failing
    // page took the run's whole budget in a few seconds (each one billed when it timed out).
    return false;
  }
  // Three failures in a row fail the coin; spread over a long read they no longer throw it away.
  p.errors = 0;
  const parsed = await tradesFromChainTransactionsPriced(p.coin.mint, page.txs, deps.solPrices);
  markTapeTrades(p.coin.mint, page.txs, parsed.trades);
  if (p.newest) {
    await readNewestPage(p, page, parsed, counts, now);
    return true;
  }
  if (!p.started) {
    p.started = true;
    p.launch = parsed.launch;
  }
  p.trades.push(...parsed.trades);
  p.cursor = page.paginationToken ?? undefined;
  const lastAtMs = Math.max(0, ...page.txs.map((t) => (t.blockTime ?? 0) * 1000));
  (p.pageEnds ??= []).push(lastAtMs);
  const left =
    p.calls >= HELIUS_ESTIMATE_AFTER_PAGES ? heliusPagesLeft(p.pageEnds, p.coin.windowEndMs) : null;
  if (!page.paginationToken || lastAtMs > p.coin.windowEndMs) {
    // The tape runs from the launch when the first page started at it.
    await finish(p, "helius", p.launch !== null, counts, now());
    state.helius = null;
  } else if (
    p.calls >= HELIUS_MAX_PAGES_PER_COIN ||
    (left !== null && p.calls + left > HELIUS_MAX_PAGES_PER_COIN * HELIUS_BUSY_MARGIN)
  ) {
    // Too busy to read in full within the cap: Pump.fun's from the next run on, or this lane's
    // newest first, which keeps what was read here to meet.
    await keepHandoff(p.coin.tokenId, { trades: p.trades, launch: p.launch, throughMs: lastAtMs });
    // The launch side it read is real either way: its candles are kept (to its last whole second).
    const first = p.trades.reduce((min, t) => Math.min(min, t.atMs), Infinity);
    await saveTapeCandles(
      p.coin.mint,
      p.trades,
      { from: Math.min(p.launch?.atMs ?? first, first), to: Math.floor(lastAtMs / 1_000) * 1_000 },
      counts,
    );
    await markFailed(p.coin, BUSY_SOURCE, p.calls, 0, now());
    counts.failed += 1;
    counts.handedOff += 1;
    state.helius = null;
  }
  return true;
}

/**
 * Keeps a busy coin's launch side for the read that finishes it. In memory for the run, and saved
 * (TradeTapeProgress, lane "handoff:<tokenId>") so a deploy or a slow Pump.fun queue doesn't lose
 * it: the data-uses evaluation (2026-11-01) found 2,263 partial tapes, the busiest coins, winning
 * 50% against 15%, with no early buyer stored for any of them, so the wallet book's early-2x
 * credit was built from the coins that mostly did not run. The pages the hand-off kept (10 from
 * the launch, ~1,000 trades) hold exactly those early buyers.
 *
 * The save is awaited: fired and forgotten, it could land after the run returned (a shutdown in
 * that gap lost the row, a later dropHandoff could run before it and leave a stale one, and the
 * restart test read the table before the row was there and failed in CI on 2026-11-28).
 */
async function keepHandoff(tokenId: string, h: Handoff): Promise<void> {
  handoffs.delete(tokenId);
  handoffs.set(tokenId, h);
  while (handoffs.size > MAX_KEPT_HANDOFFS) handoffs.delete(handoffs.keys().next().value!);
  await prisma.tradeTapeProgress
    .upsert({
      where: { lane: `${HANDOFF_LANE_PREFIX}${tokenId}` },
      create: {
        lane: `${HANDOFF_LANE_PREFIX}${tokenId}`,
        tokenId,
        data: h as unknown as Prisma.InputJsonValue,
      },
      update: { tokenId, data: h as unknown as Prisma.InputJsonValue, savedAt: new Date() },
    })
    .catch((err: unknown) => logger.warn("hand-off not saved", { tokenId, error: String(err) }));
}

/** The launch side kept for a coin, from this process or a saved row. */
async function takeHandoff(tokenId: string): Promise<Handoff | undefined> {
  const kept = handoffs.get(tokenId);
  if (kept) return kept;
  const row = await prisma.tradeTapeProgress.findUnique({
    where: { lane: `${HANDOFF_LANE_PREFIX}${tokenId}` },
  });
  return row ? (row.data as unknown as Handoff) : undefined;
}

/** Forgets a coin's hand-off once a read finished the coin. */
async function dropHandoff(tokenId: string): Promise<void> {
  handoffs.delete(tokenId);
  await prisma.tradeTapeProgress
    .deleteMany({ where: { lane: `${HANDOFF_LANE_PREFIX}${tokenId}` } })
    .catch((err: unknown) => logger.warn("hand-off not dropped", { tokenId, error: String(err) }));
}

/** Drops saved hand-offs older than the called-coin lookback: their coins are no longer read. */
async function restoreHandoffs(nowMs: number): Promise<void> {
  if (handoffsRestored) return;
  handoffsRestored = true;
  await prisma.tradeTapeProgress.deleteMany({
    where: { lane: { startsWith: HANDOFF_LANE_PREFIX }, savedAt: { lt: new Date(nowMs - LOOKBACK_MS) } },
  });
}

/**
 * A partial read with a kept launch side stores both: the launch side's early buyers get their
 * first buys and roles, the newest side its sellers. The trades between the two are not read, so
 * holdings at the anchor may be high for a wallet that sold in the gap; the tape stays partial
 * (summarizeTape gets `complete: false`), which every reader of a partial tape already allows for.
 */
function withLaunchSide(p: Progress, handoff: Handoff | undefined) {
  if (!handoff) return;
  p.trades = [...handoff.trades, ...p.trades];
  p.launch = handoff.launch ?? p.launch;
}

/**
 * One page of a newest-first read (a busy, traded or matched coin): it ends at the launch (a whole
 * tape), at the launch side the hand-off read (the two halves make a whole tape), or after
 * HELIUS_NEWEST_MAX_PAGES (partial: who sold after the anchor is right, launch roles unknown).
 */
async function readNewestPage(
  p: Progress,
  page: { txs: ChainTx[]; paginationToken: string | null },
  parsed: { trades: TapeTrade[]; launch: Progress["launch"] },
  counts: RunCounts,
  now: () => number,
) {
  // Chain order kept, as the Pump.fun lane does: each page reversed and put in front.
  p.trades.unshift(...[...parsed.trades].reverse());
  p.cursor = page.paginationToken ?? undefined;
  const times = page.txs.map((t) => (t.blockTime ?? 0) * 1000).filter((t) => t > 0);
  const oldestAtMs = times.length > 0 ? Math.min(...times) : 0;
  const handoff = await takeHandoff(p.coin.tokenId);
  if (!page.paginationToken) {
    // The launch is read off a page's first transaction, oldest first; this page is newest first.
    p.launch = tradesFromChainTransactions(p.coin.mint, [...page.txs].reverse()).launch;
    await finish(p, "helius", p.launch !== null, counts, now());
  } else if (handoff && oldestAtMs > 0 && oldestAtMs < handoff.throughMs) {
    // Strictly older: every trade in the hand-off's last second is on this side too.
    p.trades = [...handoff.trades, ...p.trades];
    p.launch = handoff.launch;
    await finish(p, "helius", p.launch !== null, counts, now());
  } else if (p.calls >= HELIUS_NEWEST_MAX_PAGES) {
    // Partial, with the launch side it kept in front (withLaunchSide).
    withLaunchSide(p, handoff);
    await finish(p, "helius", false, counts, now());
  } else {
    return;
  }
  await dropHandoff(p.coin.tokenId);
  state.heliusNewest = null;
}

/** Pump.fun's failure keeps a coin Helius gave up on away from Helius. */
const pumpFunFailSource = (c: TapeCoin) =>
  c.failedSource === BUSY_SOURCE || c.failedSource === HELIUS_GAVE_UP ? c.failedSource : "pumpfun";

async function runPumpFunLane(
  deps: TradeTapeDeps,
  called: TapeCoin[],
  pending: number,
  heliusOn: boolean,
  calls: number,
  spacingMs: number,
  counts: RunCounts,
  now: () => number,
) {
  let first = true;
  while (calls > 0) {
    if (now() < state.pumpFunPausedUntil) return;
    if (!state.pumpFun) {
      let coin: TapeCoin | null | undefined;
      if (pending <= SAMPLE_PAUSE_PENDING && state.coinsStarted % SAMPLE_EVERY === SAMPLE_EVERY - 1) {
        coin = await pendingSampleCoin(now());
        if (coin && heldElsewhere(coin.tokenId, "pumpFun")) coin = null;
      }
      const free = called.filter((c) => !heldElsewhere(c.tokenId, "pumpFun"));
      // Beside Helius: the coins Helius couldn't read, else the oldest of the backlog, so the two
      // lanes work from opposite ends. Without Helius: every coin, newest first.
      coin ??= heliusOn ? (free.find(heliusFailed) ?? free.at(-1)) : free[0];
      if (!coin) return;
      state.coinsStarted += 1;
      if (called.includes(coin)) called.splice(called.indexOf(coin), 1);
      state.pumpFun = {
        coin,
        trades: [],
        calls: 0,
        cursor: pumpFunCursorBefore(coin.windowEndMs + 1_000),
        errors: 0,
        launch: null,
        started: false,
      };
    }
    const p = state.pumpFun;
    if (!first) await sleep(spacingMs);
    first = false;
    calls -= 1;
    counts.pumpFunCalls += 1;
    p.calls += 1;
    try {
      if (!p.started) {
        const origin = await deps.pumpFun.coinOrigin(p.coin.mint);
        if (!origin) {
          await markFailed(p.coin, pumpFunFailSource(p.coin), p.calls, RETRY_UNKNOWN_COIN_MS, now());
          counts.failed += 1;
          state.pumpFun = null;
          continue;
        }
        p.started = true;
        p.launch = { atMs: origin.createdAt?.getTime() ?? null, creator: origin.creator };
        continue;
      }
      const page = await deps.pumpFun.coinTrades(p.coin.mint, p.cursor!);
      if (!page) {
        await markFailed(p.coin, pumpFunFailSource(p.coin), p.calls, RETRY_UNKNOWN_COIN_MS, now());
        counts.failed += 1;
        state.pumpFun = null;
        continue;
      }
      p.errors = 0;
      // Newest first: the pages are kept in chain order by reversing each and putting it in front.
      p.trades.unshift(...page.trades.reverse());
      p.cursor = page.nextCursor ?? undefined;
      if (!page.nextCursor) {
        await finish(p, "pumpfun", true, counts, now());
        await dropHandoff(p.coin.tokenId);
        state.pumpFun = null;
      } else if (p.calls >= PUMPFUN_MAX_CALLS_PER_COIN) {
        // A busy coin Helius handed off: its launch side goes in front of what Pump.fun read.
        withLaunchSide(p, await takeHandoff(p.coin.tokenId));
        await finish(p, "pumpfun", false, counts, now());
        await dropHandoff(p.coin.tokenId);
        state.pumpFun = null;
      }
    } catch (err) {
      if (err instanceof HttpError && err.status === 429) {
        counts.throttled += 1;
        state.pumpFunPausedUntil = now() + PUMPFUN_PAUSE_ON_429_MS;
        return;
      }
      if (err instanceof HttpError && err.status === 410) {
        // The route is gone, which says nothing about this coin: it is not marked failed, and
        // goes back to the waiting coins for Helius to read.
        if (now() >= state.pumpFunGoneUntil)
          logger.error("Pump.fun's trades route is gone (410): the tape's Pump.fun lane stands down", {
            forMs: PUMPFUN_GONE_MS,
          });
        state.pumpFunGoneUntil = now() + PUMPFUN_GONE_MS;
        state.pumpFun = null;
        return;
      }
      p.errors += 1;
      logger.warn("pump.fun trades read failed", { mint: p.coin.mint, error: String(err) });
      if (p.errors >= 3) {
        await markFailed(p.coin, pumpFunFailSource(p.coin), p.calls, RETRY_FAILED_MS, now());
        counts.failed += 1;
        state.pumpFun = null;
      }
    }
  }
}

export async function runTradeTapeJob(deps: TradeTapeDeps, opts: TradeTapeOptions): Promise<JobRunMeta> {
  const now = opts.now ?? Date.now;
  const counts: RunCounts = {
    done: 0,
    partial: 0,
    failed: 0,
    wallets: 0,
    stopCauses: 0,
    heliusPages: 0,
    pumpFunCalls: 0,
    throttled: 0,
    handedOff: 0,
    heliusNewestPages: 0,
    seeded: 0,
    sampled: 0,
    sampleProbes: 0,
    probedBusy: 0,
    candleRows: 0,
    candleFailed: 0,
  };
  candleSink = deps.candles ? { ...deps.candles, helius: deps.helius } : null;
  sampleProbeOn = opts.sampleProbe === true;
  retryGaveUp = opts.retryGaveUp ?? null;
  const waiting = await pendingCalledCoins(now());
  // The reads a shutdown saved go back to their lanes; stale saved hand-offs go.
  await restoreProgress(waiting);
  await restoreHandoffs(now());
  const heliusOn = opts.heliusPagesPerRun > 0 && deps.helius.gtfaUsable;
  // With the Helius lane off this run, a read held in it would keep its coin from Pump.fun's lane
  // and never move, saved again at every shutdown: the coin goes back to the called list.
  if (!heliusOn) {
    state.helius = null;
    state.heliusNewest = null;
  }
  // The Pump.fun lane stands down while its trades route is gone (PUMPFUN_GONE_MS): a read held in
  // it would keep its coin from Helius.
  const pumpFunOn = opts.pumpFunCallsPerRun > 0 && now() >= state.pumpFunGoneUntil;
  if (!pumpFunOn) state.pumpFun = null;
  // A coin carried over from the last run stays with its lane, and out of the lists for new picks.
  const inProgress = new Set(LANES.map((l) => state[l]?.coin.tokenId));
  const called = waiting.filter((c) => !inProgress.has(c.tokenId));
  const pending = called.length + (inProgress.size - (inProgress.has(undefined) ? 1 : 0));
  const picks: NewestPicks = {
    traded:
      heliusOn && heliusNewestPagesPerRun(opts.heliusPagesPerRun) > 0 ? await pendingTradedCoins(now()) : [],
  };
  // The called coins the Helius lane may read (heliusCalledShare); the others wait on Pump.fun.
  const share = opts.heliusCalledShare ?? 1;
  const keep =
    heliusOn && share < 1
      ? await keptCalledCoins(
          called.filter((c) => mintShareSlot(c.mint) >= share).map((c) => c.tokenId),
          now(),
        )
      : new Set<string>();
  const ours = (c: TapeCoin) => inHeliusShare(c, share, keep);
  const closing: ClosingCounts = {
    closingDone: 0,
    closingFailed: 0,
    closingSellers: 0,
    closingWallets: 0,
    closingCredits: 0,
  };
  await Promise.all([
    opts.heliusPagesPerRun > 0
      ? runHeliusLane(
          deps,
          called,
          picks,
          opts.heliusPagesPerRun,
          opts.heliusSamplesPerDay ?? 0,
          ours,
          counts,
          now,
        )
      : Promise.resolve(),
    pumpFunOn
      ? runPumpFunLane(
          deps,
          called,
          pending,
          heliusOn,
          opts.pumpFunCallsPerRun,
          opts.spacingMs ?? PUMPFUN_SPACING_MS,
          counts,
          now,
        )
      : Promise.resolve(),
    // A tape is only closed once it is read, so the coin is never one the lanes above have open.
    (opts.closingCreditsPerRun ?? 0) > 0 && deps.closingHelius
      ? runClosingLane(
          { helius: deps.closingHelius, solPrices: deps.solPrices, marketCaps: deps.marketCaps },
          { budget: opts.closingCreditsPerRun!, floorUsd: opts.lowCapMcapUsd ?? 0 },
          closing,
          now,
        ).catch((err: unknown) => {
          // Started afresh next run: a half-stored coin is simply read again.
          resetClosingState();
          logger.warn("closing read failed", { error: String(err) });
        })
      : Promise.resolve(),
  ]);
  await saveTradeTapeProgress({ keepOthers: true }).catch((err: unknown) =>
    logger.warn("trade tape progress not saved", { error: String(err) }),
  );
  const rpc = deps.helius.takeCallStats();
  const meta: JobRunMeta = {
    pendingCalledCoins: pending,
    // Called coins waiting outside the Helius lane's share (heliusCalledShare): Pump.fun's to read.
    outsideHeliusShare: called.filter((c) => !ours(c)).length,
    // False means Helius can't serve the read here (no key, or the method stood down): the tape
    // then runs on Pump.fun alone, a few coins an hour.
    heliusUsable: deps.helius.gtfaUsable,
    // True while the Pump.fun lane stands down on its retired trades route (PUMPFUN_GONE_MS).
    pumpFunGone: now() < state.pumpFunGoneUntil,
    ...counts,
    // Closing reads (tradeTapeClosing.ts): coins closed or failed, sellers found, wallets updated, credits.
    ...closing,
    // The trade tape's own reads; closingCredits counts the closing reads' 1-credit calls.
    heliusCredits: (rpc.getTransactionsForAddress ?? 0) * 10,
  };
  if (counts.done + counts.partial + counts.failed + closing.closingDone > 0)
    logger.info("trade tapes read", meta);
  return meta;
}
