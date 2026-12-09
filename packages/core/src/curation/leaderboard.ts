import { GOAL_MULTIPLE, isWin } from "./labels.js";
import type { PrecisionTargets } from "./trainer.js";

/**
 * The contest's scoring: one number per contestant, so "which model is best" has a single answer
 * the leaderboard can rank on, and one a person can read without the formula.
 *
 * THE SCORE IS HOW FAR A MODEL HAS PROVEN ITSELF TOWARD THE GOAL, 0-100. The goal is the two
 * hit-rate targets, 2x on 75% of calls and 4x on 50% (CURATED_TARGET_*), plus catching the big
 * runs these tokens make, and not letting the runners slip by: a model that has shown, with
 * confidence, that it meets all of them scores 100; one that has shown nothing scores 0.
 *
 * The parts (weights rebalanced 2026-10-18, COMPOSITE_WEIGHTS):
 *  - 35 points for the 2x rate: the share of the 2x target its PROVEN 2x rate covers.
 *  - 25 points for the average return (user decision 2026-10-17: "train and judge on return AND
 *    2x/4x/10x+ rate ... ALL of these are important"): the simulated return per call under the
 *    exit plan (profitSim.ts), proven with PRIOR_CALLS phantom stop-outs, scored from 0 at
 *    RETURN_FLOOR_PCT to full at RETURN_TARGET_PCT, so break-even earns half. A record without
 *    returns (older stored exams) is scored on the other parts, scaled.
 *  - 15 points for the 4x rate: the same against the 4x target.
 *  - 15 points for catching runners (user ask 2026-10-12: "not only hit the % targets but also not
 *    let things slip through the cracks"): of the tokens that doubled, the share it called at a
 *    winning moment, against CATCH_TARGET_RATE. The rates alone reward the narrowest slice that
 *    wins a little more often, however many runners it misses. Since 2026-10-18 the live record
 *    carries its live catch (withLiveCatch) and pools with the exam's like the rates do; before,
 *    only the exam's counted, forever. A record without runners is scored on the other parts, scaled.
 *  - 10 points for the 10x rate (10x within an hour, the third tier, user decision 2026-10-06): the
 *    same against TEN_X_TARGET_RATE, proven over the calls whose 10x is settled (tenXGradedOf).
 *  - Run size (how far calls ran, in doublings) is still reported but scores nothing since
 *    2026-10-18: the return under the exit plan already pays for a call that keeps running.
 *
 * The same number ranks models everywhere they are ranked (user decision 2026-10-18): the board,
 * the champion (champion.ts), the Default models and the "best" model (topModels.ts), and the
 * seats evolution breeds from and retires.
 *
 * "Proven" means the hit rate after PRIOR_CALLS extra calls are counted as misses: wins divided by
 * (graded calls + PRIOR_CALLS). Every model starts with the same handful of misses to call its
 * way out of, so a 3-for-3 streak proves about 23%, not 100%, while a long record is barely
 * dented (150 of 200 proves 71%). That is the whole small-sample rule: one number, no confidence
 * bound to explain. Each part is capped at its target, so beating a target earns nothing extra:
 * the goal is the goal.
 *
 * Run size counts each call's run peak as doublings (log2 of the peak multiple, capped at 100x like
 * the training label) when the call ran to at least 2x without first being stopped out: a clean
 * win, or a call that never fell 50% inside the label window and doubled later. Anything else is
 * 0. A late runner counts because a holder still had it. It is proven the same way as the rates
 * (sum over graded calls plus PRIOR_CALLS), so one moonshot on a short record can't carry a model.
 *
 * Every contestant has two records: its EXAM (the walk-forward backtest its latest training run
 * graded it on) and its LIVE record (its own production calls, graded by the same labels). The
 * score pools them into one record. Live is the truth, so the backtest counts for at most
 * BACKTEST_EVIDENCE_CAP calls' worth of evidence: scaled down to that many calls when it has more.
 * The backtest fills in while a model is new, and at BACKTEST_EVIDENCE_CAP graded live calls the
 * two carry the same weight; from there live takes over.
 */

export interface CallRecord {
  calls: number;
  /** Calls whose label window has closed. */
  graded: number;
  /** Clean 2x within 15 minutes. */
  wins: number;
  /** Clean 4x within 30 minutes. */
  goals: number;
  /**
   * Clean 10x within an hour - the third tier (10 points of the score). Absent on records that
   * don't track it (older stored exams and other backtests): those add no 10x evidence.
   */
  tenX?: number;
  /**
   * The calls tenX is a share of: graded calls whose 10x is settled - every loss, and every clean
   * win with a verdict - so a winner still inside its hour, or graded before the tier existed,
   * counts neither way. Absent = every graded call (exams, whose rows are all an hour old).
   */
  tenXGraded?: number;
  /** Sum of the graded calls' labels (doublings; 0 for a miss). */
  sumLabel: number;
  /**
   * Sum of the graded calls' run sizes: doublings to the run peak (log2 of the peak multiple,
   * capped - the 24h peak on live records, the label window's on exams), for calls that ran to 2x+
   * without being stopped out first; 0 otherwise (see the module comment). Absent on records that
   * don't track it (older stored records): those fall back to sumLabel, the clean winners'
   * doublings inside the label window.
   */
  sumRun?: number;
  /**
   * Graded calls with a simulated return under the fixed exit plan (curation/profitSim.ts), and
   * the sum of those returns in percent of a stake. Live records, and exams since 2026-10-17 (each
   * exam call priced under today's plan - TrainingRow.returnPct); absent on older stored exams.
   */
  simCalls?: number;
  sumSimReturnPct?: number;
  /**
   * Runners the record could have caught: distinct tokens that doubled (a clean 2x) at a moment
   * the exam graded. Exam records only; absent on live records and older stored exams.
   */
  runnersSeen?: number;
  /** Of those, the tokens it called at a winning moment. */
  runnersCaught?: number;
  /**
   * The same calls on the fill target (curation/fillTarget.ts): those with a fill verdict, how
   * many won, and the sum of their returns after costs in percent. Only on a live record read for
   * a page that reports that rule (liveCallRecords' `fill`); no score reads it.
   */
  fill?: { graded: number; wins: number; sumReturnPct: number };
  /**
   * The calls on the trading models (CuratedAlert.stack*, user ask 2026-12-09): calls priced, the
   * ones the entry timer bought, and the sum of those trades' net returns in percent. Live records
   * only; shown as Profit, no score reads it (owner decision 2026-12-09, display only).
   */
  stack?: { priced: number; bought: number; sumReturnPct: number };
}

/** labelValue is log2 of the peak multiple for clean wins: the 4x goal is labelValue >= 2. */
export const GOAL_LABEL = Math.log2(GOAL_MULTIPLE);

/**
 * The parts' weights (user decision 2026-10-18: "include all the other categories: 2x/4x/10x/
 * catch/profit, at a proper weighting that [models] closest to the goals we set score highest").
 * The 2x rate is the headline goal, so it weighs most; profit next, since a feed that hits its
 * rates and still loses money hasn't met the goal; then catch and 4x; 10x is the rarest tier.
 * Run size no longer scores: the return under the exit plan already pays for calls that run.
 */
export const COMPOSITE_WEIGHTS = {
  winRate: 0.35,
  goalRate: 0.15,
  tenXRate: 0.1,
  returnPct: 0.25,
  runSize: 0,
  catchRate: 0.15,
} as const;
/**
 * The return part's zero: losing a quarter of the stake per call on average, as far below
 * break-even as the target is above it, so break-even earns half the points (was -50%, every call a
 * full stop, until 2026-10-18: a model losing 12% per call then earned half the points).
 */
export const RETURN_FLOOR_PCT = -25;
/** The return part's target: a quarter of the stake made per call, on average. */
export const RETURN_TARGET_PCT = 25;

/** Whether a record carries simulated returns (live records; exams since 2026-10-17). */
export function tracksReturn(record: CallRecord): boolean {
  return (record.simCalls ?? 0) > 0 && record.sumSimReturnPct !== undefined;
}

/** The average return a record proves: its returns plus PRIOR_CALLS phantom calls at RETURN_FLOOR_PCT. */
export function provenReturnPct(record: CallRecord): number {
  const n = record.simCalls ?? 0;
  return ((record.sumSimReturnPct ?? 0) + PRIOR_CALLS * RETURN_FLOOR_PCT) / (n + PRIOR_CALLS);
}
/**
 * The catch-rate target: three in four of the runners the exam saw called at a winning moment
 * (user decision 2026-10-12, was half). A single model caught 30-40% on the 10-08..10-11 replay
 * (notes/feed-slowdown-2026-10-12.md), the whole field about 80%.
 */
export const CATCH_TARGET_RATE = 0.75;
/** The 10x tier's target rate: 10x within an hour on one call in four (user decision 2026-10-06, was 10%). */
export const TEN_X_TARGET_RATE = 0.25;
/**
 * The run-size target, in doublings per call: 2 = calls average a 4x run. Hitting both rate
 * targets with every winner stopping at its 4x makes 1.25, so full points need runners that keep
 * going.
 */
export const RUN_SIZE_TARGET_DOUBLINGS = 2;
/** Calls counted as misses on top of every record, so a short streak can't prove a high rate. */
export const PRIOR_CALLS = 10;

/** The calls a record's 10x rate is over: none when it doesn't track the tier. */
export function tenXGradedOf(record: CallRecord): number {
  return record.tenX === undefined ? 0 : (record.tenXGraded ?? record.graded);
}

/**
 * A live record with its live catch added (liveCatchRates in laneStore.ts): the runners since its
 * start in the window and how many it called at a winning moment. Without runners it is unchanged.
 */
export function withLiveCatch(record: CallRecord, liveCatch: LiveCatch | null | undefined): CallRecord {
  if (!liveCatch || liveCatch.runners <= 0) return record;
  return { ...record, runnersSeen: liveCatch.runners, runnersCaught: liveCatch.caught };
}

/** Whether a record tracks the runners it could have caught (exams, and live records given withLiveCatch). */
export function tracksCatch(record: CallRecord): boolean {
  return record.runnersSeen !== undefined && record.runnersSeen > 0;
}

/** The distinct runners among rows: tokens with a clean 2x (rows without a token count alone). */
function runnerKeys(rows: Iterable<{ labelValue: number; tokenId?: string }>): Set<unknown> {
  const keys = new Set<unknown>();
  for (const r of rows) if (isWin(r)) keys.add(r.tokenId ?? r);
  return keys;
}

/**
 * Adds one exam slice's runners to a record: the runners among the rows it graded, and those
 * among the calls it sent. Call it for every slice, including one where no cutoff was set and
 * nothing was sent: its runners were missed.
 */
export function noteRunners(
  record: CallRecord,
  graded: Iterable<{ labelValue: number; tokenId?: string }>,
  sent: Iterable<{ labelValue: number; tokenId?: string }>,
): void {
  record.runnersSeen = (record.runnersSeen ?? 0) + runnerKeys(graded).size;
  record.runnersCaught = (record.runnersCaught ?? 0) + runnerKeys(sent).size;
}

/** A record's run-size sum: sumRun when it tracks one, else the label-window doublings. */
export function runSum(record: CallRecord): number {
  return record.sumRun ?? record.sumLabel;
}

/** The hit rate a record proves: hits over its graded calls plus PRIOR_CALLS misses. */
export function provenRate(hits: number, graded: number): number {
  return graded + PRIOR_CALLS > 0 ? hits / (graded + PRIOR_CALLS) : 0;
}
/**
 * The most calls' worth of evidence a backtest contributes to the score. It is also the number of
 * graded live calls at which the live record and the backtest weigh the same.
 */
export const BACKTEST_EVIDENCE_CAP = 30;
/** @deprecated Same number as BACKTEST_EVIDENCE_CAP; kept for readers of the older name. */
export const LIVE_EVIDENCE_PIVOT = BACKTEST_EVIDENCE_CAP;
/**
 * Graded live calls a contestant needs before it is RANKED on its score. Below this it is
 * "warming up": its score still shows, but it sorts behind every seasoned contestant, so a
 * fresh seat cannot top the board (or be bred from as the best) on a dozen lucky calls.
 */
export const MIN_LIVE_CALLS_TO_RANK = 50;

export function emptyRecord(): CallRecord {
  return { calls: 0, graded: 0, wins: 0, goals: 0, sumLabel: 0 };
}

export interface RecordSummary {
  calls: number;
  graded: number;
  winRatePct: number | null;
  goalRatePct: number | null;
  /** The 2x rate this record proves (see provenRate), in percent; null with nothing graded. */
  proven2xPct: number | null;
  /** The 4x rate this record proves, the same way. */
  proven4xPct: number | null;
  /** Share of graded calls that cleanly reached 10x within an hour; null when not tracked. */
  tenXRatePct: number | null;
  /** Average doublings per graded call. */
  avgReturnDoublings: number | null;
  /** Average run size per graded call, in doublings (see CallRecord.sumRun). */
  avgRunDoublings: number | null;
  /** The run size this record proves, the same way as the rates; null with nothing graded. */
  provenRunDoublings: number | null;
  /** Share of the runners it could have caught that it did; null when not tracked (live records). */
  catchRatePct?: number | null;
  /** Graded calls with a simulated return under the fixed exit plan. */
  simCalls: number;
  /** Average simulated return per call, in percent of the stake; null with none. */
  avgSimReturnPct: number | null;
  /** Total simulated return over those calls, in percent of one stake (one stake per call). */
  totalSimReturnPct: number | null;
  /** This record's score on its own, 0-100; null with nothing graded. */
  score: number | null;
  /** Calls priced on the trading models, and how many of them the entry timer bought. */
  stackPriced: number;
  stackBought: number;
  /** Average net return a trade on the trading models (the bought calls); null with none. */
  avgStackReturnPct: number | null;
}

export function summarizeRecord(record: CallRecord, targets: PrecisionTargets): RecordSummary {
  const g = record.graded;
  const simCalls = record.simCalls ?? 0;
  return {
    calls: record.calls,
    graded: g,
    winRatePct: g > 0 ? (record.wins / g) * 100 : null,
    goalRatePct: g > 0 ? (record.goals / g) * 100 : null,
    proven2xPct: g > 0 ? round1(provenRate(record.wins, g) * 100) : null,
    proven4xPct: g > 0 ? round1(provenRate(record.goals, g) * 100) : null,
    tenXRatePct:
      record.tenX !== undefined && tenXGradedOf(record) > 0
        ? (record.tenX / tenXGradedOf(record)) * 100
        : null,
    avgReturnDoublings: g > 0 ? record.sumLabel / g : null,
    avgRunDoublings: g > 0 ? round2(runSum(record) / g) : null,
    provenRunDoublings: g > 0 ? round2(provenRate(runSum(record), g)) : null,
    catchRatePct: tracksCatch(record)
      ? round1(((record.runnersCaught ?? 0) / record.runnersSeen!) * 100)
      : null,
    simCalls,
    avgSimReturnPct: simCalls > 0 ? round1((record.sumSimReturnPct ?? 0) / simCalls) : null,
    totalSimReturnPct: simCalls > 0 ? round1(record.sumSimReturnPct ?? 0) : null,
    score: recordScore(record, targets),
    stackPriced: record.stack?.priced ?? 0,
    stackBought: record.stack?.bought ?? 0,
    avgStackReturnPct:
      record.stack && record.stack.bought > 0
        ? round1(record.stack.sumReturnPct / record.stack.bought)
        : null,
  };
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

/** The points each part of the score is worth and how a record earned them - see the module comment. */
export interface ScoreParts {
  /** Points from the 2x rate: weight × min(1, proven / target) × 100. */
  points2x: number;
  points4x: number;
  /** Points from the 10x rate, against TEN_X_TARGET_RATE. */
  points10x: number;
  /** Points from run size: weight × min(1, proven run / RUN_SIZE_TARGET_DOUBLINGS) × 100. */
  pointsRun: number;
  /** The proven rates the points came from, in percent. */
  proven2xPct: number;
  proven4xPct: number;
  proven10xPct: number;
  /** The proven run size the run points came from, in doublings per call. */
  provenRunDoublings: number;
  /**
   * Points from catching runners, against CATCH_TARGET_RATE; null when the record doesn't track
   * them, and the other parts are then scaled to 100 (see partsTotal).
   */
  pointsCatch: number | null;
  /** The proven catch rate, in percent (runners caught over runners seen plus PRIOR_CALLS). */
  provenCatchPct: number | null;
  /**
   * Points from the average return, from RETURN_FLOOR_PCT to RETURN_TARGET_PCT; null when the
   * record carries no returns, and the other parts are then scaled to 100 (see partsTotal).
   */
  pointsReturn: number | null;
  /** The proven average return, in percent of the stake (see provenReturnPct). */
  provenReturnPct: number | null;
}

export function scoreParts(record: CallRecord, targets: PrecisionTargets): ScoreParts | null {
  const n = record.graded;
  if (n === 0) return null;
  const part = (value: number, target: number) => (target > 0 ? Math.min(1, value / target) : 1);
  const proven2x = provenRate(record.wins, n);
  const proven4x = provenRate(record.goals, n);
  const provenRun = provenRate(runSum(record), n);
  const proven10x = provenRate(record.tenX ?? 0, tenXGradedOf(record));
  const provenCatch = tracksCatch(record) ? provenRate(record.runnersCaught ?? 0, record.runnersSeen!) : null;
  const provenRet = tracksReturn(record) ? provenReturnPct(record) : null;
  return {
    points2x: round1(100 * COMPOSITE_WEIGHTS.winRate * part(proven2x, targets.winRate)),
    points4x: round1(100 * COMPOSITE_WEIGHTS.goalRate * part(proven4x, targets.goalRate)),
    points10x: round1(100 * COMPOSITE_WEIGHTS.tenXRate * part(proven10x, TEN_X_TARGET_RATE)),
    pointsRun: round1(100 * COMPOSITE_WEIGHTS.runSize * part(provenRun, RUN_SIZE_TARGET_DOUBLINGS)),
    proven2xPct: round1(proven2x * 100),
    proven4xPct: round1(proven4x * 100),
    proven10xPct: round1(proven10x * 100),
    provenRunDoublings: round2(provenRun),
    pointsCatch:
      provenCatch === null
        ? null
        : round1(100 * COMPOSITE_WEIGHTS.catchRate * part(provenCatch, CATCH_TARGET_RATE)),
    provenCatchPct: provenCatch === null ? null : round1(provenCatch * 100),
    pointsReturn:
      provenRet === null
        ? null
        : round1(
            100 *
              COMPOSITE_WEIGHTS.returnPct *
              Math.min(
                1,
                Math.max(0, (provenRet - RETURN_FLOOR_PCT) / (RETURN_TARGET_PCT - RETURN_FLOOR_PCT)),
              ),
          ),
    provenReturnPct: provenRet === null ? null : round1(provenRet),
  };
}

/** One record's score, 0-100 - see the module comment. Null when nothing is graded. */
export function recordScore(record: CallRecord, targets: PrecisionTargets): number | null {
  const parts = scoreParts(record, targets);
  if (parts === null) return null;
  return partsTotal(parts);
}

/** The parts summed; without a catch or return part, the rest scaled to 100 so records compare on one scale. */
function partsTotal(parts: ScoreParts): number {
  const rest = parts.points2x + parts.points4x + parts.points10x + parts.pointsRun;
  let weight = 1;
  let total = rest;
  if (parts.pointsCatch === null) weight -= COMPOSITE_WEIGHTS.catchRate;
  else total += parts.pointsCatch;
  if (parts.pointsReturn === null) weight -= COMPOSITE_WEIGHTS.returnPct;
  else total += parts.pointsReturn;
  return round1(total / weight);
}

/**
 * A score's plain-language band. The thresholds are round numbers on the 0-100 scale: 90 is
 * within a few points of the goal, 60 is well over halfway, 30 is a model with something to show.
 */
export type ScoreBandId = "on-target" | "closing-in" | "getting-there" | "far-off";

export interface ScoreBand {
  id: ScoreBandId;
  /** Scores at or above this are in the band. */
  min: number;
  label: string;
  /** What a score in the band means, in a sentence. */
  meaning: string;
}

export const SCORE_BANDS: readonly ScoreBand[] = [
  {
    id: "on-target",
    min: 90,
    label: "On target",
    meaning: "Its proven hit rates, run size and catch rate meet, or all but meet, every target.",
  },
  {
    id: "closing-in",
    min: 60,
    label: "Closing in",
    meaning: "Well over halfway to the targets, with real evidence behind it.",
  },
  {
    id: "getting-there",
    min: 30,
    label: "Getting there",
    meaning: "Its alerts beat chance, but its proven hit rates are still far below the targets.",
  },
  {
    id: "far-off",
    min: 0,
    label: "Far off",
    meaning: "Little proven yet: few graded alerts, or a low hit rate on the ones it has.",
  },
];

/** The band a score falls in; null for a model with no score. */
export function scoreBand(score: number | null): ScoreBand | null {
  if (score === null) return null;
  return SCORE_BANDS.find((b) => score >= b.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]!;
}

/**
 * The one record the score is read off: the live record plus the backtest, the backtest scaled
 * down to at most `cap` calls' worth. `backtestCalls` is how many calls' worth it contributed.
 * The catch rate pools the live runners (withLiveCatch) with the backtest's, the backtest's scaled
 * down to at most `cap` runners the same way.
 */
export function pooledRecord(
  live: CallRecord,
  exam: CallRecord,
  cap: number = BACKTEST_EVIDENCE_CAP,
): { record: CallRecord; backtestCalls: number } {
  const backtestCalls = Math.min(exam.graded, cap);
  const k = exam.graded > 0 ? backtestCalls / exam.graded : 0;
  return {
    backtestCalls,
    record: {
      calls: live.calls + backtestCalls,
      graded: live.graded + backtestCalls,
      wins: live.wins + exam.wins * k,
      goals: live.goals + exam.goals * k,
      sumLabel: live.sumLabel + exam.sumLabel * k,
      sumRun: runSum(live) + runSum(exam) * k,
      tenX: (live.tenX ?? 0) + (exam.tenX ?? 0) * k,
      tenXGraded: tenXGradedOf(live) + tenXGradedOf(exam) * k,
      ...(tracksCatch(live) || tracksCatch(exam)
        ? (() => {
            const seen = tracksCatch(exam) ? exam.runnersSeen! : 0;
            const kc = seen > 0 ? Math.min(seen, cap) / seen : 0;
            return {
              runnersSeen: (live.runnersSeen ?? 0) + seen * kc,
              runnersCaught: (live.runnersCaught ?? 0) + (exam.runnersCaught ?? 0) * kc,
            };
          })()
        : {}),
      ...(tracksReturn(live) || tracksReturn(exam)
        ? {
            simCalls: (live.simCalls ?? 0) + (tracksReturn(exam) ? exam.simCalls! * k : 0),
            sumSimReturnPct:
              (live.sumSimReturnPct ?? 0) + (tracksReturn(exam) ? exam.sumSimReturnPct! * k : 0),
          }
        : {}),
    },
  };
}

export interface ScoreBasis extends ScoreParts {
  /** Calls' worth of evidence behind the score: graded live calls plus the backtest's share. */
  evidenceCalls: number;
  /** Of which the backtest contributed (at most BACKTEST_EVIDENCE_CAP). */
  backtestCalls: number;
  liveCalls: number;
}

export interface CompositeScore {
  /** The leaderboard number, 0-100; null when neither record has a graded call. */
  score: number | null;
  /** The band `score` falls in; null without a score. */
  band: ScoreBand | null;
  /** How much of `score` the live record carries, 0-1. */
  liveWeight: number;
  /** Fewer than MIN_LIVE_CALLS_TO_RANK graded live calls: shown, but ranked behind the seasoned. */
  warmingUp: boolean;
  /** How the score was earned; null without a score. */
  basis: ScoreBasis | null;
  live: RecordSummary;
  exam: RecordSummary;
}

export function compositeScore(
  live: CallRecord,
  exam: CallRecord,
  targets: PrecisionTargets,
): CompositeScore {
  const liveSummary = summarizeRecord(live, targets);
  const examSummary = summarizeRecord(exam, targets);
  const pooled = pooledRecord(live, exam);
  const parts = scoreParts(pooled.record, targets);
  const score = parts === null ? null : partsTotal(parts);
  const evidenceCalls = pooled.record.graded;
  return {
    score,
    band: scoreBand(score),
    liveWeight: evidenceCalls > 0 ? live.graded / evidenceCalls : 0,
    warmingUp: live.graded < MIN_LIVE_CALLS_TO_RANK,
    basis:
      parts === null
        ? null
        : { ...parts, evidenceCalls, backtestCalls: pooled.backtestCalls, liveCalls: live.graded },
    live: liveSummary,
    exam: examSummary,
  };
}

/**
 * The score in a sentence, for a reason string or a tooltip: what the model has proven, from how
 * much evidence, and the points that made the number.
 */
export function explainScore(composite: CompositeScore, targets: PrecisionTargets): string {
  const b = composite.basis;
  if (b === null || composite.score === null) return "No graded alerts yet, so no score.";
  const evidence =
    b.backtestCalls > 0
      ? `${b.liveCalls} graded live alert${b.liveCalls === 1 ? "" : "s"} plus the backtest counting as ${b.backtestCalls}`
      : `${b.liveCalls} graded live alert${b.liveCalls === 1 ? "" : "s"}`;
  return (
    `Proven to hit 2x on at least ${b.proven2xPct.toFixed(0)}% of alerts (target ${Math.round(targets.winRate * 100)}%) ` +
    `4x on at least ${b.proven4xPct.toFixed(0)}% (target ${Math.round(targets.goalRate * 100)}%) ` +
    `and 10x within an hour on at least ${b.proven10xPct.toFixed(0)}% (target ${Math.round(TEN_X_TARGET_RATE * 100)}%)` +
    (b.provenReturnPct === null
      ? ""
      : `, returning at least ${b.provenReturnPct.toFixed(0)}% per alert under the exit plan (target +${RETURN_TARGET_PCT}%)`) +
    (b.provenCatchPct === null
      ? ", "
      : ` and catching at least ${b.provenCatchPct.toFixed(0)}% of the runners (target ${Math.round(CATCH_TARGET_RATE * 100)}%), `) +
    `from ${evidence}: ${b.points2x.toFixed(0)} + ${b.points4x.toFixed(0)} + ${b.points10x.toFixed(0)}` +
    (COMPOSITE_WEIGHTS.runSize > 0 ? ` + ${b.pointsRun.toFixed(0)}` : "") +
    (b.pointsReturn === null ? "" : ` + ${b.pointsReturn.toFixed(0)}`) +
    (b.pointsCatch === null ? "" : ` + ${b.pointsCatch.toFixed(0)}`) +
    (b.pointsCatch === null || b.pointsReturn === null
      ? `, scaled to 100 without ${b.pointsCatch === null && b.pointsReturn === null ? "a catch rate or returns" : b.pointsCatch === null ? "a catch rate" : "returns"}, = `
      : " = ") +
    `${composite.score.toFixed(0)} of 100.`
  );
}

/**
 * Leaderboard order: seasoned contestants (MIN_LIVE_CALLS_TO_RANK graded live calls) before
 * warming-up ones; within each, higher score first; a contestant with no score sorts last;
 * ties go to the one with more graded live calls (more evidence), then to roster order (the
 * input order).
 */
export function rankByComposite<T extends { composite: CompositeScore }>(entries: T[]): T[] {
  return entries
    .map((entry, i) => ({ entry, i }))
    .sort((a, b) => {
      const wa = a.entry.composite.warmingUp ? 1 : 0;
      const wb = b.entry.composite.warmingUp ? 1 : 0;
      if (wa !== wb) return wa - wb;
      const sa = a.entry.composite.score;
      const sb = b.entry.composite.score;
      if (sa !== sb) {
        if (sa === null) return 1;
        if (sb === null) return -1;
        return sb - sa;
      }
      const ga = a.entry.composite.live.graded;
      const gb = b.entry.composite.live.graded;
      if (ga !== gb) return gb - ga;
      return a.i - b.i;
    })
    .map((x) => x.entry);
}

/** Fewest graded decision moments in an hour for its market 2x rate to count. */
export const MIN_MARKET_GRADED_PER_HOUR = 20;
/** Fewest graded calls in counted hours for a lift to be shown. */
export const MIN_CALLS_FOR_LIFT = 20;

/** A model's live 2x rate against the market's in the same hours (see marketLift). */
export interface MarketLift {
  /** Its 2x rate over the market's 2x rate in the hours it called; null on too little evidence. */
  lift: number | null;
  /** The market's 2x rate, weighted by its calls per hour: what calling at random would have hit. */
  marketRatePct: number | null;
  /** Its graded calls in hours with enough market rows to count. */
  graded: number;
}

/**
 * Each model's lift over the market, hour for hour: its wins over the wins the market's own 2x
 * rate in each UTC hour it called would have given the same calls. A model that started on a hot
 * day and one that sat through a cold one compare fairly; a raw hit rate over the window doesn't
 * (2026-10-09: the 7-day board read 22-23% for the seats that called through 10-04/05, when the
 * market doubled 7%, against 29-31% for seats that started on 10-06 or later, with equal lift).
 * Hours with under MIN_MARKET_GRADED_PER_HOUR graded market rows are left out on both sides.
 */
export function marketLift(
  calls: readonly { model: string; hour: string; graded: number; wins: number }[],
  market: readonly { hour: string; graded: number; wins: number }[],
): Map<string, MarketLift> {
  const rate = new Map<string, number>();
  for (const m of market) if (m.graded >= MIN_MARKET_GRADED_PER_HOUR) rate.set(m.hour, m.wins / m.graded);
  const sums = new Map<string, { graded: number; wins: number; expected: number }>();
  for (const c of calls) {
    const r = rate.get(c.hour);
    if (r === undefined || c.graded === 0) continue;
    const s = sums.get(c.model) ?? { graded: 0, wins: 0, expected: 0 };
    s.graded += c.graded;
    s.wins += c.wins;
    s.expected += c.graded * r;
    sums.set(c.model, s);
  }
  const out = new Map<string, MarketLift>();
  for (const [model, s] of sums) {
    const enough = s.graded >= MIN_CALLS_FOR_LIFT && s.expected > 0;
    out.set(model, {
      lift: enough ? round2(s.wins / s.expected) : null,
      marketRatePct: s.graded > 0 ? round1((s.expected / s.graded) * 100) : null,
      graded: s.graded,
    });
  }
  return out;
}

/** Runners seen live and how many of them were called at a winning moment (see liveCatch). */
export interface LiveCatch {
  /** Distinct tokens with a clean 2x from a moment graded since the model's own start. */
  runners: number;
  /** Of those, the tokens it called at a winning moment (one of its own calls was a clean 2x). */
  caught: number;
  /** caught over runners, in percent; null with no runners. */
  pct: number | null;
}

/**
 * The live twin of the exam's catch rate (noteRunners): of the tokens that ran, how many a model
 * called at a winning moment. A runner is a token with a clean 2x graded from a market moment (an
 * "event" row past the safety screen, the same market the lift and the baseline read) or from
 * any seat's call; `at` is its latest such moment, so a seat born after a runner's last winning
 * moment isn't charged with missing it. `field` is every seat together: the runners the whole
 * board let slip are the ones no seat caught.
 */
export function liveCatch(
  runners: readonly { token: string; at: Date }[],
  caught: readonly { model: string; token: string }[],
  froms: ReadonlyMap<string, Date>,
): { byModel: Map<string, LiveCatch>; field: LiveCatch; ledger: CatchLedger } {
  const lastWin = new Map<string, number>();
  for (const r of runners) lastWin.set(r.token, Math.max(lastWin.get(r.token) ?? 0, r.at.getTime()));
  const caughtBy = new Map<string, Set<string>>();
  for (const c of caught) {
    if (!lastWin.has(c.token)) continue;
    let set = caughtBy.get(c.model);
    if (!set) caughtBy.set(c.model, (set = new Set()));
    set.add(c.token);
  }
  const summary = (seen: number, got: number): LiveCatch => ({
    runners: seen,
    caught: got,
    pct: seen > 0 ? round1((got / seen) * 100) : null,
  });
  const byModel = new Map<string, LiveCatch>();
  for (const [model, from] of froms) {
    let seen = 0;
    for (const at of lastWin.values()) if (at >= from.getTime()) seen += 1;
    // A caught token's winning call is its own moment, so it is always among the runners seen.
    byModel.set(model, summary(seen, caughtBy.get(model)?.size ?? 0));
  }
  const any = new Set<string>();
  for (const [model, set] of caughtBy) if (froms.has(model)) for (const t of set) any.add(t);
  const fromMs = new Map([...froms].map(([model, from]) => [model, from.getTime()] as const));
  return { byModel, field: summary(lastWin.size, any.size), ledger: { lastWin, caughtBy, froms: fromMs } };
}

/**
 * What liveCatch counted, kept so any set of seats can be scored together (mixCatch) without
 * another read: each runner's latest winning moment, the runners each seat caught, and each
 * seat's start (epoch ms). Held in the API's process only - it names tokens.
 */
export interface CatchLedger {
  lastWin: ReadonlyMap<string, number>;
  caughtBy: ReadonlyMap<string, ReadonlySet<string>>;
  froms: ReadonlyMap<string, number>;
}

/** A mix of seats scored together (mixCatch): the Coverage Meter's figures. */
export interface MixCoverage extends LiveCatch {
  /** The seats in the mix that are on the board, in the order given. */
  models: string[];
  /** The earliest start among them (the runners counted are those since); null with none. */
  since: Date | null;
  /** Per seat in the mix: the runners it caught, and how many of those no other seat in the mix did. */
  members: { id: string; caught: number; only: number }[];
  /**
   * Seats outside the mix worth adding (see mixCatch), best first (at most MIX_ADDITIONS): the
   * share and runners caught with it added, the runners it adds, the calls it would bring, and
   * the record behind the pick.
   */
  additions: MixAddition[];
}

/** A seat the meter suggests adding to a mix. */
export interface MixAddition extends AddCandidate {
  id: string;
  /** The mix's runners caught and seen with this seat added, and the share. */
  caught: number;
  runners: number;
  pct: number;
  /** Runners it catches that the mix doesn't. */
  adds: number;
  /** adds per call it made: how much coverage each extra alert in the feed buys. */
  addsPerCall: number;
}

/** What mixCatch weighs before suggesting a seat: its live record over the same window. */
export interface AddCandidate {
  /** Past warming up (enough graded live calls to rank on). */
  seasoned: boolean;
  /** Its live calls in the window: what adding it puts in the feed. */
  calls: number;
  /** Its live 2x rate, in percent; null with nothing graded. */
  winRatePct: number | null;
  /** Its 2x rate over the market's in the same hours; null without enough calls. */
  lift: number | null;
  /** Its average simulated return per call under the exit plan, in percent; null with none. */
  avgReturnPct: number | null;
}

/** How many seats a mix's coverage suggests adding. */
export const MIX_ADDITIONS = 3;

/**
 * Whether a seat is good enough to suggest: seasoned, beating the market's 2x rate in the hours it
 * called (lift 1 or more), and making money on average under the exit plan. Coverage alone would
 * reward volume: a seat that calls everything catches runners by firing often, and adding it
 * would flood the feed with losers.
 */
export function worthAdding(c: AddCandidate): boolean {
  return c.seasoned && c.calls > 0 && (c.lift ?? 0) >= 1 && (c.avgReturnPct ?? 0) > 0;
}

function mixCounts(ledger: CatchLedger, models: readonly string[]) {
  let from = Infinity;
  for (const m of models) from = Math.min(from, ledger.froms.get(m) ?? Infinity);
  let runners = 0;
  if (from !== Infinity) for (const at of ledger.lastWin.values()) if (at >= from) runners += 1;
  const any = new Set<string>();
  // A seat's catches are its own winning moments, after its start, so after the mix's too.
  for (const m of models) for (const t of ledger.caughtBy.get(m) ?? []) any.add(t);
  return { from, runners, caught: any.size, any };
}

/**
 * The Coverage Meter: the share of the runners a mix of seats would have caught together - a
 * runner counts as caught when any seat in the mix called it at a winning moment, and the
 * runners counted are those since the earliest seat in the mix started (liveCatch's rule for one
 * seat, applied to the mix). Seats not on the board are left out.
 */
export function mixCatch(
  ledger: CatchLedger,
  models: readonly string[],
  /** Each seat's live record; only seats here that pass worthAdding are suggested. */
  candidates: ReadonlyMap<string, AddCandidate>,
): MixCoverage {
  const mix = [...new Set(models)].filter((m) => ledger.froms.has(m));
  const { from, runners, caught } = mixCounts(ledger, mix);
  const share = (got: number, seen: number) => (seen > 0 ? round1((got / seen) * 100) : null);
  const pct = share(caught, runners);
  const members = mix.map((id) => {
    const own = ledger.caughtBy.get(id) ?? new Set<string>();
    let only = 0;
    for (const t of own) if (!mix.some((o) => o !== id && ledger.caughtBy.get(o)?.has(t))) only += 1;
    return { id, caught: own.size, only };
  });
  // Suggested: seats good enough on their own record (worthAdding) that would raise the share,
  // ranked by runners added per call (what each extra alert buys), then by the share reached.
  const additions: MixAddition[] = [];
  for (const id of ledger.froms.keys()) {
    const record = candidates.get(id);
    if (mix.includes(id) || !record || !worthAdding(record)) continue;
    const next = mixCounts(ledger, [...mix, id]);
    const nextPct = share(next.caught, next.runners);
    if (nextPct === null || next.caught <= caught || (pct !== null && nextPct <= pct)) continue;
    const adds = next.caught - caught;
    additions.push({
      id,
      caught: next.caught,
      runners: next.runners,
      pct: nextPct,
      adds,
      addsPerCall: Math.round((adds / record.calls) * 1000) / 1000,
      ...record,
    });
  }
  additions.sort((a, b) => b.addsPerCall - a.addsPerCall || b.pct - a.pct || a.id.localeCompare(b.id));
  return {
    runners,
    caught,
    pct,
    models: mix,
    since: from === Infinity ? null : new Date(from),
    members,
    additions: additions.slice(0, MIX_ADDITIONS),
  };
}

/**
 * A reader's whole feed scored together: the share of the runners their models (the Coverage
 * Meter's mix) and their switched-on filters caught between them. See feedCatch.
 */
export interface FeedCatch extends LiveCatch {
  /** Where the runners counted start; null when the feed has neither models nor filters. */
  since: Date | null;
  /** The runners the models caught (the Coverage Meter's count, over the same runners). */
  models: { count: number; caught: number };
  /** The runners the filters caught, and how many of those no model in the mix did. */
  filters: { count: number; caught: number; only: number };
  /** Only alerts both caught (Settings): `caught` is the runners a model AND a filter caught. */
  bothOnly: boolean;
}

/**
 * The Coverage Meter's rule (mixCatch) with the reader's filters added: a runner counts as caught
 * when any of their models called it at a winning moment or any of their filters alerted on it at
 * a winning moment (a clean 2x). Filters count from `filtersSince` (their alerts are read from
 * there), models from the earliest one's start; the runners are those since the earlier of the two.
 * A filter's winning token is a runner even if the market read missed it, as a seat's call is.
 * With `bothOnly` (the reader's feed shows only alerts both caught) a runner counts as caught only
 * when a model and a filter both caught it.
 */
export function feedCatch(
  ledger: CatchLedger,
  models: readonly string[],
  filters: { count: number; wins: readonly { token: string; at: Date }[]; since: Date },
  bothOnly = false,
): FeedCatch {
  const mix = [...new Set(models)].filter((m) => ledger.froms.has(m));
  let from = Infinity;
  for (const m of mix) from = Math.min(from, ledger.froms.get(m) ?? Infinity);
  if (filters.count > 0) from = Math.min(from, filters.since.getTime());
  const lastWin = new Map(ledger.lastWin);
  const byFilters = new Set<string>();
  for (const w of filters.wins) {
    byFilters.add(w.token);
    lastWin.set(w.token, Math.max(lastWin.get(w.token) ?? 0, w.at.getTime()));
  }
  let runners = 0;
  if (from !== Infinity) for (const at of lastWin.values()) if (at >= from) runners += 1;
  const byModels = new Set<string>();
  for (const m of mix) for (const t of ledger.caughtBy.get(m) ?? []) byModels.add(t);
  const any = bothOnly
    ? new Set([...byFilters].filter((t) => byModels.has(t)))
    : new Set([...byModels, ...byFilters]);
  let only = 0;
  for (const t of byFilters) if (!byModels.has(t)) only += 1;
  return {
    runners,
    caught: any.size,
    pct: runners > 0 ? round1((any.size / runners) * 100) : null,
    since: from === Infinity ? null : new Date(from),
    models: { count: mix.length, caught: byModels.size },
    filters: { count: filters.count, caught: byFilters.size, only },
    bothOnly,
  };
}

/**
 * The board's order: seasoned contestants before warming-up ones (as rankByComposite); within
 * the seasoned, highest lift over the market first (user decision 2026-10-09), those without one
 * after; the rest keep the composite order they come in. The default feed is still picked on the
 * composite score (champion.ts) - this orders the board, not the feed.
 */
export function rankByMarketLift<T extends { composite: CompositeScore; vsMarket: MarketLift | null }>(
  entries: T[],
): T[] {
  const ranked = rankByComposite(entries);
  const key = (e: T) => (e.composite.warmingUp ? null : (e.vsMarket?.lift ?? null));
  return ranked
    .map((entry, i) => ({ entry, i }))
    .sort((a, b) => {
      const wa = a.entry.composite.warmingUp ? 1 : 0;
      const wb = b.entry.composite.warmingUp ? 1 : 0;
      if (wa !== wb) return wa - wb;
      const la = key(a.entry);
      const lb = key(b.entry);
      if (la !== lb) {
        if (la === null) return 1;
        if (lb === null) return -1;
        return lb - la;
      }
      return a.i - b.i;
    })
    .map((x) => x.entry);
}
