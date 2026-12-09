/**
 * The exit lab's rolling exam (user ask 2026-12-09, "rolling day-by-day folds"): for each of the
 * last `days` UTC days with calls, the grid plan with the best mean return on every trade alerted
 * before that day, replayed on the day's trades, beside the ladder on the same trades. It is the
 * rule the lab would have served that morning, graded on the day after. The single split
 * (exitLab.ts runExitLab) grades one pick on one stretch; this grades a pick a day, so a plan that
 * only fits one week shows. The learned trader is not refitted per day: this grades the rule.
 *
 * Every plan is replayed on every trade once, the returns kept in one typed array, so a day's pick
 * is a sum over what was already replayed. Pure apart from `pause`.
 */
import {
  LADDER_AS_FDSA_PLAN,
  labPlanGrid,
  replayExitPlan,
  type LabFrictions,
  type LabTrade,
} from "./exitLab.js";
import type { FdsaExitPlan } from "./exitPlan.js";

/** Days walked forward over. */
export const EXIT_ROLLING_DAYS = 14;
/** Fewest trades before a day for its pick to count. */
export const EXIT_ROLLING_MIN_TRAIN = 30;

export interface ExitRollingDay {
  /** The UTC day, YYYY-MM-DD. */
  day: string;
  /** Trades the day's plan was picked on. */
  trainTrades: number;
  plan: FdsaExitPlan;
  trades: number;
  meanReturnPct: number | null;
  /** The bot's ladder on the same trades. */
  ladderMeanPct: number | null;
}

export interface ExitRollingExam {
  days: ExitRollingDay[];
  /** Every day's trades together, each sold on the plan picked before its day. */
  pooled: { trades: number; meanReturnPct: number | null; ladderMeanPct: number | null; planChanges: number };
}

const DAY_MS = 86_400_000;

export async function rollingExitLab(
  trades: readonly LabTrade[],
  fr: LabFrictions,
  opts: { days?: number; grid?: FdsaExitPlan[]; pause?: () => Promise<void> } = {},
): Promise<ExitRollingExam | null> {
  const sorted = [...trades].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
  if (sorted.length === 0) return null;
  const n = sorted.length;
  const lastDay = Math.floor(sorted[n - 1]!.alertAt.getTime() / DAY_MS);
  const firstDay = lastDay - (opts.days ?? EXIT_ROLLING_DAYS) + 1;
  const firstTest = sorted.findIndex((t) => t.alertAt.getTime() >= firstDay * DAY_MS);
  if (firstTest < EXIT_ROLLING_MIN_TRAIN) return null;
  const grid = opts.grid ?? labPlanGrid();
  const plans = [...grid, LADDER_AS_FDSA_PLAN];
  // returns[p * n + i]: plan p on trade i; NaN where the replay couldn't enter.
  const returns = new Float32Array(plans.length * n);
  for (let p = 0; p < plans.length; p++) {
    for (let i = 0; i < n; i++) {
      const r = replayExitPlan(sorted[i]!, plans[p]!, fr);
      returns[p * n + i] = r ? r.returnPct : Number.NaN;
    }
    await opts.pause?.();
  }
  const ladder = plans.length - 1;
  // Running sums and counts per grid plan over the trades before the current day.
  const sum = new Float64Array(grid.length);
  const count = new Uint32Array(grid.length);
  const add = (from: number, to: number) => {
    for (let p = 0; p < grid.length; p++)
      for (let i = from; i < to; i++) {
        const v = returns[p * n + i]!;
        if (!Number.isNaN(v)) {
          sum[p]! += v;
          count[p]! += 1;
        }
      }
  };
  const meanOf = (p: number, from: number, to: number) => {
    let s = 0;
    let c = 0;
    for (let i = from; i < to; i++) {
      const v = returns[p * n + i]!;
      if (!Number.isNaN(v)) {
        s += v;
        c += 1;
      }
    }
    return { s, c };
  };
  add(0, firstTest);
  let cut = firstTest;
  const days: ExitRollingDay[] = [];
  let poolSum = 0;
  let poolN = 0;
  let ladderSum = 0;
  let ladderN = 0;
  let planChanges = 0;
  let lastPick = -1;
  for (let d = firstDay; d <= lastDay; d++) {
    let end = cut;
    while (end < n && sorted[end]!.alertAt.getTime() < (d + 1) * DAY_MS) end += 1;
    if (end > cut) {
      let best = -1;
      let bestMean = -Infinity;
      for (let p = 0; p < grid.length; p++) {
        if (count[p] === 0) continue;
        const m = sum[p]! / count[p]!;
        if (m > bestMean) {
          bestMean = m;
          best = p;
        }
      }
      if (best >= 0) {
        if (lastPick >= 0 && best !== lastPick) planChanges += 1;
        lastPick = best;
        const own = meanOf(best, cut, end);
        const lad = meanOf(ladder, cut, end);
        poolSum += own.s;
        poolN += own.c;
        ladderSum += lad.s;
        ladderN += lad.c;
        days.push({
          day: new Date(d * DAY_MS).toISOString().slice(0, 10),
          trainTrades: cut,
          plan: grid[best]!,
          trades: own.c,
          meanReturnPct: own.c > 0 ? own.s / own.c : null,
          ladderMeanPct: lad.c > 0 ? lad.s / lad.c : null,
        });
      }
    }
    add(cut, end);
    cut = end;
  }
  if (days.length === 0) return null;
  return {
    days,
    pooled: {
      trades: poolN,
      meanReturnPct: poolN > 0 ? poolSum / poolN : null,
      ladderMeanPct: ladderN > 0 ? ladderSum / ladderN : null,
      planChanges,
    },
  };
}
