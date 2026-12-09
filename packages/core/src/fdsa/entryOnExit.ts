/**
 * The entry timer trained on the exit it will be sold on (user ask 2026-12-09, project thread
 * "Build a full stack of entry and exit models": "make all those improvements"). The timer used to
 * learn "a buy here reaches 2x within 30 minutes before -30%" (the fill target), an exit nothing
 * runs. Here each checkpoint is labelled by what a buy there actually returns when it is sold on
 * the exit model (the exit lab's tuned rule with the learned trader on it, exitLab.ts and
 * learnedTrader.ts), after the fill and sale penalties: a win is a buy that makes money. The
 * exam reports the same net return, with the goal hit rate from each fill beside it (the owner's
 * yardstick, 2026-12-08), so the timer's exam and the stack exam (stackExam.ts) read alike.
 *
 * A coin is folded to its checkpoints once (features, return, goal hit) and its series dropped, so
 * months of coins fit in memory. Pure.
 */
import {
  ENTRY_TIMER_CHECKPOINTS_SEC,
  ENTRY_TIMER_EXAM_SHARE,
  ENTRY_TIMER_FIRST_SEC,
  ENTRY_TIMER_MIN_COINS,
  entryTimerDecision,
  entryTimerFeatures,
  fitEntryTimerRows,
  scoreEntryTimer,
  type EntrySeries,
  type EntryTimerExam,
  type EntryTimerFeatures,
  type EntryTimerFit,
  type EntryTimerParams,
} from "../curation/entryTimer.js";
import type { BoostingRow } from "../curation/boosting.js";
import type { FdsaExitPlan } from "./exitPlan.js";
import { replayExitPlan, type LabFrictions, type LabResult, type LabTrade } from "./exitLab.js";
import { replayLearned, type LearnedTrader } from "./learnedTrader.js";
import { DISQUALIFYING_DRAWDOWN_FRACTION, WIN_MULTIPLE, WIN_WINDOW_MINUTES } from "../curation/labels.js";

/**
 * The goal metric from a buy `entrySec` after the alert: true when the price reaches WIN_MULTIPLE x
 * the fill within WIN_WINDOW_MINUTES of the alert before the stop, false otherwise; null when the
 * path ends before either and before the window does.
 */
export function goalHitFrom(trade: LabTrade, entrySec: number, fillPenaltyPct: number): boolean | null {
  const pts = trade.points;
  let i = -1;
  for (let j = 0; j < pts.length && pts[j]!.sec <= entrySec; j++) i = j;
  if (i < 0) return null;
  const fill = pts[i]!.rel * (1 + fillPenaltyPct / 100);
  if (!(fill > 0)) return null;
  const windowSec = WIN_WINDOW_MINUTES * 60;
  for (let j = i + 1; j < pts.length && pts[j]!.sec <= windowSec; j++) {
    const rel = pts[j]!.rel;
    if (rel >= WIN_MULTIPLE * fill) return true;
    if (rel <= DISQUALIFYING_DRAWDOWN_FRACTION * fill) return false;
  }
  const last = pts[pts.length - 1]!.sec;
  return last >= windowSec ? false : null;
}

/** One checkpoint of a called coin: the timer's inputs there and what a buy there came to. */
export interface EntryExitCheckpoint {
  sec: number;
  features: EntryTimerFeatures;
  /** Net return of a buy at `sec` sold on the exit model, percent. */
  returnPct: number;
  /** The goal from that fill (stackExam.ts goalHitFrom); null when the path can't tell. */
  hit: boolean | null;
}

export interface EntryExitCoin {
  tokenId: string;
  alertAt: Date;
  checkpoints: EntryExitCheckpoint[];
}

/** How a position is sold: the exit model's rule, and the learned trader on it when there is one. */
export interface ExitSeller {
  plan: FdsaExitPlan;
  learned: LearnedTrader | null;
}

export function sellOn(seller: ExitSeller, trade: LabTrade, fr: LabFrictions): LabResult | null {
  return seller.learned ? replayLearned(seller.learned, trade, fr) : replayExitPlan(trade, seller.plan, fr);
}

/**
 * A coin's checkpoints, each a buy there sold on `seller`. `series` is the timer's own fold of the
 * same path (entryTimer.ts entrySeries), `trade` the exit lab's. Checkpoints past what the series
 * vouches for, or that the replay can't enter, are left out.
 */
export function entryExitCheckpoints(
  trade: LabTrade,
  series: EntrySeries,
  seller: ExitSeller,
  fr: LabFrictions,
): EntryExitCheckpoint[] {
  const out: EntryExitCheckpoint[] = [];
  for (const sec of ENTRY_TIMER_CHECKPOINTS_SEC) {
    if (sec > series.coveredSec) continue;
    const r = sellOn(seller, trade, { ...fr, entryDelaySec: sec });
    if (!r) continue;
    out.push({
      sec,
      features: entryTimerFeatures(series, sec),
      returnPct: r.returnPct,
      hit: goalHitFrom(trade, sec, fr.fillPenaltyPct),
    });
  }
  return out;
}

/** The checkpoints as training rows: a win is a buy that made money. */
export function entryExitRows(coin: EntryExitCoin): BoostingRow[] {
  return coin.checkpoints.map((c) => ({
    anchorAt: new Date(coin.alertAt.getTime() + c.sec * 1_000),
    tokenId: coin.tokenId,
    features: c.features,
    labelValue: c.returnPct > 0 ? 1 : 0,
  }));
}

/**
 * The timer's policy on coins it never saw: the first checkpoint at or over the cutoff is its buy.
 * Wins are goal hits from the fill, returns are net on the exit model, beside every coin at the alert.
 */
export function examEntryOnExit(params: EntryTimerParams, coins: readonly EntryExitCoin[]): EntryTimerExam {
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
    const base = coin.checkpoints.find((c) => c.sec === ENTRY_TIMER_FIRST_SEC);
    if (!base) continue;
    exam.coins += 1;
    if (base.hit) exam.baseWins += 1;
    baseSum += base.returnPct;
    const scores = coin.checkpoints.map((c) => ({ sec: c.sec, score: scoreEntryTimer(params, c.features) }));
    const d = entryTimerDecision(scores, params.threshold);
    if (d?.decision !== "buy") continue;
    const bought = coin.checkpoints.find((c) => c.sec === d.sec)!;
    exam.buys += 1;
    if (bought.hit) exam.buyWins += 1;
    buySum += bought.returnPct;
    exam.buysBySec[String(d.sec)] = (exam.buysBySec[String(d.sec)] ?? 0) + 1;
  }
  exam.baseReturnPct = exam.coins > 0 ? baseSum / exam.coins : 0;
  exam.buyReturnPct = exam.buys > 0 ? buySum / exam.buys : 0;
  return exam;
}

/**
 * Fits the timer on the exit model's returns: an exam (fit on the older coins, the policy run on
 * the newest ENTRY_TIMER_EXAM_SHARE), then the served model on every coin. Throws with fewer than
 * ENTRY_TIMER_MIN_COINS coins.
 */
export async function fitEntryOnExit(coins: readonly EntryExitCoin[]): Promise<EntryTimerFit> {
  if (coins.length < ENTRY_TIMER_MIN_COINS) throw new Error(`too few coins to fit (${coins.length})`);
  const sorted = [...coins].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
  const cut = Math.floor(sorted.length * (1 - ENTRY_TIMER_EXAM_SHARE));
  const examParams = await fitEntryTimerRows(sorted.slice(0, cut).flatMap(entryExitRows));
  const exam = examEntryOnExit(examParams, sorted.slice(cut));
  const rows = sorted.flatMap(entryExitRows);
  const params = await fitEntryTimerRows(rows);
  return { params, exam, coins: sorted.length, rows: rows.length };
}

/** Days the rolling exam walks forward over, each refitted on every coin before it. */
export const ENTRY_ROLLING_DAYS = 14;

/** One day of the rolling exam: the timer fitted on every coin before the day, run on the day's. */
export interface EntryRollingDay {
  /** The UTC day, YYYY-MM-DD. */
  day: string;
  /** Coins the day's timer was fitted on. */
  trainCoins: number;
  exam: EntryTimerExam;
}

export interface EntryRollingExam {
  days: EntryRollingDay[];
  /** Every day's exam pooled: each coin graded by a timer that never saw it or anything after it. */
  pooled: EntryTimerExam;
}

const DAY_MS = 86_400_000;

/** Exams added together, the returns weighted by their trades. */
export function poolEntryExams(exams: readonly EntryTimerExam[]): EntryTimerExam {
  const out: EntryTimerExam = {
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
  for (const e of exams) {
    out.coins += e.coins;
    out.baseWins += e.baseWins;
    baseSum += e.baseReturnPct * e.coins;
    out.buys += e.buys;
    out.buyWins += e.buyWins;
    buySum += e.buyReturnPct * e.buys;
    for (const [sec, n] of Object.entries(e.buysBySec)) out.buysBySec[sec] = (out.buysBySec[sec] ?? 0) + n;
  }
  out.baseReturnPct = out.coins > 0 ? baseSum / out.coins : 0;
  out.buyReturnPct = out.buys > 0 ? buySum / out.buys : 0;
  return out;
}

/**
 * The rolling exam (user ask 2026-12-09, "rolling day-by-day folds"): for each of the last `days`
 * UTC days with calls, a timer fitted on every coin alerted before that day, run on the day's
 * coins, as the trainer would have served it that morning. One held-out quarter grades a single
 * fit on one stretch of the market; this grades a fit a day for two weeks, so a run of good or bad
 * days shows. A day with fewer than ENTRY_TIMER_MIN_COINS coins before it is left out. Null with
 * no day to grade.
 */
export async function rollingEntryOnExit(
  coins: readonly EntryExitCoin[],
  opts: { days?: number; pause?: () => Promise<void> } = {},
): Promise<EntryRollingExam | null> {
  const sorted = [...coins].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
  if (sorted.length === 0) return null;
  const lastDay = Math.floor(sorted[sorted.length - 1]!.alertAt.getTime() / DAY_MS);
  const days: EntryRollingDay[] = [];
  let cut = 0;
  for (let d = lastDay - (opts.days ?? ENTRY_ROLLING_DAYS) + 1; d <= lastDay; d++) {
    const from = d * DAY_MS;
    while (cut < sorted.length && sorted[cut]!.alertAt.getTime() < from) cut += 1;
    let end = cut;
    while (end < sorted.length && sorted[end]!.alertAt.getTime() < from + DAY_MS) end += 1;
    if (end === cut || cut < ENTRY_TIMER_MIN_COINS) continue;
    const params = await fitEntryTimerRows(sorted.slice(0, cut).flatMap(entryExitRows));
    days.push({
      day: new Date(from).toISOString().slice(0, 10),
      trainCoins: cut,
      exam: examEntryOnExit(params, sorted.slice(cut, end)),
    });
    await opts.pause?.();
  }
  if (days.length === 0) return null;
  return { days, pooled: poolEntryExams(days.map((d) => d.exam)) };
}
