import type { McapBand } from "./curator.js";
import {
  calibrateThresholdForPrecision,
  confidenceRanks,
  ranksAgainst,
  precisionCurve,
  probabilityAtRank,
  trainCuratorModel,
  goalValue,
  tenXSitOutReason,
  type SeatGoal,
  walkForwardEvaluate,
  decidePromotion,
  splitNewestUtcDay,
  filledRowsByInput,
  topShareRecord,
  MIN_ROWS_PER_INPUT,
  MIN_FOLD_EMISSIONS_TO_WIN,
  type PromotionGate,
  type CuratorLearner,
  type PrecisionCalibration,
  type PrecisionCurvePoint,
  type PrecisionTargets,
  type PromotionVerdict,
  type ServedCuratorExtras,
  type TrainedCuratorParams,
  type TrainingRow,
  type UnthresholdedCuratorParams,
  type WalkForwardResult,
  type ExamPopulation,
  type EvalFold,
  type TrainingWeightByAge,
  trainingWeightByAge,
  type ScoredOutcome,
  scoreCandidateWithModel,
  wilsonLowerBound,
  isDecisionRow,
} from "./trainer.js";
import {
  CANDIDATE_FEATURE_NAMES,
  MARKET_LEARNER_FEATURE_NAMES,
  withCurrentNarrativeTiming,
} from "./features.js";
import {
  CONSENSUS_CONTESTANT,
  HIGH_PRECISION_SHARE_BAND,
  hasOwnPopulation,
  isChecklist,
  isTraderMember,
  RULES_CONTESTANT,
  TRADER_CONTESTANT,
  TRADER_CUTOFF_SHARE,
  type ContestantSpec,
  type CuratorRecipe,
} from "./contestants.js";
import { emptyRecord, recordScore, type CallRecord } from "./leaderboard.js";
import type { Challenger, Replacement, ShareMoment } from "./evolution.js";
import { quantileTable, trainStackedCurator, type StackedCuratorParams } from "./stacking.js";
import { trainBlendCurator, type BlendCuratorParams } from "./blend.js";
import { trainAgreementCurator, type AgreementCuratorParams, type AgreementCurvePoint } from "./agreement.js";
import { trainTopSliceCurator, type TopSliceCuratorParams } from "./topSlice.js";
import { chooseCombinerMembers, memberCandidate, type MemberCandidate } from "./combinerMembers.js";
import { buildCalibration } from "./calibration.js";
import { runDoublings, isWin } from "./labels.js";
import { featureHealthReport, type FeatureReport } from "./featureReport.js";
import { featureOnset, type HeldFeature } from "./featureOnset.js";
import {
  describeRuleSet,
  distillRuleSet,
  examineRuleScores,
  scoreRuleSet,
  rankRuleSet,
  teacherAgreementPct,
  type DerivedRuleSet,
} from "./rulesDistill.js";
import { HAND_TUNED_RULE_LINES } from "./curator.js";
import { checklistTargets, describeTally, examineChecklist } from "./checklist.js";
import {
  gateCriteriaUncheckedOffline,
  gateInputOnsets,
  passesModelGateOnFeatures,
  seatConsiders,
  unrecordedGateInputs,
  type ModelGates,
} from "./modelGate.js";

/**
 * One training run, minus the IO: examine every enabled model family on the same walk-forward
 * exam, keep the one with the better out-of-sample hit-rate record, train it on the full window
 * and set its cutoff. The worker's curatorTrainingJob loads the rows and stores the result;
 * scripts/compareLearners.ts runs the very same function on synthetic data.
 */

/**
 * The threshold a model gets when its exam had no evidence to set a cutoff from (no cutoff with
 * minSupport calls): above any probability either family can produce, so it sends nothing. Such
 * a model is never promoted, so this only ever applies to a shadow candidate. A finite number on
 * purpose - params are stored as JSON, and Infinity would round-trip as null.
 */
export const NEVER_EMIT_THRESHOLD = 1.01;

export interface CuratorTrainingConfig {
  targets: PrecisionTargets;
  targetPerHour: number;
  heuristicMinScore: number;
  mcapBand?: McapBand;
  minRowsToPromote: number;
  recencyHalfLifeDays?: number;
  cooldownHours: number;
  heuristicPrecisionGate: boolean;
  /** Families to examine, in order of preference when their records tie. */
  learners: readonly CuratorLearner[];
  /** Weight multiplier for legacy-rule rows in training (env CURATOR_LEGACY_LABEL_WEIGHT). */
  legacyLabelWeight?: number;
  /** Extra training weight per doubling a winner ran past 2x (env CURATOR_RUN_WEIGHT_PER_DOUBLING). */
  runWeightPerDoubling?: number;
  /** Fewest wins a judged exam fold must hold (env CURATOR_EXAM_MIN_FOLD_WINS). */
  minTestWins?: number;
  /** The share of decision moments, newest first, the exam grades (env CURATOR_EXAM_SHARE). Default 0.5. */
  examShare?: number;
  /**
   * The confidence rank above which a call is tiered "high conviction" (env
   * CURATED_HIGH_CONVICTION_RANK): 0.995 = the top half-percent of decision moments. Omitted =
   * no tiering.
   */
  highConvictionRank?: number;
  /** How far back the recent-calls calibration looks (env CURATOR_CALIBRATION_WINDOW_DAYS). Omitted = all of them. */
  calibrationWindowDays?: number;
  /**
   * Hold back inputs too new (or too lately dead) to train on - see curation/featureOnset.ts
   * (env CURATOR_FEATURE_ONSET_GUARD). Omitted = off.
   */
  featureOnsetGuard?: boolean;
  /**
   * Missing risk, holder count, or holder growth fails a gate that reads it (env
   * SAFETY_UNKNOWN_RISK_FAILS). Omitted = off, matching live.
   */
  unknownRiskFails?: boolean;
  /**
   * Refuse a fit that beats the heuristic only on the days it was selected on. The newest UTC
   * day is held out of the exam; the fit must beat the serving champion there, and every input
   * it reads must be filled on MIN_ROWS_PER_INPUT rows (env CURATOR_CHAMPION_HOLDOUT_GATE).
   * Omitted = off, which is what shipped.
   */
  championHoldoutGate?: boolean;
  /**
   * The serving champion's scoring params, for the held-out day. Null or omitted: there is no
   * scored champion to beat. Only read when championHoldoutGate is on.
   */
  servingChampionParams?: UnthresholdedCuratorParams | null;
  /**
   * The training window's start (the rows were loaded from it). The onset guard judges coverage
   * from there or from the first row on the current label rule, whichever is later. Omitted =
   * from the first current-rule row.
   */
  windowStart?: Date;
}

/** How one family did in this run's exam - stored for every family, shipped or not. */
export interface FamilyResult {
  learner: CuratorLearner;
  verdict: PromotionVerdict;
  /** Its hit-rate cutoff in confidence-rank units, with the record behind it. */
  precisionCalibration: PrecisionCalibration;
}

/** What the training job stores as CuratorModel.evalMetrics: the exam plus the hit-rate evidence. */
export interface StoredEvalMetrics {
  folds: WalkForwardResult["folds"];
  verdict: WalkForwardResult["verdict"];
  targets: PrecisionTargets;
  /** The family that shipped. Absent on rows from before families existed (logistic). */
  learner?: CuratorLearner;
  /** Every family's exam result, the shipped one included. */
  familyComparison?: FamilyResult[];
  /**
   * The model's hit-rate cutoff in CONFIDENCE-RANK units (share of decision moments scored lower
   * - see WalkForwardResult.outOfSampleRanks), with the hit rate it earned out of sample. The
   * shipped model's probability cutoff translated from it is params.threshold.
   */
  precisionCalibration: PrecisionCalibration;
  /** The model's hit-rate curve, also in rank units. */
  precisionCurve: PrecisionCurvePoint[];
  /**
   * The heuristic's hit-rate cutoff, in rank-score units - see heuristicCutoff in curatedAlerts.ts.
   * Absent when the exam had too few heuristic calls to judge any cutoff.
   */
  heuristicCalibration?: PrecisionCalibration;
  heuristicPrecisionCurve: PrecisionCurvePoint[];
  /** The contestant this row belongs to (contest runs only). */
  contestant?: string;
  /** The Rules seat only: which rules it runs and why (see RulesInUse). */
  rulesInUse?: RulesInUse;
  /** The name it trained under - an evolving seat's name changes with its recipe. */
  contestantName?: string;
  /** The exam's governed call record - what the leaderboard scores before live calls exist. */
  exam?: CallRecord;
  /**
   * The share of the exam's reference rows (every decision moment it graded) that doubled: the
   * pass mark's exam lift is exam.wins / exam.graded over it (passMark.ts). Absent before 2026-11-11.
   */
  examReferenceWinRate?: number;
  /**
   * The high-conviction tier's rank cutoff and its out-of-sample record, when tiering is on.
   * `earned` (absent on older rows = earned) says whether that record out-scored the model's
   * cutoff record, which is what it takes for the shipped model to tier any call "high" (user
   * decision 2026-10-06): the tier claims more than the cutoff, so it has to show more.
   */
  highConviction?: { rank: number; record: CallRecord; earned?: boolean; cutoffRecord?: CallRecord };
  /** How many recent out-of-sample calls the calibration table was fitted on (0 = no table). */
  calibrationCalls?: number;
  /** Per-feature null rates and decile lifts over the rows this run's exam graded. */
  featureReport?: FeatureReport;
  /** Inputs this run held back as too new (or lately dead) to train on - see featureOnset.ts. */
  heldFeatures?: HeldFeature[];
  /**
   * Gated seats only (ContestantSpec.gate): the gate, the run's rows it let through of all of them,
   * and the criteria a stored row can't be checked against (gateCriteriaUncheckedOffline).
   */
  gate?: { id: string; rows: number; of: number; uncheckedOffline: string[] };
  /** Which decision moments the exam graded (event rows alone, or with pseudo-events) - see ExamPopulation. */
  examPopulation?: ExamPopulation;
  /** The Agreement seat only: out-of-sample win rate by how many learners called (curation/agreement.ts). */
  agreementCurve?: AgreementCurvePoint[];
  /**
   * Learner seats: how far this seat's fit leaned toward the present - the share of its training
   * weight (under its own recency half-life) carried by the newest 1, 3 and 7 days of rows,
   * against the share of rows (trainingWeightByAge in trainer.ts). Absent on older rows.
   */
  trainingWeightByAge?: TrainingWeightByAge;
}

export interface CuratorTrainingOutcome {
  params: TrainedCuratorParams;
  metrics: StoredEvalMetrics;
  /** The chosen family's exam (for logging and offline scripts). */
  evaluation: WalkForwardResult;
}

/**
 * Picks the family to ship from the exam results, best first:
 *  1. one whose cutoff met the targets beats one whose cutoff is a best-effort miss;
 *  2. then one whose exam earned promotion (it beat the heuristic fold by fold);
 *  3. when both met the targets, the one whose cutoff sends more alerts - more of them is
 *     strictly more tradeable calls;
 *  4. then the higher 2x rate at the cutoff (when neither met the targets: the closer miss);
 *  5. then the earlier family in the configured order (logistic first: simpler, so it keeps the
 *     job on an exact tie).
 * Choosing between two families on the same evidence is itself a (small) best-of-two search;
 * the leave-one-fold-out grading inside the exam is what keeps that honest.
 */
export function pickCuratorFamily(results: FamilyResult[]): number {
  let best = 0;
  const key = (r: FamilyResult) => [
    r.precisionCalibration.meetsTargets === true ? 1 : 0,
    r.verdict.promote ? 1 : 0,
    r.precisionCalibration.meetsTargets === true ? r.precisionCalibration.support : 0,
    r.precisionCalibration.winRatePct ?? -1,
  ];
  for (let i = 1; i < results.length; i++) {
    const a = key(results[i]!);
    const b = key(results[best]!);
    for (let k = 0; k < a.length; k++) {
      if (a[k]! !== b[k]!) {
        if (a[k]! > b[k]!) best = i;
        break;
      }
    }
  }
  return best;
}

/** One model recipe's exam and its deployable model - the shared core of every training run. */
interface RecipeExam {
  evaluation: WalkForwardResult;
  result: FamilyResult;
  trained: UnthresholdedCuratorParams;
  /** The shipped model's probability cutoff, or null when the exam could not set one. */
  deployedThreshold: number | null;
  /** The high-conviction line and the calibration table - see ServedCuratorExtras. */
  extras: ServedCuratorExtras;
  /** The high-conviction tier's out-of-sample record, when tiering is on. */
  highConviction: StoredEvalMetrics["highConviction"];
  /**
   * The shipped model's served scale over the reference rows: ascending, NOT aligned with them
   * (see servedScale). What the calibration table and the combiners' member tables read.
   */
  servedProbabilities: Float64Array;
}

/** The out-of-sample record of every call at or above a rank cutoff, cooldown replayed. */
function recordAbove(calls: ScoredOutcome[], rankCutoff: number, cooldownMs: number): CallRecord {
  const record: CallRecord = { ...emptyRecord(), tenX: 0, tenXGraded: 0 };
  const above = calls.filter((c) => c.probability >= rankCutoff);
  const byTime = [...above].sort((a, b) => (a.anchorAt?.getTime() ?? 0) - (b.anchorAt?.getTime() ?? 0));
  const lastSent = new Map<string, number>();
  for (const c of byTime) {
    if (c.tokenId !== undefined && c.anchorAt !== undefined) {
      const t = c.anchorAt.getTime();
      const last = lastSent.get(c.tokenId);
      if (last !== undefined && t - last < cooldownMs) continue;
      lastSent.set(c.tokenId, t);
    }
    record.calls += 1;
    record.graded += 1;
    if (isWin(c)) record.wins += 1;
    if (c.labelValue >= Math.log2(4)) record.goals += 1;
    if (c.hit10x === true) record.tenX! += 1;
    if (c.labelValue <= 0 || c.hit10x !== undefined) record.tenXGraded! += 1;
    record.sumLabel += c.labelValue;
    record.sumRun = (record.sumRun ?? 0) + runDoublings(c);
    if (c.returnPct !== undefined) {
      record.simCalls = (record.simCalls ?? 0) + 1;
      record.sumSimReturnPct = (record.sumSimReturnPct ?? 0) + c.returnPct;
    }
  }
  return record;
}

/**
 * What ships beside a model's cutoff: the cutoff's own rank (cutoffRank, which the worker reads on
 * live scores - curation/liveScale.ts), the high-conviction line (the probability at
 * cfg.highConvictionRank over the reference rows, the same way the cutoff is translated) and the
 * calibration table fitted on the newest out-of-sample calls (curation/calibration.ts).
 *
 * The line ships only when the tier EARNED it: its out-of-sample record (the calls at or above
 * the high-conviction rank) out-scores the cutoff record (the calls at or above `cutoff`, in the
 * same units as outOfSampleRanks). In production the top half-percent by rank doubled at 10.6%
 * against 18.5% for standard calls over 2026-10-03..06 - the very top of a model's range is
 * where extreme inputs live, not its best calls - so a tier that hasn't shown it beats the cutoff
 * is not shown at all (user decision 2026-10-06). Both records are still stored.
 */
function servedExtras(
  cfg: Pick<
    CuratorTrainingConfig,
    "highConvictionRank" | "calibrationWindowDays" | "cooldownHours" | "targets"
  >,
  outOfSampleRanks: ScoredOutcome[],
  servedProbabilities: ArrayLike<number>,
  translate: (rank: number) => number | null,
  cutoff: number | null,
): { extras: ServedCuratorExtras; highConviction: StoredEvalMetrics["highConviction"] } {
  const extras: ServedCuratorExtras = {};
  if (cutoff !== null) extras.cutoffRank = cutoff;
  let highConviction: StoredEvalMetrics["highConviction"];
  if (cfg.highConvictionRank !== undefined && outOfSampleRanks.length > 0) {
    const cooldownMs = cfg.cooldownHours * 3_600_000;
    const record = recordAbove(outOfSampleRanks, cfg.highConvictionRank, cooldownMs);
    const cutoffRecord = cutoff === null ? undefined : recordAbove(outOfSampleRanks, cutoff, cooldownMs);
    const earned =
      cutoffRecord !== undefined &&
      record.graded > 0 &&
      (recordScore(record, cfg.targets) ?? 0) > (recordScore(cutoffRecord, cfg.targets) ?? 0);
    const threshold = earned ? translate(cfg.highConvictionRank) : null;
    if (threshold !== null) extras.highConvictionThreshold = threshold;
    highConviction = {
      rank: cfg.highConvictionRank,
      record,
      earned,
      ...(cutoffRecord ? { cutoffRecord } : {}),
    };
  }
  const calibration = buildCalibration(
    outOfSampleRanks,
    quantileTable(servedProbabilities),
    (cfg.calibrationWindowDays ?? Infinity) * 86_400_000,
  );
  if (calibration) extras.calibration = calibration;
  return { extras, highConviction };
}

/**
 * The inputs a run may train on: everything, or with the onset guard on, everything except
 * inputs too new (or lately dead) - see curation/featureOnset.ts.
 */
function runFeatures(
  rows: TrainingRow[],
  cfg: Pick<CuratorTrainingConfig, "featureOnsetGuard" | "examShare" | "windowStart">,
): { usable: ReadonlySet<string> | null; held: HeldFeature[] } {
  if (!cfg.featureOnsetGuard) return { usable: null, held: [] };
  // The reference span is the exam's: the rows the cutoffs are set on.
  const { usable, held } = featureOnset(rows, CANDIDATE_FEATURE_NAMES, cfg.examShare, cfg.windowStart);
  return { usable: new Set(usable), held };
}

/** A recipe narrowed to the run's usable inputs; one left with none keeps its own list. */
function narrowRecipe(recipe: CuratorRecipe, usable: ReadonlySet<string> | null): CuratorRecipe {
  if (usable === null) return recipe;
  const wanted = recipe.featureNames ?? MARKET_LEARNER_FEATURE_NAMES;
  const kept = wanted.filter((f) => usable.has(f));
  if (kept.length === wanted.length || kept.length === 0) return recipe;
  return { ...recipe, featureNames: kept };
}

/**
 * The shipped model's probabilities over the reference rows, each scored by a model that never
 * trained on that row's token. The shipped model trains on the whole window, reference rows
 * included, so its own scores there are in-sample: a tree model has memorized those rows, and a
 * rank cutoff translated on them lands on a different share of new tokens than the exam
 * graded (2026-10-06: tree seats called 1.4-3.2x their exam's volume live, and read 2-5 points
 * lower). Cross-fitted instead: the reference tokens split in two, the recipe trains twice on
 * everything but one half's tokens and scores that half - the same scale as the shipped model
 * (same recipe, ~98% the same rows), seen the way it sees a live token. Two extra fits per
 * recipe; a half that can't be fitted (too few rows) keeps the in-sample scores.
 */
async function crossFittedProbabilities(
  rows: TrainingRow[],
  reference: TrainingRow[],
  shipped: UnthresholdedCuratorParams,
  train: (rows: TrainingRow[]) => Promise<UnthresholdedCuratorParams>,
): Promise<Float64Array> {
  const out = Float64Array.from(reference, (r) => scoreCandidateWithModel(shipped, r.features));
  if (reference.length < 2) return out;
  // Tokens alternate between halves in order of first appearance; a row with no token is its own.
  const half = new Map<string, number>();
  const rowHalf = reference.map((r, i) => {
    if (r.tokenId === undefined) return i % 2;
    let h = half.get(r.tokenId);
    if (h === undefined) {
      h = half.size % 2;
      half.set(r.tokenId, h);
    }
    return h;
  });
  for (const h of [0, 1]) {
    const held = new Set<TrainingRow>();
    for (let i = 0; i < reference.length; i++) if (rowHalf[i] === h) held.add(reference[i]!);
    if (held.size === 0) continue;
    const trainRows = rows.filter(
      (r) => !held.has(r) && (r.tokenId === undefined || half.get(r.tokenId) !== h),
    );
    if (trainRows.length < MIN_CROSS_FIT_ROWS) continue;
    const model = await train(trainRows);
    for (let i = 0; i < reference.length; i++) {
      if (rowHalf[i] === h) out[i] = scoreCandidateWithModel(model, reference[i]!.features);
    }
  }
  return out;
}

/**
 * Rank cutoffs (the served cutoff, the high-conviction line) as probabilities on the shipped
 * model's scale: the rank translated on its cross-fitted scores, raised to where the shipped
 * model itself puts that rank on the reference rows when that is higher. The cross-fit halves
 * are meant to share the shipped model's scale, and for plain trees they do (in-sample, the
 * shipped model passes fewer reference rows than the exam's share, so the cross-fitted cutoff
 * stands). For some shapes they don't: a two-stage or ranking model refitted on a half can score
 * a whole group of rows (brand-new coins with no price path) well below where the shipped model
 * does. The cutoff then sits under that group and the model calls all of it live. Seen
 * 2026-10-09: Survivor's 10:16 run passed 28% of its own reference rows at a cutoff meant for
 * 2.6%, and called 51 coins in two hours against about 4 expected; Ranker's 16:06 run passed 15%
 * against 3.5% and called 13 coins on one tied score. Replayed on production rows (five runs
 * 10-08 20:11 to 10-09 10:16; Trees, Deep Trees, Survivor, Ranker, Runner), the raised cutoff took
 * the next two hours' calls from 193 (38 doubled, 19.7%) to 92 (26 doubled, 28.3%), with Trees
 * and Deep Trees unchanged (notes/runner-target-2026-10-09.md).
 */
export function servedTranslate(
  shipped: UnthresholdedCuratorParams,
  reference: readonly TrainingRow[],
  crossFitted: ArrayLike<number>,
): (rank: number) => number | null {
  const inSample = reference.map((r) => scoreCandidateWithModel(shipped, r.features));
  return (rank) => {
    const fitted = probabilityAtRank(crossFitted, rank);
    const own = probabilityAtRank(inSample, rank);
    if (fitted === null) return own;
    return own === null ? fitted : Math.max(fitted, own);
  };
}

/**
 * The scale servedTranslate puts the cutoffs on, as a distribution: at every rank the higher of
 * the cross-fitted and in-sample scores (both sorted ascending, so it is no row's own score).
 * The card's calibration and the combiners' member tables read a live probability's rank on
 * this, so a model's calls land at the rank its cutoff was set at. On the cross-fitted scale
 * alone, a group the shipped model scores far above its halves (Survivor's and Ranker's brand-new
 * coins) reads near the top: the combiners counted those as member calls far more often than in
 * their exams, and the cards read high (live, Survivor's alerts claimed 27.4% and hit 20.8%).
 */
export function servedScale(
  shipped: UnthresholdedCuratorParams,
  reference: readonly TrainingRow[],
  crossFitted: ArrayLike<number>,
): Float64Array {
  const own = Float64Array.from(reference, (r) => scoreCandidateWithModel(shipped, r.features)).sort();
  return Float64Array.from(crossFitted)
    .sort()
    .map((p, i) => Math.max(p, own[i]!));
}

/** Fewer training rows than this and a cross-fit half keeps the shipped model's own scores. */
const MIN_CROSS_FIT_ROWS = 300;

/**
 * A recipe's walk-forward exam, before anything ships: the folds, the out-of-sample record and
 * its rank cutoff. Everything a challenger is judged on lives here (see shipRecipe).
 */
interface RecipeTrial {
  /** The recipe as examined - narrowed to the run's usable inputs. */
  recipe: CuratorRecipe;
  recencyHalfLifeDays: number | undefined;
  evaluation: WalkForwardResult;
  precisionCalibration: PrecisionCalibration;
}

async function sitRecipeExam(
  rows: TrainingRow[],
  cfg: Omit<CuratorTrainingConfig, "learners">,
  wholeRecipe: CuratorRecipe,
  usable: ReadonlySet<string> | null,
): Promise<RecipeTrial> {
  const recipe = narrowRecipe(wholeRecipe, usable);
  const cooldown = { cooldownMs: cfg.cooldownHours * 3_600_000 };
  // A high-precision seat is examined and calibrated at its own share of moments
  // (CuratorRecipe.cutoffShare), with no share floor or coverage tolerance pulling it looser;
  // it is still scored against the field's targets.
  const targets: PrecisionTargets =
    recipe.cutoffShare !== undefined
      ? {
          ...cfg.targets,
          targetShare: recipe.cutoffShare,
          shareBand: HIGH_PRECISION_SHARE_BAND,
          minSupportShare: 0,
          coverageTolerance: 0,
        }
      : cfg.targets;
  const recencyHalfLifeDays = recipe.recencyHalfLifeDays ?? cfg.recencyHalfLifeDays;
  // The champion-holdout gate (off by default) keeps the newest UTC day out of the exam, so a
  // fold win cannot be the only evidence. The shipped model is still fit on the full window later.
  const split = cfg.championHoldoutGate === true ? splitNewestUtcDay(rows) : { fit: rows, holdout: [] };
  const examRows = split.holdout.length > 0 ? split.fit : rows;
  const evaluation = await walkForwardEvaluate(examRows, {
    targetPerHour: cfg.targetPerHour,
    heuristicMinScore: cfg.heuristicMinScore,
    // Emission enforces the band before either curator runs (see maybeEmitCuratedAlert), so
    // the exam has to as well - otherwise it grades emissions production never makes.
    mcapBand: cfg.mcapBand,
    minRowsToPromote: cfg.minRowsToPromote,
    recencyHalfLifeDays,
    // Graded and calibrated on event rows only - the moments live curators actually decide on.
    decisionRowsOnly: true,
    cooldownHours: cfg.cooldownHours,
    // Both sides are graded at the hit-rate cutoffs production holds them to, not at a pace.
    targets,
    heuristicTargets: cfg.targets,
    heuristicPrecisionGate: cfg.heuristicPrecisionGate,
    learner: recipe.learner,
    featureNames: recipe.featureNames,
    boosting: recipe.boosting,
    forest: recipe.forest,
    twoStage: recipe.twoStage,
    narrativeBlend: recipe.narrativeBlend,
    narrativeLed: recipe.narrativeLed,
    legacyLabelWeight: cfg.legacyLabelWeight,
    runWeightPerDoubling: cfg.runWeightPerDoubling,
    goal: recipe.goal,
    minTestWins: cfg.minTestWins,
    examShare: cfg.examShare,
  });
  if (cfg.championHoldoutGate === true && evaluation.verdict.promote) {
    const names = recipe.featureNames ?? MARKET_LEARNER_FEATURE_NAMES;
    const fills = filledRowsByInput(examRows, names);
    const minFilledRows = fills.reduce((min, row) => Math.min(min, row.filled), Number.POSITIVE_INFINITY);
    const gate: PromotionGate = {
      minFilledRows: Number.isFinite(minFilledRows) ? minFilledRows : 0,
      minRowsPerInput: MIN_ROWS_PER_INPUT,
      shortInputs: fills.filter((row) => row.filled < MIN_ROWS_PER_INPUT).length,
    };
    if (split.holdout.length > 0) {
      const day = split.holdout.filter((row) => isDecisionRow(row, cfg.mcapBand));
      const judged = day.length > 0 ? day : split.holdout;
      const take = Math.max(MIN_FOLD_EMISSIONS_TO_WIN, Math.round(cfg.targetPerHour * 24));
      const labels = judged.map((row) => row.labelValue);
      const scoreSide = (params: UnthresholdedCuratorParams | null): number[] | null => {
        if (params === null) return null;
        try {
          return judged.map((row) => scoreCandidateWithModel(params, row.features));
        } catch {
          return null;
        }
      };
      let candidateScores: number[] | null;
      try {
        const candidate = await trainCuratorModel(examRows, {
          recencyHalfLifeDays,
          learner: recipe.learner,
          featureNames: recipe.featureNames,
          boosting: recipe.boosting,
          forest: recipe.forest,
          twoStage: recipe.twoStage,
          narrativeBlend: recipe.narrativeBlend,
          narrativeLed: recipe.narrativeLed,
          legacyLabelWeight: cfg.legacyLabelWeight,
          runWeightPerDoubling: cfg.runWeightPerDoubling,
          goal: recipe.goal,
        });
        candidateScores = scoreSide(candidate);
      } catch {
        candidateScores = null;
      }
      const championScores = scoreSide(cfg.servingChampionParams ?? null);
      gate.holdout = {
        candidate:
          candidateScores === null
            ? { emitted: 0, precisionPct: null }
            : topShareRecord(labels, candidateScores, take),
        champion:
          cfg.servingChampionParams == null
            ? null
            : championScores === null
              ? { emitted: 0, precisionPct: null }
              : topShareRecord(labels, championScores, take),
      };
    }
    evaluation.verdict = decidePromotion(
      evaluation.folds,
      examRows.length,
      cfg.minRowsToPromote,
      MIN_FOLD_EMISSIONS_TO_WIN,
      gate,
    );
  }
  // Calibrated in RANK units: each fold model and the shipped model put probabilities on their
  // own scales, so a raw probability that hit 75% on the fold models says nothing about the
  // same number on the shipped one. "The top r of decision moments" does carry over.
  const precisionCalibration = calibrateThresholdForPrecision(evaluation.outOfSampleRanks, targets, cooldown);
  return { recipe, recencyHalfLifeDays, evaluation, precisionCalibration };
}

/**
 * The model a trial ships: the full-window fit, its cross-fitted scale and what serves beside
 * it. Three fits, none of which the exam score reads - so a challenger only pays for them once
 * it has won (runEvolvingContest). Every fit seeds its own RNG, so shipping later, or not at
 * all, changes nothing else the run trains.
 */
async function shipRecipe(
  rows: TrainingRow[],
  cfg: Omit<CuratorTrainingConfig, "learners">,
  trial: RecipeTrial,
): Promise<RecipeExam> {
  const { recipe, recencyHalfLifeDays, evaluation, precisionCalibration } = trial;
  // The deployable model trains on the FULL window - the folds were the exam, this is the model
  // that ships, with strictly more (and newer) data than any fold saw.
  const trainOpts = {
    recencyHalfLifeDays,
    learner: recipe.learner,
    featureNames: recipe.featureNames,
    boosting: recipe.boosting,
    forest: recipe.forest,
    twoStage: recipe.twoStage,
    narrativeBlend: recipe.narrativeBlend,
    narrativeLed: recipe.narrativeLed,
    legacyLabelWeight: cfg.legacyLabelWeight,
    runWeightPerDoubling: cfg.runWeightPerDoubling,
    goal: recipe.goal,
  };
  const trained = await trainCuratorModel(rows, trainOpts);
  // The shipped model's scale on tokens it has never seen, raised where it scores higher itself
  // (servedTranslate, servedScale): the cutoff, the high-conviction line, the calibration table
  // and the combiners' quantile tables all read it.
  const shippedProbabilities = await crossFittedProbabilities(
    rows,
    evaluation.decisionReference,
    trained,
    (train) => trainCuratorModel(train, trainOpts),
  );
  const translate = servedTranslate(trained, evaluation.decisionReference, shippedProbabilities);
  const servedProbabilities = servedScale(trained, evaluation.decisionReference, shippedProbabilities);
  // The targets are what the feed aims for, not a gate: when no cutoff met them, the model ships
  // at its best-effort cutoff (see chooseCutoff) and still competes on its exam. Only an exam
  // with no judgeable cutoff at all leaves it without one.
  const deployedThreshold =
    precisionCalibration.threshold === null ? null : translate(precisionCalibration.threshold);
  const { extras, highConviction } = servedExtras(
    cfg,
    evaluation.outOfSampleRanks,
    servedProbabilities,
    translate,
    precisionCalibration.threshold,
  );
  return {
    evaluation,
    result: { learner: recipe.learner, verdict: evaluation.verdict, precisionCalibration },
    trained,
    deployedThreshold,
    extras,
    highConviction,
    servedProbabilities,
  };
}

async function examineRecipe(
  rows: TrainingRow[],
  cfg: Omit<CuratorTrainingConfig, "learners">,
  wholeRecipe: CuratorRecipe,
  usable: ReadonlySet<string> | null = null,
): Promise<RecipeExam> {
  return shipRecipe(rows, cfg, await sitRecipeExam(rows, cfg, wholeRecipe, usable));
}

/** A verdict that promotes needs a cutoff to promote at. */
function verdictWithCutoff(exam: RecipeExam): PromotionVerdict {
  const { verdict } = exam.evaluation;
  return verdict.promote && exam.deployedThreshold === null
    ? {
        promote: false,
        reason: `${verdict.reason.replace(" - promoting", "")}, but too few out-of-sample alerts to set a cutoff - keeping current curator`,
      }
    : verdict;
}

/** One side of the walk-forward folds, summed into a call record. */
function foldsRecord(folds: EvalFold[], side: "model" | "heuristic"): CallRecord {
  const record = emptyRecord();
  let sumRun: number | null = 0;
  let tenX: number | null = 0;
  let tenXGraded: number | null = 0;
  let runnersSeen: number | null = 0;
  let runnersCaught = 0;
  let sumReturnPct: number | null = 0;
  let pricedCalls = 0;
  for (const fold of folds) {
    const s = fold[side];
    record.calls += s.emitted;
    record.graded += s.emitted;
    record.wins += Math.round(((s.precisionPct ?? 0) * s.emitted) / 100);
    record.goals += Math.round(((s.goalPrecisionPct ?? 0) * s.emitted) / 100);
    record.sumLabel += (s.avgLabel ?? 0) * s.emitted;
    // Run size on the live record's scale, when every fold recorded it; else the record carries
    // none and runSum() falls back to the label-window doublings (older stored exams).
    if (s.sumRun !== undefined && sumRun !== null) sumRun += s.sumRun;
    else sumRun = null;
    // The same for the 10x tier: folds stored before it was counted leave the record without it.
    if (s.tenX !== undefined && tenX !== null) tenX += s.tenX;
    else tenX = null;
    if (s.tenXGraded !== undefined && tenXGraded !== null) tenXGraded += s.tenXGraded;
    else tenXGraded = null;
    // And the runners it could have caught: folds stored before they were counted leave none.
    if (s.runnersSeen !== undefined && runnersSeen !== null) {
      runnersSeen += s.runnersSeen;
      runnersCaught += s.runnersCaught ?? 0;
    } else runnersSeen = null;
    // And the returns: folds stored before they were priced leave the record without them.
    if (s.sumReturnPct !== undefined && s.pricedCalls !== undefined && sumReturnPct !== null) {
      sumReturnPct += s.sumReturnPct;
      pricedCalls += s.pricedCalls;
    } else sumReturnPct = null;
  }
  // Only the calls that carry a return count toward it; with none the record tracks no return.
  if (sumReturnPct !== null && pricedCalls > 0) {
    record.simCalls = pricedCalls;
    record.sumSimReturnPct = sumReturnPct;
  }
  if (sumRun !== null) record.sumRun = sumRun;
  if (tenX !== null && folds.length > 0) {
    record.tenX = tenX;
    if (tenXGraded !== null) record.tenXGraded = tenXGraded;
  }
  if (runnersSeen !== null && folds.length > 0) {
    record.runnersSeen = runnersSeen;
    record.runnersCaught = runnersCaught;
  }
  return record;
}

export async function runCuratorTraining(
  rows: TrainingRow[],
  cfg: CuratorTrainingConfig,
): Promise<CuratorTrainingOutcome> {
  if (cfg.learners.length === 0) throw new Error("no curator model families enabled");
  const cooldown = { cooldownMs: cfg.cooldownHours * 3_600_000 };

  const features = runFeatures(rows, cfg);
  const exams: RecipeExam[] = [];
  for (const learner of cfg.learners)
    exams.push(await examineRecipe(rows, cfg, { learner }, features.usable));
  const chosen = exams[pickCuratorFamily(exams.map((e) => e.result))]!;
  const { evaluation, trained, deployedThreshold, extras } = chosen;
  const { learner, precisionCalibration } = chosen.result;

  // The hand-tuned heuristic gets its cutoff the same way while it holds the job. Its calls do not
  // depend on the model family, so any family's exam carries the same heuristic record.
  const heuristicCalibration = calibrateThresholdForPrecision(
    evaluation.heuristicOutOfSample,
    cfg.targets,
    cooldown,
  );
  const params = {
    ...trained,
    threshold: deployedThreshold ?? NEVER_EMIT_THRESHOLD,
    ...extras,
  } as TrainedCuratorParams;
  const verdict = verdictWithCutoff(chosen);
  const metrics: StoredEvalMetrics = {
    folds: evaluation.folds,
    verdict: exams.length > 1 ? { ...verdict, reason: `${learner}: ${verdict.reason}` } : verdict,
    targets: cfg.targets,
    learner,
    familyComparison: exams.map((e) => e.result),
    precisionCalibration,
    precisionCurve: precisionCurve(evaluation.outOfSampleRanks),
    ...(chosen.highConviction ? { highConviction: chosen.highConviction } : {}),
    calibrationCalls: extras.calibration?.calls ?? 0,
    examPopulation: evaluation.population,
    ...(cfg.featureOnsetGuard ? { heldFeatures: features.held } : {}),
    // Stored only when there was evidence to set a cutoff from. Without it the heuristic keeps
    // sending on its gate alone (see heuristicGate in curatedAlerts.ts).
    ...(heuristicCalibration.threshold !== null ? { heuristicCalibration } : {}),
    heuristicPrecisionCurve: precisionCurve(evaluation.heuristicOutOfSample),
  };
  return { params, metrics, evaluation };
}

/** The rules contestant's stored "model": just the hit-rate cutoff its exam earned. */
export const RULES_MODEL_KIND = "rules-v1";

export interface RulesCuratorParams {
  kind: typeof RULES_MODEL_KIND;
  minScore: number;
  /**
   * The cutoff the seat sends at: in rank-score units for the hand-tuned gates (null when the
   * exam had no evidence for one - the gate stands alone), in table points for learned rules.
   */
  rankCutoff: number | null;
  /**
   * The points table learned from the best model (curation/rulesDistill.ts), when one won the
   * seat; absent = the hand-tuned gates. A checklist seat's table fitted to its goal
   * (curation/checklist.ts), for the cycle's decision moments.
   */
  derived?: DerivedRuleSet;
  /**
   * A checklist seat's table for the fast path's moments (DecisionPopulation "entry") and the
   * cutoff it sends at there; absent = the seat calls nothing on the fast path.
   */
  entry?: { derived: DerivedRuleSet; rankCutoff: number };
}

/**
 * What the Rules seat is running and why - stored on its evalMetrics for the Models tab and the
 * run log.
 */
export interface RulesInUse {
  source: "hand-tuned" | "learned";
  /** The checks in plain words, one per line. */
  lines: string[];
  /** Learned rules: the model they came from, when, and how closely they copy it. */
  teacher?: { contestant: string; name: string };
  derivedAt?: string;
  agreementPct?: number | null;
  /** A checklist seat's fast-path table, in plain words (RulesCuratorParams.entry). */
  entryLines?: string[];
  /** True when this run changed the rules the seat runs. */
  changed: boolean;
  /** Every option this run weighed, with its exam score (null = no graded calls). */
  options: { label: string; examScore: number | null }[];
  reason: string;
}

export type ContestantParams =
  | TrainedCuratorParams
  | StackedCuratorParams
  | BlendCuratorParams
  | AgreementCuratorParams
  | TopSliceCuratorParams
  | RulesCuratorParams;

export interface ContestantTrainingResult {
  contestant: string;
  params: ContestantParams;
  metrics: StoredEvalMetrics;
}

export interface ContestTrainingConfig extends Omit<CuratorTrainingConfig, "learners"> {
  /** The enabled roster (enabledContestants). */
  contestants: readonly ContestantSpec[];
  /**
   * Learn the Rules seat's checks from the best model (env CURATOR_RULES_FROM_BEST). Off = the
   * hand-tuned gates, as before.
   */
  rulesFromBest?: boolean;
  /**
   * The learner seats to learn the rules from, best first (the default model, then the
   * leaderboard order). The first one this run examined is used; with none, the learner with the
   * best exam this run.
   */
  rulesTeachers?: readonly string[];
  /** The learned rules the seat runs now, if any - re-examined so it keeps them only on merit. */
  currentRules?: DerivedRuleSet | null;
  /**
   * The fast path's decision rows ("entry"), loaded whatever CURATOR_TRAIN_ON_ENTRY_ROWS says: the
   * checklist seats fit their fast-path table on them alone (curation/checklist.ts). Absent = no
   * fast-path tables this run.
   */
  checklistEntryRows?: TrainingRow[];
  /**
   * The Narrative seat's second looks (contestants.ts): the rows the scan took when TokenSage's
   * deep read landed after a token's last decision, relabeled "event" - decision moments for this
   * seat alone. The seat's training set is these plus every row of the run (see
   * narrativeTrainingSet), built here rather than passed in, so the run's rows cross into the
   * training thread once. With fewer than NARRATIVE_MIN_ROWS deep-read rows in that set, the seat
   * is not examined this run and keeps its running model.
   */
  narrativeRows?: TrainingRow[];
  /**
   * The frozen filters the gated seats read (ContestantSpec.gate, ModelGate rows): a gated seat
   * whose gate is missing here sits the run out.
   */
  gates?: ModelGates;
}

/**
 * Fewest decision moments passing its gate a gated seat's exam runs on, as NARRATIVE_MIN_ROWS is
 * for the narrative seats: under this its cutoff would be a coin flip and it keeps its running model.
 */
export const GATED_MIN_ROWS = 300;

/**
 * A gated seat's rows: the run's rows that pass its gate on their stored inputs, any sample kind.
 * A criterion on an input the scan didn't record yet when a row was banked is skipped on that row
 * (unrecordedGateInputs), with the onsets read from the same rows.
 */
export function gatedTrainingSet(
  rows: readonly TrainingRow[],
  gate: Parameters<typeof passesModelGateOnFeatures>[1],
): TrainingRow[] {
  const onsets = gateInputOnsets(rows.map(gateView));
  return rows.filter((r) =>
    passesModelGateOnFeatures(gateView(r).features, gate, unrecordedGateInputs(r.anchorAt, onsets)),
  );
}

/**
 * The inputs a gated seat's filter reads on a training row: its features with the era-masked
 * readings the row stored put back (TrainingRow.gateInputs, user decision 2026-10-20).
 */
export function gateView(row: TrainingRow): Pick<TrainingRow, "anchorAt" | "features"> {
  if (row.gateInputs === undefined) return row;
  return { anchorAt: row.anchorAt, features: { ...row.features, ...row.gateInputs } };
}

/** Fewest deep-read rows the Narrative seat's exam runs on: under this its cutoff would be a coin flip. */
export const NARRATIVE_MIN_ROWS = 300;

/**
 * The sample kind a Narrative-seat training row without the deep read carries: it trains the
 * seat but is never one of its decision rows (isDecisionRow knows only "event" and "hourly"), so
 * the seat is graded and calibrated only on the moments it can decide on.
 */
export const NARRATIVE_BACKGROUND_KIND = "narrative-background";

/**
 * The narrative seats' training set: every row of the run plus the second looks, newest first.
 * The seats decide only with the deep read in hand, so they are graded and calibrated only on
 * rows that carry it: every row without it (nsDepthFull != 1) becomes NARRATIVE_BACKGROUND_KIND.
 * Narrative Blend trains on all of it; the Narrative seat, since it stopped reading
 * price, volume and age (user decision 2026-10-10), on the deep-read rows alone (see runEvolvingContest).
 */
export function narrativeTrainingSet(
  rows: readonly TrainingRow[],
  seconds: readonly TrainingRow[],
): TrainingRow[] {
  const rest = rows.map((r) =>
    r.features.nsDepthFull === 1 ? r : { ...r, sampleKind: NARRATIVE_BACKGROUND_KIND },
  );
  return [...seconds, ...rest].sort((a, b) => b.anchorAt.getTime() - a.anchorAt.getTime());
}

/** A learner's exam, packaged: its stored result plus the rank arrays the consensus stacks on. */
interface LearnerExam {
  result: ContestantTrainingResult;
  examScore: number | null;
  evaluation: WalkForwardResult;
  /** Out-of-sample fold probabilities, per reference row. */
  foldRanks: Float64Array | null;
  /** The shipped model's served scale over the reference rows (RecipeExam.servedProbabilities). */
  shipped: Float64Array | null;
  /**
   * 1 where the exam sent this model's call, per reference row: its fold's own cutoff and the
   * cooldown, the calls its exam record counts (WalkForwardResult.examCalls). Null when it sent
   * none.
   */
  calls: Uint8Array | null;
  /** That rank cutoff (null when the exam set none) - what the combiners count a call against. */
  callRank: number | null;
}

/** A learner's exam before it ships: what a challenger is scored and compared on. */
interface LearnerTrial {
  trial: RecipeTrial;
  record: CallRecord;
  examScore: number | null;
  /** Whether its reference rows line up one to one with the run's (see sitLearnerExam). */
  aligned: boolean;
  calls: Uint8Array | null;
  /** Its out-of-sample fold ranks per reference row (LearnerExam.foldRanks); null unless aligned. */
  ranks: Float64Array | null;
}

async function sitLearnerExam(
  rows: TrainingRow[],
  cfg: ContestTrainingConfig,
  recipe: CuratorRecipe,
  reference: TrainingRow[] | null,
  usable: ReadonlySet<string> | null,
): Promise<LearnerTrial> {
  const trial = await sitRecipeExam(rows, cfg, recipe, usable);
  const { evaluation } = trial;
  const record = foldsRecord(evaluation.folds, "model");
  // Every learner's exam cuts the same rows into the same folds, so their reference rows (and
  // so their rank arrays) line up one to one; checked rather than assumed.
  const ref = reference ?? evaluation.decisionReference;
  const aligned =
    ref.length > 0 &&
    evaluation.decisionReference.length === ref.length &&
    evaluation.decisionReference.every((r, i) => r === ref[i]);
  return {
    trial,
    record,
    examScore: recordScore(record, cfg.targets),
    aligned,
    calls: aligned && evaluation.examCalls.some((c) => c === 1) ? evaluation.examCalls : null,
    ranks: aligned ? Float64Array.from(evaluation.outOfSampleRanks, (c) => c.probability) : null,
  };
}

async function shipLearner(
  rows: TrainingRow[],
  cfg: ContestTrainingConfig,
  slot: string,
  name: string,
  sat: LearnerTrial,
): Promise<LearnerExam> {
  const exam = await shipRecipe(rows, cfg, sat.trial);
  const { evaluation, trained, deployedThreshold } = exam;
  const verdict = verdictWithCutoff(exam);
  const { record, aligned } = sat;
  const result: ContestantTrainingResult = {
    contestant: slot,
    params: {
      ...trained,
      threshold: deployedThreshold ?? NEVER_EMIT_THRESHOLD,
      ...exam.extras,
    } as TrainedCuratorParams,
    metrics: {
      contestant: slot,
      contestantName: name,
      folds: evaluation.folds,
      verdict: { ...verdict, reason: `${name}: ${verdict.reason}` },
      targets: cfg.targets,
      learner: sat.trial.recipe.learner,
      precisionCalibration: exam.result.precisionCalibration,
      precisionCurve: precisionCurve(evaluation.outOfSampleRanks),
      heuristicPrecisionCurve: [],
      exam: record,
      ...(exam.highConviction ? { highConviction: exam.highConviction } : {}),
      calibrationCalls: exam.extras.calibration?.calls ?? 0,
      examPopulation: evaluation.population,
      // What the seat's half-life did on the rows the shipped model trained on (the full window).
      trainingWeightByAge: trainingWeightByAge(rows, {
        recencyHalfLifeDays: sat.trial.recencyHalfLifeDays,
        legacyLabelWeight: cfg.legacyLabelWeight,
        runWeightPerDoubling: cfg.runWeightPerDoubling,
      }),
    },
  };
  const rankCutoff = exam.result.precisionCalibration.threshold;
  return {
    result,
    examScore: sat.examScore,
    evaluation,
    foldRanks: sat.ranks,
    shipped: aligned ? exam.servedProbabilities : null,
    calls: sat.calls,
    callRank: rankCutoff,
  };
}

async function examineLearner(
  rows: TrainingRow[],
  cfg: ContestTrainingConfig,
  slot: string,
  name: string,
  recipe: CuratorRecipe,
  reference: TrainingRow[] | null,
  usable: ReadonlySet<string> | null,
): Promise<LearnerExam> {
  return shipLearner(rows, cfg, slot, name, await sitLearnerExam(rows, cfg, recipe, reference, usable));
}

/**
 * The exam evidence behind a takeover decision: every side's calls over the SAME reference rows,
 * so a challenger and a lane can be compared pairwise (see pairedBootstrapConfidence).
 */
export interface ExamEvidence {
  /** The reference rows' labels, in reference order. */
  labels: Float64Array;
  /** Each reference row's worth toward a goal (goalValue), in reference order. */
  goalValues: (goal: SeatGoal) => Float64Array;
  /** Each reference row's token and time, in reference order: what the cooldown replays over. */
  moments: ShareMoment[];
  /** The per-token alert cooldown the exam plays (ContestTrainingConfig.cooldownHours). */
  cooldownMs: number;
  /** Per lane slot: 1 where its exam called the row. Absent when its exam set no cutoff. */
  laneCalls: Map<string, Uint8Array>;
  /** Per challenger, in breeding order; null when its exam set no cutoff. */
  challengerCalls: (Uint8Array | null)[];
  /**
   * Per lane slot and per challenger: its out-of-sample fold rank on each reference row (the share
   * of its fold it scored lower), so the two can be compared at an equal share of the rows
   * (equalShareCalls). Absent / null where the reference rows don't line up.
   */
  laneRanks: ReadonlyMap<string, Float64Array>;
  challengerRanks: (Float64Array | null)[];
  /** Wins in each challenger's exam record, in breeding order. */
  challengerExamWins: number[];
}

/**
 * How a run evolves the field (curation/evolution.ts): the challengers bred for it, and the rule
 * that picks a takeover once every exam is in.
 */
export interface EvolutionPlan {
  challengers: readonly Challenger[];
  /**
   * When true, a takeover this run decides does not take the seat: it comes back as
   * ContestRunOutcome.probation, to be confirmed on decision moments that arrive later
   * (curation/probation.ts).
   */
  probation?: boolean;
  decide: (
    laneExamScores: Map<string, number | null>,
    challengerScores: (number | null)[],
    evidence: ExamEvidence,
  ) => Replacement | null;
}

export interface ContestRunOutcome {
  /** One per contestant, in roster order - the takeover already applied to its seat. */
  results: ContestantTrainingResult[];
  challengerScores: (number | null)[];
  /** The takeover this run made, if any. */
  replacement: (Replacement & { bred: Challenger; examScore: number | null }) | null;
  /**
   * With a probation plan: the takeover this run decided, held back. Both models are frozen as
   * they stand now - the challenger's and the seat's - to be scored later on fresh rows.
   */
  probation: ProbationStart | null;
  /** A takeover the rule decided that this run could not carry out, and why (for the run log). */
  dropped: string | null;
  /**
   * Seats this run did not train. The 10× Hunter sits out when fewer than MIN_KNOWN_TEN_X_VERDICTS
   * rows have a known 10× verdict or fewer than MIN_TEN_X_POSITIVES reached 10×, instead of shipping a 4× model under that name. The job logs
   * these and keeps each seat's running model.
   */
  skipped: SkippedContestant[];
}

/** A seat this run did not train, and the reason the job logs. */
export interface SkippedContestant {
  contestant: string;
  name: string;
  reason: string;
}

export interface ProbationStart extends Replacement {
  bred: Challenger;
  examScore: number | null;
  challengerParams: ContestantParams;
  /** The seat's model from this same run, and the name it ran under. */
  laneParams: ContestantParams;
  laneName: string;
}

/**
 * Told as each exam starts: what is being examined, how many exams are done, and how many the run
 * sits in all (an upper bound: the narrative seats sit theirs only once they have rows enough).
 */
export type ContestProgress = (step: string, done: number, total: number) => void;

/**
 * One contest training run, minus the IO: every learner contestant sits the same walk-forward
 * exam and ships its own model at its own hit-rate cutoff; the rules contestant gets its cutoff
 * from the same exam; then the consensus is stacked on the learners' out-of-sample calls. Results
 * come back in roster order, one per enabled contestant that had anything to train.
 *
 * With an evolution plan, the run's challengers sit the same exam after the lanes; a takeover
 * swaps the winning challenger into its seat BEFORE the consensus is stacked, so the consensus
 * always learns the lineup that will actually call.
 *
 * Learners train one after another and only their rank arrays (plus the best challenger so far)
 * are kept between them, so peak memory is about two models' working sets however many
 * contestants and challengers run; time grows linearly.
 */
export async function runEvolvingContest(
  storedRows: TrainingRow[],
  cfg: ContestTrainingConfig,
  plan?: EvolutionPlan,
  onProgress?: ContestProgress,
): Promise<ContestRunOutcome> {
  // Every seat but the narrative ones learns TokenSage's read only from rows where it arrived
  // as it does live (see withCurrentNarrativeTiming); the narrative seats read storedRows.
  const rows = withCurrentNarrativeTiming(storedRows);
  const results: ContestantTrainingResult[] = [];
  const skipped: SkippedContestant[] = [];
  const foldRanks = new Map<string, Float64Array>();
  const shippedProbabilities = new Map<string, Float64Array>();
  const laneExamScores = new Map<string, number | null>();
  let reference: TrainingRow[] | null = null;
  let rulesEvidence: { folds: EvalFold[]; heuristicOutOfSample: ScoredOutcome[] } | null = null;

  const laneCalls = new Map<string, Uint8Array>();
  const callRanks = new Map<string, number | null>();
  // Trader's members (isTraderMember): the combiners' members plus the control and standalone seats.
  const traderFoldRanks = new Map<string, Float64Array>();
  const traderShipped = new Map<string, Float64Array>();
  const traderCallRanks = new Map<string, number | null>();
  const keepForTrader = (slot: string, exam: LearnerExam) => {
    if (exam.foldRanks && exam.shipped) {
      traderFoldRanks.set(slot, exam.foldRanks);
      traderShipped.set(slot, exam.shipped);
      traderCallRanks.set(slot, exam.callRank);
    } else {
      traderFoldRanks.delete(slot);
      traderShipped.delete(slot);
      traderCallRanks.delete(slot);
    }
  };
  // The seats the voting combiners may count (combinerMembers.ts): every lane and standalone seat
  // on the shared exam rows, with its exam this run; chosen once the lineup is final.
  const memberCandidates = new Map<string, MemberCandidate>();
  const offerToVote = (spec: ContestantSpec, recipe: CuratorRecipe, exam: LearnerExam) => {
    if (!exam.foldRanks || !exam.shipped || spec.trackingOnly === true) {
      memberCandidates.delete(spec.id);
      return;
    }
    const record = exam.result.metrics.exam;
    memberCandidates.set(
      spec.id,
      memberCandidate(spec, recipe, {
        examScore: exam.examScore,
        wins: record?.wins ?? 0,
        graded: record?.graded ?? 0,
      }),
    );
  };
  const keep = (slot: string, exam: LearnerExam) => {
    if (exam.foldRanks && exam.shipped) {
      foldRanks.set(slot, exam.foldRanks);
      shippedProbabilities.set(slot, exam.shipped);
      callRanks.set(slot, exam.callRank);
    } else {
      foldRanks.delete(slot);
      shippedProbabilities.delete(slot);
      callRanks.delete(slot);
    }
    if (exam.calls) laneCalls.set(slot, exam.calls);
    else laneCalls.delete(slot);
    keepForTrader(slot, exam);
  };
  // Measured once, on the rows every learner's exam grades: the inputs' health this run.
  let featureReport: FeatureReport | null = null;
  // Decided once for the whole field: the inputs too new (or lately dead) to train on.
  const features = runFeatures(rows, cfg);
  const heldFeatures = cfg.featureOnsetGuard ? { heldFeatures: features.held } : {};

  // Progress for the admin panel: one step per exam sat (seats, narrative seats, challengers).
  // Gated seats sit their own exam on the rows their gate lets through (below), like the narrative seats.
  // So do the seats on a reading of their own (Winners, ContestantSpec.requires).
  const learnerSpecs = cfg.contestants.filter(
    (c) => c.role === "learner" && c.recipe && !hasOwnPopulation(c),
  );
  const gatedSpecs = cfg.contestants.filter((c) => c.role === "learner" && c.recipe && hasOwnPopulation(c));
  const examsTotal =
    learnerSpecs.length +
    gatedSpecs.length +
    cfg.contestants.filter((c) => c.role === "narrative" && c.recipe).length +
    (plan?.challengers.length ?? 0);
  let examsDone = 0;
  const examining = (name: string) => onProgress?.(`examining ${name}`, examsDone++, examsTotal);

  for (const spec of learnerSpecs) {
    if (!spec.recipe) continue;
    if (spec.recipe.goal === "10x") {
      const sitOut = tenXSitOutReason(rows);
      if (sitOut !== null) {
        skipped.push({
          contestant: spec.id,
          name: spec.name,
          reason: `${spec.name} skipped: ${sitOut}. Not trained as a 4× model.`,
        });
        continue;
      }
    }
    examining(spec.name);
    const exam = await examineLearner(rows, cfg, spec.id, spec.name, spec.recipe, reference, features.usable);
    if (reference === null) {
      reference = exam.evaluation.decisionReference;
      rulesEvidence = {
        folds: exam.evaluation.folds,
        heuristicOutOfSample: exam.evaluation.heuristicOutOfSample,
      };
      featureReport = featureHealthReport(reference);
    }
    if (featureReport) exam.result.metrics.featureReport = featureReport;
    Object.assign(exam.result.metrics, heldFeatures);
    results.push(exam.result);
    // A control or standalone seat ships and calls on its own ledger, but feeds no combiner, the
    // rules seat or evolution (contestants.ts, ContestantSpec.control and .standalone) - except
    // Trader, which stacks every learner seat.
    if (spec.control || spec.standalone) {
      if (isTraderMember(spec)) {
        keepForTrader(spec.id, exam);
        offerToVote(spec, spec.recipe, exam);
      }
      continue;
    }
    laneExamScores.set(spec.id, exam.examScore);
    keep(spec.id, exam);
    offerToVote(spec, spec.recipe, exam);
  }

  // The narrative seats sit their own exam, graded on the rows with the deep read: a seat on a
  // different population shares no fold with the learners, so it feeds no combiner and breeds
  // nothing. Skipped, with its running model kept, until it has rows enough.
  const narrativeSpecs = cfg.contestants.filter((c) => c.role === "narrative" && c.recipe);
  const own = narrativeSpecs.length > 0 ? narrativeTrainingSet(storedRows, cfg.narrativeRows ?? []) : [];
  const deepRead = own.filter((r) => r.sampleKind !== NARRATIVE_BACKGROUND_KIND);
  if (deepRead.length >= NARRATIVE_MIN_ROWS) {
    // Inputs judged on the deep-read rows: across every row the TokenSage inputs are young and
    // the onset guard would hold them, taking from the seats the very read they wait for.
    const ownFeatures = runFeatures(deepRead, cfg);
    for (const spec of narrativeSpecs) {
      // The one-step seat trains on the deep-read rows alone: with no market inputs left, the
      // rows without a read could teach it only the safety readings, and its picks would rest on
      // those rather than the narrative (shuffling the safety readings moved 75% of its top-10%
      // picks trained on every row, 69% on the deep-read rows; 2026-10-07 to 10-10). Narrative
      // Blend's market stage still learns from every row.
      const seatRows = spec.recipe!.narrativeBlend ? own : deepRead;
      examining(spec.name);
      const exam = await examineLearner(
        seatRows,
        cfg,
        spec.id,
        spec.name,
        spec.recipe!,
        null,
        ownFeatures.usable,
      );
      if (cfg.featureOnsetGuard) exam.result.metrics.heldFeatures = ownFeatures.held;
      results.push(exam.result);
    }
  }

  // The gated seats (Gems): trained, examined and calibrated on the moments their frozen filter lets
  // through (or, for Winners, the moments carrying its reading), so they share no fold with the
  // learners and feed no combiner. Skipped, with the running model kept, while the gate is missing
  // or lets through too few decision moments.
  // A gate criterion on an input recorded only partway through the window skips the rows banked
  // before it (unrecordedGateInputs) instead of failing them all.
  // The filter reads the stored values of era-masked inputs (gateView), the learners don't.
  const gateOnsets = gatedSpecs.length > 0 ? gateInputOnsets(rows.map(gateView)) : new Map<string, number>();
  for (const spec of gatedSpecs) {
    const gate = spec.gate !== undefined ? cfg.gates?.[spec.gate] : undefined;
    if (spec.gate !== undefined && !gate) continue;
    const seatRows = rows.filter((r) =>
      seatConsiders(spec, gateView(r).features, gate, unrecordedGateInputs(r.anchorAt, gateOnsets), {
        unknownFails: cfg.unknownRiskFails,
      }),
    );
    if (seatRows.filter((r) => isDecisionRow(r, cfg.mcapBand)).length < GATED_MIN_ROWS) continue;
    const ownFeatures = runFeatures(seatRows, cfg);
    examining(spec.name);
    const exam = await examineLearner(
      seatRows,
      cfg,
      spec.id,
      spec.name,
      spec.recipe!,
      null,
      ownFeatures.usable,
    );
    exam.result.metrics.gate = {
      id: spec.gate ?? `requires:${spec.requires}`,
      rows: seatRows.length,
      of: rows.length,
      uncheckedOffline: gate ? gateCriteriaUncheckedOffline(gate) : [],
    };
    if (cfg.featureOnsetGuard) exam.result.metrics.heldFeatures = ownFeatures.held;
    results.push(exam.result);
  }

  const challengerScores: (number | null)[] = [];
  const challengerCalls: (Uint8Array | null)[] = [];
  const challengerRanks: (Float64Array | null)[] = [];
  const challengerExamWins: number[] = [];
  // Challengers only sit the exam: the model the winner ships is fitted below, once a takeover
  // (or probation) actually needs it, rather than three discarded fits per loser.
  let bestChallenger: { index: number; trial: LearnerTrial } | null = null;
  for (const [i, bred] of (plan?.challengers ?? []).entries()) {
    examining(`challenger ${bred.name}`);
    const trial = await sitLearnerExam(rows, cfg, bred.recipe, reference, features.usable);
    challengerScores.push(trial.examScore);
    challengerCalls.push(trial.calls);
    challengerRanks.push(trial.ranks);
    challengerExamWins.push(trial.record.wins);
    if (
      trial.examScore !== null &&
      (bestChallenger === null || trial.examScore > bestChallenger.trial.examScore!)
    ) {
      bestChallenger = { index: i, trial };
    }
  }
  const shipBest = (best: { index: number; trial: LearnerTrial }) =>
    shipLearner(rows, cfg, "", plan!.challengers[best.index]!.name, best.trial);
  let replacement: ContestRunOutcome["replacement"] = null;
  let probation: ContestRunOutcome["probation"] = null;
  let dropped: string | null = null;
  const decided =
    plan && challengerScores.length > 0
      ? plan.decide(laneExamScores, challengerScores, {
          labels: Float64Array.from(reference ?? [], (r) => r.labelValue),
          goalValues: (goal) => Float64Array.from(reference ?? [], (r) => goalValue(r, goal)),
          moments: (reference ?? []).map((r) => ({ tokenId: r.tokenId, anchorMs: r.anchorAt.getTime() })),
          cooldownMs: cfg.cooldownHours * 3_600_000,
          laneCalls,
          challengerCalls,
          laneRanks: foldRanks,
          challengerRanks,
          challengerExamWins,
        })
      : null;
  if (decided && (!bestChallenger || decided.challenger !== bestChallenger.index)) {
    // Only the best exam is kept between challengers (memory), so a rule that picks another one
    // can't be carried out; say so rather than drop it silently.
    dropped =
      bestChallenger === null
        ? `takeover of ${decided.slot} decided, but no challenger set a cutoff this run`
        : `takeover of ${decided.slot} decided for challenger ${decided.challenger}, not the best exam (${bestChallenger.index})`;
  } else if (decided && bestChallenger && plan?.probation) {
    const seat = results.find((r) => r.contestant === decided.slot);
    if (seat) {
      const exam = await shipBest(bestChallenger);
      probation = {
        ...decided,
        bred: plan.challengers[decided.challenger]!,
        examScore: exam.examScore,
        challengerParams: exam.result.params,
        laneParams: seat.params,
        laneName: seat.metrics.contestantName ?? decided.slot,
      };
    } else dropped = `takeover of ${decided.slot} decided, but that seat didn't train this run`;
  } else if (decided && bestChallenger) {
    const slot = decided.slot;
    const seat = results.findIndex((r) => r.contestant === slot);
    if (seat === -1) dropped = `takeover of ${slot} decided, but that seat didn't train this run`;
    else {
      const exam = await shipBest(bestChallenger);
      results[seat] = {
        contestant: slot,
        params: exam.result.params,
        metrics: {
          ...exam.result.metrics,
          contestant: slot,
          ...(featureReport ? { featureReport } : {}),
          ...heldFeatures,
        },
      };
      keep(slot, exam);
      const bred = plan!.challengers[decided.challenger]!;
      const slotSpec = cfg.contestants.find((c) => c.id === slot);
      if (slotSpec) offerToVote(slotSpec, bred.recipe, exam);
      replacement = { ...decided, bred, examScore: exam.examScore };
    }
  }

  const rulesSpec = cfg.contestants.find((c) => c.role === "rules" && !isChecklist(c));
  if (rulesSpec && rulesEvidence) {
    results.push(
      rulesSeatResult(rulesSpec, cfg, rulesEvidence, {
        reference: reference ?? [],
        foldRanks,
        laneExamScores,
        names: new Map(results.map((r) => [r.contestant, r.metrics.contestantName ?? r.contestant])),
        replacedSlot: replacement?.slot ?? null,
        usable: features.usable,
      }),
    );
  }

  for (const spec of cfg.contestants.filter(isChecklist)) {
    if (!rulesEvidence || reference === null) break;
    const result = checklistSeatResult(spec, cfg, rows, reference, rulesEvidence.folds, features.usable);
    if (result) results.push(result);
    else
      skipped.push({
        contestant: spec.id,
        name: spec.name,
        reason: `${spec.name}: no table found anywhere to alert this run; it keeps its running table`,
      });
  }

  // The voting combiners' members (combinerMembers.ts): one seat per recipe family, none that
  // barely beats the rows' own 2x rate. Lanes and standalone seats alike sit in Trader's maps.
  const referenceWinRate =
    reference !== null && reference.length > 0
      ? reference.filter((r) => isWin(r)).length / reference.length
      : 0;
  const voting = chooseCombinerMembers(
    [...memberCandidates.values()].filter((c) => traderFoldRanks.has(c.contestant)),
    referenceWinRate,
  );
  const votingFoldRanks = new Map<string, Float64Array>();
  const votingShipped = new Map<string, Float64Array>();
  const votingCallRanks = new Map<string, number | null>();
  for (const id of voting.members) {
    const fold = traderFoldRanks.get(id);
    const shipped = traderShipped.get(id);
    if (!fold || !shipped) continue;
    votingFoldRanks.set(id, fold);
    votingShipped.set(id, shipped);
    votingCallRanks.set(id, traderCallRanks.get(id) ?? null);
  }
  const votingText =
    `members ${voting.members.join(", ")}` +
    (voting.leftOut.length > 0
      ? `; left out ${voting.leftOut.map((l) => `${l.contestant} (${l.reason})`).join("; ")}`
      : "");

  // Consensus and Trader: the same stacking, Trader over every learner seat with no Rules inputs,
  // no member-backing gate and its own cutoff anchor (TRADER_CUTOFF_SHARE, as the Sharp seats').
  for (const stackedSpec of cfg.contestants.filter((c) => c.role === "stacked")) {
    const trader = stackedSpec.id === TRADER_CONTESTANT;
    const members = trader
      ? { fold: traderFoldRanks, shipped: traderShipped, callRanks: traderCallRanks }
      : { fold: votingFoldRanks, shipped: votingShipped, callRanks: votingCallRanks };
    if (reference === null || members.fold.size < 2) continue;
    const stacked = await trainStackedCurator(
      {
        reference,
        memberFoldRanks: members.fold,
        memberShippedProbabilities: members.shipped,
        memberCallRanks: members.callRanks,
        heuristicMinScore: cfg.heuristicMinScore,
        targets: trader
          ? {
              ...cfg.targets,
              targetShare: TRADER_CUTOFF_SHARE,
              shareBand: HIGH_PRECISION_SHARE_BAND,
              minSupportShare: 0,
              coverageTolerance: 0,
            }
          : cfg.targets,
        cooldownHours: cfg.cooldownHours,
        targetPerHour: cfg.targetPerHour,
        recencyHalfLifeDays: cfg.recencyHalfLifeDays,
        runWeightPerDoubling: cfg.runWeightPerDoubling,
        ...(trader ? { withRules: false, minBackers: 0 } : {}),
      },
      NEVER_EMIT_THRESHOLD,
    );
    if (stacked) {
      const served = servedExtras(
        cfg,
        stacked.outOfSample,
        stacked.shippedProbabilities,
        (rank) => probabilityAtRank(stacked.shippedProbabilities, rank),
        stacked.precisionCalibration.threshold,
      );
      results.push({
        contestant: stackedSpec.id,
        params: { ...stacked.params, ...served.extras },
        metrics: {
          ...(served.highConviction ? { highConviction: served.highConviction } : {}),
          calibrationCalls: served.extras.calibration?.calls ?? 0,
          contestant: stackedSpec.id,
          contestantName: stackedSpec.name,
          folds: [],
          verdict: {
            promote: false,
            reason:
              `${stackedSpec.name}: stacked on ${stacked.params.members.length} models, judged on ${stacked.examChunks} later chunk(s) of their out-of-sample alerts` +
              (trader ? "" : `; ${votingText}`),
          },
          targets: cfg.targets,
          precisionCalibration: stacked.precisionCalibration,
          precisionCurve: stacked.precisionCurve,
          heuristicPrecisionCurve: [],
          exam: stacked.exam,
        },
      });
    }
  }

  const blendSpec = cfg.contestants.find((c) => c.role === "blend");
  if (blendSpec && reference !== null && votingFoldRanks.size >= 2) {
    const blend = trainBlendCurator(
      {
        reference,
        memberFoldRanks: votingFoldRanks,
        memberShippedProbabilities: votingShipped,
        targets: cfg.targets,
        cooldownHours: cfg.cooldownHours,
        targetPerHour: cfg.targetPerHour,
      },
      NEVER_EMIT_THRESHOLD,
    );
    if (blend) {
      // Blend scores are mean member ranks, on one scale for folds and serving - but not
      // uniform: they bunch around the middle. The tier line and the calibration both work in
      // percentile units, so the scores become their own percentiles first, and a percentile
      // line translates back to the blend score at that percentile.
      const blendScores = blend.outOfSample.map((c) => c.probability);
      const blendPercentiles = confidenceRanks(blendScores);
      // The blend's cutoff is a blend score; in percentile units it is the share of scores below it.
      const blendCutoff = blend.precisionCalibration.threshold;
      const served = servedExtras(
        cfg,
        blend.outOfSample.map((c, i) => ({ ...c, probability: blendPercentiles[i]! })),
        blendScores,
        (rank) => probabilityAtRank(blendScores, rank),
        blendCutoff === null ? null : blendScores.filter((p) => p < blendCutoff).length / blendScores.length,
      );
      results.push({
        contestant: blendSpec.id,
        params: { ...blend.params, ...served.extras },
        metrics: {
          contestant: blendSpec.id,
          contestantName: blendSpec.name,
          folds: [],
          verdict: {
            promote: false,
            reason: `${blendSpec.name}: ${blend.params.members.length} models' ranks averaged, judged on ${blend.examChunks} chunk(s) of their out-of-sample alerts; ${votingText}`,
          },
          targets: cfg.targets,
          precisionCalibration: blend.precisionCalibration,
          precisionCurve: blend.precisionCurve,
          heuristicPrecisionCurve: [],
          exam: blend.exam,
          ...(served.highConviction ? { highConviction: served.highConviction } : {}),
          calibrationCalls: served.extras.calibration?.calls ?? 0,
        },
      });
    }
  }

  // Agreement counts the voting members; a seat with a fixed member set (Sharp Agreement,
  // ContestantSpec.members, model audit 2026-10-26, §15) counts those of its members with an exam
  // this run, read from Trader's maps - the standalone seats sit there and not in the voting
  // combiners'. Either way the seat needs two members, and the agreement floor applies unless the
  // seat sets its own line (ContestantSpec.minAgreeing: Wide Net calls on any one member).
  for (const agreementSpec of cfg.contestants.filter((c) => c.role === "agreement")) {
    if (reference === null) continue;
    const fixed = agreementSpec.members;
    const members = fixed
      ? fixedMembers(fixed, { fold: traderFoldRanks, shipped: traderShipped, callRanks: traderCallRanks })
      : { fold: votingFoldRanks, shipped: votingShipped, callRanks: votingCallRanks };
    if (members.fold.size < 2) continue;
    const membersText = fixed
      ? `members ${[...members.fold.keys()].join(", ")}` +
        (members.fold.size < fixed.length
          ? `; without ${fixed.filter((id) => !members.fold.has(id)).join(", ")} (no exam this run)`
          : "")
      : votingText;
    const agreement = trainAgreementCurator(
      {
        reference,
        memberFoldRanks: members.fold,
        memberShippedProbabilities: members.shipped,
        memberCallRanks: members.callRanks,
        targets: cfg.targets,
        cooldownHours: cfg.cooldownHours,
        targetPerHour: cfg.targetPerHour,
        ...(agreementSpec.minAgreeing !== undefined ? { minAgreeing: agreementSpec.minAgreeing } : {}),
      },
      NEVER_EMIT_THRESHOLD,
    );
    if (agreement) {
      // Agreement scores bunch at each member count, so like the blend's they become their own
      // percentiles for the tier line and the calibration (see the blend above). The scale is the
      // stored-cutoff scores (what serves); the evidence placed on it is the held-out scores, so
      // the card's 2x % and the tier don't read the rows the member cutoffs were chosen on.
      const scores = agreement.outOfSample.map((c) => c.probability);
      const heldOutRanks = ranksAgainst(
        agreement.heldOut.map((c) => c.probability),
        scores,
      );
      const cutoff = agreement.precisionCalibration.threshold;
      const served = servedExtras(
        cfg,
        agreement.heldOut.map((c, i) => ({ ...c, probability: heldOutRanks[i]! })),
        scores,
        (rank) => probabilityAtRank(scores, rank),
        cutoff === null ? null : scores.filter((p) => p < cutoff).length / scores.length,
      );
      const judged = agreement.curve.filter((p) => p.rows > 0);
      const curveText = judged.map((p) => `${p.agreeing}: ${p.wins}/${p.rows}`).join(", ");
      results.push({
        contestant: agreementSpec.id,
        params: { ...agreement.params, ...served.extras },
        metrics: {
          contestant: agreementSpec.id,
          contestantName: agreementSpec.name,
          folds: [],
          verdict: {
            promote: false,
            reason: `${agreementSpec.name}: ${agreement.params.members.length} models' alerts counted, judged on ${agreement.examChunks} chunk(s) of their out-of-sample alerts; wins by models agreeing - ${curveText}; ${membersText}`,
          },
          targets: cfg.targets,
          precisionCalibration: agreement.precisionCalibration,
          precisionCurve: agreement.precisionCurve,
          heuristicPrecisionCurve: [],
          exam: agreement.exam,
          agreementCurve: agreement.curve,
          ...(served.highConviction ? { highConviction: served.highConviction } : {}),
          calibrationCalls: served.extras.calibration?.calls ?? 0,
        },
      });
    }
  }

  // Top Slice's members are the Sharp seats (topSlice.ts, TOP_SLICE_MEMBERS), which are standalone:
  // their exams sit in Trader's maps, beside every lane's, and not in the lanes' own.
  const topSliceSpec = cfg.contestants.find((c) => c.role === "topslice");
  if (topSliceSpec && reference !== null) {
    const topSlice = trainTopSliceCurator({
      reference,
      memberFoldRanks: traderFoldRanks,
      memberShippedProbabilities: traderShipped,
      memberCallRanks: traderCallRanks,
      targets: cfg.targets,
      cooldownHours: cfg.cooldownHours,
      targetPerHour: cfg.targetPerHour,
    });
    if (topSlice) {
      const names = topSlice.params.members.map(
        (m) => cfg.contestants.find((c) => c.id === m.contestant)?.name ?? m.contestant,
      );
      results.push({
        contestant: topSliceSpec.id,
        params: topSlice.params,
        metrics: {
          contestant: topSliceSpec.id,
          contestantName: topSliceSpec.name,
          folds: [],
          verdict: {
            promote: false,
            reason: `${topSliceSpec.name}: the top tenth of ${names.join(", ")}'s own alerts, judged on their out-of-sample alerts - ${topSlice.exam.wins}/${topSlice.exam.graded} doubled`,
          },
          targets: cfg.targets,
          precisionCalibration: topSlice.precisionCalibration,
          precisionCurve: [],
          heuristicPrecisionCurve: [],
          exam: topSlice.exam,
        },
      });
    }
  }

  // The pass mark's exam side (passMark.ts) reads each seat's exam against the rows' own 2x rate,
  // the line the voting combiners' members are held to above.
  if (referenceWinRate > 0) for (const r of results) r.metrics.examReferenceWinRate = referenceWinRate;

  // Roster order, so storage and logs read the same way the leaderboard lists them.
  const order = new Map(cfg.contestants.map((c, i) => [c.id, i]));
  results.sort((a, b) => order.get(a.contestant)! - order.get(b.contestant)!);
  return { results, challengerScores, replacement, probation, dropped, skipped };
}

/** A combiner's exam inputs, per member seat. */
interface MemberExamMaps {
  fold: Map<string, Float64Array>;
  shipped: Map<string, Float64Array>;
  callRanks: Map<string, number | null>;
}

/**
 * The members of a fixed-member combiner (ContestantSpec.members) that sat an exam this run, in
 * the spec's order: a seat with no fold ranks or shipped probabilities is left out, not an error.
 */
function fixedMembers(ids: readonly string[], from: MemberExamMaps): MemberExamMaps {
  const picked: MemberExamMaps = { fold: new Map(), shipped: new Map(), callRanks: new Map() };
  for (const id of ids) {
    const fold = from.fold.get(id);
    const shipped = from.shipped.get(id);
    if (!fold || !shipped) continue;
    picked.fold.set(id, fold);
    picked.shipped.set(id, shipped);
    picked.callRanks.set(id, from.callRanks.get(id) ?? null);
  }
  return picked;
}

/** The learners' exam evidence the Rules seat can learn from (see rulesSeatResult). */
interface RulesTeacherPool {
  /** The exam's decision moments, fold after fold. */
  reference: TrainingRow[];
  /** Per learner seat, its out-of-sample rank on each reference row. */
  foldRanks: ReadonlyMap<string, Float64Array>;
  laneExamScores: ReadonlyMap<string, number | null>;
  /** Seat -> the name it trained under this run. */
  names: ReadonlyMap<string, string>;
  /** A seat taken over this run: its ranks are the newcomer's, not the record that earned it the lead. */
  replacedSlot: string | null;
  usable: ReadonlySet<string> | null;
}

/** The seat to learn the rules from: the first named teacher examined this run, else the best exam. */
function pickRulesTeacher(cfg: ContestTrainingConfig, pool: RulesTeacherPool): string | null {
  const eligible = (slot: string) => slot !== pool.replacedSlot && pool.foldRanks.has(slot);
  for (const slot of cfg.rulesTeachers ?? []) if (eligible(slot)) return slot;
  let best: string | null = null;
  let bestScore = -Infinity;
  for (const [slot, score] of pool.laneExamScores) {
    if (eligible(slot) && score !== null && score > bestScore) {
      best = slot;
      bestScore = score;
    }
  }
  return best;
}

/**
 * The Rules seat's result for this run. The hand-tuned gates get their cutoff from the exam as
 * always; with CURATOR_RULES_FROM_BEST on, a points table is also learned from the best model
 * (curation/rulesDistill.ts) and graded on the same exam beside the table the seat already runs.
 * The seat keeps what it runs unless another option's exam has a strictly higher 2x lower bound - ties keep
 * the incumbent, so the rules don't churn on noise - and a table needs a cutoff to call at.
 */
function rulesSeatResult(
  spec: ContestantSpec,
  cfg: ContestTrainingConfig,
  evidence: { folds: EvalFold[]; heuristicOutOfSample: ScoredOutcome[] },
  pool: RulesTeacherPool,
): ContestantTrainingResult {
  const cooldown = { cooldownMs: cfg.cooldownHours * 3_600_000 };
  const handCalibration = calibrateThresholdForPrecision(
    evidence.heuristicOutOfSample,
    cfg.targets,
    cooldown,
  );
  const handCurve = precisionCurve(evidence.heuristicOutOfSample);
  const handExam = foldsRecord(evidence.folds, "heuristic");
  const hand: ContestantTrainingResult = {
    contestant: spec.id,
    params: {
      kind: RULES_MODEL_KIND,
      minScore: cfg.heuristicMinScore,
      rankCutoff: cfg.heuristicPrecisionGate ? handCalibration.threshold : null,
    },
    metrics: {
      contestant: spec.id,
      contestantName: spec.name,
      folds: evidence.folds,
      verdict: { promote: false, reason: `${spec.name}: the hand-tuned gate, held to its own cutoff` },
      targets: cfg.targets,
      precisionCalibration: handCalibration,
      precisionCurve: handCurve,
      ...(handCalibration.threshold !== null ? { heuristicCalibration: handCalibration } : {}),
      heuristicPrecisionCurve: handCurve,
      exam: handExam,
    },
  };
  if (!cfg.rulesFromBest) return hand;

  interface Option {
    label: string;
    result: ContestantTrainingResult;
    examScore: number | null;
    /** The exam's 2x Wilson lower bound, 0-1: what the options are chosen on. Null with no graded calls. */
    examBound: number | null;
    set: DerivedRuleSet | null;
  }
  const z = Math.max(1, cfg.targets.confidenceZ ?? 0);
  const boundOf = (record: CallRecord) =>
    record.graded > 0 ? wilsonLowerBound(record.wins, record.graded, z) : null;
  const examTable = (set: DerivedRuleSet, label: string): Option | null => {
    const scores = pool.reference.map((r) => rankRuleSet(set, r.features));
    const exam = examineRuleScores(
      pool.reference,
      evidence.folds,
      scores.map((s) => (s > 0 ? s : null)),
      cfg,
    );
    if (exam === null) return null;
    const calibration = calibrateThresholdForPrecision(exam.outOfSample, cfg.targets, cooldown);
    // A table with nowhere to send from can't hold the seat: Rules has to keep calling.
    if (calibration.threshold === null) return null;
    const curve = precisionCurve(exam.outOfSample);
    return {
      label,
      set,
      examScore: recordScore(exam.record, cfg.targets),
      examBound: boundOf(exam.record),
      result: {
        contestant: spec.id,
        params: {
          kind: RULES_MODEL_KIND,
          minScore: cfg.heuristicMinScore,
          rankCutoff: calibration.threshold,
          derived: set,
        },
        metrics: {
          contestant: spec.id,
          contestantName: spec.name,
          folds: evidence.folds,
          verdict: {
            promote: false,
            reason: `${spec.name}: ${set.conditions.length} checks learned from ${set.teacher.name}, held to their own cutoff`,
          },
          targets: cfg.targets,
          precisionCalibration: calibration,
          precisionCurve: curve,
          heuristicPrecisionCurve: [],
          exam: exam.record,
        },
      },
    };
  };

  const handOption: Option = {
    label: "hand-tuned rules",
    result: hand,
    examScore: recordScore(handExam, cfg.targets),
    examBound: boundOf(handExam),
    set: null,
  };
  const current = cfg.currentRules
    ? examTable(cfg.currentRules, `current rules (from ${cfg.currentRules.teacher.name})`)
    : null;
  let fresh: Option | null = null;
  const teacher = pickRulesTeacher(cfg, pool);
  if (teacher !== null && pool.reference.length > 0) {
    const ranks = pool.foldRanks.get(teacher)!;
    const featureNames = MARKET_LEARNER_FEATURE_NAMES.filter(
      (f) => pool.usable === null || pool.usable.has(f),
    );
    const conditions = distillRuleSet(pool.reference, ranks, featureNames);
    if (conditions) {
      const name = pool.names.get(teacher) ?? teacher;
      const set: DerivedRuleSet = {
        conditions,
        teacher: { contestant: teacher, name },
        derivedAt: new Date().toISOString(),
        agreementPct: teacherAgreementPct(
          ranks,
          pool.reference.map((r) => scoreRuleSet({ conditions }, r.features)),
        ),
      };
      fresh = examTable(set, `new rules from ${name}`);
    }
  }

  // The incumbent: the table the seat runs, while it can still call; else the hand-tuned gates.
  const incumbent = current ?? handOption;
  const challengers = [current ? handOption : null, fresh].filter((o): o is Option => o !== null);
  let chosen = incumbent;
  for (const option of challengers) {
    // On the 2x lower bound, not the leaderboard score: its catch points made the loosest table win
    // (model audit 2026-10-14, rules-score R3), the way they did for the Default before #509.
    if (option.examBound !== null && (chosen.examBound === null || option.examBound > chosen.examBound)) {
      chosen = option;
    }
  }
  const options = [incumbent, ...challengers].map((o) => ({ label: o.label, examScore: o.examScore }));
  const fmt = (bound: number | null) =>
    bound === null ? "no graded alerts" : `2x lower bound ${(bound * 100).toFixed(1)}%`;
  const reason =
    chosen === incumbent
      ? cfg.currentRules && !current
        ? `The learned rules found nowhere to alert this run, so Rules went back to the hand-tuned gates (exam ${fmt(handOption.examBound)}).`
        : `Kept the ${incumbent.label} (exam ${fmt(incumbent.examBound)})` +
          (challengers.length > 0
            ? `: ${challengers.map((c) => `${c.label} scored ${fmt(c.examBound)}`).join(", ")}.`
            : teacher === null
              ? ": no trained model to learn from this run."
              : ": couldn't learn a usable table this run.")
      : `Switched to the ${chosen.label} (exam ${fmt(chosen.examBound)}, beating the ${incumbent.label} at ${fmt(incumbent.examBound)}).`;
  const set = chosen.set;
  const rulesInUse: RulesInUse = set
    ? {
        source: "learned",
        lines: describeRuleSet(set),
        teacher: set.teacher,
        derivedAt: set.derivedAt,
        agreementPct: set.agreementPct,
        changed: cfg.currentRules?.derivedAt !== set.derivedAt,
        options,
        reason,
      }
    : {
        source: "hand-tuned",
        lines: [...HAND_TUNED_RULE_LINES],
        changed: cfg.currentRules != null,
        options,
        reason,
      };
  return { ...chosen.result, metrics: { ...chosen.result.metrics, rulesInUse } };
}

/**
 * A checklist seat's run (curation/checklist.ts): both tables refitted on this run's rows and
 * examined walk-forward. Null when neither found anywhere to call; the seat's stored row then
 * stays, as a learner's does when it sits a run out.
 */
function checklistSeatResult(
  spec: ContestantSpec,
  cfg: ContestTrainingConfig,
  rows: readonly TrainingRow[],
  reference: readonly TrainingRow[],
  folds: EvalFold[],
  usable: ReadonlySet<string> | null,
): ContestantTrainingResult | null {
  const settings = spec.checklist!;
  const exam = examineChecklist({
    settings,
    fitRows: rows.filter((r) => r.sampleKind === undefined || r.sampleKind === "event"),
    reference,
    folds,
    entryRows: cfg.checklistEntryRows ?? [],
    featureNames: MARKET_LEARNER_FEATURE_NAMES.filter((f) => usable === null || usable.has(f)),
    targets: cfg.targets,
    cooldownHours: cfg.cooldownHours,
    targetPerHour: cfg.targetPerHour,
    now: new Date(),
  });
  if (!exam.event && !exam.entry) return null;
  const event = exam.event;
  const parts = [
    event
      ? `scanned coins: ${event.set.conditions.length} checks, walk-forward ${describeTally(event.tally, settings.goal)}`
      : "scanned coins: no table that alerts",
    exam.entry
      ? `fast path: ${exam.entry.set.conditions.length} checks, walk-forward ${describeTally(exam.entry.tally, settings.goal)}`
      : "fast path: no table that alerts",
  ];
  const reason = `${spec.name}: ${parts.join("; ")}`;
  const set = event?.set ?? exam.entry!.set;
  const rulesInUse: RulesInUse = {
    source: "learned",
    lines: event ? describeRuleSet(event.set) : [],
    ...(exam.entry ? { entryLines: describeRuleSet(exam.entry.set) } : {}),
    teacher: set.teacher,
    derivedAt: set.derivedAt,
    agreementPct: null,
    changed: true,
    options: [],
    reason,
  };
  const calibration: PrecisionCalibration = event?.calibration ?? {
    threshold: null,
    support: 0,
    winRatePct: null,
    goalRatePct: null,
  };
  return {
    contestant: spec.id,
    params: {
      kind: RULES_MODEL_KIND,
      minScore: cfg.heuristicMinScore,
      // Null: the seat sends nothing on the cycle's moments (a fast-path table only).
      rankCutoff: event?.rankCutoff ?? null,
      ...(event ? { derived: event.set } : {}),
      ...(exam.entry ? { entry: { derived: exam.entry.set, rankCutoff: exam.entry.rankCutoff } } : {}),
    },
    metrics: {
      contestant: spec.id,
      contestantName: spec.name,
      folds,
      verdict: { promote: false, reason },
      targets: checklistTargets(cfg.targets, settings),
      precisionCalibration: calibration,
      precisionCurve: event?.curve ?? [],
      heuristicPrecisionCurve: [],
      ...(event ? { exam: event.record } : {}),
      rulesInUse,
    },
  };
}

/** A contest run with a fixed field - no challengers (offline scripts, tests). */
export async function runContestTraining(
  rows: TrainingRow[],
  cfg: ContestTrainingConfig,
): Promise<ContestantTrainingResult[]> {
  return (await runEvolvingContest(rows, cfg)).results;
}

/**
 * The feed a subscriber sees until they pick a model: the consensus once its latest run gave it
 * a cutoff to call at, else Rules (no consensus yet, or an exam with nothing to set a cutoff
 * from - a default feed that can never send would be no feed at all). The worker and the API
 * both decide with this, so "default" means the same model on both sides.
 */
export function defaultContestant(consensusThreshold: number | null | undefined): string {
  return typeof consensusThreshold === "number" && consensusThreshold < NEVER_EMIT_THRESHOLD
    ? CONSENSUS_CONTESTANT
    : RULES_CONTESTANT;
}
