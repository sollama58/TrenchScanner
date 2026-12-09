/**
 * The entry timer (owner decision 2026-12-08, "Separate entry model, shadow first"; study:
 * notes/entry-timing-2026-12-08/README.md). The seats decide WHICH coins to call; this decides
 * WHEN to buy one after it is called. It watches each call's own tape for its first five minutes
 * and, at each checkpoint, scores "a buy now wins" from what the coin has done since the call. The
 * first checkpoint whose score clears the model's cutoff is its "buy" (at that checkpoint's price);
 * none clearing by the last is a "skip".
 *
 * Why a learned model and not a rule: on 14 days of called coins' trades (5,079 calls), every fixed
 * entry rule (a limit under the alert price, a dip then a bounce, a breakout, a plain delay) did
 * worse a trade than buying at once. A dip limit fills mostly on the coins that are failing. A
 * walk-forward model on the post-call tape bought about a fifth of the calls at a 34% hit rate
 * against 21% for all of them, and +5% a trade against -9% (interval barely clear of zero).
 *
 * Shadow only: the worker records each call's checkpoints, decision and grade (EntryTimerCall);
 * nothing a user sees or a bot trades reads it.
 *
 * The inputs are only what the worker's curve tape (curveTape.ts) holds, folded to one row per
 * second with a change (the price path recorder's foldSeconds): the price, the net SOL into the
 * curve and the number of changes. It is trained on the same fold of the same tape, saved when the
 * tape lets the coin go (PricePathRecord), so what it is fitted on and what it scores live are the
 * same numbers. Kept pure: no database, no clock.
 *
 * The grade is the fill target's (fillTarget.ts), from the entry instead of from the alert: a win is
 * the 5-second time-weighted price reaching FILL_WIN_MULTIPLE x the entry (1% paid over the price)
 * within FILL_WINDOW_MINUTES of the call, before it falls to FILL_STOP_FRACTION of the entry.
 */
import {
  scoreBoosted,
  trainBoostedCurator,
  type BoostedCuratorParams,
  type BoostingRow,
} from "./boosting.js";
import {
  FILL_DELAY_MS,
  FILL_NET_FACTOR,
  FILL_PENALTY_FRACTION,
  FILL_STOP_FRACTION,
  FILL_WINDOW_MINUTES,
  FILL_WIN_MULTIPLE,
} from "./fillTarget.js";

/**
 * Seconds after the call the timer scores at: the first is the fill target's own, the alert itself
 * (owner decision 2026-12-09, no artificial delay; 16 s until then).
 */
export const ENTRY_TIMER_CHECKPOINTS_SEC = [0, 15, 30, 45, 60, 90, 120, 180, 240, 300] as const;
export const ENTRY_TIMER_FIRST_SEC = FILL_DELAY_MS / 1_000;
export const ENTRY_TIMER_LAST_SEC = ENTRY_TIMER_CHECKPOINTS_SEC[ENTRY_TIMER_CHECKPOINTS_SEC.length - 1]!;
/** The grade's window, from the call (as the fill target's). */
export const ENTRY_TIMER_WINDOW_SEC = FILL_WINDOW_MINUTES * 60;
/** Seconds before the call the series reaches back, for the pre-call inputs. */
export const ENTRY_TIMER_PRE_SEC = 60;
/** The time-weighted price's window, in seconds (the labels' 5-second smoothing). */
const SMOOTH_SEC = 5;
/**
 * The share of training checkpoints the cutoff lets through: in the study the top 10% bought a
 * fifth of the calls at a third of them winning; the top 20% bought half and lost 4% a trade.
 */
export const ENTRY_TIMER_TOP_SHARE = 0.1;
/** Fewest called coins with a usable path before a model is fitted. */
export const ENTRY_TIMER_MIN_COINS = 300;
/** Share of the newest coins the exam holds out. */
export const ENTRY_TIMER_EXAM_SHARE = 0.25;

/** One second of a tape with a change, at `at` (ms epoch of the second's start). */
export interface EntryTapeSecond {
  at: number;
  price: number;
  netSol: number;
  changes: number;
}

/**
 * A call's tape as dense per-second arrays, index i = second (i - ENTRY_TIMER_PRE_SEC) from the
 * call. `price` is the 5-second time-weighted price (NaN before the first known price), `netSol`
 * and `changes` are the second's own. `coveredSec` is the last second from the call the tape
 * vouches for.
 */
export interface EntrySeries {
  price: Float64Array;
  netSol: Float64Array;
  changes: Float64Array;
  coveredSec: number;
}

/**
 * Folds a tape's seconds into the call's series. `coveredUntil` (ms epoch) is the last moment the
 * tape is known current: a quiet stretch up to it held the last price. Null when no price is known
 * at or before the call's first checkpoint, or when the tape ends before it.
 */
export function entrySeries(
  seconds: readonly EntryTapeSecond[],
  alertMs: number,
  coveredUntil: number,
): EntrySeries | null {
  const n = ENTRY_TIMER_PRE_SEC + ENTRY_TIMER_WINDOW_SEC + 1;
  const coveredSec = Math.min(ENTRY_TIMER_WINDOW_SEC, Math.floor((coveredUntil - alertMs) / 1_000));
  if (coveredSec < ENTRY_TIMER_FIRST_SEC) return null;
  const last = new Float64Array(n).fill(NaN);
  const netSol = new Float64Array(n);
  const changes = new Float64Array(n);
  let basis = NaN;
  for (const s of seconds) {
    if (!(s.price > 0) || !Number.isFinite(s.price)) continue;
    const i = Math.floor((s.at - alertMs) / 1_000) + ENTRY_TIMER_PRE_SEC;
    if (i < 0) {
      basis = s.price;
      continue;
    }
    if (i >= n) break;
    last[i] = s.price;
    netSol[i] = netSol[i]! + (Number.isFinite(s.netSol) ? s.netSol : 0);
    changes[i] = changes[i]! + Math.max(0, s.changes);
  }
  // Carry each price through the quiet seconds after it, then smooth over the trailing window.
  let carry = basis;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(last[i]!)) last[i] = carry;
    else carry = last[i]!;
  }
  const price = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let k = 0;
    for (let j = Math.max(0, i - SMOOTH_SEC + 1); j <= i; j++) {
      if (!Number.isNaN(last[j]!)) {
        sum += last[j]!;
        k += 1;
      }
    }
    if (k > 0) price[i] = sum / k;
  }
  if (Number.isNaN(price[ENTRY_TIMER_PRE_SEC + ENTRY_TIMER_FIRST_SEC]!)) return null;
  return { price, netSol, changes, coveredSec };
}

export const ENTRY_TIMER_FEATURE_NAMES = [
  "etSec",
  "etRetSinceCallPct",
  "etRet10sPct",
  "etRet30sPct",
  "etRet60sPct",
  "etFromHighPct",
  "etHighSinceCallPct",
  "etLowSinceCallPct",
  "etSecSinceHigh",
  "etNetSol30s",
  "etNetSol60s",
  "etNetSolSinceCall",
  "etChanges30s",
  "etChanges60s",
  "etChangesPerSec",
  "etVolatility60sPct",
  "etPreRet60sPct",
  "etPreNetSol60s",
] as const;
export type EntryTimerFeatures = Record<(typeof ENTRY_TIMER_FEATURE_NAMES)[number], number | null>;

const pct = (a: number, b: number) => (a > 0 && b > 0 ? (a / b - 1) * 100 : null);

/** The inputs at `sec` seconds after the call, from nothing later than that second. */
export function entryTimerFeatures(series: EntrySeries, sec: number): EntryTimerFeatures {
  const at = (s: number) => series.price[s + ENTRY_TIMER_PRE_SEC] ?? NaN;
  const sum = (arr: Float64Array, from: number, to: number) => {
    let total = 0;
    for (let s = Math.max(from, -ENTRY_TIMER_PRE_SEC); s <= to; s++) total += arr[s + ENTRY_TIMER_PRE_SEC]!;
    return total;
  };
  const now = at(sec);
  const call = at(0);
  let high = -Infinity;
  let low = Infinity;
  let highSec = 0;
  for (let s = 0; s <= sec; s++) {
    const p = at(s);
    if (Number.isNaN(p)) continue;
    if (p >= high) {
      high = p;
      highSec = s;
    }
    if (p < low) low = p;
  }
  // The spread of 1-second moves over the last minute: how violently it is trading.
  const moves: number[] = [];
  for (let s = Math.max(1, sec - 59); s <= sec; s++) {
    const a = at(s - 1);
    const b = at(s);
    if (a > 0 && b > 0) moves.push((b / a - 1) * 100);
  }
  const mean = moves.reduce((x, y) => x + y, 0) / Math.max(1, moves.length);
  const volatility =
    moves.length >= 5 ? Math.sqrt(moves.reduce((x, y) => x + (y - mean) ** 2, 0) / moves.length) : null;
  const pre = at(-ENTRY_TIMER_PRE_SEC);
  return {
    etSec: sec,
    etRetSinceCallPct: pct(now, call),
    etRet10sPct: pct(now, at(sec - 10)),
    etRet30sPct: pct(now, at(sec - 30)),
    etRet60sPct: pct(now, at(sec - 60)),
    etFromHighPct: Number.isFinite(high) ? pct(now, high) : null,
    etHighSinceCallPct: Number.isFinite(high) ? pct(high, call) : null,
    etLowSinceCallPct: Number.isFinite(low) ? pct(low, call) : null,
    etSecSinceHigh: Number.isFinite(high) ? sec - highSec : null,
    etNetSol30s: sum(series.netSol, sec - 29, sec),
    etNetSol60s: sum(series.netSol, sec - 59, sec),
    etNetSolSinceCall: sum(series.netSol, 0, sec),
    etChanges30s: sum(series.changes, sec - 29, sec),
    etChanges60s: sum(series.changes, sec - 59, sec),
    etChangesPerSec: sum(series.changes, 0, sec) / Math.max(1, sec),
    etVolatility60sPct: volatility,
    etPreRet60sPct: pct(call, pre),
    etPreNetSol60s: sum(series.netSol, -ENTRY_TIMER_PRE_SEC, -1),
  };
}

export interface EntryGrade {
  won: boolean;
  /** Net of fees and slippage, in percent of the stake. */
  returnPct: number;
  /** "win", "stop", or "time" (held to the window's end). */
  exit: "win" | "stop" | "time";
  /** Seconds from the call the trade closed at. */
  exitSec: number;
}

/** The price a buy at `sec` pays: the smoothed price plus the fill target's penalty. */
export function entryFillPrice(series: EntrySeries, sec: number): number | null {
  const p = series.price[sec + ENTRY_TIMER_PRE_SEC];
  return p !== undefined && p > 0 ? p * (1 + FILL_PENALTY_FRACTION) : null;
}

/**
 * A buy at `sec` after the call, graded. Null when the tape ends before the trade is decided
 * (neither the 2x nor the stop, and the window not covered).
 */
export function gradeEntry(series: EntrySeries, sec: number): EntryGrade | null {
  const fill = entryFillPrice(series, sec);
  if (fill === null || sec > series.coveredSec) return null;
  for (let s = sec + 1; s <= series.coveredSec; s++) {
    const p = series.price[s + ENTRY_TIMER_PRE_SEC]!;
    if (p >= FILL_WIN_MULTIPLE * fill)
      return {
        won: true,
        returnPct: (FILL_WIN_MULTIPLE * FILL_NET_FACTOR - 1) * 100,
        exit: "win",
        exitSec: s,
      };
    if (p <= FILL_STOP_FRACTION * fill)
      return { won: false, returnPct: ((p / fill) * FILL_NET_FACTOR - 1) * 100, exit: "stop", exitSec: s };
  }
  if (series.coveredSec < ENTRY_TIMER_WINDOW_SEC) return null;
  const end = series.price[ENTRY_TIMER_WINDOW_SEC + ENTRY_TIMER_PRE_SEC]!;
  return {
    won: false,
    returnPct: ((end / fill) * FILL_NET_FACTOR - 1) * 100,
    exit: "time",
    exitSec: ENTRY_TIMER_WINDOW_SEC,
  };
}

export interface EntryTimerParams {
  model: Omit<BoostedCuratorParams, "threshold">;
  /** A checkpoint scoring at or above this is a buy. */
  threshold: number;
}

export function scoreEntryTimer(params: EntryTimerParams, features: EntryTimerFeatures): number {
  return scoreBoosted(params.model, features);
}

/** One checkpoint's score, as stored on EntryTimerCall.scores. */
export interface EntryCheckpointScore {
  sec: number;
  score: number;
}

/** The decision so far: the first checkpoint at or over the cutoff, or a skip once the last has scored. */
export function entryTimerDecision(
  scores: readonly EntryCheckpointScore[],
  threshold: number,
): { decision: "buy"; sec: number } | { decision: "skip" } | null {
  const sorted = [...scores].sort((a, b) => a.sec - b.sec);
  const hit = sorted.find((s) => s.score >= threshold);
  if (hit) return { decision: "buy", sec: hit.sec };
  return sorted.some((s) => s.sec >= ENTRY_TIMER_LAST_SEC) ? { decision: "skip" } : null;
}

/** A called coin's path, for training. */
export interface EntryTimerCoin {
  tokenId: string;
  alertAt: Date;
  series: EntrySeries;
}

/** The coin's graded checkpoints as training rows (labelValue 1 for a win). */
export function entryTimerRows(coin: EntryTimerCoin): BoostingRow[] {
  const rows: BoostingRow[] = [];
  for (const sec of ENTRY_TIMER_CHECKPOINTS_SEC) {
    const grade = gradeEntry(coin.series, sec);
    if (grade === null) continue;
    rows.push({
      // Ordered by the checkpoint's own moment, so a fit's validation tail is the newest.
      anchorAt: new Date(coin.alertAt.getTime() + sec * 1_000),
      tokenId: coin.tokenId,
      features: entryTimerFeatures(coin.series, sec),
      labelValue: grade.won ? 1 : 0,
    });
  }
  return rows;
}

/** The policy's record on a set of coins: every call bought at the alert, against the timer's buys. */
export interface EntryTimerExam {
  coins: number;
  baseWins: number;
  baseReturnPct: number;
  buys: number;
  buyWins: number;
  buyReturnPct: number;
  /** Buys landing at each checkpoint. */
  buysBySec: Record<string, number>;
}

/** The timer run over each coin's checkpoints, as it would have decided and been graded. */
export function examEntryTimer(params: EntryTimerParams, coins: readonly EntryTimerCoin[]): EntryTimerExam {
  const exam: EntryTimerExam = {
    coins: 0,
    baseWins: 0,
    baseReturnPct: 0,
    buys: 0,
    buyWins: 0,
    buyReturnPct: 0,
    buysBySec: {},
  };
  let baseSum = 0;
  let buySum = 0;
  for (const coin of coins) {
    const base = gradeEntry(coin.series, ENTRY_TIMER_FIRST_SEC);
    if (base === null) continue;
    exam.coins += 1;
    if (base.won) exam.baseWins += 1;
    baseSum += base.returnPct;
    for (const sec of ENTRY_TIMER_CHECKPOINTS_SEC) {
      if (scoreEntryTimer(params, entryTimerFeatures(coin.series, sec)) < params.threshold) continue;
      const grade = gradeEntry(coin.series, sec);
      if (grade === null) break;
      exam.buys += 1;
      if (grade.won) exam.buyWins += 1;
      buySum += grade.returnPct;
      exam.buysBySec[String(sec)] = (exam.buysBySec[String(sec)] ?? 0) + 1;
      break;
    }
  }
  exam.baseReturnPct = exam.coins > 0 ? baseSum / exam.coins : 0;
  exam.buyReturnPct = exam.buys > 0 ? buySum / exam.buys : 0;
  return exam;
}

/** The cutoff that lets ENTRY_TIMER_TOP_SHARE of the training checkpoints through. */
function topShareCutoff(
  params: Omit<BoostedCuratorParams, "threshold">,
  rows: readonly BoostingRow[],
): number {
  const scores = rows.map((r) => scoreBoosted(params, r.features)).sort((a, b) => b - a);
  const k = Math.max(0, Math.min(scores.length - 1, Math.floor(scores.length * ENTRY_TIMER_TOP_SHARE)));
  return scores[k] ?? 1;
}

/**
 * A timer fitted on checkpoint rows (entryTimerRows) and its top-share cutoff. Taking rows rather
 * than coins lets a caller fold each coin's series to rows and drop it, so a large set never holds
 * every series at once (the stack exam, fdsa/stackExam.ts).
 */
export async function fitEntryTimerRows(rows: readonly BoostingRow[]): Promise<EntryTimerParams> {
  const model = await trainBoostedCurator([...rows], { featureNames: [...ENTRY_TIMER_FEATURE_NAMES] });
  return { model, threshold: topShareCutoff(model, rows) };
}

async function fitOn(coins: readonly EntryTimerCoin[]): Promise<EntryTimerParams> {
  return fitEntryTimerRows(coins.flatMap(entryTimerRows));
}

export interface EntryTimerFit {
  params: EntryTimerParams;
  /** The newest ENTRY_TIMER_EXAM_SHARE of coins, scored by a model fitted on the older ones only. */
  exam: EntryTimerExam;
  coins: number;
  rows: number;
}

/**
 * Fits the timer: first an exam (fit on the older coins, run the policy on the newest held out),
 * then the served model on every coin. Throws with fewer than ENTRY_TIMER_MIN_COINS coins.
 */
export async function fitEntryTimer(coins: readonly EntryTimerCoin[]): Promise<EntryTimerFit> {
  if (coins.length < ENTRY_TIMER_MIN_COINS) throw new Error(`too few coins to fit (${coins.length})`);
  const sorted = [...coins].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
  const cut = Math.floor(sorted.length * (1 - ENTRY_TIMER_EXAM_SHARE));
  const examParams = await fitOn(sorted.slice(0, cut));
  const exam = examEntryTimer(examParams, sorted.slice(cut));
  const params = await fitOn(sorted);
  return {
    params,
    exam,
    coins: sorted.length,
    rows: sorted.reduce((n, c) => n + entryTimerRows(c).length, 0),
  };
}
