import {
  CURVE_READ_BYTES,
  CurveTape,
  EMPTY_CURVE_PATH,
  LAUNCHLAB_READ_BYTES,
  isLaunchLabLaunchpad,
  WRAPPED_SOL_MINT,
  createLogger,
  decodeCurve,
  decodeLaunchLab,
  decodePoolVirtualQuote,
  decodeTokenAmount,
  pumpCurveAddressOf,
  pumpSwapPoolOf,
  withApiFeature,
  withOwnApiFeature,
  type CurvePathFeatures,
  type CurveState,
  type HeliusClient,
  type PoolVaults,
} from "@trenchscanner/core";
import { streamCredits, type HeliusAccountStream } from "../discovery/heliusAccountStream.js";
import { recordPathSegment, recordPricePath } from "./pricePathRecorder.js";
import { curveTapeDropped, type CurveTapeView } from "./curveCandles.js";

const logger = createLogger("curve-tape");

/**
 * The feature the tape's reads are counted under in ApiUsage (withOwnApiFeature), each part of a
 * round under its own stage: "curves" (the batched seeds, polls and checks of the curves), "pools"
 * (graduated coins' pools: their accounts and vaults), "launchLab" (finding a LaunchLab coin's pool)
 * and "mayhemScreen" (new launches' Mayhem check before they are followed). The round runs on its own
 * timer, outside any job, so these reads were filed under the process's own name: most of the
 * scanner's ~53k unattributed getMultipleAccounts credits a day (Helius audit 2026-12-15).
 */
export const CURVE_TAPE_FEATURE = "curve-tape";

/**
 * The curve tape (user ask 2026-10-17: a young coin's first ~15 minutes, as granular as possible,
 * without much database, CPU or Helius): every tracked Pump.fun coin younger than
 * CURVE_TAPE_MAX_AGE_MINUTES has its bonding curve followed on the Helius websocket
 * (accountSubscribe), so each change of its price and reserves lands in core's CurveTape the moment
 * the block confirms. Helius sends at most one update per changed block (~2.5 a second) whatever
 * the number of trades in it, about 0.5 KB each at 2 credits per 0.1 MB: a quiet coin costs
 * nothing, the busiest about 1.5 credits a minute.
 *
 * The stream only speaks on a change, so each curve is read once by RPC when its subscription
 * starts (1 credit per 100 curves) and the tape runs from there. Curves the stream doesn't cover
 * (no stream, a refused subscription, a dropped connection, or the day's credit pace spent) are
 * read every CURVE_TAPE_POLL_SECONDS instead, the CURVE_TAPE_POLL_MAX_MINTS nearest the band
 * first. Nothing is written to the database: the features ride on the decision's row.
 *
 * The stream is checked, not trusted (chart audit 2026-10-29, D3): every VERIFY_EVERY_MS the
 * streamed curves and pools are read again by RPC (verifyDue). A read that differs from the tape,
 * with no stream update for that account within VERIFY_GRACE_MS to explain it, ends the stream's
 * run at the last time it was shown live, records the read and resubscribes the account.
 *
 * Graduation doesn't end the chart's record (user report 2026-10-23: a coin that bonded at 14:22
 * had no candles from then until a chart opened at 14:30, drawn flat across a 2x). When a followed
 * curve completes, the coin's PumpSwap pool is followed in its place on the same socket (its two
 * vaults and the pool account, read once by RPC when the subscriptions start, polled by RPC where
 * the stream doesn't reach), until the coin is past the tape's age or POOL_FOLLOW_MS after it
 * graduated, whichever is later. Its changes go on a tape of their own (the curve's features and
 * prices stay the curve's), which the chart's candle writer saves as "pool" bars (curveCandles.ts).
 * Since 2026-12-12 the pools are off the socket by default (CURVE_TAPE_POOL_STREAM, owner decision
 * "Display-only cuts"): only graduated charts read them, so they are polled each round instead, the
 * vaults every round and the pool account once a minute (POOL_ACCOUNT_READ_MS).
 *
 * LaunchLab coins (Stonks since 2026-10-25, Float, Bonk and every other LaunchLab launchpad since
 * 2026-11-11) are followed the same way, for the chart only (user report 2026-10-25: their charts
 * and prices trailed Pump.fun's, with no 1-second bars stored at all). A LaunchLab coin's curve
 * is its Raydium LaunchLab pool, found once per coin (findLaunchLabPool: its address on the likely
 * quotes, else a program scan) and then streamed and read as a Pump.fun curve is. Its ticks feed
 * the chart's candles alone: the scoring features, the labels, the entry watch and the price path
 * recorder read Pump.fun curves only, as they were trained and graded. A graduated LaunchLab coin is
 * let go (its Raydium pool is not followed here).
 */

export const CURVE_STREAM_KEY_PREFIX = "curve:";

/**
 * The data slice a followed coin's curve key subscribes with (CURVE_STREAM_DATA_SLICE, the
 * stream's setAccountSlicer): the bytes its decoder reads, a Pump.fun curve through its quote mint
 * (decodeCurve), a LaunchLab pool through LAUNCHLAB_READ_BYTES (decodeLaunchLab), the same slices the
 * RPC reads take. Undefined (whole account) for any other key or a coin no longer followed.
 */
export function curveStreamSliceOf(key: string): number | undefined {
  if (!key.startsWith(CURVE_STREAM_KEY_PREFIX)) return undefined;
  const f = followed.get(key.slice(CURVE_STREAM_KEY_PREFIX.length));
  if (!f) return undefined;
  return f.launchLab ? LAUNCHLAB_READ_BYTES : CURVE_READ_BYTES;
}
/** The stream keys of a graduated coin's pool: `curve-pool:base:<mint>`, `:quote:`, `:account:`. */
export const POOL_STREAM_KEY_PREFIX = "curve-pool:";
/** A graduated coin's pool is followed at least this long after it graduated. */
export const POOL_FOLLOW_MS = 15 * 60_000;
/**
 * A swap changes both vaults in one slot, delivered as two updates: the price is recorded once
 * both sides of a slot are in, or this long after one side came alone (a plain transfer in). One
 * side alone would draw a spike: the coin's vault moved, the SOL against it not yet.
 */
const PAIR_WAIT_MS = 400;

/**
 * How often the streamed curves and pools are read again by RPC to check the stream still delivers
 * them (chart audit 2026-10-29, D3). The stream only speaks on a change, so one account whose
 * subscription went silent while the socket stayed open read as a quiet coin: the round confirmed
 * it every few seconds, and the chart's candle writer (curveCandles.ts) saved the silence as a quiet
 * stretch that outranks GeckoTerminal's candles for good. The API checks its own stream every 10 s
 * (liveCurve.ts VERIFY_EVERY_MS); here, for up to CURVE_TAPE_MAX_MINTS accounts, the owner approved
 * the spend at 2 minutes (2026-10-29), then 10 (2026-11-02, audit DS-7: 734-749 checks a cycle
 * found 0 mismatches, 3 since boot, for ~1.5M credits a month). One sweep, batched 100 accounts to
 * a 1-credit call, so a silence is saved as quiet for about this long at most. A constant, not an
 * env key.
 */
export const VERIFY_EVERY_MS = 10 * 60_000;
/**
 * How long a check that differed waits for a stream update to explain it before the stream is taken
 * to have missed the change. The read and the stream both answer at `confirmed`, and a notification
 * for the slot the read saw can still be on its way (Helius sends it within a second or so of the
 * slot confirming; the API waits 2 s, liveCurve.ts VERIFY_GRACE_MS). 3 s leaves room for a busy
 * socket, and the round that settles it comes a CURVE_TAPE_POLL_SECONDS (5 s) round later anyway,
 * well inside CURVE_GAP_MS, so a live stream's tape is never broken by the wait.
 */
export const VERIFY_GRACE_MS = 3_000;
/** When the last sweep of checks went out (ms epoch). */
let verifiedSweepAt = -Infinity;

/**
 * The sweep comes early, QUICK_VERIFY_MS after the last, while the stream looks broken
 * (2026-12-14, notes/perf-jump-2026-12-14). From 2026-12-13 18:00 to 24:00 UTC the stream went
 * partly quiet: a silent subscription is confirmed every round, so its coin read as untraded,
 * curveRet10sPct 0 on 36% of decisions (4% on other days) and curveRet30s/1m 0 with it, for up to
 * VERIFY_EVERY_MS at a time. Two signs move the sweep up:
 *  - the stream's deliveries over the last QUIET_WINDOW_MS fell under QUIET_RATIO of their rate over
 *    the last QUIET_BASELINE_MS, with at least QUIET_MIN_STREAMED curves streamed;
 *  - the last sweep found at least FAILING_MISMATCH_SHARE of its checks missed (FAILING_MIN_CHECKED
 *    or more checked): one sweep catches each silent account, but a stream failing as a whole keeps
 *    dropping more.
 * A check is a 1-credit read per 100 accounts, so a quick sweep a minute costs a few credits a
 * minute while the stream is in trouble, nothing otherwise.
 */
export const QUICK_VERIFY_MS = 60_000;
export const QUIET_WINDOW_MS = 30_000;
export const QUIET_BASELINE_MS = 10 * 60_000;
export const QUIET_RATIO = 0.5;
export const QUIET_MIN_STREAMED = 20;
export const FAILING_MISMATCH_SHARE = 0.1;
export const FAILING_MIN_CHECKED = 20;

/** The stream's delivery count at each round (ms epoch, running total), QUIET_BASELINE_MS back. */
let deliveryMarks: { at: number; total: number }[] = [];
let deliveriesTotal = 0;
/** The last sweep's checks and the misses found among them. */
let sweepChecked = 0;
let sweepMissed = 0;

/**
 * Pure: whether the stream's recent deliveries fell well under their baseline. `marks` are running
 * totals, oldest first, ending at now; false until the baseline spans most of QUIET_BASELINE_MS.
 */
export function streamWentQuiet(
  marks: readonly { at: number; total: number }[],
  now: number,
  streamed: number,
): boolean {
  if (streamed < QUIET_MIN_STREAMED || marks.length < 2) return false;
  const last = marks[marks.length - 1]!;
  const first = marks[0]!;
  if (last.at - first.at < QUIET_BASELINE_MS / 2) return false;
  const before = (t: number) => {
    let found = first;
    for (const m of marks) if (m.at <= t) found = m;
    return found;
  };
  const windowStart = before(now - QUIET_WINDOW_MS);
  if (last.at - windowStart.at <= 0) return false;
  const recentRate = (last.total - windowStart.total) / (last.at - windowStart.at);
  const baseRate = (last.total - first.total) / (last.at - first.at);
  return baseRate > 0 && recentRate < baseRate * QUIET_RATIO;
}

/** Pure: whether the last sweep found the stream missing changes broadly. */
export function sweepFailing(checked: number, missed: number): boolean {
  return checked >= FAILING_MIN_CHECKED && missed / checked >= FAILING_MISMATCH_SHARE;
}

type CurveStream = Pick<HeliusAccountStream, "watch" | "unwatch" | "coveredSince"> &
  Partial<Pick<HeliusAccountStream, "slotTime" | "resubscribe">>;
/** The pool reads are optional: without them, a graduated coin is let go as before. */
type CurveReader = Pick<HeliusClient, "getCurveStatesBatch"> &
  Partial<
    Pick<
      HeliusClient,
      "getPoolVaultsBatch" | "getTokenAmountsBatch" | "getTokenAmountsAndCurvesBatch" | "findLaunchLabPool"
    >
  >;

export interface CurveTapeConfig {
  maxAgeMinutes: number;
  /**
   * Age past which a followed coin's curve path reads as null (CURVE_TAPE_MAX_AGE_MINUTES). The
   * price path recorder follows coins longer than that, but the scoring features stay as trained:
   * null for coins past it. Defaults to maxAgeMinutes.
   */
  featureMaxAgeMinutes?: number;
  /**
   * Age to which a coin a seat alerted on is followed, on the watchlist or not, for the chart's
   * 1-second candles (CURVE_TAPE_ALERTED_MINUTES, user decision 2026-10-23). Defaults to maxAgeMinutes.
   */
  alertedMaxAgeMinutes?: number;
  /**
   * Past the first alertedAlwaysMinutes from the ask, an asked coin is followed on to
   * alertedMaxAgeMinutes only while it traded within alertedIdleMinutes (user decision 2026-10-24:
   * "6 hours, only while there is active trading within the last 5 min"). A coin let go idle is not
   * followed again until a new ask. Defaults: always, and never idle.
   */
  alertedAlwaysMinutes?: number;
  alertedIdleMinutes?: number;
  /**
   * Age to which a watchlist coin still near the band is followed (CURVE_TAPE_NEAR_BAND_MINUTES,
   * user report 2026-10-24: a coin that climbed into the feed after half an hour had no 1-second
   * bars between then and its detection). Defaults to maxAgeMinutes.
   */
  nearBandMaxAgeMinutes?: number;
  maxMints: number;
  streamCreditsPerDay: number;
  /**
   * Whether graduated coins' pools ride the stream (CURVE_TAPE_POOL_STREAM). False: they are read
   * every round instead, the vault balances each round and the pool account every
   * POOL_ACCOUNT_READ_MS. Defaults to true.
   */
  poolStream?: boolean;
  /**
   * CURVE_TAPE_IDLE_POOL_SECONDS: with the pools polled, a pool whose vault balances have not moved
   * for POOL_IDLE_MS has them read this often instead of every round. 0 or unset: every round.
   */
  idlePoolSeconds?: number;
  /**
   * CURVE_TAPE_POOL_READ_SECONDS: with the pools polled, a pool's balances are read at most this
   * often (an idle one at idlePoolSeconds). 0 or unset: every round.
   */
  poolReadSeconds?: number;
  pollSeconds: number;
  pollMaxMints: number;
  /**
   * The launches created since the last scan cycle (the PumpPortal stream's and Jupiter's newest),
   * followed from the next round rather than from the cycle that lists them, ~25 s later (user ask
   * 2026-10-20: the entry watch reads their price off the curve, not Jupiter).
   */
  newLaunches?: () => string[];
  /**
   * Of new launches, the ones confirmed not Mayhem (user decision: Mayhem coins are never followed
   * or read). Unset, every new launch is followed.
   */
  screenLaunches?: (mints: string[]) => Promise<string[]>;
  /**
   * A LaunchLab coin's LaunchLab curve was read and is quoted in `quoteMint` (wrapped SOL for SOL):
   * the worker records it on the Token where none is, so the minute backfill finds the curve's
   * pool (core's poolsOf).
   */
  onLaunchLabQuote?: (mint: string, quoteMint: string) => void;
}

interface Followed {
  curve: string;
  /** Position in the watchlist's order (near the band first): the polls go to the lowest. */
  rank: number;
  /** When the tape was last read by RPC (ms epoch), null before the first read. */
  readAt: number | null;
  /** The coin's launch (or first sighting), ms epoch. */
  bornAt: number;
  /** Followed until this moment (ms epoch): longer for a coin called or charted (followYoungCurves). */
  until: number;
  /** When it was first followed (ms epoch). */
  followedAt?: number;
  /** Its path was saved for price pathing as it aged out, while it is followed on (drop). */
  pathSaved?: boolean;
  /** Called or charted (the cycle's asked list): its path is saved on in segments (savePathSegment). */
  asked?: boolean;
  /** The last change its saved path holds (ms epoch): the next segment starts here. */
  savedTo?: number;
  /** Reads in a row that found no curve account (round): a brand-new coin's is given a moment to confirm. */
  misses?: number;
  /** `curve` is a LaunchLab coin's LaunchLab pool: followed for the chart's candles only. */
  launchLab?: boolean;
  /** When the stream last delivered an update for it (ms epoch). */
  deliveredAt?: number;
  /** When a check by RPC last matched the tape (ms epoch). */
  verifiedAt?: number;
  /** A check that differed, waiting VERIFY_GRACE_MS for a stream update to explain it. */
  suspect?: { at: number; state: CurveState };
}

/**
 * How long after its launch a coin whose curve account a read did not find is kept and read again,
 * and how many such reads in a row it is allowed. A read at `confirmed` commitment a moment after
 * the launch can find no account yet (the launch was seen `processed`), and until 2026-10-24 that
 * one null read dropped the coin for good: no 1-second tape, and no chart until it was opened by
 * hand and the API's ask followed it again (chart audit 2026-10-24).
 */
export const NULL_READ_GRACE_MS = 3 * 60_000;
export const NULL_READ_MAX_MISSES = 5;

/**
 * Asked coins let go for trading no more (followYoungCurves), by the ask's time (ms epoch): not
 * followed again until a new ask.
 */
const idleDropped = new Map<string, number>();
const MAX_IDLE_DROPPED = 20_000;

type PoolPart = "base" | "quote" | "account";
const POOL_PARTS: readonly PoolPart[] = ["base", "quote", "account"];

/** A graduated coin's PumpSwap pool, followed for the chart's candles. */
interface PoolFollowed {
  /** The pool account (pumpSwapPoolOf: the canonical SOL pool its curve migrated to). */
  address: string;
  /** Its vaults, null until the pool's account is read (it is created at migration). */
  vaults: PoolVaults | null;
  /** Let go after this (ms epoch). */
  until: number;
  /** When it was first followed (ms epoch). */
  followedAt: number;
  /** The last change its saved path holds (ms epoch): the next segment starts here (savePathSegment). */
  savedTo: number;
  /** When the pool was last read by RPC (ms epoch), null before the first read. */
  readAt: number | null;
  /** When the pool's account (its virtual quote reserve) was last read, null before (POOL_ACCOUNT_READ_MS). */
  accountReadAt: number | null;
  /** When a read last found the vaults' balances changed (ms epoch), null before the first read. */
  changedAt: number | null;
  /** The vaults' balances (base units) and the pool's virtual quote reserve, as last read. */
  base: number | null;
  quote: number | null;
  virtualQuote: number;
  /** The slot each vault's newest stream update was read at. */
  baseSlot: number | null;
  quoteSlot: number | null;
  /**
   * One side of a slot came alone, stamped at this time (its slot's, slotAt): recorded when the
   * other comes, or PAIR_WAIT_MS on.
   */
  pendingAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** Rounds that found no pool account yet: let go after POOL_MISS_LIMIT (the coin has no pool). */
  misses: number;
  /** When the stream last delivered an update for each of its three accounts (ms epoch). */
  deliveredAt: Partial<Record<PoolPart, number>>;
  /** When a check by RPC last matched it (ms epoch), null before one. */
  verifiedAt: number | null;
  /** A check that differed on `parts`, waiting VERIFY_GRACE_MS for their updates to explain it. */
  suspect: { at: number; base: number; quote: number; virtualQuote: number; parts: PoolPart[] } | null;
}

/**
 * Rounds a pool is asked for before the coin is taken to have none: a graduating coin's pool
 * appears within seconds of its curve completing, and a coin asked about long after (a chart
 * opened on it) has its pool at once or not at all.
 */
export const POOL_MISS_LIMIT = 60;

// Kept long enough for the price path recorder's 30 minutes (the features still read 16). Memory
// follows the stream's update rate, which its daily credit cap bounds, not the number of coins.
const tape = new CurveTape({ keepMs: 31 * 60_000, maxTicks: 6_000 });
const followed = new Map<string, Followed>();
/** Graduated coins' pools and their own tape: the curve's features and prices never read them. */
const poolTape = new CurveTape({ keepMs: 31 * 60_000, maxTicks: 6_000 });
const pools = new Map<string, PoolFollowed>();
/** Mints whose curve address holds no curve (not Pump.fun) or a graduated one: not asked again. */
const done = new Set<string>();
const MAX_DONE = 20_000;
/** Mints whose PumpSwap pool was asked for POOL_MISS_LIMIT rounds and never appeared. */
const noPool = new Set<string>();
/** Each LaunchLab coin's LaunchLab pool once looked for (null: it has none), so a coin is sought once. */
const launchLabPools = new Map<string, string | null>();
/** LaunchLab coins let go as done (graduated, or their pool emptied): not followed again. */
const launchLabDone = new Set<string>();
/** The LaunchLab coins followYoungCurves wants whose pool is not known yet, sought in the next round. */
let launchLabWanted = new Map<string, { rank: number; bornAt: number; until: number }>();
/** LaunchLab coins whose quote was handed to onLaunchLabQuote. */
const quoteNoted = new Set<string>();
/**
 * How many pools this process has read on each quote. A LaunchLab creator pairs a coin with any
 * coin, and the popular pairings move: on 2026-12-01 to 12-03, 69 of 90 decided Stonks coins had
 * no pool on LAUNCHLAB_LIKELY_QUOTES (25 of 45 looked up were paired with one coin, QTC), so each
 * took the 10-credit program scan, 42k credits on 12-02 against 3k a week before (Helius audit
 * 2026-12-03). The quotes seen most here are tried by address with the likely ones, in the same
 * one-credit read, before the scan (launchLabQuoteHints).
 */
const launchLabQuotes = new Map<string, number>();
const MAX_LAUNCHLAB_QUOTES = 500;
/** The learned quotes a lookup tries by address: one read holds 100 accounts, the likely ones included. */
export const LAUNCHLAB_QUOTE_HINTS = 24;

function noteLaunchLabQuote(quote: string): void {
  if (!launchLabQuotes.has(quote) && launchLabQuotes.size >= MAX_LAUNCHLAB_QUOTES) {
    // Full of one-off pairings: the rarest half goes, the popular ones keep their counts.
    const kept = [...launchLabQuotes].sort((x, y) => y[1] - x[1]).slice(0, MAX_LAUNCHLAB_QUOTES / 2);
    launchLabQuotes.clear();
    for (const [q, n] of kept) launchLabQuotes.set(q, n);
  }
  launchLabQuotes.set(quote, (launchLabQuotes.get(quote) ?? 0) + 1);
}

/** The quotes most pools read so far were on, the commonest first. Visible for tests. */
export function launchLabQuoteHints(): string[] {
  return [...launchLabQuotes]
    .sort((x, y) => y[1] - x[1])
    .slice(0, LAUNCHLAB_QUOTE_HINTS)
    .map(([quote]) => quote);
}
/** LaunchLab pool lookups a round makes at most (1 credit each, ~10 more when one needs the scan). */
export const LAUNCHLAB_FINDS_PER_ROUND = 4;
/** A failed lookup is tried again after this long. */
const LAUNCHLAB_RETRY_MS = 60_000;
const launchLabFailedAt = new Map<string, number>();

let stream: CurveStream | null = null;
let reader: CurveReader | null = null;
let cfg: CurveTapeConfig | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
/** The stream is off for the rest of the pace: its credits ran past their share of the day. */
let paused = false;
/**
 * The pools' subscriptions are off: the stream is past POOL_PACE_SHARE of its pace. A graduated
 * coin's pool (three accounts, most of the stream's bytes; #974 and #983 follow alerted coins' pools
 * for two hours) is let go before the curves are, so the young curves' 1-second bars and the
 * scoring that reads them keep going (API audit 2026-10-23).
 */
let poolsPaused = false;
/** The share of the stream's pace the pools may take before they are let go. */
export const POOL_PACE_SHARE = 0.6;
/**
 * With the pools off the stream (CURVE_TAPE_POOL_STREAM false), how often a polled pool's account
 * is read again for its virtual quote reserve: a pool setting that moves slowly, as liveTrades.ts
 * (POOL_READ_MS) reads it too. The vaults' balances, which carry every trade, are read each round.
 */
export const POOL_ACCOUNT_READ_MS = 60_000;
/**
 * A polled pool whose vault balances have not moved for this long is idle: with
 * CURVE_TAPE_IDLE_POOL_SECONDS set, its balances are read that often instead of every round, until
 * a read finds them moved (owner decision 2026-12-15, Helius credit audit "Idle pools every 30 s").
 */
export const POOL_IDLE_MS = 5 * 60_000;
/** Keys a getMultipleAccounts call carries (HeliusClient.getMultipleAccounts, GMA_MAX_KEYS). */
const READ_CHUNK = 100;

/** Whether the pools stay off the stream: paused for the pace, or turned off (owner decision 2026-12-12). */
const poolsOffStream = (): boolean => poolsPaused || cfg?.poolStream === false;
let day = "";
/** The stream's bytes today: credits are figured on the total, as a single update rounds to none. */
let dayStreamBytes = 0;
const emptyStats = () => ({
  updates: 0,
  bytes: 0,
  readCalls: 0,
  curvesRead: 0,
  /** Curves read in the pools' balance call (poolRound), counted in curvesRead too. */
  curvesRode: 0,
  polled: 0,
  seeded: 0,
  poolUpdates: 0,
  checked: 0,
  mismatches: 0,
  quickSweeps: 0,
});
let stats = emptyStats();

const keyOf = (mint: string) => `${CURVE_STREAM_KEY_PREFIX}${mint}`;
const poolKeyOf = (part: PoolPart, mint: string) => `${POOL_STREAM_KEY_PREFIX}${part}:${mint}`;

/** Starts the curve tape; returns its stop. `helius` reads the curves, `heliusStream` follows them (null: polls only). */
export function startCurveTape(
  helius: CurveReader,
  heliusStream: CurveStream | null,
  config: CurveTapeConfig,
) {
  reader = helius;
  stream = heliusStream;
  cfg = config;
  timer = setInterval(() => void round(), config.pollSeconds * 1_000);
  timer.unref?.();
  return () => {
    if (timer) clearInterval(timer);
    timer = null;
    for (const mint of followed.keys()) stream?.unwatch(keyOf(mint));
    followed.clear();
    for (const mint of [...pools.keys()]) dropPool(mint, false);
    reader = null;
    stream = null;
    cfg = null;
  };
}

/**
 * When an update the stream delivered at `slot` happened, for `mint`'s tape on `on`: the slot
 * feed's time for it where it has one, else `now`; never past `now`, and never before the tape's
 * newest tick, which the tape would drop (CurveTape.record keeps it in order). Stamped on arrival,
 * a reading sat a second or two after its block, while the API's stream (liveCurve.ts slotAt), the
 * trade tape and the chain fill stamp by block: the same trade was saved as two 1-second bars a
 * second or two apart, each reopening at the old price (chart audit 2026-10-29, D1).
 */
function slotAt(on: CurveTape, mint: string, slot: number | null, now: number): number {
  const at = stream?.slotTime?.(slot) ?? null;
  if (at === null || at > now) return now;
  return Math.max(at, on.lastAt(mint) ?? at);
}

/** An account update the Helius stream delivered under a curve key, with the slot it was read at. */
export function onCurveStreamUpdate(
  key: string,
  data: string,
  bytes: number,
  slot: number | null = null,
  now = Date.now(),
): void {
  const mint = key.slice(CURVE_STREAM_KEY_PREFIX.length);
  stats.updates += 1;
  deliveriesTotal += 1;
  stats.bytes += bytes;
  dayStreamBytes += bytes;
  const f = followed.get(mint);
  if (f) f.deliveredAt = now;
  const state = decodeCurve(data) ?? (f?.launchLab ? decodeLaunchLab(data) : null);
  if (!state) return;
  tape.record(mint, slotAt(tape, mint, slot, now), state, "stream");
  if (state.complete) graduate(mint, state, now);
}

/**
 * An account update the Helius stream delivered under a pool key (POOL_STREAM_KEY_PREFIX), with the
 * slot it was read at: a vault's balance, or the pool's virtual quote reserve.
 */
export function onPoolStreamUpdate(
  key: string,
  data: string,
  bytes: number,
  slot: number | null = null,
  now = Date.now(),
): void {
  const rest = key.slice(POOL_STREAM_KEY_PREFIX.length);
  const cut = rest.indexOf(":");
  const part = rest.slice(0, cut) as PoolPart;
  const mint = rest.slice(cut + 1);
  stats.updates += 1;
  stats.poolUpdates += 1;
  stats.bytes += bytes;
  dayStreamBytes += bytes;
  const p = pools.get(mint);
  if (!p || cut < 0) return;
  p.deliveredAt[part] = now;
  // Stamped by its slot's time, as the curve's are (slotAt).
  const at = slotAt(poolTape, mint, slot, now);
  if (part === "account") {
    const virtualQuote = decodePoolVirtualQuote(data);
    if (virtualQuote === p.virtualQuote) return;
    p.virtualQuote = virtualQuote;
    recordPool(mint, p, at, "stream");
    return;
  }
  const amount = decodeTokenAmount(data);
  if (amount === null) return;
  if (part === "base") {
    p.base = amount;
    p.baseSlot = slot;
  } else {
    p.quote = amount;
    p.quoteSlot = slot;
  }
  // Both sides of the slot are in: the price is whole.
  if (slot !== null && p.baseSlot === slot && p.quoteSlot === slot) {
    flushPair(mint, p, p.pendingAt ?? at);
    return;
  }
  if (p.pendingAt === null) {
    p.pendingAt = at;
    p.timer = setTimeout(() => {
      if (pools.get(mint) === p) flushPair(mint, p, p.pendingAt ?? Date.now());
    }, PAIR_WAIT_MS);
    p.timer.unref?.();
  }
}

/** Records a pool's price as its vaults stand, the pending side waited on no longer. */
function flushPair(mint: string, p: PoolFollowed, at: number): void {
  if (p.timer) clearTimeout(p.timer);
  p.timer = null;
  p.pendingAt = null;
  recordPool(mint, p, at, "stream");
}

/**
 * The pool as a curve state for the tape: PumpSwap prices the quote vault plus the pool's virtual
 * quote reserve over the coin's vault (pumpSwapPool.ts), in the curve's units (lamports per raw
 * token unit), so its bars come out on the same market cap scale; its SOL vault moves as the
 * curve's real reserve did. Null until both vaults are read.
 */
export function poolCurveState(
  base: number | null,
  quote: number | null,
  virtualQuote: number,
): CurveState | null {
  if (base === null || quote === null || !(base > 0) || !(quote + virtualQuote > 0)) return null;
  return {
    virtualToken: base,
    virtualQuote: quote + virtualQuote,
    realQuote: quote,
    complete: false,
    quoteIsSol: true,
  };
}

function recordPool(mint: string, p: PoolFollowed, at: number, source: "stream" | "read"): void {
  const state = poolCurveState(p.base, p.quote, p.virtualQuote);
  if (state) poolTape.record(mint, at, state, source);
}

/**
 * A followed curve completed: the coin is let go as a curve (its path saved, its last bars
 * queued), and its PumpSwap pool followed in its place for the chart, when its curve was quoted in
 * SOL and the pool reads are there.
 */
function graduate(mint: string, state: CurveState, now: number): void {
  const f = followed.get(mint);
  // The emptied curve may not say what it was quoted in any more: the tape held it.
  const quoteIsSol = tape.ticksAfter(mint, Infinity)?.quoteIsSol ?? state.quoteIsSol;
  drop(mint, true);
  // A LaunchLab coin graduates into a Raydium CPMM pool, not PumpSwap: let go.
  if (f?.launchLab) return;
  if (!f || !cfg || !quoteIsSol || !reader?.getPoolVaultsBatch || !reader.getTokenAmountsBatch) return;
  // The curve just completed: its pool is about to exist, whatever an earlier ask found.
  noPool.delete(mint);
  followPool(mint, Math.max(f.until, now + POOL_FOLLOW_MS));
}

/**
 * Follows the coin's PumpSwap pool for the chart's 1-second bars until `until` (longer if it is
 * followed already): at graduation, and for a coin called or charted after it graduated (its curve
 * is done; user report 2026-10-23: a coin called after graduating, and one whose chart was
 * opened an hour later, had nothing of ours recorded). The pool's account is read on the next
 * round (poolRound); a coin found to have no pool is not asked again.
 */
function followPool(mint: string, until: number): void {
  const p = pools.get(mint);
  if (p) {
    p.until = Math.max(p.until, until);
    return;
  }
  if (noPool.has(mint) || !reader?.getPoolVaultsBatch || !reader.getTokenAmountsBatch) return;
  const address = pumpSwapPoolOf(mint);
  if (!address) return;
  pools.set(mint, {
    address,
    vaults: null,
    until,
    followedAt: Date.now(),
    savedTo: Date.now(),
    readAt: null,
    accountReadAt: null,
    changedAt: null,
    base: null,
    quote: null,
    virtualQuote: 0,
    baseSlot: null,
    quoteSlot: null,
    pendingAt: null,
    timer: null,
    misses: 0,
    deliveredAt: {},
    verifiedAt: null,
    suspect: null,
  });
}

function watchPool(mint: string, p: PoolFollowed, now: number): void {
  if (!p.vaults || poolsOffStream()) return;
  stream?.watch(poolKeyOf("base", mint), [p.vaults.base], now, "account");
  stream?.watch(poolKeyOf("quote", mint), [p.vaults.quote], now, "account");
  stream?.watch(poolKeyOf("account", mint), [p.address], now, "account");
}

function unwatchPool(mint: string): void {
  for (const part of POOL_PARTS) stream?.unwatch(poolKeyOf(part, mint));
}

/** From when the stream has covered all of a pool (both vaults and the account), or null. */
function poolCoveredSince(mint: string, p: PoolFollowed, now: number): number | null {
  if (!p.vaults || poolsOffStream() || !stream) return null;
  const since = [
    stream.coveredSince(poolKeyOf("base", mint), p.vaults.base, now),
    stream.coveredSince(poolKeyOf("quote", mint), p.vaults.quote, now),
    stream.coveredSince(poolKeyOf("account", mint), p.address, now),
  ];
  return since.some((s) => s == null) ? null : Math.max(...(since as number[]));
}

/** Lets go of a pool: its last bars queued for the candle writer when `save`. */
function dropPool(mint: string, save = true): void {
  const p = pools.get(mint);
  if (!p) return;
  if (p.timer) clearTimeout(p.timer);
  pools.delete(mint);
  unwatchPool(mint);
  // What its pool traded since the last segment (the coin let go: dead, idle or past its hours).
  if (save) savePathSegment(mint, p, poolTape, "pool", Date.now(), true);
  if (save) curveTapeDropped(mint, poolTape, Date.now(), "pool");
  poolTape.forget(mint);
}

/** A coin as followYoungCurves reads it. */
interface TrackedCoin {
  mintAddress: string;
  launchedAt: Date | null;
  firstSeenAt: Date;
  launchpad: string | null;
}

/**
 * A coin a seat alerted on, a call queued or a chart opened (`askedAt`: when): followed from the
 * ask for alertedMaxAgeMinutes whatever its age. Without `askedAt`, to that age from its launch.
 */
export interface AskedCoin extends TrackedCoin {
  askedAt?: Date;
}

/**
 * The scan's watchlist this cycle, in its order: the young Pump.fun coins in it are followed (up
 * to CURVE_TAPE_MAX_MINTS), the ones that aged out are dropped, and the young ones that left it
 * are held on to while there is room (holdLaunches, model audit 2026-10-26). `asked`: coins a
 * seat alerted on, a call queued or a chart opened lately (curatedAlerts, the candle store's
 * backfill asks), followed for alertedMaxAgeMinutes from the ask, on the watchlist or not and
 * whatever their age (user report 2026-10-23: a coin called two hours after its launch, or
 * charted later still, was never followed, so its chart had nothing of ours). A coin whose curve
 * is done (graduated, or no curve) is followed on its PumpSwap pool instead when asked.
 * `nearBand`: the watchlist's coins last seen near the band, followed to nearBandMaxAgeMinutes from
 * launch while they stay there, so a coin detected after the young age has its 1-second bars from
 * launch to its detection (user report 2026-10-24).
 */
export function followYoungCurves(
  tracked: readonly TrackedCoin[],
  now = Date.now(),
  asked: readonly AskedCoin[] = [],
  nearBand: ReadonlySet<string> = new Set(),
): void {
  if (!cfg) return;
  const maxAgeMs = cfg.maxAgeMinutes * 60_000;
  const askedForMs = Math.max(maxAgeMs, (cfg.alertedMaxAgeMinutes ?? 0) * 60_000);
  const nearBandMs = Math.max(maxAgeMs, (cfg.nearBandMaxAgeMinutes ?? 0) * 60_000);
  const alwaysMs = (cfg.alertedAlwaysMinutes ?? Infinity) * 60_000;
  const idleMs = (cfg.alertedIdleMinutes ?? Infinity) * 60_000;
  // Its last trade (the tape's newest change), or when it was first followed: none yet is a grace.
  const lastActive = (mint: string): number | null => {
    const f = followed.get(mint);
    const p = pools.get(mint);
    const at = Math.max(
      tape.lastAt(mint) ?? -Infinity,
      poolTape.lastAt(mint) ?? -Infinity,
      f?.followedAt ?? -Infinity,
      p?.followedAt ?? -Infinity,
    );
    return Number.isFinite(at) ? at : null;
  };
  // Past the ask's first alwaysMs, an asked coin stays followed only while it trades. One not
  // followed now (a restart, or a ask past its first hours) gets idleMs to show a trade.
  const idle = (mint: string, askedAt: number): boolean => {
    if (idleDropped.get(mint) === askedAt) return true;
    if (now <= askedAt + alwaysMs) return false;
    const at = lastActive(mint);
    if (at === null || now - at <= idleMs) return false;
    if (idleDropped.size >= MAX_IDLE_DROPPED) idleDropped.clear();
    idleDropped.set(mint, askedAt);
    return true;
  };
  const wanted = new Map<
    string,
    { rank: number; bornAt: number; until: number; asked: boolean; launchLab: boolean }
  >();
  const askedPools = new Map<string, number>();
  /** Pools asked about that went idle: let go now rather than at their horizon. */
  const idlePools = new Set<string>();
  // The asked coins first: they must not wait behind the watchlist for a seat under the cap. Then
  // the watchlist's coins near the band, then the rest of it: the rank orders the polls when the
  // stream doesn't cover a curve (round), and the watchlist lists its probation tier (the newest
  // launches, most of them never priced) ahead of the near-band tier, so the polls went to the
  // newest launches and the coins being decided on, which need the features, waited behind them
  // (model audit 2026-10-26, section 16; the env's doc always said "nearest the band first").
  const all: { coin: AskedCoin; isAsked: boolean }[] = [
    ...asked.map((coin) => ({ coin, isAsked: true })),
    ...tracked.filter((coin) => nearBand.has(coin.mintAddress)).map((coin) => ({ coin, isAsked: false })),
    ...tracked.filter((coin) => !nearBand.has(coin.mintAddress)).map((coin) => ({ coin, isAsked: false })),
  ];
  for (const { coin: t, isAsked } of all) {
    if (wanted.size >= cfg.maxMints) break;
    if (wanted.has(t.mintAddress)) continue;
    const launchLab = isLaunchLabLaunchpad(t.launchpad);
    if (launchLab && (launchLabDone.has(t.mintAddress) || launchLabPools.get(t.mintAddress) === null))
      continue;
    const bornAt = (t.launchedAt ?? t.firstSeenAt).getTime();
    const askedAt = isAsked ? t.askedAt?.getTime() : undefined;
    const until = !isAsked
      ? bornAt + (nearBand.has(t.mintAddress) ? nearBandMs : maxAgeMs)
      : askedAt !== undefined
        ? Math.max(bornAt + maxAgeMs, askedAt + askedForMs)
        : bornAt + askedForMs;
    if (now > until) continue;
    // Past what its age alone would give it (the watchlist's, or the young age), the ask's hours
    // only while it trades.
    const ownUntil = bornAt + (nearBand.has(t.mintAddress) ? nearBandMs : maxAgeMs);
    if (askedAt !== undefined && now > ownUntil && idle(t.mintAddress, askedAt)) {
      if (done.has(t.mintAddress)) idlePools.add(t.mintAddress);
      continue;
    }
    if (!launchLab && done.has(t.mintAddress)) {
      if (isAsked) askedPools.set(t.mintAddress, Math.max(askedPools.get(t.mintAddress) ?? 0, until));
      continue;
    }
    wanted.set(t.mintAddress, { rank: wanted.size, bornAt, until, asked: isAsked, launchLab });
  }
  const held = holdLaunches(wanted, now);
  for (const [mint, f] of followed) {
    if (held.has(mint)) continue;
    const w = wanted.get(mint);
    // A LaunchLab coin first followed as a new launch's Pump.fun curve is followed on its pool instead.
    if (!w || (w.launchLab && !f.launchLab)) drop(mint, false);
  }
  launchLabWanted = new Map();
  for (const [mint, w] of wanted) {
    let f = followed.get(mint);
    if (!f) {
      const curve = w.launchLab ? launchLabPools.get(mint) : pumpCurveAddressOf(mint);
      if (curve === undefined && w.launchLab) {
        launchLabWanted.set(mint, { rank: w.rank, bornAt: w.bornAt, until: w.until });
        continue;
      }
      if (!curve) continue;
      f = { curve, rank: w.rank, readAt: null, bornAt: w.bornAt, until: w.until, followedAt: now };
      if (w.launchLab) f.launchLab = true;
      followed.set(mint, f);
    }
    f.rank = w.rank;
    f.until = Math.max(w.until, w.asked ? w.until : f.bornAt + maxAgeMs);
    if (w.asked) f.asked = true;
    // A called coin first followed past the young age: its path is saved in segments from here,
    // not once from the tape's last 31 minutes when it is let go.
    if (!f.pathSaved && !f.launchLab && f.asked && (f.followedAt ?? 0) > f.bornAt + maxAgeMs) {
      f.pathSaved = true;
      f.savedTo = f.followedAt ?? now;
    }
    // Followed from young past the young age (near the band, called or charted): its young path is
    // saved for price pathing as it ages, as it was when the coin was let go then (the tape keeps
    // 31 minutes). A coin first followed when older is saved when let go, as before.
    if (
      !f.pathSaved &&
      !f.launchLab &&
      now > f.bornAt + maxAgeMs &&
      (f.followedAt ?? 0) <= f.bornAt + maxAgeMs
    ) {
      f.pathSaved = true;
      const snap = tape.snapshot(mint);
      recordPricePath(mint, snap, "aged");
      f.savedTo = snap?.ticks.at(-1)?.at ?? now;
    }
    // A called coin followed on: what its tape gained since, every PATH_SEGMENT_MS, so its path
    // runs as long as it is followed (the tape itself keeps 31 minutes).
    if (f.asked && f.savedTo !== undefined) savePathSegment(mint, f, tape, "followed", now);
    // Again every cycle: it keeps the subscription from being evicted as unwatched.
    if (!paused) stream?.watch(keyOf(mint), [f.curve], now, "account");
  }
  // Graduated (or curveless) coins asked about: their pools, to the ask's horizon.
  for (const [mint, until] of askedPools) followPool(mint, until);
  // Graduated coins' pools are kept to their own horizon, on the watchlist or not: an asked
  // coin's no longer once it stopped trading.
  for (const [mint, p] of pools) {
    if (now > p.until || (idlePools.has(mint) && !askedPools.has(mint))) dropPool(mint);
    else {
      watchPool(mint, p, now);
      savePathSegment(mint, p, poolTape, "pool", now);
    }
  }
}

/**
 * How often a followed called coin's (or graduated coin's pool's) path is saved on: under the
 * tape's 31 minutes, so nothing falls off between segments (user ask 2026-12-09, "track it till it
 * dies").
 */
export const PATH_SEGMENT_MS = 20 * 60_000;

/**
 * Saves what `source` holds for `mint` since `holder.savedTo` as a price path segment
 * (pricePathRecorder.ts recordPathSegment), once PATH_SEGMENT_MS has passed or when `final` (the
 * coin is let go). A quiet stretch saves nothing and waits for the next change.
 */
function savePathSegment(
  mint: string,
  holder: { savedTo?: number },
  source: CurveTape,
  reason: "followed" | "pool",
  now: number,
  final = false,
): void {
  if (holder.savedTo === undefined) return;
  if (!final && now - holder.savedTo < PATH_SEGMENT_MS) return;
  const seg = source.ticksAfter(mint, holder.savedTo);
  if (!seg || seg.ticks.length === 0) return;
  if (recordPathSegment(mint, seg, reason)) holder.savedTo = seg.ticks.at(-1)!.at;
}

/**
 * Seats under maxMints that held-on launches (holdLaunches) leave free: for the launches that
 * arrive between cycles (followNewLaunches, ~45 a minute at most) and for the coins a cycle adds
 * to its watchlist, so a coin the scan wants is never turned away at the stream's account-key cap
 * (MAX_ACCOUNT_KEYS, the same 1,000 as CURVE_TAPE_MAX_MINTS) by a launch nobody lists.
 */
export const LAUNCH_HOLD_RESERVE = 100;
/** Account keys a graduated coin's pool takes on the same socket (watchPool: two vaults and the pool). */
const POOL_KEYS = 3;

/**
 * Of the followed Pump.fun curves this cycle's watchlist does not list, the young ones kept on
 * (held) to the features' age, youngest first, as far as the cap allows: a set of their mints,
 * each ranked behind the wanted so the polls still go to the watchlist first, and watched again
 * on the stream.
 *
 * Until 2026-10-27 a coin followed from its launch (followNewLaunches, a round or less after
 * PumpPortal announced it) was let go the moment it left the watchlist: the probation tier holds
 * the newest ~315 launches, so a coin ~7 minutes old that DexScreener had not priced yet lost its
 * seat, and when it climbed into the band a few minutes later the cycle that first scored it
 * followed it again from nothing - its seed read came a round later and its first decision read
 * curveRet10s/30s/1m as null, or from a tape seconds old (model audit 2026-10-26, section 16:
 * 26-31% of the 10 s inputs, 34-57% of the 30 s and 50-75% of the 1 m null on event rows at
 * decision time). Kept on, the coin's tape runs from its launch to its first decision. Only to
 * featureMaxAgeMinutes (the scoring horizon, 15 min; the recorder's longer follow is the
 * watchlist's), and only in the seats the wanted coins, the new launches' reserve and the pools'
 * keys leave: at ~45 launches a minute that is ~675 young curves at most, most of them quiet,
 * and the stream bills by changes, not by keys. Every launch followed was screened clear of
 * Mayhem first (followClearedLaunches, the round's screenLaunches), so none held here is one.
 */
function holdLaunches(wanted: ReadonlyMap<string, { launchLab: boolean }>, now: number): Set<string> {
  const held = new Set<string>();
  if (!cfg) return held;
  const featureMaxAgeMs = (cfg.featureMaxAgeMinutes ?? cfg.maxAgeMinutes) * 60_000;
  const room = cfg.maxMints - LAUNCH_HOLD_RESERVE - POOL_KEYS * pools.size - wanted.size;
  if (room <= 0) return held;
  const young: { mint: string; f: Followed }[] = [];
  for (const [mint, f] of followed) {
    if (wanted.has(mint) || f.launchLab || now - f.bornAt > featureMaxAgeMs || now > f.until) continue;
    young.push({ mint, f });
  }
  young.sort((a, b) => b.f.bornAt - a.f.bornAt);
  for (const { mint, f } of young.slice(0, room)) {
    held.add(mint);
    f.rank = wanted.size + held.size - 1;
    // Again every cycle, as for the wanted: it keeps the subscription from being evicted.
    if (!paused) stream?.watch(keyOf(mint), [f.curve], now, "account");
  }
  return held;
}

/**
 * Launches just confirmed not Mayhem (launchScreen.ts): followed now rather than at the next
 * round, so the entry watch prices them off the curve from here. Nothing before the tape starts.
 */
export function followClearedLaunches(mints: readonly string[], now = Date.now()): void {
  if (!cfg) return;
  followNewLaunches(mints, now);
}

/**
 * Follows launches the scan hasn't listed yet, ahead of the curves it has (rank 0: polled first
 * while the stream is off). The next cycle's followYoungCurves keeps the ones on its watchlist,
 * and holds on to the rest while they are young and there is room (holdLaunches); a Mayhem coin
 * never gets here (the callers screen first).
 */
function followNewLaunches(mints: readonly string[], now: number): void {
  if (!cfg) return;
  for (const mint of mints) {
    if (followed.size >= cfg.maxMints) break;
    if (followed.has(mint) || done.has(mint)) continue;
    const curve = pumpCurveAddressOf(mint);
    if (!curve) continue;
    followed.set(mint, {
      curve,
      rank: 0,
      readAt: null,
      bornAt: now,
      until: now + cfg.maxAgeMinutes * 60_000,
      followedAt: now,
    });
    if (!paused) stream?.watch(keyOf(mint), [curve], now, "account");
  }
}

/**
 * The curve path features for a mint as of `now`: all null when its curve isn't followed, or when
 * the coin is past the features' age (followed longer only for the price path recorder).
 */
export function curvePathOf(mint: string, now = Date.now()): CurvePathFeatures {
  const f = followed.get(mint);
  const maxAgeMs = (cfg?.featureMaxAgeMinutes ?? cfg?.maxAgeMinutes ?? Infinity) * 60_000;
  return f && !f.launchLab && now - f.bornAt <= maxAgeMs ? tape.features(mint, now) : { ...EMPTY_CURVE_PATH };
}

/**
 * A followed coin's curve price now (quote per token), from the stream's latest change; null when
 * the coin isn't followed or its tape is not current. Read by the entry watch (entryWatch.ts).
 */
export function curvePriceOf(mint: string, now = Date.now()): number | null {
  const f = followed.get(mint);
  return f && !f.launchLab ? tape.priceNow(mint, now) : null;
}

/**
 * Curve prices the candidate watcher can grade from between `afterMs` and `untilMs`. The tape
 * and the watcher run in this process; nothing is written for the label. Empty when this mint
 * has no cover (an older coin, a graduate already dropped, a restart).
 *
 * Only up to the uniform follow age (maxAgeMinutes from the coin's birth): past it the tape still
 * follows coins a seat alerted on or a chart opened, and grading only those on intra-minute wicks
 * would tie the label to the model's own picks and to later attention (audit 2026-10-23, WC-2).
 */
export function curveLabelPrices(mint: string, afterMs: number, untilMs: number) {
  const f = followed.get(mint);
  // LaunchLab curves are followed for the chart alone: the labels stay on what they were graded on.
  if (f?.launchLab) return tape.labelPrices(mint, afterMs, afterMs);
  const until = f && cfg ? Math.min(untilMs, f.bornAt + cfg.maxAgeMinutes * 60_000) : untilMs;
  return tape.labelPrices(mint, afterMs, Math.max(afterMs, until));
}

/**
 * The coins followed and their changes, for the chart's 1-second candles (curveCandles.ts): the
 * curves, then the graduated coins' pools.
 */
export const curveTapeView: CurveTapeView = {
  mints: () => [...followed.keys(), ...[...pools.keys()].filter((m) => !followed.has(m))],
  ticksAfter: (mint, after) =>
    followed.has(mint) ? tape.ticksAfter(mint, after) : poolTape.ticksAfter(mint, after),
  sourceOf: (mint) => (!followed.has(mint) && pools.has(mint) ? "pool" : "curve"),
};

/** Counts since the last call, for the scan's heartbeat; null while the tape is off. */
export function takeCurveTapeStats(now = Date.now()) {
  if (!cfg) return null;
  let streamed = 0;
  for (const [mint, f] of followed) if (stream?.coveredSince(keyOf(mint), f.curve) != null) streamed += 1;
  let poolsStreamed = 0;
  for (const [mint, p] of pools) if (poolCoveredSince(mint, p, now) !== null) poolsStreamed += 1;
  rollDay(now);
  const out = {
    following: followed.size,
    streamed,
    pools: pools.size,
    poolsStreamed,
    ...stats,
    streamCredits: streamCredits(stats.bytes),
    // getMultipleAccounts: 1 credit per call of up to 100 curves.
    readCredits: stats.readCalls,
    streamCreditsToday: Math.round(streamCredits(dayStreamBytes)),
    paused: paused ? 1 : 0,
    poolsPaused: poolsPaused ? 1 : 0,
  };
  stats = emptyStats();
  return out;
}

function drop(mint: string, forGood: boolean): void {
  const f = followed.get(mint);
  if (followed.delete(mint)) stream?.unwatch(keyOf(mint));
  // The path the tape held is saved as training data for predictive price pathing (when it is on),
  // unless it was saved as the coin aged and it was followed on (followYoungCurves).
  if (!f?.pathSaved && !f?.launchLab)
    recordPricePath(mint, tape.snapshot(mint), forGood ? "graduated" : "aged");
  // A called coin's path since its last segment: to where it died, graduated or was let go.
  else if (f?.asked) savePathSegment(mint, f, tape, "followed", Date.now(), true);
  // And its last 1-second chart candles (curveCandles.ts).
  curveTapeDropped(mint, tape);
  tape.forget(mint);
  if (forGood && f?.launchLab) {
    if (launchLabDone.size >= MAX_DONE) launchLabDone.clear();
    launchLabDone.add(mint);
  } else if (forGood) {
    if (done.size >= MAX_DONE) done.clear();
    done.add(mint);
  }
}

/**
 * Looks for the LaunchLab pools of the LaunchLab coins (Stonks, Float...) followYoungCurves wants (the nearest the band
 * first, LAUNCHLAB_FINDS_PER_ROUND a round), and follows each one found from this round's reads.
 */
async function launchLabRound(now: number): Promise<void> {
  const find = reader?.findLaunchLabPool?.bind(reader);
  if (!find || !cfg || launchLabWanted.size === 0) return;
  const due = [...launchLabWanted]
    .filter(([mint]) => now - (launchLabFailedAt.get(mint) ?? -Infinity) >= LAUNCHLAB_RETRY_MS)
    .sort((a, b) => a[1].rank - b[1].rank)
    .slice(0, LAUNCHLAB_FINDS_PER_ROUND);
  for (const [mint, w] of due) {
    const pool = await find(mint, launchLabQuoteHints());
    if (pool === "failed") {
      launchLabFailedAt.set(mint, now);
      continue;
    }
    launchLabFailedAt.delete(mint);
    launchLabWanted.delete(mint);
    if (launchLabPools.size >= MAX_DONE) launchLabPools.clear();
    launchLabPools.set(mint, pool);
    if (pool === null || followed.has(mint) || followed.size >= cfg.maxMints) continue;
    followed.set(mint, {
      curve: pool,
      rank: w.rank,
      readAt: null,
      bornAt: w.bornAt,
      until: w.until,
      followedAt: now,
      launchLab: true,
    });
    if (!paused) stream?.watch(keyOf(mint), [pool], now, "account");
  }
}

function rollDay(now: number): void {
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    dayStreamBytes = 0;
  }
}

/**
 * Whether the stream's spend is past its share of the day so far: the day's cap times the share of
 * the UTC day gone, plus a tenth of the cap so a busy morning isn't cut at once.
 */
export function overStreamPace(creditsToday: number, capPerDay: number, now: number): boolean {
  const dayStart = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate(),
  );
  const share = (now - dayStart) / 86_400_000;
  return creditsToday > capPerDay * (share + 0.1);
}

/**
 * One round: the pace check, then one batched read of the curves to seed and to poll, its reads
 * counted under CURVE_TAPE_FEATURE. Visible for tests.
 */
export function round(now = Date.now()): Promise<void> {
  return withOwnApiFeature(CURVE_TAPE_FEATURE, () => runRound(now));
}

async function runRound(now: number): Promise<void> {
  if (!cfg || !reader || busy) return;
  busy = true;
  // A stream's confirmation is stamped with when it is made, not when the round began: the round
  // awaits the launch screen, the pools and LaunchLab first, and a slow one confirmed with a stale
  // time, so the next stream update found the tape past CURVE_GAP_MS and wiped it (chart audit
  // 2026-10-29, D4).
  const startedAt = Date.now();
  const clock = () => now + Math.max(0, Date.now() - startedAt);
  try {
    rollDay(now);
    const credits = streamCredits(dayStreamBytes);
    const over = overStreamPace(credits, cfg.streamCreditsPerDay, now);
    const poolsOver = over || overStreamPace(credits, cfg.streamCreditsPerDay * POOL_PACE_SHARE, now);
    if (poolsOver !== poolsPaused) {
      poolsPaused = poolsOver;
      logger.info(
        poolsOver ? "pool stream paused: past its share of the credit pace" : "pool stream resumed",
        {
          streamCreditsToday: Math.round(credits),
          pools: pools.size,
        },
      );
      for (const [mint, p] of pools) {
        if (poolsOver) unwatchPool(mint);
        else watchPool(mint, p, now);
      }
    }
    if (over !== paused) {
      paused = over;
      logger.info(over ? "curve stream paused: past its credit pace" : "curve stream resumed", {
        streamCreditsToday: Math.round(credits),
      });
      for (const [mint, f] of followed) {
        if (over) stream?.unwatch(keyOf(mint));
        else stream?.watch(keyOf(mint), [f.curve], now, "account");
      }
    }
    settleSuspects(now);
    // The sweep of checks (VERIFY_EVERY_MS): never while the stream is paused for its pace (the
    // paused pools are checked by nothing either: poolCoveredSince), nor without a way to
    // resubscribe what a check finds silent.
    deliveryMarks.push({ at: now, total: deliveriesTotal });
    while (deliveryMarks.length > 2 && deliveryMarks[1]!.at <= now - QUIET_BASELINE_MS) deliveryMarks.shift();
    let streamed = 0;
    if (!paused && stream)
      for (const [mint, f] of followed) if (stream.coveredSince(keyOf(mint), f.curve) !== null) streamed += 1;
    const quiet = streamWentQuiet(deliveryMarks, now, streamed);
    const failing = sweepFailing(sweepChecked, sweepMissed);
    const every = quiet || failing ? QUICK_VERIFY_MS : VERIFY_EVERY_MS;
    const verifyDue = !paused && !!stream?.resubscribe && now - verifiedSweepAt >= every;
    if (verifyDue) {
      if (every === QUICK_VERIFY_MS) {
        stats.quickSweeps += 1;
        logger.warn("curve stream looks broken; checking it early", {
          quiet,
          lastSweepChecked: sweepChecked,
          lastSweepMissed: sweepMissed,
        });
      }
      verifiedSweepAt = now;
      sweepChecked = 0;
      sweepMissed = 0;
    }
    const unseen = (cfg.newLaunches?.() ?? []).filter((m) => !followed.has(m) && !done.has(m));
    const screen = cfg.screenLaunches;
    followNewLaunches(
      screen && unseen.length > 0 ? await withApiFeature("mayhemScreen", () => screen(unseen)) : unseen,
      now,
    );
    // LaunchLab before the pools: the curves it follows are seeded this round, and the pools' balance
    // read carries them (below).
    await withApiFeature("launchLab", () => launchLabRound(now));
    const toRead: string[] = [];
    /** The seeds' stream covers: confirmed as soon as the read lands, not a round later. */
    const seeding = new Map<string, number>();
    /** The streamed curves this round checks (verifyDue), read in the same batch. */
    const checking = new Set<string>();
    let polls = 0;
    let seeds = 0;
    for (const [mint, f] of followed) {
      const since = paused ? null : (stream?.coveredSince(keyOf(mint), f.curve) ?? null);
      if (since !== null) {
        // Streamed: read once after the subscription began, then the stream carries it.
        if (f.readAt === null || f.readAt < since) {
          toRead.push(mint);
          seeding.set(mint, since);
          seeds += 1;
        } else {
          // A check that differed is not vouched on until it is settled (settleSuspects).
          if (!f.suspect) tape.confirmStreamed(mint, since, clock());
          if (verifyDue && !f.suspect) {
            toRead.push(mint);
            checking.add(mint);
          }
        }
      } else if (f.rank < cfg.pollMaxMints) {
        toRead.push(mint);
        polls += 1;
      }
    }
    const curves = toRead.map((mint) => followed.get(mint)!.curve);
    // The curves to read ride in the pools' balance read while they fit its last chunk's spare keys
    // (Helius credit audit 2026-12-16, streams 2.2: ~14k credits a day): the same curves, read in
    // the same round from the same slice. The rest go in their own call as before, so no round costs
    // more calls than it did.
    const rode = await withApiFeature("pools", () => poolRound(now, clock, verifyDue, curves));
    if (toRead.length === 0) return;
    const rest = curves.filter((c) => !rode.has(c));
    const read = reader;
    const states =
      rest.length > 0
        ? await withApiFeature("curves", () => read.getCurveStatesBatch(rest))
        : new Map<string, CurveState | null | "failed">();
    for (const [curve, state] of rode) states.set(curve, state);
    stats.readCalls += Math.ceil(rest.length / 100);
    stats.curvesRode += rode.size;
    stats.curvesRead += curves.length;
    stats.polled += polls;
    stats.seeded += seeds;
    stats.checked += checking.size;
    sweepChecked += checking.size;
    toRead.forEach((mint, i) => {
      const f = followed.get(mint);
      const state = states.get(curves[i]!);
      if (!f || state === undefined || state === "failed") return;
      if (checking.has(mint)) {
        if (state !== null) checkCurve(mint, f, state, now);
        return;
      }
      if (state === null) {
        // No curve account (closed, or not yet confirmed): a brand-new coin's is read again next
        // round for a few rounds before the coin is let go for good.
        f.misses = (f.misses ?? 0) + 1;
        if (f.readAt === null && now - f.bornAt < NULL_READ_GRACE_MS && f.misses < NULL_READ_MAX_MISSES)
          return;
        drop(mint, true);
        return;
      }
      // Stamped with when the read went out: a change the stream delivered while it was in
      // flight is newer, and the read doesn't overwrite it.
      tape.record(mint, now, state, "read");
      f.readAt = now;
      f.misses = 0;
      const quote = state.quoteIsSol ? WRAPPED_SOL_MINT : state.quoteMint;
      if (f.launchLab && quote && !quoteNoted.has(mint)) {
        if (quoteNoted.size >= MAX_DONE) quoteNoted.clear();
        quoteNoted.add(mint);
        noteLaunchLabQuote(quote);
        cfg?.onLaunchLabQuote?.(mint, quote);
      }
      // A seed on a covered stream: the tape runs on the stream from this read, rather than from
      // the next round's confirmation (the chart's 1-second bars began a round late: chart audit
      // 2026-10-24).
      const since = seeding.get(mint);
      if (since !== undefined) tape.confirmStreamed(mint, since, now);
      if (state.complete) graduate(mint, state, now);
    });
  } catch (err) {
    logger.warn("curve read failed", { error: String(err) });
  } finally {
    busy = false;
  }
}

/**
 * A streamed curve's check (verifyDue), read at `now`: a match shows the stream live then; a
 * difference is held VERIFY_GRACE_MS for a stream update to explain it (settleSuspects). The stream
 * speaking while the read was out says it is alive, and its word is the newer one.
 */
function checkCurve(mint: string, f: Followed, state: CurveState, now: number): void {
  if (f.deliveredAt !== undefined && f.deliveredAt > now) {
    f.verifiedAt = now;
    return;
  }
  const last = tape.ticksAfter(mint, Infinity)?.prior;
  const priced = state.virtualToken > 0 && state.virtualQuote > 0;
  const same =
    state.complete === tape.isComplete(mint) &&
    (!priced ||
      (!!last &&
        last.price === state.virtualQuote / state.virtualToken &&
        last.realQuote === state.realQuote));
  if (same) f.verifiedAt = now;
  else f.suspect = { at: now, state };
}

/** A pool's check (verifyDue), read at `now`, as a curve's (checkCurve): on all three of its accounts. */
function checkPool(p: PoolFollowed, base: number, quote: number, virtualQuote: number, now: number): void {
  if (p.timer !== null || Object.values(p.deliveredAt).some((at) => at > now)) {
    p.verifiedAt = now;
    return;
  }
  const parts: PoolPart[] = [];
  if (base !== p.base) parts.push("base");
  if (quote !== p.quote) parts.push("quote");
  if (virtualQuote !== p.virtualQuote) parts.push("account");
  if (parts.length === 0) p.verifiedAt = now;
  else p.suspect = { at: now, base, quote, virtualQuote, parts };
}

/**
 * Checks that differed VERIFY_GRACE_MS ago. A stream update since says the change was in flight
 * and the stream is alive. None says the stream missed it: the stream's run ends at the last moment
 * the account was shown live (a delivery, the seed or poll, or a check that matched), so the
 * candle writer claims no quiet cover past it; the check's read goes on the tape (a new cover, from
 * the read); and the account is resubscribed, its cover starting over (seeded again) once Helius
 * confirms the new subscription. Until then the curve is polled like any the stream doesn't cover
 * (chart audit 2026-10-29, D3).
 */
function settleSuspects(now: number): void {
  for (const [mint, f] of followed) {
    const s = f.suspect;
    if (!s || now - s.at < VERIFY_GRACE_MS) continue;
    f.suspect = undefined;
    if (f.deliveredAt !== undefined && f.deliveredAt > s.at) {
      f.verifiedAt = s.at;
      continue;
    }
    stats.mismatches += 1;
    sweepMissed += 1;
    logger.warn("curve stream missed a change; resubscribing", { mint });
    tape.endStreamRun(
      mint,
      Math.max(f.readAt ?? -Infinity, f.verifiedAt ?? -Infinity, f.deliveredAt ?? -Infinity),
    );
    tape.record(mint, s.at, s.state, "read");
    f.readAt = s.at;
    stream?.resubscribe?.(keyOf(mint));
    if (s.state.complete) graduate(mint, s.state, now);
  }
  for (const [mint, p] of pools) {
    const s = p.suspect;
    if (!s || now - s.at < VERIFY_GRACE_MS) continue;
    p.suspect = null;
    if (s.parts.every((part) => (p.deliveredAt[part] ?? -Infinity) > s.at)) {
      p.verifiedAt = s.at;
      continue;
    }
    stats.mismatches += 1;
    sweepMissed += 1;
    logger.warn("pool stream missed a change; resubscribing", { mint, parts: s.parts });
    const live = Math.max(
      p.readAt ?? -Infinity,
      p.verifiedAt ?? -Infinity,
      ...s.parts.map((part) => p.deliveredAt[part] ?? -Infinity),
    );
    poolTape.endStreamRun(mint, live);
    Object.assign(p, {
      base: s.base,
      quote: s.quote,
      virtualQuote: s.virtualQuote,
      baseSlot: null,
      quoteSlot: null,
    });
    recordPool(mint, p, s.at, "read");
    p.readAt = s.at;
    for (const part of s.parts) stream?.resubscribe?.(poolKeyOf(part, mint));
  }
}

/**
 * Whether a polled pool skips this round's balance read: read within CURVE_TAPE_POOL_READ_SECONDS,
 * or idle (POOL_IDLE_MS unchanged) and read within CURVE_TAPE_IDLE_POOL_SECONDS.
 */
function idleRead(p: PoolFollowed, now: number): boolean {
  if (p.readAt === null) return false;
  // Every pool at most every CURVE_TAPE_POOL_READ_SECONDS (owner decision 2026-12-15, Helius credit
  // audit "Active pools every 10 s"); 1 s of slack, as rounds run a few ms late.
  const readMs = (cfg?.poolReadSeconds ?? 0) * 1000;
  if (readMs > 0 && now - p.readAt < readMs - 1_000) return true;
  const everyMs = (cfg?.idlePoolSeconds ?? 0) * 1000;
  if (everyMs <= 0 || p.changedAt === null) return false;
  return now - p.changedAt >= POOL_IDLE_MS && now - p.readAt < everyMs;
}

/**
 * The pools' part of a round: the expired let go, the new ones' accounts read for their vaults
 * (the pool appears at migration, a moment after the curve completes, so it is asked each round
 * until it does), and one batched read of the vaults to seed the streamed pools, poll the rest and,
 * when `verifyDue`, check the streamed ones (checkPool).
 */
async function poolRound(
  now: number,
  clock: () => number = () => now,
  verifyDue = false,
  curves: readonly string[] = [],
): Promise<Map<string, CurveState | null | "failed">> {
  const rode = new Map<string, CurveState | null | "failed">();
  if (pools.size === 0 || !reader?.getPoolVaultsBatch || !reader.getTokenAmountsBatch) return rode;
  for (const [mint, p] of pools) if (now > p.until) dropPool(mint);
  const toRead = new Map<string, { mint: string; quoteMint: string }>();
  /** The streamed pools checked this round, and the virtual quote reserve their account read gave. */
  const checking = new Map<string, number | null>();
  /** Polled pools whose account was read within POOL_ACCOUNT_READ_MS: their vaults alone are read. */
  const balancesOnly = new Map<string, PoolVaults>();
  for (const [mint, p] of pools) {
    if (p.vaults === null) toRead.set(p.address, { mint, quoteMint: WRAPPED_SOL_MINT });
    else {
      const since = poolCoveredSince(mint, p, now);
      // Streamed and read since its subscriptions began: the stream carries it.
      if (since !== null && p.readAt !== null && p.readAt >= since) {
        // A check that differed is not vouched on until it is settled (settleSuspects).
        if (!p.suspect) poolTape.confirmStreamed(mint, since, clock());
        // Half a slot in (a vault's update waiting for its pair) it would read as differing.
        if (verifyDue && !p.suspect && p.timer === null) {
          toRead.set(p.address, { mint, quoteMint: WRAPPED_SOL_MINT });
          checking.set(mint, null);
        }
      } else if (
        cfg?.poolStream === false &&
        p.accountReadAt !== null &&
        now - p.accountReadAt < POOL_ACCOUNT_READ_MS
      ) {
        // Polled, its account read lately: only its vaults' balances this round (one call, not two),
        // or none while it is idle and was read within CURVE_TAPE_IDLE_POOL_SECONDS.
        if (idleRead(p, now)) continue;
        balancesOnly.set(mint, p.vaults);
      } else toRead.set(p.address, { mint, quoteMint: WRAPPED_SOL_MINT });
    }
  }
  stats.checked += checking.size;
  sweepChecked += checking.size;
  if (toRead.size === 0 && balancesOnly.size === 0) return rode;
  // Polled pools ride along with an account read that goes out anyway (Helius credit audit
  // 2026-12-15). Each kept its own minute from when it was first read, so with ~50 pools nearly
  // every round sent an account read for one or two of them (122 of 149 rounds, 12-15 18:00 UTC,
  // ~14k credits a day). Up to the spare keys of the call's last chunk, oldest read first: never an
  // extra call, every pool's account still at most POOL_ACCOUNT_READ_MS old (fresher when it rides),
  // and their minutes line up, so most rounds need no account read at all.
  const riding = new Set<string>();
  if (toRead.size > 0 && balancesOnly.size > 0) {
    let spare = Math.ceil(toRead.size / READ_CHUNK) * READ_CHUNK - toRead.size;
    const oldestFirst = [...balancesOnly.keys()].sort(
      (a, b) => (pools.get(a)?.accountReadAt ?? 0) - (pools.get(b)?.accountReadAt ?? 0),
    );
    for (const mint of oldestFirst) {
      const p = pools.get(mint);
      if (spare <= 0 || !p) break;
      toRead.set(p.address, { mint, quoteMint: WRAPPED_SOL_MINT });
      balancesOnly.delete(mint);
      riding.add(mint);
      spare -= 1;
    }
  }
  // The pool accounts first (their vaults and virtual reserve), then the vaults' balances.
  const accounts: Awaited<ReturnType<NonNullable<CurveReader["getPoolVaultsBatch"]>>> =
    toRead.size > 0 ? await reader.getPoolVaultsBatch(toRead) : new Map();
  stats.readCalls += Math.ceil(toRead.size / READ_CHUNK);
  const vaultsOf = new Map<string, PoolVaults>(balancesOnly);
  for (const [address, { mint }] of toRead) {
    const p = pools.get(mint);
    const vaults = accounts.get(address);
    if (!p) continue;
    if (vaults === null && p.vaults === null) {
      // No pool account there (yet). A coin without one for POOL_MISS_LIMIT rounds has none.
      p.misses += 1;
      if (p.misses >= POOL_MISS_LIMIT) {
        dropPool(mint, false);
        if (noPool.size >= MAX_DONE) noPool.clear();
        noPool.add(mint);
      }
      continue;
    }
    // A pool that rode along keeps its round's balances whatever its account read did.
    if (riding.has(mint) && (!vaults || vaults === "failed")) {
      vaultsOf.set(mint, p.vaults!);
      continue;
    }
    if (!vaults || vaults === "failed") continue;
    if (checking.has(mint)) {
      checking.set(mint, vaults.virtualQuote);
      vaultsOf.set(mint, p.vaults!);
      continue;
    }
    if (p.vaults === null) {
      p.vaults = vaults;
      watchPool(mint, p, now);
    }
    p.virtualQuote = vaults.virtualQuote;
    p.accountReadAt = now;
    vaultsOf.set(mint, p.vaults);
  }
  if (vaultsOf.size === 0) return rode;
  const keys = [...new Set([...vaultsOf.values()].flatMap((v) => [v.base, v.quote]))];
  // The round's curve reads in this call's spare keys (runRound).
  const both = reader.getTokenAmountsAndCurvesBatch?.bind(reader);
  const riders = both ? curves.slice(0, Math.ceil(keys.length / READ_CHUNK) * READ_CHUNK - keys.length) : [];
  let amounts: Map<string, number | null | "failed">;
  if (both && riders.length > 0) {
    const read = await both(keys, riders);
    amounts = read.amounts;
    for (const curve of riders) rode.set(curve, read.curves.get(curve) ?? "failed");
  } else amounts = await reader.getTokenAmountsBatch(keys);
  stats.readCalls += Math.ceil(keys.length / READ_CHUNK);
  for (const [mint, vaults] of vaultsOf) {
    const p = pools.get(mint);
    const base = amounts.get(vaults.base);
    const quote = amounts.get(vaults.quote);
    if (!p || typeof base !== "number" || typeof quote !== "number") continue;
    const checkedQuote = checking.get(mint);
    if (checkedQuote != null) {
      checkPool(p, base, quote, checkedQuote, now);
      continue;
    }
    if (base !== p.base || quote !== p.quote) p.changedAt = now;
    p.base = base;
    p.quote = quote;
    // Stamped with when the read went out, as the curves' reads are.
    recordPool(mint, p, now, "read");
    p.readAt = now;
  }
  return rode;
}

/**
 * Takes up the day's stream spend a previous process recorded (the scan heartbeat's
 * curveTape.streamCreditsToday, written `at`), when it is from today (UTC) and above what this
 * process has counted. The pace (overStreamPace) counted from zero after every deploy, so each one
 * - several a day - handed the stream its whole share of the day again: past its pace and paused
 * at 18:00, it resumed at once after an 18:05 deploy and could spend that share a second time.
 */
export function seedCurveStreamSpend(creditsToday: number, at: Date, now = Date.now()): void {
  if (!(Number.isFinite(creditsToday) && creditsToday > 0)) return;
  const today = new Date(now).toISOString().slice(0, 10);
  if (at.toISOString().slice(0, 10) !== today || at.getTime() > now) return;
  rollDay(now);
  // streamCredits is 2 credits per 0.1 MB: back to the bytes it was figured from.
  dayStreamBytes = Math.max(dayStreamBytes, (creditsToday / 2) * 100_000);
}

/** Visible for tests: forgets everything. */
export function resetCurveTape(): void {
  for (const mint of [...followed.keys()]) tape.forget(mint);
  followed.clear();
  for (const mint of [...pools.keys()]) dropPool(mint, false);
  done.clear();
  noPool.clear();
  idleDropped.clear();
  launchLabPools.clear();
  launchLabDone.clear();
  launchLabWanted = new Map();
  quoteNoted.clear();
  launchLabQuotes.clear();
  launchLabFailedAt.clear();
  verifiedSweepAt = -Infinity;
  deliveryMarks = [];
  deliveriesTotal = 0;
  sweepChecked = 0;
  sweepMissed = 0;
  paused = false;
  poolsPaused = false;
  day = "";
  dayStreamBytes = 0;
  stats = emptyStats();
}
