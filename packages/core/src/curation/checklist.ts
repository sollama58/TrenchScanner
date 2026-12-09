import { HIGH_PRECISION_SHARE_BAND, type ChecklistSettings } from "./contestants.js";
import type { CallRecord } from "./leaderboard.js";
import { isWin } from "./labels.js";
import {
  distillRuleSet,
  examineRuleScores,
  rankRuleSet,
  type DerivedRuleSet,
  type RuleCondition,
} from "./rulesDistill.js";
import type { CandidateFeatureName } from "./features.js";
import {
  calibrateThresholdForPrecision,
  goalValue,
  precisionCurve,
  type EvalFold,
  type PrecisionCalibration,
  type PrecisionCurvePoint,
  type PrecisionTargets,
  type ScoredOutcome,
  type TrainingRow,
} from "./trainer.js";

/**
 * The checklist seats (user ask 2026-12-08: "perform a deep test and backtest of what explicit
 * rules work the best for each type"): a points table like the Rules seat's (rulesDistill.ts), but
 * fitted straight to the seat's own goal instead of to a model's picks. Each check is one input
 * against a round threshold ("5m buys at least 40 -> +22 points"); a coin's score is the points of
 * the checks it passes, and the seat calls past the cutoff its walk-forward exam earned.
 *
 * Backtest (notes/more-models-2026-12-08): 30 days of production rows, each test day 11-24..12-08
 * scored by a table fitted on the 14 days before it. A table fitted to its goal ranked as well as
 * the best trained seat on the cycle's decision moments and better on the fast path's - but only
 * with a table fitted to the fast path's own rows. A table fitted on the cycle's moments lost most
 * of its edge there (2x at the top 8%: 24.6% against 30.3%, base 19.8%), so each seat carries two
 * tables, one per population, each with its own cutoff.
 *
 * Fitting both: forward stagewise one-sided stumps (distillRuleSet) on each row's worth toward the
 * goal (goalValue; the return trimmed to RETURN_FIT_RANGE so a few +500% runners can't own the
 * fit). A rare goal (10x is about 1 moment in 100) gains little per check against the whole
 * spread, so a check is kept when it closes CHECKLIST_MIN_GAIN_SHARE of the starting gap, a fifth
 * of what the Rules copy needs.
 */

/** A check is kept when it closes at least this share of the starting gap (rulesDistill's is 0.005). */
export const CHECKLIST_MIN_GAIN_SHARE = 0.001;
/** The return goal's fit target is the return clamped to this range, in percent. */
export const RETURN_FIT_RANGE: readonly [number, number] = [-60, 150];
/**
 * A table's training rows end this long before the moments it is graded on: a row's label is
 * final 30 minutes after its anchor, so nothing a graded moment's own outcome wrote leaks in.
 */
export const CHECKLIST_EMBARGO_MS = 60 * 60_000;
/** Fewest rows a table is fitted on; fewer, and that fold or population sends nothing. */
export const CHECKLIST_MIN_FIT_ROWS = 500;
/** The fast path's exam: its rows are split into this many time slices, each after the first graded once. */
export const ENTRY_EXAM_SLICES = 4;

/** What a row is worth toward the checklist's goal, as the table is fitted to it. */
export function checklistTarget(row: TrainingRow, goal: ChecklistSettings["goal"]): number {
  if (goal === "return") {
    const [lo, hi] = RETURN_FIT_RANGE;
    return Math.min(hi, Math.max(lo, goalValue(row, "return")));
  }
  return goalValue(row, goal);
}

/** Fits one table to the rows' goal values; null when no check helps. */
export function fitChecklist(
  rows: readonly TrainingRow[],
  settings: Pick<ChecklistSettings, "goal" | "maxChecks">,
  featureNames: readonly CandidateFeatureName[],
): RuleCondition[] | null {
  if (rows.length < CHECKLIST_MIN_FIT_ROWS) return null;
  const targets = Float64Array.from(rows, (r) => checklistTarget(r, settings.goal));
  return distillRuleSet(rows, targets, featureNames, {
    maxConditions: settings.maxChecks,
    minGainShare: CHECKLIST_MIN_GAIN_SHARE,
  });
}

/** The seat's cutoff targets: its own share of moments, as a high-precision seat's. */
export function checklistTargets(base: PrecisionTargets, settings: ChecklistSettings): PrecisionTargets {
  return {
    ...base,
    targetShare: settings.cutoffShare,
    shareBand: HIGH_PRECISION_SHARE_BAND,
    minSupportShare: 0,
    coverageTolerance: 0,
  };
}

const before = (rows: readonly TrainingRow[], at: number) =>
  rows.filter((r) => r.anchorAt.getTime() < at - CHECKLIST_EMBARGO_MS);

function asSet(conditions: RuleCondition[], settings: ChecklistSettings, derivedAt: string): DerivedRuleSet {
  return {
    conditions,
    teacher: { contestant: `goal:${settings.goal}`, name: settings.learnedFrom },
    derivedAt,
    agreementPct: null,
  };
}

function scored(row: TrainingRow, probability: number): ScoredOutcome {
  return {
    probability,
    labelValue: row.labelValue,
    ...(row.runPeakMultiple !== undefined ? { runPeakMultiple: row.runPeakMultiple } : {}),
    ...(row.hit10x !== undefined ? { hit10x: row.hit10x } : {}),
    tokenId: row.tokenId,
    anchorAt: row.anchorAt,
  };
}

/** How the calls past a cutoff did on rows the table never saw: what the run log reports. */
export interface ChecklistTally {
  calls: number;
  wins: number;
  /** Calls that reached the seat's goal (2x, 4x, 10x) or, for the return goal, made money. */
  goals: number;
  /** Mean return a call under the exit plan (TrainingRow.returnPct where known), percent; null with none. */
  meanReturnPct: number | null;
}

function tally(
  rows: readonly TrainingRow[],
  scores: readonly (number | null)[],
  cutoff: number,
  goal: ChecklistSettings["goal"],
): ChecklistTally {
  const t: ChecklistTally = { calls: 0, wins: 0, goals: 0, meanReturnPct: null };
  let sum = 0;
  let known = 0;
  rows.forEach((row, i) => {
    const s = scores[i];
    if (s === null || s === undefined || s < cutoff) return;
    t.calls += 1;
    if (isWin(row)) t.wins += 1;
    if (goal === "return" ? checklistTarget(row, goal) > 0 : goalValue(row, goal) >= 1) t.goals += 1;
    if (row.returnPct !== undefined && Number.isFinite(row.returnPct)) {
      sum += row.returnPct;
      known += 1;
    }
  });
  t.meanReturnPct = known > 0 ? sum / known : null;
  return t;
}

/** The share of the scored rows at or above a cutoff (null scores never pass). */
function shareAtOrAbove(scores: readonly (number | null)[], cutoff: number): number {
  if (scores.length === 0) return 0;
  let k = 0;
  for (const s of scores) if (s !== null && s >= cutoff) k += 1;
  return k / scores.length;
}

/**
 * The shipped table's cutoff: the score its top `share` of the rows reach. The exam's cutoff is
 * in the fold tables' points, and each table adds its points up differently, so what carries over
 * to the shipped table is the share of moments the exam's cutoff called, not the number.
 */
export function cutoffAtShare(scores: readonly number[], share: number): number | null {
  const passing = scores.filter((s) => s > 0).sort((a, b) => b - a);
  if (passing.length === 0 || share <= 0) return null;
  const k = Math.max(1, Math.round(share * scores.length));
  return passing[Math.min(passing.length, k) - 1]!;
}

export interface ChecklistTable {
  set: DerivedRuleSet;
  /**
   * The points (ties broken as rankRuleSet does) a coin needs to be called under the shipped
   * table: its score at the share of moments the exam's cutoff called (cutoffAtShare).
   */
  rankCutoff: number;
  /** The walk-forward calls past that cutoff. */
  tally: ChecklistTally;
}

export interface ChecklistExam {
  /** The cycle's decision moments: null when no table found anywhere to call. */
  event:
    | (ChecklistTable & {
        record: CallRecord;
        calibration: PrecisionCalibration;
        curve: PrecisionCurvePoint[];
      })
    | null;
  /** The fast path's moments: null without enough of its rows, or with no table that calls. */
  entry: ChecklistTable | null;
}

export interface ChecklistExamInput {
  settings: ChecklistSettings;
  /** Every decision row of the run the cycle's table may fit on (event rows), any order. */
  fitRows: readonly TrainingRow[];
  /** The exam's decision moments, fold after fold, and the folds (the learners' walk-forward). */
  reference: readonly TrainingRow[];
  folds: readonly EvalFold[];
  /** The fast path's decision rows ("entry"), any order. */
  entryRows: readonly TrainingRow[];
  featureNames: readonly CandidateFeatureName[];
  targets: PrecisionTargets;
  cooldownHours: number;
  targetPerHour: number;
  now: Date;
}

/**
 * Sits a checklist seat's exam and fits the tables it ships. The cycle's table is examined the
 * way the Rules seat is (examineRuleScores: each fold's calls clear the cutoff the other folds'
 * calls set, then the pace budget and cooldown), except that each fold is scored by a table
 * fitted only on rows anchored before that fold opened - the goal's outcomes are the target here,
 * so a table fitted on the whole window would be graded on rows it learned. The shipped table is
 * fitted on every row and sent at the same share of moments the cutoff the out-of-sample calls
 * earned passed (cutoffAtShare). The fast path's
 * table: its rows in ENTRY_EXAM_SLICES time slices, each after the first scored by a table fitted
 * on the slices before it, the cutoff calibrated on those scores.
 */
export function examineChecklist(input: ChecklistExamInput): ChecklistExam {
  const { settings, targets } = input;
  const seatTargets = checklistTargets(targets, settings);
  const cooldown = { cooldownMs: input.cooldownHours * 3_600_000 };
  const derivedAt = input.now.toISOString();

  // The cycle's moments.
  let event: ChecklistExam["event"] = null;
  const shipped = fitChecklist(input.fitRows, settings, input.featureNames);
  if (shipped && input.reference.length > 0) {
    const scores: (number | null)[] = [];
    let start = 0;
    for (const fold of input.folds) {
      const size = fold.decisionRows ?? 0;
      const table = fitChecklist(
        before(input.fitRows, Date.parse(fold.testFrom)),
        settings,
        input.featureNames,
      );
      for (let i = start; i < start + size; i++) {
        const s = table ? rankRuleSet({ conditions: table }, input.reference[i]!.features) : 0;
        scores.push(s > 0 ? s : null);
      }
      start += size;
    }
    const exam = examineRuleScores(input.reference, input.folds, scores, {
      targets: seatTargets,
      cooldownHours: input.cooldownHours,
      targetPerHour: input.targetPerHour,
    });
    if (exam !== null) {
      const calibration = calibrateThresholdForPrecision(exam.outOfSample, seatTargets, cooldown);
      const rankCutoff =
        calibration.threshold === null
          ? null
          : cutoffAtShare(
              input.reference.map((r) => rankRuleSet({ conditions: shipped }, r.features)),
              shareAtOrAbove(scores, calibration.threshold),
            );
      if (calibration.threshold !== null && rankCutoff !== null) {
        event = {
          set: asSet(shipped, settings, derivedAt),
          rankCutoff,
          tally: tally(input.reference, scores, calibration.threshold, settings.goal),
          record: exam.record,
          calibration,
          curve: precisionCurve(exam.outOfSample),
        };
      }
    }
  }

  // The fast path's moments.
  let entry: ChecklistTable | null = null;
  const entryRows = [...input.entryRows].sort((a, b) => a.anchorAt.getTime() - b.anchorAt.getTime());
  const entryShipped = fitChecklist(entryRows, settings, input.featureNames);
  if (entryShipped && entryRows.length >= CHECKLIST_MIN_FIT_ROWS) {
    const first = entryRows[0]!.anchorAt.getTime();
    const span = entryRows[entryRows.length - 1]!.anchorAt.getTime() - first;
    const graded: TrainingRow[] = [];
    const scores: (number | null)[] = [];
    for (let k = 1; k < ENTRY_EXAM_SLICES; k++) {
      const from = first + (span * k) / ENTRY_EXAM_SLICES;
      const to = k === ENTRY_EXAM_SLICES - 1 ? Infinity : first + (span * (k + 1)) / ENTRY_EXAM_SLICES;
      const table = fitChecklist(before(entryRows, from), settings, input.featureNames);
      if (!table) continue;
      for (const row of entryRows) {
        const t = row.anchorAt.getTime();
        if (t < from || t >= to) continue;
        const s = rankRuleSet({ conditions: table }, row.features);
        graded.push(row);
        scores.push(s > 0 ? s : null);
      }
    }
    const outOfSample = graded.flatMap((row, i) => (scores[i] === null ? [] : [scored(row, scores[i]!)]));
    const cutoff = calibrateThresholdForPrecision(outOfSample, seatTargets, cooldown).threshold;
    const rankCutoff =
      cutoff === null
        ? null
        : cutoffAtShare(
            graded.map((r) => rankRuleSet({ conditions: entryShipped }, r.features)),
            shareAtOrAbove(scores, cutoff),
          );
    if (cutoff !== null && rankCutoff !== null) {
      entry = {
        set: asSet(entryShipped, settings, derivedAt),
        rankCutoff,
        tally: tally(graded, scores, cutoff, settings.goal),
      };
    }
  }
  return { event, entry };
}

/** A tally in a few words for the run log: "41 calls, 2x 24%, 4x 7%". */
export function describeTally(t: ChecklistTally, goal: ChecklistSettings["goal"]): string {
  if (t.calls === 0) return "no calls";
  const pct = (k: number) => `${Math.round((100 * k) / t.calls)}%`;
  const parts = [`${t.calls} calls`, `2x ${pct(t.wins)}`];
  if (goal === "4x" || goal === "10x") parts.push(`${goal} ${pct(t.goals)}`);
  if (t.meanReturnPct !== null)
    parts.push(`${t.meanReturnPct >= 0 ? "+" : ""}${t.meanReturnPct.toFixed(1)}% a call`);
  return parts.join(", ");
}
