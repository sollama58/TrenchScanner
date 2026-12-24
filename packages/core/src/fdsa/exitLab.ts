import {
  scoreLearnedTrader,
  trainLearnedTrader,
  type LearnedNet,
  type LearnedTraderModel,
} from "./learnedTrader.js";
import { runExitRoster, type ExitRosterEntry } from "./exitRoster.js";
import { dayOf, emptyPlanDayStats, planScore, type ExitPickRule } from "./exitPick.js";
import { decideAdaptiveExit, type FdsaExitReason, type FdsaPositionState } from "./adaptiveExit.js";
import {
  FDSA_DEFAULT_EXIT_PLAN,
  FDSA_PRE_LAB_EXIT_PLAN,
  FDSA_HARD_FLOOR_MULTIPLE,
  fdsaExitPlanSchema,
  type FdsaExitPlan,
} from "./exitPlan.js";

/**
 * The FDSA exit lab (owner decision 2026-11-07, "Lab, tuned rule, then learned"): replays an exit
 * plan over a coin's recorded second-by-second price path (PricePathRecord) as FDSA's paper desk
 * would have run it, so exit ideas are measured on thousands of curated alerts instead of FDSA's
 * handful of trades. Phase 1 of the trader models: the replay and a search over the plan's own
 * settings, picked on earlier days and reported on later ones. The learned per-tick trader (phase
 * 2) is scored on the same replay.
 *
 * Pure: the worker's fdsaExitLabJob.ts loads the paths and alerts, this runs the plans. The
 * decision on every tick is the real engine's (decideAdaptiveExit), so the lab and the desk can't
 * drift apart.
 *
 * Frictions: the fill at the alert itself (owner decision 2026-12-09, no artificial delay; until then
 * 16 s, the desk's alert-to-fill time on its first 14 trades, 2026-11-02 to 11-04), the paper pass prices open positions every 10 s
 * (PAPER_TRADING_INTERVAL_MS), and every fill pays the desk's 1% fill penalty. A sale fills at the
 * price a couple of seconds after the tick that decided it, so a crash between ticks fills through
 * the floor as it did live (VC on 2026-11-03: floor 1.50x, filled at 1.10x).
 *
 * Paths cover the curve tape's follow (a coin's first PRICE_PATH_FOLLOW_MINUTES, or to graduation).
 * A position still open when its path ends is marked at the path's last price ("path_end") and
 * counted, so a plan that wins only by holding past what the lab can see shows it.
 */

/** One recorded second, relative to the alert: seconds after it, and the price over the alert's. */
export interface LabPoint {
  sec: number;
  /** Price as a multiple of the price at the alert second. */
  rel: number;
  /** Net SOL into the curve over the second, and its price changes, when the recording has them. */
  netSol?: number;
  changes?: number;
}

/**
 * A path's points packed into typed columns: 28 bytes a point, against about 100 as LabPoint
 * objects (an object, its array slot and a boxed double for each fractional field). The exit lab
 * holds every replayed call's path at once, 15,000 calls on the three-hour window, and as objects
 * they alone filled about 600 MB of the trainer's 1 GB thread: every run from 2026-12-21 02:37 on
 * died "JS heap out of memory" (ERR_WORKER_OUT_OF_MEMORY) once the long window's calls neared the
 * cap. The columns sit outside the V8 heap. A missing netSol or changes is NaN.
 */
export class PackedLabPoints {
  readonly length: number;
  private readonly secs: Float64Array;
  private readonly rels: Float64Array;
  private readonly netSols: Float64Array | null;
  /** Whole counts, exact in a float32. */
  private readonly changeCounts: Float32Array | null;

  constructor(points: readonly LabPoint[]) {
    const n = points.length;
    this.length = n;
    this.secs = new Float64Array(n);
    this.rels = new Float64Array(n);
    const hasNet = points.some((p) => p.netSol !== undefined);
    const hasChanges = points.some((p) => p.changes !== undefined);
    this.netSols = hasNet ? new Float64Array(n) : null;
    this.changeCounts = hasChanges ? new Float32Array(n) : null;
    for (let i = 0; i < n; i++) {
      const p = points[i]!;
      this.secs[i] = p.sec;
      this.rels[i] = p.rel;
      if (this.netSols) this.netSols[i] = p.netSol ?? Number.NaN;
      if (this.changeCounts) this.changeCounts[i] = p.changes ?? Number.NaN;
    }
  }

  sec(i: number): number {
    return this.secs[i]!;
  }
  rel(i: number): number {
    return this.rels[i]!;
  }
  netSol(i: number): number | undefined {
    const v = this.netSols?.[i];
    return v === undefined || Number.isNaN(v) ? undefined : v;
  }
  changes(i: number): number | undefined {
    const v = this.changeCounts?.[i];
    return v === undefined || Number.isNaN(v) ? undefined : v;
  }
  /** The last point's second, 0 when there is none. */
  lastSec(): number {
    return this.length > 0 ? this.secs[this.length - 1]! : 0;
  }
  /** The points back as objects (tests, reports). */
  toArray(): LabPoint[] {
    const out: LabPoint[] = [];
    for (let i = 0; i < this.length; i++) {
      const pt: LabPoint = { sec: this.sec(i), rel: this.rel(i) };
      const net = this.netSol(i);
      const ch = this.changes(i);
      if (net !== undefined) pt.netSol = net;
      if (ch !== undefined) pt.changes = ch;
      out.push(pt);
    }
    return out;
  }
}

/** A trade's points as given: packed (the lab's loads) or plain objects (tests, one-off callers). */
export type LabPoints = PackedLabPoints | readonly LabPoint[];

const packedOf = new WeakMap<readonly LabPoint[], PackedLabPoints>();

/** `points` packed, a plain array packed once and remembered, so a replay reads one layout. */
export function packedLabPoints(points: LabPoints): PackedLabPoints {
  if (points instanceof PackedLabPoints) return points;
  let packed = packedOf.get(points);
  if (!packed) packedOf.set(points, (packed = new PackedLabPoints(points)));
  return packed;
}

export interface LabTrade {
  /** CuratedAlert id (or any stable id). */
  id: string;
  mint: string;
  alertAt: Date;
  /** Seconds after the alert, ascending, each a price change; the first at or before 0. */
  points: LabPoints;
  /** FDSA's screen shortlisted it: the population the desk actually trades from. */
  shortlisted?: boolean;
  /** Claude's own entry plan, when FDSA reviewed the coin and planned a trade. */
  claudePlan?: FdsaExitPlan | null;
  /**
   * The recorded seconds before the alert (negative `sec`, oldest first, the same `rel` scale): the
   * learned trader's run-in inputs (learnedTrader.ts). The replay never reads them.
   */
  pre?: LabPoints;
  /**
   * Seconds after the alert the recording vouches for (its end, quiet stretches included), for
   * the stack exam's entry grading. Absent: the last point's second.
   */
  coveredSec?: number;
  /** The coin at the buy, for the learned trader's context inputs (learnedTrader.ts). */
  context?: LabCallContext;
}

/**
 * The coin at the buy (CuratedAlert), for the learned trader. Nothing the calling seat said: the
 * exit model must judge a position on the coin alone, whichever model called it (user ask
 * 2026-12-09, "make sure the Exit models truly operate independently of the Alert Models"; the
 * seat's confidence and calibrated odds were inputs from 2026-12-09 until then).
 */
export interface LabCallContext {
  /** Market cap at the buy (the alert), USD. */
  mcapUsd: number | null;
}

export interface LabFrictions {
  /** Seconds from the alert to the entry fill. */
  entryDelaySec: number;
  /** Seconds between the desk's price checks. */
  tickSec: number;
  /** Seconds from the deciding tick to the sale's fill. */
  sellDelaySec: number;
  /** Fill penalty on every buy and sale, percent (the desk's fillPenaltyBps / 100). */
  fillPenaltyPct: number;
}

/** The desk's pricing and fill penalty, entered at the alert (see the module comment). */
export const FDSA_LAB_FRICTIONS: LabFrictions = {
  entryDelaySec: 0,
  tickSec: 10,
  sellDelaySec: 2,
  fillPenaltyPct: 1,
};

/** The same desk pricing every second, as it could off the curve tape's stream. */
export const FDSA_LAB_STREAM_FRICTIONS: LabFrictions = { ...FDSA_LAB_FRICTIONS, tickSec: 1, sellDelaySec: 1 };

/** "learned": the learned trader sold the last of the position (learnedTrader.ts). */
export type LabExitReason = FdsaExitReason | "path_end" | "learned";

/** What a tick hook sees: the moment the engine has decided to hold. */
export interface LabTick {
  /** Seconds after the alert. */
  sec: number;
  /** Seconds since the entry filled. */
  heldSec: number;
  multiple: number;
  peakMultiple: number;
  floorMultiple: number;
  soldFraction: number;
  /** The entry's price over the alert's, penalty included: a path price / this = a multiple. */
  entryRel: number;
  /**
   * What the position would end with, per unit of SOL put in, if everything held were sold on
   * this tick: proceeds so far plus the rest at the fill a sell delay later, after the penalty.
   */
  exitValue: number;
}

export interface LabResult {
  /** Return on the SOL put in, percent, after the fill penalty. */
  returnPct: number;
  /** Why the last of the position was sold. */
  reason: LabExitReason;
  holdSec: number;
  /** The highest multiple of the entry the path reached while the position was open. */
  pathPeak: number;
}

/** A step function over the points: the price at `sec` is the last change at or before it. */
class PathCursor {
  private i = 0;
  constructor(private readonly points: PackedLabPoints) {}
  /** Price at `sec`; `sec` must not go backwards between calls. */
  at(sec: number): number {
    const p = this.points;
    while (this.i + 1 < p.length && p.sec(this.i + 1) <= sec) this.i += 1;
    return p.rel(this.i);
  }
  /** Highest price over (from, to], moving the cursor to `to`. */
  maxTo(to: number): number {
    const p = this.points;
    let max = p.rel(this.i);
    while (this.i + 1 < p.length && p.sec(this.i + 1) <= to) {
      this.i += 1;
      if (p.rel(this.i) > max) max = p.rel(this.i);
    }
    return max;
  }
}

/**
 * Replays `plan` on one trade as the paper desk would. Null when the path ends before the entry
 * would have filled, or starts after the alert (no price to enter at).
 */
export function replayExitPlan(
  trade: LabTrade,
  plan: FdsaExitPlan,
  fr: LabFrictions,
  /**
   * Asked on every tick the plan holds: true sells everything held ("learned"); a number is the
   * share of the ORIGINAL position that should be sold by now (the learned trader's scale-out), so
   * the gap over what is already sold is sold, never bought back. False or 0 holds.
   */
  exitNow?: (tick: LabTick) => boolean | number,
): LabResult | null {
  const pts = packedLabPoints(trade.points);
  if (pts.length === 0 || pts.sec(0) > 0) return null;
  const last = pts.lastSec();
  if (last <= fr.entryDelaySec) return null;
  const pen = fr.fillPenaltyPct / 100;
  // Two cursors: one on the tick the decision is made at, one at the fill a little later.
  const tick = new PathCursor(pts);
  const fill = new PathCursor(pts);
  const peakCursor = new PathCursor(pts);
  const entryRel = tick.at(fr.entryDelaySec) * (1 + pen);
  peakCursor.at(fr.entryDelaySec);
  if (!(entryRel > 0)) return null;

  const openedAt = new Date(0);
  const state: FdsaPositionState = {
    openedAt,
    peakMultiple: null,
    floorMultiple: FDSA_HARD_FLOOR_MULTIPLE,
    soldFraction: 0,
  };
  let proceeds = 0;
  let pathPeak = 1;
  for (let t = fr.entryDelaySec + fr.tickSec; ; t += fr.tickSec) {
    const atEnd = t >= last;
    const now = Math.min(t, last);
    pathPeak = Math.max(pathPeak, peakCursor.maxTo(now) / entryRel);
    const multiple = tick.at(now) / entryRel;
    if (atEnd) {
      const left = Math.max(0, 1 - state.soldFraction);
      proceeds += left * multiple * (1 - pen);
      return finish(proceeds, "path_end", now - fr.entryDelaySec, pathPeak);
    }
    const decision = decideAdaptiveExit(state, multiple, new Date((t - fr.entryDelaySec) * 1_000), plan);
    state.peakMultiple = decision.peakMultiple;
    state.floorMultiple = decision.floorMultiple;
    if (decision.action === "sell") {
      const fillAt = Math.min(t + fr.sellDelaySec, last);
      const fillMultiple = (fill.at(fillAt) / entryRel) * (1 - pen);
      const share = decision.all ? Math.max(0, 1 - state.soldFraction) : decision.fraction;
      proceeds += share * fillMultiple;
      state.soldFraction = Math.min(1, state.soldFraction + share);
      if (decision.all || state.soldFraction >= 1 - 1e-6) {
        return finish(proceeds, decision.reason, fillAt - fr.entryDelaySec, pathPeak);
      }
    } else if (exitNow) {
      const fillAt = Math.min(t + fr.sellDelaySec, last);
      const unitFill = (fill.at(fillAt) / entryRel) * (1 - pen);
      const exitValue = proceeds + Math.max(0, 1 - state.soldFraction) * unitFill;
      const sell = exitNow({
        sec: t,
        heldSec: t - fr.entryDelaySec,
        multiple,
        peakMultiple: decision.peakMultiple ?? multiple,
        floorMultiple: decision.floorMultiple,
        soldFraction: state.soldFraction,
        entryRel,
        exitValue,
      });
      if (sell === true) return finish(exitValue, "learned", fillAt - fr.entryDelaySec, pathPeak);
      if (typeof sell === "number" && sell > 0) {
        const share = Math.min(1, sell) - state.soldFraction;
        if (share > 1e-6) {
          proceeds += share * unitFill;
          state.soldFraction = Math.min(1, state.soldFraction + share);
          if (state.soldFraction >= 1 - 1e-6) {
            return finish(proceeds, "learned", fillAt - fr.entryDelaySec, pathPeak);
          }
        }
      }
    }
  }
}

function finish(proceeds: number, reason: LabExitReason, holdSec: number, pathPeak: number): LabResult {
  return { returnPct: (proceeds - 1) * 100, reason, holdSec, pathPeak };
}

export interface LabSummary {
  trades: number;
  meanReturnPct: number | null;
  medianReturnPct: number | null;
  /** Share of trades that made money. */
  profitable: number | null;
  /** Mean return of trades that ended on the stop. */
  stopLossMeanPct: number | null;
  /** Mean return of trades whose path doubled the entry, and of those that didn't. */
  doubledMeanPct: number | null;
  notDoubledMeanPct: number | null;
  /** Mean of realized gain over the path's peak gain, on trades that doubled (0-1). */
  captureOfPeak: number | null;
  medianHoldSec: number | null;
  byReason: Partial<Record<LabExitReason, number>>;
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const median = (xs: readonly number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const round = (v: number | null, dp = 2) => (v === null ? null : Number(v.toFixed(dp)));

export function summarizeLab(results: readonly LabResult[]): LabSummary {
  const returns = results.map((r) => r.returnPct);
  const doubled = results.filter((r) => r.pathPeak >= 2);
  const byReason: Partial<Record<LabExitReason, number>> = {};
  for (const r of results) byReason[r.reason] = (byReason[r.reason] ?? 0) + 1;
  return {
    trades: results.length,
    meanReturnPct: round(mean(returns)),
    medianReturnPct: round(median(returns)),
    profitable: round(
      results.length ? results.filter((r) => r.returnPct > 0).length / results.length : null,
      3,
    ),
    stopLossMeanPct: round(mean(results.filter((r) => r.reason === "stop_loss").map((r) => r.returnPct))),
    doubledMeanPct: round(mean(doubled.map((r) => r.returnPct))),
    notDoubledMeanPct: round(mean(results.filter((r) => r.pathPeak < 2).map((r) => r.returnPct))),
    captureOfPeak: round(mean(doubled.map((r) => r.returnPct / 100 / (r.pathPeak - 1))), 3),
    medianHoldSec: round(median(results.map((r) => r.holdSec)), 0),
    byReason,
  };
}

/** Replays one plan over every trade it can (trades whose path can't be entered are left out). */
export function replayAll(trades: readonly LabTrade[], plan: FdsaExitPlan, fr: LabFrictions): LabResult[] {
  const out: LabResult[] = [];
  for (const t of trades) {
    const r = replayExitPlan(t, plan, fr);
    if (r) out.push(r);
  }
  return out;
}

/**
 * The fixed take-profit ladder the hit-rate pages simulate (profitSim.ts EXIT_PLAN), written as an
 * FDSA plan so it runs under the same frictions: 35% at 2x, 30% at 4x, 25% at 10x, a 40% trail from
 * the first sale, the -50% stop, closed at 30 minutes if it never sold, out at 3 hours. Close, not
 * identical: the ladder's stop holds only before the first sale, and the plan's trail arms at 2x.
 */
export const LADDER_AS_FDSA_PLAN: FdsaExitPlan = {
  stopMultiple: FDSA_HARD_FLOOR_MULTIPLE,
  lockIns: [],
  trail: [{ fromMultiple: 2, fraction: 0.4 }],
  partials: [
    { atMultiple: 2, sellFraction: 0.35 },
    { atMultiple: 4, sellFraction: 0.3 },
    { atMultiple: 10, sellFraction: 0.25 },
  ],
  maxHoldMinutes: 180,
  stall: { afterMinutes: 30, belowMultiple: 2 },
};

/**
 * Two rules from the model-system audit's offline replay (2026-11-07, 1,378 called coins of 31 Oct
 * to 3 Nov, the same 16 s entry and 1% each way): a 20% trail armed at 1.2x with a -20% stop and a
 * 30-minute cap returned +10.8% an alert there, and a fixed 1.3x take with a -20% stop and a
 * 10-minute cap about break-even. Scored here as baselines so the lab checks them on its own coins.
 */
export const AUDIT_TRAIL_PLAN: FdsaExitPlan = {
  stopMultiple: 0.8,
  lockIns: [],
  trail: [{ fromMultiple: 1.2, fraction: 0.2 }],
  partials: [],
  maxHoldMinutes: 30,
  stall: null,
};
export const AUDIT_TAKE_PLAN: FdsaExitPlan = {
  stopMultiple: 0.8,
  lockIns: [],
  trail: [],
  partials: [{ atMultiple: 1.3, sellFraction: 1 }],
  maxHoldMinutes: 10,
  stall: null,
};

/**
 * The plans the tuned-rule search tries: every combination of a stop, an early lock-in (protecting
 * a gain under 2x, which no FDSA plan did), an early trail, the trail from 2x, partial sells and a
 * stall rule, 972 in all. Each is a valid FdsaExitPlan (the schema's own refinements hold), so
 * the winner can be handed to the desk as it stands.
 */
export function labPlanGrid(): FdsaExitPlan[] {
  const stops = [0.5, 0.65, 0.8];
  const earlyLocks: FdsaExitPlan["lockIns"][] = [
    [],
    [{ atMultiple: 1.3, floorMultiple: 1.0 }],
    [{ atMultiple: 1.5, floorMultiple: 1.15 }],
  ];
  const earlyTrails: FdsaExitPlan["trail"][] = [
    [],
    [{ fromMultiple: 1.2, fraction: 0.2 }],
    [{ fromMultiple: 1.3, fraction: 0.3 }],
  ];
  const trail2x = [0.2, 0.3, 0.4];
  const partials: FdsaExitPlan["partials"][] = [
    [],
    [{ atMultiple: 2, sellFraction: 0.25 }],
    [{ atMultiple: 2, sellFraction: 0.5 }],
    [
      { atMultiple: 1.5, sellFraction: 0.3 },
      { atMultiple: 2, sellFraction: 0.2 },
    ],
  ];
  const stalls: FdsaExitPlan["stall"][] = [
    null,
    { afterMinutes: 3, belowMultiple: 1.05 },
    { afterMinutes: 6, belowMultiple: 1.1 },
  ];
  const out: FdsaExitPlan[] = [];
  for (const stopMultiple of stops)
    for (const early of earlyLocks)
      for (const earlyTrail of earlyTrails)
        for (const t2 of trail2x)
          for (const p of partials)
            for (const stall of stalls) {
              const plan = fdsaExitPlanSchema.safeParse({
                stopMultiple,
                lockIns: [...early, { atMultiple: 2, floorMultiple: 1 }],
                trail: [
                  ...earlyTrail,
                  { fromMultiple: 2, fraction: t2 },
                  { fromMultiple: 4, fraction: Math.min(t2, 0.3) },
                ],
                partials: p,
                maxHoldMinutes: 180,
                stall,
              });
              if (plan.success) out.push(plan.data);
            }
  return out;
}

export interface LabPlanReport {
  name: string;
  plan: FdsaExitPlan;
  train: LabSummary;
  test: LabSummary;
  /** The same plan priced every second instead of every 10 (the stream), on the test days. */
  testStream?: LabSummary;
}

export interface ExitLabReport {
  frictions: LabFrictions;
  /** The split: trades alerted before `testFrom` choose the plan, the rest grade it. */
  testFrom: string | null;
  trades: { train: number; test: number; shortlisted: number };
  plansTried: number;
  /** The tuned rule: the grid plan `pickRule` scores best on the train days. */
  tuned: LabPlanReport | null;
  /** How `tuned` was picked (exitPick.ts). */
  pickRule: ExitPickRule;
  /** The next best on train, to show how flat the top is. */
  runnersUp: LabPlanReport[];
  baselines: LabPlanReport[];
  /** The same plans on FDSA's shortlisted coins alone (test days). */
  shortlisted: { name: string; test: LabSummary }[];
  /** Claude's own entry plans, replayed on the coins it planned them for (all days). */
  claudePlans: { trades: number; claude: LabSummary; tunedOnSame: LabSummary | null } | null;
  /**
   * The learned trader (learnedTrader.ts) riding on the tuned plan or a wider net built from it:
   * trained, and its net and cuts picked, on the earlier coins, graded on the later ones. Null when it was off or had too little to learn.
   */
  learned: {
    /** The odds at or over which it starts selling; null = never (the plan alone was best). */
    cut: number | null;
    /**
     * The odds at or over which it has sold everything, scaling out by quarters from `cut`
     * (learnedTrader.ts soldTarget); null with no cut. Absent on runs before 2026-12-10, which
     * sold everything at `cut`.
     */
    fullCut?: number | null;
    /** The net it rides on: the tuned plan, or the wider one built from it (learnedNetPlan). */
    net?: LearnedNet;
    /** That net as a plan. Absent on runs before 2026-12-10, which rode the tuned plan. */
    plan?: FdsaExitPlan;
    trees: number;
    rows: number;
    sellShare: number;
    train: LabSummary;
    test: LabSummary;
    shortlistedTest: LabSummary;
  } | null;
  /**
   * The exit roster (exitRoster.ts): each selling style tuned on the earlier coins and graded on
   * the later ones. Shadow only. Empty when it was off; absent on runs before 2026-12-10.
   */
  roster?: ExitRosterEntry[];
  /**
   * The learned trader's trees, kept apart from `learned` so a report can be logged or shown
   * without them; the worker saves them with the run (ExitModel). Absent with no trader.
   */
  learnedModel?: LearnedTraderModel;
}

export interface ExitLabOptions {
  frictions?: LabFrictions;
  /** Share of the trades, latest first, held out to grade the pick. */
  testShare?: number;
  grid?: FdsaExitPlan[];
  runnersUp?: number;
  /** Awaited after each grid plan, so a long search can hand the event loop back. */
  pause?: () => Promise<void>;
  /** Train and grade the learned trader on the tuned plan (default true). */
  learned?: boolean;
  /** Tune and grade the exit roster's styles (default true). */
  roster?: boolean;
  /**
   * How the tuned plan is picked on the train trades (exitPick.ts; default "all", the best mean
   * over every train trade). The job passes the rule its rolling exam chose.
   */
  pickRule?: ExitPickRule;
}

/**
 * The lab's split: the earlier trades pick (train), the later ones grade (test). Since the lab
 * replays every call at its own alert, not just each coin's first (user ask 2026-12-09), one coin
 * can have calls on both sides of the time cut; its later calls are left out of test, so every
 * graded trade is on a coin nothing was fitted on. Both sides oldest first.
 */
export function labSplit(
  trades: readonly LabTrade[],
  testShare = 1 / 3,
): { train: LabTrade[]; test: LabTrade[]; trainMints: Set<string> } {
  const sorted = [...trades].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
  const cut = Math.floor(sorted.length * (1 - testShare));
  const train = sorted.slice(0, cut);
  const trainMints = new Set(train.map((t) => t.mint));
  const test = sorted.slice(cut).filter((t) => !trainMints.has(t.mint));
  return { train, test, trainMints };
}

/**
 * The lab's run: the baselines (FDSA's default plan, the one before the lab, the ladder) and every grid plan on the earlier
 * trades, the best by mean return picked there, and all of them graded on the later trades, which
 * the pick never saw.
 */
export async function runExitLab(
  trades: readonly LabTrade[],
  opts: ExitLabOptions = {},
): Promise<ExitLabReport> {
  const fr = opts.frictions ?? FDSA_LAB_FRICTIONS;
  const grid = opts.grid ?? labPlanGrid();
  const sorted = [...trades].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
  const { train, test } = labSplit(sorted, opts.testShare);
  const testShort = test.filter((t) => t.shortlisted);

  const rule = opts.pickRule ?? "all";
  // The default plan rides along as the last candidate, so the "default" rule can pick it.
  const candidates = [...grid, FDSA_DEFAULT_EXIT_PLAN];
  const defaultIndex = grid.length;
  const day0 = train.length > 0 ? dayOf(train[0]!.alertAt) : 0;
  const trainDays = train.length > 0 ? dayOf(train[train.length - 1]!.alertAt) - day0 + 1 : 0;
  const stats = emptyPlanDayStats(trainDays, candidates.length);
  const scored: { plan: FdsaExitPlan; train: LabSummary; score: number }[] = [];
  for (let p = 0; p < candidates.length; p++) {
    const results: LabResult[] = [];
    for (const t of train) {
      const r = replayExitPlan(t, candidates[p]!, fr);
      if (!r) continue;
      results.push(r);
      const d = dayOf(t.alertAt) - day0;
      stats.sums[d]![p]! += r.returnPct;
      stats.counts[d]![p]! += 1;
    }
    // The default plan is a candidate only under the "default" rule: the grid is what is tuned.
    if (p !== defaultIndex || rule === "default")
      scored.push({
        plan: candidates[p]!,
        train: summarizeLab(results),
        score: planScore(rule, stats, p, trainDays, defaultIndex) ?? -Infinity,
      });
    await opts.pause?.();
  }
  scored.sort((a, b) => b.score - a.score);
  const report = (name: string, plan: FdsaExitPlan, trainSummary?: LabSummary): LabPlanReport => ({
    name,
    plan,
    train: trainSummary ?? summarizeLab(replayAll(train, plan, fr)),
    test: summarizeLab(replayAll(test, plan, fr)),
  });
  const best = scored[0];
  const tuned = best ? report("tuned", best.plan, best.train) : null;
  if (tuned)
    tuned.testStream = summarizeLab(replayAll(test, tuned.plan, { ...fr, tickSec: 1, sellDelaySec: 1 }));
  const runnersUp = scored
    .slice(1, 1 + (opts.runnersUp ?? 4))
    .map((s, i) => report(`runner-up ${i + 1}`, s.plan, s.train));
  const fdsaDefault = report("fdsa-default", FDSA_DEFAULT_EXIT_PLAN);
  fdsaDefault.testStream = summarizeLab(
    replayAll(test, FDSA_DEFAULT_EXIT_PLAN, { ...fr, tickSec: 1, sellDelaySec: 1 }),
  );
  const baselines = [
    fdsaDefault,
    report("pre-lab-default", FDSA_PRE_LAB_EXIT_PLAN),
    report("ladder", LADDER_AS_FDSA_PLAN),
    report("audit-trail", AUDIT_TRAIL_PLAN),
    report("audit-take", AUDIT_TAKE_PLAN),
  ];

  const shortlisted = [...(tuned ? [tuned] : []), ...baselines].map((r) => ({
    name: r.name,
    test: summarizeLab(replayAll(testShort, r.plan, fr)),
  }));

  // Claude's plans: each on its own coin, against the tuned plan on the same coins.
  const planned = sorted.filter((t) => t.claudePlan);
  let claudePlans: ExitLabReport["claudePlans"] = null;
  if (planned.length > 0) {
    const claude: LabResult[] = [];
    const same: LabResult[] = [];
    for (const t of planned) {
      const r = replayExitPlan(t, t.claudePlan!, fr);
      if (!r) continue;
      claude.push(r);
      if (tuned) {
        const s = replayExitPlan(t, tuned.plan, fr);
        if (s) same.push(s);
      }
    }
    claudePlans = {
      trades: claude.length,
      claude: summarizeLab(claude),
      tunedOnSame: tuned ? summarizeLab(same) : null,
    };
  }

  let learned: ExitLabReport["learned"] = null;
  let learnedModel: LearnedTraderModel | undefined;
  if (tuned && opts.learned !== false) {
    const trader = await trainLearnedTrader(train, tuned.plan, fr);
    if (trader) {
      learnedModel = trader.model;
      learned = {
        cut: Number.isFinite(trader.cut) ? trader.cut : null,
        fullCut: Number.isFinite(trader.cut) ? trader.fullCut : null,
        net: trader.net,
        plan: trader.plan,
        trees: trader.model.trees.length,
        rows: trader.rows,
        sellShare: Number(trader.sellShare.toFixed(3)),
        train: trader.train,
        test: summarizeLab(scoreLearnedTrader(trader, test, fr)),
        shortlistedTest: summarizeLab(scoreLearnedTrader(trader, testShort, fr)),
      };
    }
  }

  const roster =
    opts.roster === false ? [] : await runExitRoster(train, test, fr, { rule, pause: opts.pause });

  return {
    frictions: fr,
    testFrom: test[0]?.alertAt.toISOString() ?? null,
    trades: {
      train: train.length,
      test: test.length,
      shortlisted: sorted.filter((t) => t.shortlisted).length,
    },
    plansTried: grid.length,
    tuned,
    pickRule: rule,
    runnersUp,
    baselines,
    shortlisted,
    claudePlans,
    learned,
    roster,
    ...(learnedModel ? { learnedModel } : {}),
  };
}

/** Seconds before the alert a lab trade's `pre` reaches back (the learned trader's pre-buy inputs). */
export const LAB_PRE_SEC = 60;

/**
 * The recorded seconds in the `preSec` before the alert, on the same scale labPointsFromPath gives
 * the trade (price over the price at the alert second), oldest first. Empty when the path doesn't
 * cover the alert or reach before it.
 */
export function labPrePointsFromPath(
  rows: readonly { sec: number; price: number; netSol?: number; changes?: number }[],
  pathStartAt: Date,
  alertAt: Date,
  preSec: number,
): LabPoint[] {
  const alertSec = (alertAt.getTime() - pathStartAt.getTime()) / 1_000;
  let base = 0;
  for (const r of rows) {
    if (r.sec > alertSec) break;
    if (r.price > 0 && Number.isFinite(r.price)) base = r.price;
  }
  if (!(base > 0)) return [];
  const out: LabPoint[] = [];
  for (const r of rows) {
    if (r.sec >= alertSec) break;
    if (r.sec < alertSec - preSec || !(r.price > 0) || !Number.isFinite(r.price)) continue;
    const pt: LabPoint = { sec: r.sec - alertSec, rel: r.price / base };
    if (r.netSol !== undefined) pt.netSol = r.netSol;
    if (r.changes !== undefined) pt.changes = r.changes;
    out.push(pt);
  }
  return out;
}

/**
 * A recorded path (absolute prices, seconds from the path's start) cut to a lab trade: seconds
 * relative to the alert and prices over the price at the alert second. Null when the path doesn't
 * cover the alert (starts after it, or ends before it) or the alert's price isn't positive.
 */
export function labPointsFromPath(
  rows: readonly { sec: number; price: number; netSol?: number; changes?: number }[],
  pathStartAt: Date,
  alertAt: Date,
): LabPoint[] | null {
  if (rows.length === 0) return null;
  const alertSec = (alertAt.getTime() - pathStartAt.getTime()) / 1_000;
  if (rows[0]!.sec > alertSec || rows[rows.length - 1]!.sec <= alertSec) return null;
  let i = 0;
  while (i + 1 < rows.length && rows[i + 1]!.sec <= alertSec) i += 1;
  const base = rows[i]!.price;
  if (!(base > 0) || !Number.isFinite(base)) return null;
  const out: LabPoint[] = [{ sec: 0, rel: 1 }];
  for (let j = i + 1; j < rows.length; j++) {
    const r = rows[j]!;
    if (!(r.price > 0) || !Number.isFinite(r.price)) continue;
    const pt: LabPoint = { sec: r.sec - alertSec, rel: r.price / base };
    if (r.netSol !== undefined) pt.netSol = r.netSol;
    if (r.changes !== undefined) pt.changes = r.changes;
    out.push(pt);
  }
  return out;
}
