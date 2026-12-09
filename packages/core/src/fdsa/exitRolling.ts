/**
 * The exit lab's rolling exam (user ask 2026-12-09, "rolling day-by-day folds"): for each of the
 * last `days` UTC days with calls, the plan a pick rule (exitPick.ts) chooses on every trade
 * alerted before that day, replayed on the day's trades, beside the ladder on the same trades. It
 * is the rule the lab would have served that morning, graded on the day after. The single split
 * (exitLab.ts runExitLab) grades one pick on one stretch; this grades a pick a day, so a plan that
 * only fits one week shows. The learned trader is not refitted per day: this grades the rule.
 *
 * Every pick rule is walked forward over the same days (2026-12-09). With `selectBefore` (the lab's
 * own split), the rule whose picks made the most on the days wholly before it is `chosenRule`, and
 * that is the rule the lab serves: chosen on days its graded split never saw. `days` and `pooled`
 * are the chosen rule's; `rules` has every rule's pooled record.
 *
 * Every plan is replayed on every trade once into per-plan, per-day sums, so a day's pick is a sum
 * over what was already replayed. Pure apart from `pause`.
 */
import {
  LADDER_AS_FDSA_PLAN,
  labPlanGrid,
  replayExitPlan,
  type LabFrictions,
  type LabTrade,
} from "./exitLab.js";
import { FDSA_DEFAULT_EXIT_PLAN, type FdsaExitPlan } from "./exitPlan.js";
import { EXIT_PICK_RULES, dayOf, emptyPlanDayStats, pickPlanIndex, type ExitPickRule } from "./exitPick.js";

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

export interface ExitRollingPooled {
  trades: number;
  meanReturnPct: number | null;
  ladderMeanPct: number | null;
  planChanges: number;
}

export interface ExitRollingRule {
  rule: ExitPickRule;
  /** Every day's trades, each sold on the plan this rule picked before its day. */
  pooled: ExitRollingPooled;
  /** The same over the days wholly before `selectBefore` only: what the rule was chosen on. */
  selection: { trades: number; meanReturnPct: number | null } | null;
}

export interface ExitRollingExam {
  /** The rule the lab serves (see the file comment); "all" without `selectBefore`. */
  chosenRule: ExitPickRule;
  /** The chosen rule's days. */
  days: ExitRollingDay[];
  /** The chosen rule's days together, each sold on the plan picked before its day. */
  pooled: ExitRollingPooled;
  rules: ExitRollingRule[];
}

const DAY_MS = 86_400_000;

export async function rollingExitLab(
  trades: readonly LabTrade[],
  fr: LabFrictions,
  opts: {
    days?: number;
    grid?: FdsaExitPlan[];
    pause?: () => Promise<void>;
    /** The lab's split: rules are chosen on the days wholly before it. */
    selectBefore?: Date | null;
    /** Rules to walk (default every rule). */
    rules?: readonly ExitPickRule[];
  } = {},
): Promise<ExitRollingExam | null> {
  const sorted = [...trades].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
  if (sorted.length === 0) return null;
  const n = sorted.length;
  const day0 = dayOf(sorted[0]!.alertAt);
  const lastDay = dayOf(sorted[n - 1]!.alertAt);
  const firstDay = lastDay - (opts.days ?? EXIT_ROLLING_DAYS) + 1;
  const firstTest = sorted.findIndex((t) => t.alertAt.getTime() >= firstDay * DAY_MS);
  if (firstTest < EXIT_ROLLING_MIN_TRAIN) return null;
  const grid = opts.grid ?? labPlanGrid();
  const plans = [...grid, LADDER_AS_FDSA_PLAN, FDSA_DEFAULT_EXIT_PLAN];
  const ladder = grid.length;
  const defaultIndex = grid.length + 1;
  const eligible = [...grid.keys(), defaultIndex];
  // Per plan per day (counted from day0): the sum and count of returns, over every trade.
  const stats = emptyPlanDayStats(lastDay - day0 + 1, plans.length);
  for (let p = 0; p < plans.length; p++) {
    for (const t of sorted) {
      const r = replayExitPlan(t, plans[p]!, fr);
      if (!r) continue;
      const d = dayOf(t.alertAt) - day0;
      stats.sums[d]![p]! += r.returnPct;
      stats.counts[d]![p]! += 1;
    }
    await opts.pause?.();
  }
  const selectDay = opts.selectBefore ? dayOf(opts.selectBefore) : null;
  const walk = (rule: ExitPickRule): { days: ExitRollingDay[]; rule: ExitRollingRule } => {
    const days: ExitRollingDay[] = [];
    let poolSum = 0;
    let poolN = 0;
    let ladderSum = 0;
    let ladderN = 0;
    let selSum = 0;
    let selN = 0;
    let planChanges = 0;
    let lastPick = -1;
    let trainTrades = firstTest;
    for (let d = firstDay; d <= lastDay; d++) {
      const di = d - day0;
      const dayTrades = stats.counts[di]!.reduce((m, c) => Math.max(m, c), 0);
      if (dayTrades > 0) {
        const best = pickPlanIndex(rule, stats, eligible, di, defaultIndex);
        if (best >= 0) {
          if (lastPick >= 0 && best !== lastPick) planChanges += 1;
          lastPick = best;
          const os = stats.sums[di]![best]!;
          const oc = stats.counts[di]![best]!;
          poolSum += os;
          poolN += oc;
          ladderSum += stats.sums[di]![ladder]!;
          ladderN += stats.counts[di]![ladder]!;
          if (selectDay !== null && d < selectDay) {
            selSum += os;
            selN += oc;
          }
          days.push({
            day: new Date(d * DAY_MS).toISOString().slice(0, 10),
            trainTrades,
            plan: plans[best]!,
            trades: oc,
            meanReturnPct: oc > 0 ? os / oc : null,
            ladderMeanPct:
              stats.counts[di]![ladder]! > 0 ? stats.sums[di]![ladder]! / stats.counts[di]![ladder]! : null,
          });
        }
      }
      trainTrades += dayTrades;
    }
    return {
      days,
      rule: {
        rule,
        pooled: {
          trades: poolN,
          meanReturnPct: poolN > 0 ? poolSum / poolN : null,
          ladderMeanPct: ladderN > 0 ? ladderSum / ladderN : null,
          planChanges,
        },
        selection:
          selectDay === null ? null : { trades: selN, meanReturnPct: selN > 0 ? selSum / selN : null },
      },
    };
  };
  const walked = (opts.rules ?? EXIT_PICK_RULES).map(walk);
  const all = walked.find((w) => w.rule.rule === "all") ?? walked[0];
  if (!all || all.days.length === 0) return null;
  // The rule with the best record on the selection days; "all" unless another beats it there.
  let chosen = all;
  for (const w of walked) {
    const m = w.rule.selection?.meanReturnPct;
    const c = chosen.rule.selection?.meanReturnPct;
    if (m !== null && m !== undefined && (c === null || c === undefined || m > c)) chosen = w;
  }
  return {
    chosenRule: chosen.rule.rule,
    days: chosen.days,
    pooled: chosen.rule.pooled,
    rules: walked.map((w) => w.rule),
  };
}
