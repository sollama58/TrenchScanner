import {
  boostedMargin,
  scoreBoosted,
  trainBoostedCurator,
  type BoostedCuratorParams,
  type BoostingRow,
} from "../curation/boosting.js";
import { calibratedWinRateAtRank, fitIsotonicRanks, type CalibrationKnot } from "../curation/calibration.js";
import { isWin } from "../curation/labels.js";
import { BUYER_GROUPS, BUYER_MIX_BAG_KEYS, type BuyerGroup } from "../wallets/webs.js";

/**
 * The coin simulator's admin preview (owner pick "Admin-only preview first", 2026-12-05; study:
 * notes/coin-simulator-2026-12/README.md section 3). Change aspects of a coin (the "knobs": who
 * holds its supply at the decision, and a few of its traits) and read what coins like that really
 * did. Two parts, as the study kept them:
 *
 * - The direct model: boosted trees (curation/boosting.ts, the trainer's own) from the knobs
 *   straight to the odds of a 2x within 15 minutes before a -50% stop, of the stop first, and the
 *   10th / 50th / 90th percentiles of the 15-minute peak. The odds shown are mapped through an
 *   isotonic table fitted on out-of-fold reads (curation/calibration.ts), because in the study the
 *   raw model over-stated its top tenth (41% given, 29% real). Offline it read AUC 0.578 for the
 *   2x and 0.647 for the stop: a reading aid, nowhere near the 75% goal.
 * - The look-alike band: the SIM_LOOKALIKES earlier coins whose out-of-fold reads (2x, stop, peak)
 *   sit nearest the coin's, and the real 15-minute paths and flows of those coins. In the study
 *   the real peak fell under the band's 10th / 50th / 90th percentile 10%, 53% and 91% of the time.
 *
 * The agent simulator (twelve wallet groups trading every 10 seconds on the curve) is not built:
 * it failed the study's validation (AUC 0.52).
 *
 * Pure: rows in, model out; model and settings in, reading out. The trainer's coinSimJob.ts reads
 * the rows and stores the model; the API's routes/coinSim.ts serves readings (the #simulator page).
 */

export const COIN_SIM_MODEL_KIND = "coin-sim-v1";
/** The goal's win window: a 2x within 15 minutes of the decision, before a -50% stop. */
export const SIM_WINDOW_SEC = 900;
/** The look-alike paths' grid: a point every 10 seconds from the decision to 15 minutes. */
export const SIM_PATH_STEP_SEC = 10;
export const SIM_PATH_POINTS = SIM_WINDOW_SEC / SIM_PATH_STEP_SEC + 1;
/** Look-alike coins per reading (the study's 150). */
export const SIM_LOOKALIKES = 150;
/** Fewest rows a fit is attempted on. */
export const SIM_MIN_ROWS = 300;
/**
 * The middle of a knob's range: this percentile of the training rows to its mirror. A knob can be
 * set anywhere from its lowest to its highest training value (SimRange.pcts, owner ask 2026-12-05:
 * "range the knobs from the 0th to the 100th percentile of our data"); lo and hi stay as the
 * study's supported range for models stored before pcts existed.
 */
export const SIM_RANGE_PCT = 0.02;

/**
 * The groups whose bag is a knob. Post-call latecomers, slow holders and exit liquidity are
 * inputs but not knobs: they arrive after the call, so the decision rows hardly vary them
 * (study: medians 0, 98th percentiles 1.8% to 4%). Thin wallets, quick flippers and single-shot
 * wallets were knobs until 2026-12-06 (owner ask: "fewer irrelevant types of traders sliders"):
 * they stay inputs, held at the typical coin's bags.
 */
export const SIM_BAG_KNOB_GROUPS: readonly BuyerGroup[] = [
  "web",
  "webCreatorTied",
  "fastBot",
  "newWallet",
  "regular",
  "launchSniper",
];

/** Coin traits the model reads, by their curation/features.ts names (the study's TRAITS). */
export const SIM_TRAITS = [
  "devBuySupplyPct",
  "devHolding",
  "devLaunchPrior",
  "devLaunchPriorWins",
  "bundledSupplyPct",
  "bundledWalletCount",
  "linkedCreatorPct",
  "linkedWalletPct",
  "sameTimeFundedPct",
  "blockZeroHeldPct",
  "blockZeroBoughtPct",
  "launchBundledBuyers",
  "kolFirstBuyers",
  "kolRecentBuyers",
  "kolTopHolders",
  "kolTopHolderPct",
  "kolBundledPct",
  "launchpadStonks",
  "top10HolderPct",
  "holderCount",
  "nsReferentConf",
  "nsReferentNamed",
  "nsXFit",
  "nsXCredibility23",
  "nsTrendScore",
  "nsHeatCoins",
  "nsCopycat",
  "nsWaveLaunches1h",
  "nsSiblings1h",
  "nsXAuthorFollowersLog",
  "mcapUsd",
  "ageMinutes",
] as const;

/**
 * The traits that are knobs: the study's table of supported knobs. launchpadStonks is left fixed
 * (0.6% of coins are 1); the rest of SIM_TRAITS are inputs held at the coin's own values.
 */
export const SIM_TRAIT_KNOBS = [
  "devBuySupplyPct",
  "bundledSupplyPct",
  "top10HolderPct",
  "holderCount",
  "blockZeroHeldPct",
  "linkedCreatorPct",
  "kolTopHolderPct",
  "kolFirstBuyers",
  "kolRecentBuyers",
  "nsReferentConf",
  "nsXFit",
  "nsTrendScore",
  "nsHeatCoins",
  "mcapUsd",
] as const satisfies readonly (typeof SIM_TRAITS)[number][];

/** The model's input name for a group's bag (% of supply held at the decision). */
export const simBagInput = (g: BuyerGroup) => `simBag_${g}`;

/** The buyer-mix totals the model reads beside the bags. */
export const SIM_MIX_TOTALS = [
  "simPreBuyers",
  "simWebBag",
  "simWebBuyers",
  "simWebCount",
  "simWebMaxWallets",
  "simDevInWeb",
] as const;

/** Every input, in the model's order. */
export const SIM_INPUTS: readonly string[] = [
  ...BUYER_GROUPS.map(simBagInput),
  ...SIM_MIX_TOTALS,
  ...SIM_TRAITS,
];

/** Every knob: the bag knobs, then the trait knobs. */
export const SIM_KNOBS: readonly string[] = [...SIM_BAG_KNOB_GROUPS.map(simBagInput), ...SIM_TRAIT_KNOBS];

export type SimInputs = Record<string, number | null>;

/**
 * A coin's buyer mix at the decision: each group's bag (% of supply), the wallets that bought
 * before it, the web wallets among them, the webs, the largest web's wallets on the coin, and
 * whether its creator is in a web. Read from the stored tape (TokenWalletActivity at the anchor)
 * or from the live mix recorded at the decision (BUYER_MIX_FEATURES).
 */
export interface SimMix {
  bag: Record<BuyerGroup, number>;
  preBuyers: number | null;
  webBuyers: number | null;
  webCount: number | null;
  webMaxWallets: number | null;
  devInWeb: number | null;
}

/**
 * The live mix recorded at a decision (curation/features.ts BUYER_MIX_FEATURES), or null when the
 * row has none. `complete` says whether the page was the coin's whole history: only then are its
 * bags the coin's since launch, as the tape's (and the model's training rows') are.
 */
export function simMixFromFeatures(
  features: Record<string, unknown>,
): { mix: SimMix; complete: boolean } | null {
  const num = (k: string) => {
    const v = features[k];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const bag = {} as Record<BuyerGroup, number>;
  for (const g of BUYER_GROUPS) {
    const v = num(BUYER_MIX_BAG_KEYS[g]);
    if (v === null) return null;
    bag[g] = v;
  }
  return {
    mix: {
      bag,
      preBuyers: num("mixPageBuyers"),
      webBuyers: num("mixWebBuyers"),
      webCount: num("mixWebCount"),
      webMaxWallets: num("mixWebMaxWallets"),
      devInWeb: num("mixDevInWeb"),
    },
    complete: num("mixPageComplete") === 1,
  };
}

/** The model's inputs for a coin: its mix and its traits off the decision row's features. */
export function simInputsOf(mix: SimMix, features: Record<string, unknown>): SimInputs {
  const out: SimInputs = {};
  for (const g of BUYER_GROUPS) out[simBagInput(g)] = mix.bag[g];
  out.simPreBuyers = mix.preBuyers;
  out.simWebBag = mix.bag.web + mix.bag.webCreatorTied;
  out.simWebBuyers = mix.webBuyers;
  out.simWebCount = mix.webCount;
  out.simWebMaxWallets = mix.webMaxWallets;
  out.simDevInWeb = mix.devInWeb;
  for (const t of SIM_TRAITS) {
    const v = features[t];
    out[t] = typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  return out;
}

/**
 * The labels: a 2x within 15 minutes before the stop (the row's clean win, labelValue > 0), and a
 * stop first (it fell through the stop inside the 15 minutes without a clean 2x before it). Beside
 * them the higher tiers the feed reports (owner ask 2026-12-06: "include 4x and 10x odds"): a
 * clean win that reached 4x inside the 30-minute goal window (labelValue is log2 of that peak),
 * and one that reached 10x within the hour (hit10xIn1h; null while that hour is open or untracked).
 */
export function simLabels(o: {
  anchorAt: Date;
  labelValue: number;
  stoppedAt: Date | null;
  hit10x?: boolean | null;
}): {
  win: boolean;
  stop: boolean;
  win4x: boolean;
  win10x: boolean | null;
} {
  const win = isWin(o);
  const stop =
    !win && o.stoppedAt !== null && o.stoppedAt.getTime() - o.anchorAt.getTime() <= SIM_WINDOW_SEC * 1_000;
  const win4x = win && o.labelValue >= Math.log2(4) - 1e-9;
  // A loss can't be a clean 10x; a clean win's 10x is known once its hour closes.
  const win10x = !win ? false : (o.hit10x ?? null);
  return { win, stop, win4x, win10x };
}

/**
 * A coin's 15 minutes after the decision off its recorded price path (PricePathRecord: the last
 * price of each second with a change, `sec` from `startAt`): the price multiple of the decision's
 * price every SIM_PATH_STEP_SEC, and the highest multiple over the window. Null unless the path
 * has a price at or before the decision and runs the whole window (a path that ends early would
 * read a dead coin as flat).
 */
export function simPathOf(
  rows: readonly { sec: number; price: number }[],
  startAt: Date,
  endAt: Date,
  anchorAt: Date,
): { path: number[]; peak: number } | null {
  const a = (anchorAt.getTime() - startAt.getTime()) / 1_000;
  if (rows.length === 0 || a < 0) return null;
  if (endAt.getTime() < anchorAt.getTime() + SIM_WINDOW_SEC * 1_000) return null;
  let i = 0;
  let base: number | null = null;
  while (i < rows.length && rows[i]!.sec <= a) {
    base = rows[i]!.price;
    i++;
  }
  if (base === null || !(base > 0)) return null;
  const path: number[] = [];
  let last = base;
  let peak = 1;
  for (let k = 0; k < SIM_PATH_POINTS; k++) {
    const at = a + k * SIM_PATH_STEP_SEC;
    while (i < rows.length && rows[i]!.sec <= at) {
      last = rows[i]!.price;
      if (last > 0) peak = Math.max(peak, last / base);
      i++;
    }
    path.push(Math.round((last / base) * 1000) / 1000);
  }
  return { path, peak: Math.round(peak * 1000) / 1000 };
}

/** One coin the model is fitted on, and one coin of the look-alike library. */
export interface SimTrainingRow {
  tokenId: string;
  mint: string;
  symbol: string | null;
  anchorAt: Date;
  inputs: SimInputs;
  win: boolean;
  stop: boolean;
  /** A clean 4x within 30 minutes, and a clean 10x within the hour (null: not known); simLabels. */
  win4x?: boolean;
  win10x?: boolean | null;
  /** The 15-minute peak multiple, when a recorded path covers the window. */
  peak: number | null;
  path: number[] | null;
  /** SOL each group (BUYER_GROUPS order) put in and took out over the whole stored tape. */
  solIn: number[];
  solOut: number[];
  /** Wallets of each group that bought before the decision (BUYER_GROUPS order). */
  buyers: number[];
}

export interface SimRange {
  lo: number;
  mid: number;
  hi: number;
  /** Share of the training rows with a value. */
  filled: number;
  /**
   * The value at each whole percentile of the training rows that have one, 0th to 100th (101
   * entries, ascending; whole numbers on a count or flag). Absent on models fitted before it
   * existed: simKnobPcts fills in from lo, mid and hi then.
   */
  pcts?: number[];
}

export interface SimLibraryCoin {
  mint: string;
  symbol: string | null;
  anchorAt: string;
  /** Out-of-fold ranks (0 to 1) of the coin's 2x odds, stop odds and median peak. */
  rWin: number;
  rStop: number;
  rPeak: number;
  win: boolean;
  stop: boolean;
  /** The 4x and 10x tiers (absent on libraries stored before them; 10x null when not known). */
  win4x?: boolean;
  win10x?: boolean | null;
  peak: number | null;
  path: number[] | null;
  solIn: number[];
  solOut: number[];
}

type Forest = Omit<BoostedCuratorParams, "threshold">;

/** The higher win tiers the simulator reads beside the 2x. */
export const SIM_TIERS = ["4x", "10x"] as const;
export type SimTier = (typeof SIM_TIERS)[number];
/** Fewest winners of a tier before it gets a head. */
export const SIM_TIER_MIN_POSITIVES = 25;

export interface SimTierHead {
  head: Forest;
  rankTable: number[];
  calibration: CalibrationKnot[];
  /** The tier's rate over the rows it was fitted on, and how many rows that was. */
  base: number;
  rows: number;
  auc: number | null;
}

export interface CoinSimParams {
  kind: typeof COIN_SIM_MODEL_KIND;
  trainedAt: string;
  rows: number;
  windowFrom: string;
  windowTo: string;
  inputs: string[];
  baseWin: number;
  baseStop: number;
  win: Forest;
  stop: Forest;
  /** Quantiles of the log 15-minute peak multiple. */
  peak: { q10: Forest; q50: Forest; q90: Forest };
  /** Sorted samples of the shipped heads' reads over the training rows: a read's rank among them. */
  rankTables: { win: number[]; stop: number[]; peak: number[] };
  /** Rate by out-of-fold rank (curation/calibration.ts fitIsotonicRanks). */
  calibration: { win: CalibrationKnot[]; stop: CalibrationKnot[] };
  ranges: Record<string, SimRange>;
  /**
   * The generic coin the admin page starts from (owner ask 2026-12-05: "assume a generic coin and
   * let the user adjust the factors"): every input at its median over the training rows, or null
   * (unknown, as the trees read a missing value) where fewer than half the rows have it. Absent on
   * models fitted before it existed; simBaseline fills in from the ranges then.
   */
  baseline?: SimInputs;
  /** Per bag knob: median wallets per % of supply held, so moving a bag moves its buyers too. */
  buyersPerPct: Record<string, number>;
  /**
   * The higher tiers (owner ask 2026-12-06), each its own head with a rank table and calibration
   * fitted the way the 2x's are: "4x" a clean 4x within 30 minutes, "10x" a clean 10x within the
   * hour (fitted on the rows whose 10x is known). Absent on older models, and a tier with too few
   * winners to read is left out.
   */
  tiers?: Partial<Record<SimTier, SimTierHead>>;
  /** Out-of-fold separation on the training rows (time folds): the honest size of the reading. */
  oof: { aucWin: number | null; aucStop: number | null; top5Win: number | null; folds: number };
}

const FOLDS = 4;
const RANK_TABLE_SIZE = 200;
const HP = { maxTrees: 300, learningRate: 0.05, maxDepth: 3, featureSample: 0.5, minLeafRows: 40, l2: 2 };
const HP_QUANTILE = { ...HP, learningRate: 0.1 };

const logPeak = (peak: number) => Math.log(Math.min(50, Math.max(0.2, peak)));

function boostingRows(rows: readonly SimTrainingRow[], label: (r: SimTrainingRow) => number): BoostingRow[] {
  return rows.map((r) => ({
    anchorAt: r.anchorAt,
    tokenId: r.tokenId,
    features: r.inputs,
    labelValue: label(r),
  }));
}

function peakRows(rows: readonly SimTrainingRow[]): BoostingRow[] {
  return rows
    .filter((r) => r.peak !== null)
    .map((r) => ({
      anchorAt: r.anchorAt,
      tokenId: r.tokenId,
      features: r.inputs,
      labelValue: 0,
      target: logPeak(r.peak!),
    }));
}

/** Share of the ascending table strictly below `value`, in [0, 1). */
export function rankIn(table: readonly number[], value: number): number {
  if (table.length === 0) return 0;
  let lo = 0;
  let hi = table.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (table[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo / table.length;
}

/** Each value's rank among all of them, ties sharing the lowest, in [0, 1). */
function ranksOf(values: readonly number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => rankIn(sorted, v));
}

/** An evenly spaced sample of the sorted values. */
function quantileTable(values: readonly number[], size = RANK_TABLE_SIZE): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length <= size) return sorted;
  return Array.from({ length: size }, (_, i) => sorted[Math.floor(((i + 0.5) * sorted.length) / size)]!);
}

/** The area under the ROC curve of a score against 0/1 labels (ties count half). Null with one class. */
export function auc(scores: readonly number[], labels: readonly boolean[]): number | null {
  const idx = scores.map((_, i) => i).sort((a, b) => scores[a]! - scores[b]!);
  let pos = 0;
  let neg = 0;
  let rankSum = 0;
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j < idx.length && scores[idx[j]!] === scores[idx[i]!]) j++;
    const avgRank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) {
      if (labels[idx[k]!]) {
        pos++;
        rankSum += avgRank;
      } else neg++;
    }
    i = j;
  }
  if (pos === 0 || neg === 0) return null;
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Each knob's supported range: SIM_RANGE_PCT to 1 - SIM_RANGE_PCT of the training rows' values. */
export function simRanges(rows: readonly SimTrainingRow[]): Record<string, SimRange> {
  const out: Record<string, SimRange> = {};
  for (const k of SIM_KNOBS) {
    const vals = rows
      .map((r) => r.inputs[k])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
      .sort((a, b) => a - b);
    if (vals.length === 0) continue;
    const round = (v: number) => Math.round(v * 1000) / 1000;
    const whole = vals.every((v) => Number.isInteger(v));
    out[k] = {
      lo: round(percentile(vals, SIM_RANGE_PCT)),
      mid: round(percentile(vals, 0.5)),
      hi: round(percentile(vals, 1 - SIM_RANGE_PCT)),
      filled: round(vals.length / rows.length),
      pcts: Array.from({ length: 101 }, (_, i) => {
        const v = percentile(vals, i / 100);
        return whole ? Math.round(v) : round(v);
      }),
    };
  }
  return out;
}

/**
 * A knob's value at each whole percentile, 0th to 100th: the stored table, or on a model fitted
 * before it existed, straight lines through lo (2nd), mid (50th) and hi (98th), flat beyond them.
 */
export function simKnobPcts(range: SimRange): number[] {
  if (range.pcts && range.pcts.length === 101) return range.pcts;
  const lo = SIM_RANGE_PCT * 100;
  const hi = 100 - lo;
  return Array.from({ length: 101 }, (_, i) => {
    if (i <= lo) return range.lo;
    if (i >= hi) return range.hi;
    const v =
      i <= 50
        ? range.lo + ((range.mid - range.lo) * (i - lo)) / (50 - lo)
        : range.mid + ((range.hi - range.mid) * (i - 50)) / (hi - 50);
    return Math.round(v * 1000) / 1000;
  });
}

/** The lowest and highest value a knob can be set to: its 0th and 100th percentile. */
export function simKnobBounds(range: SimRange): { min: number; max: number } {
  const pcts = simKnobPcts(range);
  return { min: pcts[0]!, max: pcts[100]! };
}

/**
 * The typical coin: each input's median over the rows that have it, or null where fewer than half
 * do (a sparse narrative read is more honestly unknown than a made-up middle value). Integer-like
 * inputs (counts, 0/1 flags) are rounded so the generic coin is one that could exist.
 */
export function simBaselineOf(rows: readonly SimTrainingRow[]): SimInputs {
  const out: SimInputs = {};
  for (const k of SIM_INPUTS) {
    const vals = rows
      .map((r) => r.inputs[k])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
      .sort((a, b) => a - b);
    if (vals.length < rows.length / 2) {
      out[k] = null;
      continue;
    }
    const mid = percentile(vals, 0.5);
    out[k] = vals.every((v) => Number.isInteger(v)) ? Math.round(mid) : Math.round(mid * 1000) / 1000;
  }
  // The web totals follow from the bags, as applySimKnobs keeps them.
  out.simWebBag =
    Math.round(((out[simBagInput("web")] ?? 0) + (out[simBagInput("webCreatorTied")] ?? 0)) * 1000) / 1000;
  return out;
}

/**
 * The generic coin of a stored model: its baseline, or on a model fitted before baselines were
 * stored, each knob at its range's median and every other input unknown.
 */
export function simBaseline(model: Pick<CoinSimParams, "baseline" | "ranges">): SimInputs {
  if (model.baseline) return { ...model.baseline };
  const out: SimInputs = Object.fromEntries(SIM_INPUTS.map((k) => [k, null]));
  for (const k of SIM_KNOBS) if (model.ranges[k]) out[k] = model.ranges[k].mid;
  out.simWebBag = (out[simBagInput("web")] ?? 0) + (out[simBagInput("webCreatorTied")] ?? 0);
  return out;
}

/** Per bag knob, the median wallets per % of supply on rows where the group holds 0.5%+. */
function buyersPerPctOf(rows: readonly SimTrainingRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const g of SIM_BAG_KNOB_GROUPS) {
    const gi = BUYER_GROUPS.indexOf(g);
    const ratios = rows
      .filter((r) => (r.inputs[simBagInput(g)] ?? 0) >= 0.5)
      .map((r) => r.buyers[gi]! / r.inputs[simBagInput(g)]!)
      .sort((a, b) => a - b);
    out[g] = ratios.length > 0 ? Math.round(percentile(ratios, 0.5) * 1000) / 1000 : 0;
  }
  return out;
}

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Fits the model and its look-alike library from the training rows (any order). Every coin's
 * library reads are out of fold: FOLDS blocks by time, each read by heads fitted on the others,
 * and the calibration is fitted on those reads. Throws under SIM_MIN_ROWS rows or with no wins.
 */
export async function fitCoinSim(
  input: readonly SimTrainingRow[],
  now: Date = new Date(),
): Promise<{ model: CoinSimParams; library: SimLibraryCoin[] }> {
  if (input.length < SIM_MIN_ROWS) throw new Error(`too few rows to fit (${input.length} < ${SIM_MIN_ROWS})`);
  const rows = [...input].sort((a, b) => a.anchorAt.getTime() - b.anchorAt.getTime());
  if (!rows.some((r) => r.win) || !rows.some((r) => r.stop)) throw new Error("no wins or no stops to fit");
  const featureNames = [...SIM_INPUTS];
  const winRows = boostingRows(rows, (r) => (r.win ? 1 : 0));
  const stopRows = boostingRows(rows, (r) => (r.stop ? 1 : 0));

  // ---- Out-of-fold reads.
  const oofWin = new Array<number>(rows.length).fill(NaN);
  const oofStop = new Array<number>(rows.length).fill(NaN);
  const oofPeak = new Array<number>(rows.length).fill(NaN);
  const foldOf = (i: number) => Math.floor((i * FOLDS) / rows.length);
  for (let k = 0; k < FOLDS; k++) {
    const train = rows.filter((_, i) => foldOf(i) !== k);
    const test = rows.map((r, i) => ({ r, i })).filter(({ i }) => foldOf(i) === k);
    const [w, s, p] = [
      await trainBoostedCurator(
        boostingRows(train, (r) => (r.win ? 1 : 0)),
        { ...HP, featureNames, bagSeeds: 1 },
      ),
      await trainBoostedCurator(
        boostingRows(train, (r) => (r.stop ? 1 : 0)),
        { ...HP, featureNames, bagSeeds: 1 },
      ),
      await trainBoostedCurator(peakRows(train).length > 0 ? peakRows(train) : peakRows(rows), {
        ...HP_QUANTILE,
        featureNames,
        bagSeeds: 1,
        objective: "quantile",
        quantileAlpha: 0.5,
      }),
    ];
    for (const { r, i } of test) {
      oofWin[i] = scoreBoosted(w, r.inputs);
      oofStop[i] = scoreBoosted(s, r.inputs);
      oofPeak[i] = boostedMargin(p, r.inputs);
    }
    await yieldNow();
  }
  const rWin = ranksOf(oofWin);
  const rStop = ranksOf(oofStop);
  const rPeak = ranksOf(oofPeak);
  const wins = rows.map((r) => r.win);
  const stops = rows.map((r) => r.stop);
  const top = [...rows.keys()]
    .sort((a, b) => oofWin[b]! - oofWin[a]!)
    .slice(0, Math.max(1, Math.round(rows.length * 0.05)));

  // ---- The shipped heads, on every row.
  const win = await trainBoostedCurator(winRows, { ...HP, featureNames, bagSeeds: 3 });
  const stop = await trainBoostedCurator(stopRows, { ...HP, featureNames, bagSeeds: 1 });
  const pr = peakRows(rows);
  const quantile = (alpha: number) =>
    trainBoostedCurator(pr, {
      ...HP_QUANTILE,
      featureNames,
      bagSeeds: 1,
      objective: "quantile",
      quantileAlpha: alpha,
    });
  const q10 = await quantile(0.1);
  const q50 = await quantile(0.5);
  const q90 = await quantile(0.9);

  const tiers: Partial<Record<SimTier, SimTierHead>> = {};
  for (const tier of SIM_TIERS) {
    const fitted = await fitTier(
      rows,
      (r) => (tier === "4x" ? (r.win4x ?? null) : (r.win10x ?? null)),
      foldOf,
    );
    if (fitted) tiers[tier] = fitted;
  }

  const model: CoinSimParams = {
    kind: COIN_SIM_MODEL_KIND,
    trainedAt: now.toISOString(),
    rows: rows.length,
    windowFrom: rows[0]!.anchorAt.toISOString(),
    windowTo: rows[rows.length - 1]!.anchorAt.toISOString(),
    inputs: featureNames,
    baseWin: wins.filter(Boolean).length / rows.length,
    baseStop: stops.filter(Boolean).length / rows.length,
    win,
    stop,
    peak: { q10, q50, q90 },
    rankTables: {
      win: quantileTable(rows.map((r) => scoreBoosted(win, r.inputs))),
      stop: quantileTable(rows.map((r) => scoreBoosted(stop, r.inputs))),
      peak: quantileTable(rows.map((r) => boostedMargin(q50, r.inputs))),
    },
    calibration: {
      win: fitIsotonicRanks(rWin.map((rank, i) => ({ rank, won: wins[i] ? 1 : 0 }))),
      stop: fitIsotonicRanks(rStop.map((rank, i) => ({ rank, won: stops[i] ? 1 : 0 }))),
    },
    ranges: simRanges(rows),
    ...(Object.keys(tiers).length > 0 ? { tiers } : {}),
    baseline: simBaselineOf(rows),
    buyersPerPct: buyersPerPctOf(rows),
    oof: {
      aucWin: auc(oofWin, wins),
      aucStop: auc(oofStop, stops),
      top5Win: top.filter((i) => wins[i]).length / top.length,
      folds: FOLDS,
    },
  };
  const library: SimLibraryCoin[] = rows.map((r, i) => ({
    mint: r.mint,
    symbol: r.symbol,
    anchorAt: r.anchorAt.toISOString(),
    rWin: rWin[i]!,
    rStop: rStop[i]!,
    rPeak: rPeak[i]!,
    win: r.win,
    stop: r.stop,
    ...(r.win4x !== undefined ? { win4x: r.win4x } : {}),
    ...(r.win10x !== undefined ? { win10x: r.win10x } : {}),
    peak: r.peak,
    path: r.path,
    solIn: r.solIn.map((v) => Math.round(v * 1000) / 1000),
    solOut: r.solOut.map((v) => Math.round(v * 1000) / 1000),
  }));
  return { model, library };
}

/**
 * One higher tier's head, fitted like the 2x's: out-of-fold reads over the same time folds for the
 * calibration, then a head on every row. Rows whose tier is unknown (null) are left out. Null when
 * the tier has fewer than SIM_TIER_MIN_POSITIVES winners (or losers) to learn from.
 */
async function fitTier(
  rows: readonly SimTrainingRow[],
  label: (r: SimTrainingRow) => boolean | null,
  foldOf: (i: number) => number,
): Promise<SimTierHead | null> {
  const featureNames = [...SIM_INPUTS];
  const known = rows.map((r, i) => ({ r, i, y: label(r) })).filter((x) => x.y !== null);
  const positives = known.filter((x) => x.y).length;
  if (positives < SIM_TIER_MIN_POSITIVES || known.length - positives < SIM_TIER_MIN_POSITIVES) return null;
  const toRows = (list: typeof known) =>
    boostingRows(
      list.map((x) => x.r),
      (r) => (label(r) ? 1 : 0),
    );
  const oof: number[] = [];
  const ys: boolean[] = [];
  for (let k = 0; k < FOLDS; k++) {
    const train = known.filter((x) => foldOf(x.i) !== k);
    const test = known.filter((x) => foldOf(x.i) === k);
    if (test.length === 0) continue;
    if (!train.some((x) => x.y)) {
      // A fold with no winner to learn from reads every test row the same.
      for (const x of test) {
        oof.push(0);
        ys.push(x.y === true);
      }
      continue;
    }
    const h = await trainBoostedCurator(toRows(train), { ...HP, featureNames, bagSeeds: 1 });
    for (const x of test) {
      oof.push(scoreBoosted(h, x.r.inputs));
      ys.push(x.y === true);
    }
    await yieldNow();
  }
  const ranks = ranksOf(oof);
  const head = await trainBoostedCurator(toRows(known), { ...HP, featureNames, bagSeeds: 1 });
  return {
    head,
    rankTable: quantileTable(known.map((x) => scoreBoosted(head, x.r.inputs))),
    calibration: fitIsotonicRanks(ranks.map((rank, i) => ({ rank, won: ys[i] ? 1 : 0 }))),
    base: Math.round((positives / known.length) * 10_000) / 10_000,
    rows: known.length,
    auc: auc(oof, ys),
  };
}

/** The most of the supply the buyer groups' bags may hold together (they never share a wallet). */
export const SIM_MAX_SUPPLY_PCT = 100;

/** The buyer groups' bags together, % of supply. */
export const simBagsTotal = (inputs: SimInputs) =>
  BUYER_GROUPS.reduce((s, g) => s + Math.max(0, inputs[simBagInput(g)] ?? 0), 0);

/** A knob setting the model doesn't support. */
export class SimRangeError extends Error {
  constructor(
    readonly knob: string,
    readonly value: number,
    readonly range: SimRange | undefined,
  ) {
    super(
      range
        ? `${knob}=${value} is outside the supported range ${simKnobBounds(range).min} to ${simKnobBounds(range).max}`
        : `${knob} is not a knob`,
    );
  }
}

/**
 * The coin's inputs with the settings applied, after checking each against its range (its 0th to
 * 100th percentile, simKnobBounds).
 * A bag knob moves its group's bag, the webs' total bag, and the wallets that bought before the
 * decision by the group's typical wallets per % (buyersPerPct), as the study moved wallets and bag
 * together. Throws SimRangeError on an unknown knob or a value outside its range.
 */
export function applySimKnobs(
  model: Pick<CoinSimParams, "ranges" | "buyersPerPct">,
  inputs: SimInputs,
  settings: Readonly<Record<string, number>>,
): SimInputs {
  const out: SimInputs = { ...inputs };
  for (const [knob, value] of Object.entries(settings)) {
    const range = model.ranges[knob];
    if (!SIM_KNOBS.includes(knob) || !range) throw new SimRangeError(knob, value, undefined);
    const { min, max } = simKnobBounds(range);
    if (!Number.isFinite(value) || value < min - 1e-9 || value > max + 1e-9)
      throw new SimRangeError(knob, value, range);
    const group = SIM_BAG_KNOB_GROUPS.find((g) => simBagInput(g) === knob);
    if (group) {
      const before = out[knob] ?? 0;
      const delta = (value - before) * (model.buyersPerPct[group] ?? 0);
      if (out.simPreBuyers !== null && out.simPreBuyers !== undefined)
        out.simPreBuyers = Math.max(0, Math.round(out.simPreBuyers + delta));
      if ((group === "web" || group === "webCreatorTied") && typeof out.simWebBuyers === "number")
        out.simWebBuyers = Math.max(0, Math.round(out.simWebBuyers + delta));
      out[knob] = value;
      out.simWebBag = (out[simBagInput("web")] ?? 0) + (out[simBagInput("webCreatorTied")] ?? 0);
    } else {
      out[knob] = value;
    }
  }
  // Every wallet is in one group, so the bags can't hold more than the whole supply (user ask
  // 2026-12-06: "make sure total supply doesn't exceed 100%").
  const total = simBagsTotal(out);
  if (total > SIM_MAX_SUPPLY_PCT + 1e-6) {
    const err = new SimRangeError("supply", total, undefined);
    err.message = `the wallet groups would hold ${Math.round(total * 100) / 100}% of the supply, over ${SIM_MAX_SUPPLY_PCT}%`;
    throw err;
  }
  return out;
}

export interface SimReading {
  /** Calibrated odds of a 2x within 15 minutes before the stop, and of the stop first. */
  winPct: number | null;
  stopPct: number | null;
  /** The heads' ranks among the training rows (0 to 1). */
  winRank: number;
  stopRank: number;
  /** The model's 10th / 50th / 90th percentile of the 15-minute peak multiple. */
  peak: { p10: number; p50: number; p90: number };
  /** Calibrated odds of a clean 4x within 30 minutes and a clean 10x within the hour; null without the tier's head. */
  tiers: Record<SimTier, number | null>;
}

/** The model's reading of a coin's inputs. */
export function simRead(model: CoinSimParams, inputs: SimInputs): SimReading {
  const winRank = rankIn(model.rankTables.win, scoreBoosted(model.win, inputs));
  const stopRank = rankIn(model.rankTables.stop, scoreBoosted(model.stop, inputs));
  const p = [model.peak.q10, model.peak.q50, model.peak.q90].map((f) => Math.exp(boostedMargin(f, inputs)));
  // Quantile heads fitted apart can cross; the band is shown in order.
  const [p10, p50, p90] = p.sort((a, b) => a - b) as [number, number, number];
  const pct = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 10);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    winPct: pct(calibratedWinRateAtRank(calibrationOf(model.calibration.win), winRank)),
    stopPct: pct(calibratedWinRateAtRank(calibrationOf(model.calibration.stop), stopRank)),
    winRank: round(winRank),
    stopRank: round(stopRank),
    peak: { p10: round(p10), p50: round(p50), p90: round(p90) },
    tiers: Object.fromEntries(
      SIM_TIERS.map((t) => {
        const h = model.tiers?.[t];
        if (!h) return [t, null];
        const rank = rankIn(h.rankTable, scoreBoosted(h.head, inputs));
        return [t, pct(calibratedWinRateAtRank(calibrationOf(h.calibration), rank))];
      }),
    ) as Record<SimTier, number | null>,
  };
}

const calibrationOf = (knots: CalibrationKnot[]) => ({
  kind: "isotonic-rank-v1" as const,
  quantiles: [],
  knots,
  calls: 0,
  windowFrom: "",
  windowTo: "",
});

export interface SimLookalikes {
  coins: number;
  /** Share of the look-alikes that won, and that stopped first. */
  winShare: number;
  stopShare: number;
  /** Share that reached each higher tier, among those whose tier is known; null on older libraries. */
  tierShare: Record<SimTier, number | null>;
  /** Look-alikes with a recorded path, and the 10th / 25th / 50th / 75th / 90th percentile at each grid point. */
  withPath: number;
  band: { sec: number; p10: number; p25: number; p50: number; p75: number; p90: number }[];
  /** The 10th / 50th / 90th percentile of the look-alikes' real 15-minute peaks. */
  peak: { p10: number; p50: number; p90: number } | null;
  /** Their real paths (multiples on the grid), nearest first. */
  paths: {
    mint: string;
    symbol: string | null;
    anchorAt: string;
    win: boolean;
    stop: boolean;
    path: number[];
  }[];
  /** Who traded them: per group, mean SOL in and out over the stored tape, and the share where it bought. */
  traded: { group: BuyerGroup; solIn: number; solOut: number; boughtShare: number }[];
}

/**
 * The SIM_LOOKALIKES library coins nearest the reading, by distance in rank space (2x odds, stop
 * odds, median peak): ranks carry from the fold heads that read the library to the shipped heads
 * that read the coin, where raw probabilities don't (curation/calibration.ts). `exclude` leaves out
 * the coin itself.
 */
export function simLookalikes(
  library: readonly SimLibraryCoin[],
  reading: { winRank: number; stopRank: number; peakRank: number },
  exclude?: string,
  k = SIM_LOOKALIKES,
): SimLookalikes {
  const near = library
    .filter((c) => c.mint !== exclude)
    .map((c) => ({
      c,
      d:
        (c.rWin - reading.winRank) ** 2 +
        (c.rStop - reading.stopRank) ** 2 +
        (c.rPeak - reading.peakRank) ** 2,
    }))
    .sort((a, b) => a.d - b.d)
    .slice(0, k)
    .map((x) => x.c);
  const withPath = near.filter((c) => c.path !== null);
  const band: SimLookalikes["band"] = [];
  if (withPath.length > 0) {
    for (let j = 0; j < SIM_PATH_POINTS; j++) {
      const vals = withPath.map((c) => c.path![j]!).sort((a, b) => a - b);
      band.push({
        sec: j * SIM_PATH_STEP_SEC,
        p10: percentile(vals, 0.1),
        p25: percentile(vals, 0.25),
        p50: percentile(vals, 0.5),
        p75: percentile(vals, 0.75),
        p90: percentile(vals, 0.9),
      });
    }
  }
  const peaks = near
    .map((c) => c.peak)
    .filter((p): p is number => p !== null)
    .sort((a, b) => a - b);
  const n = Math.max(1, near.length);
  return {
    coins: near.length,
    winShare: near.filter((c) => c.win).length / n,
    stopShare: near.filter((c) => c.stop).length / n,
    tierShare: Object.fromEntries(
      SIM_TIERS.map((t) => {
        const known = near
          .map((c) => (t === "4x" ? c.win4x : c.win10x))
          .filter((v): v is boolean => typeof v === "boolean");
        return [t, known.length === 0 ? null : known.filter(Boolean).length / known.length];
      }),
    ) as Record<SimTier, number | null>,
    withPath: withPath.length,
    band,
    peak:
      peaks.length > 0
        ? { p10: percentile(peaks, 0.1), p50: percentile(peaks, 0.5), p90: percentile(peaks, 0.9) }
        : null,
    paths: withPath.map((c) => ({
      mint: c.mint,
      symbol: c.symbol,
      anchorAt: c.anchorAt,
      win: c.win,
      stop: c.stop,
      path: c.path!,
    })),
    traded: BUYER_GROUPS.map((group, gi) => ({
      group,
      solIn: near.reduce((s, c) => s + (c.solIn[gi] ?? 0), 0) / n,
      solOut: near.reduce((s, c) => s + (c.solOut[gi] ?? 0), 0) / n,
      boughtShare: near.filter((c) => (c.solIn[gi] ?? 0) > 0).length / n,
    })),
  };
}

/** The reading's rank of the median peak, for simLookalikes. */
export function simPeakRank(model: CoinSimParams, inputs: SimInputs): number {
  return rankIn(model.rankTables.peak, boostedMargin(model.peak.q50, inputs));
}

/** What each group is called on the admin page (the study's names). */
export const SIM_GROUP_LABELS: Record<BuyerGroup, string> = {
  launchSniper: "Launch snipers",
  fastBot: "Fast bots",
  regular: "Regulars",
  quickFlipper: "Quick flippers",
  singleShot: "Single-shot wallets",
  latecomer: "Post-call latecomers",
  slowHolder: "Slow holders",
  exitLiquidity: "Exit liquidity",
  thin: "Thin wallets (1-4 coins)",
  newWallet: "New wallets",
  web: "Webs",
  webCreatorTied: "Webs with a coin launcher",
};

/** What each knob is called on the admin page, and its unit. */
export const SIM_KNOB_LABELS: Record<string, { label: string; unit: string }> = {
  ...Object.fromEntries(
    SIM_BAG_KNOB_GROUPS.map((g) => [
      simBagInput(g),
      { label: `${SIM_GROUP_LABELS[g]}' bag`, unit: "% of supply" },
    ]),
  ),
  devBuySupplyPct: { label: "Dev buy", unit: "% of supply" },
  bundledSupplyPct: { label: "Bundled supply", unit: "% of supply" },
  top10HolderPct: { label: "Top 10 holders", unit: "% of supply" },
  holderCount: { label: "Holders", unit: "wallets" },
  blockZeroHeldPct: { label: "Block 0 snipers hold", unit: "% of supply" },
  linkedCreatorPct: { label: "Creator-linked wallets hold", unit: "% of supply" },
  kolTopHolderPct: { label: "KOLs hold", unit: "% of supply" },
  kolFirstBuyers: { label: "KOLs among first buyers", unit: "wallets" },
  kolRecentBuyers: { label: "KOLs among recent buyers", unit: "wallets" },
  nsReferentConf: { label: "Referent confidence", unit: "0 to 1" },
  nsXFit: { label: "X account fit", unit: "0 to 1" },
  nsTrendScore: { label: "Trend score", unit: "0 to 1" },
  nsHeatCoins: { label: "Coins on the same theme", unit: "coins" },
  mcapUsd: { label: "Market cap at the decision", unit: "USD" },
};
