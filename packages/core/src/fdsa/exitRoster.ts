import { dayOf, emptyPlanDayStats, planScore, type ExitPickRule } from "./exitPick.js";
import { fdsaExitPlanSchema, type FdsaExitPlan } from "./exitPlan.js";
import {
  replayAll,
  replayExitPlan,
  summarizeLab,
  type LabFrictions,
  type LabSummary,
  type LabTrade,
} from "./exitLab.js";

/**
 * The exit roster (user ask 2026-12-10, "we should have a bunch of different ones with different
 * styles, similar to the alert models"): a few named selling styles, each tuned on its own small
 * grid on the lab's earlier coins and graded on the later ones, beside the tuned rule and the
 * learned trader (which is the roster's "learned" style, reported from the lab's own fit).
 *
 * Shadow only (user pick 2026-12-10, "Keep tuned plan as the pricer"): nothing here prices Profit,
 * trains an alert model or changes what the desk runs. It is how the styles are compared before
 * one is handed to FDSA.
 *
 * Every plan a style tries is a valid FdsaExitPlan (the schema's refinements are checked), so a
 * style's pick can run on the desk as it stands.
 */

export interface ExitStyle {
  name: string;
  label: string;
  /** What the style does, in a line. */
  note: string;
  grid(): FdsaExitPlan[];
}

/** Keeps only the plans the schema accepts. */
function valid(plans: readonly unknown[]): FdsaExitPlan[] {
  const out: FdsaExitPlan[] = [];
  for (const p of plans) {
    const r = fdsaExitPlanSchema.safeParse(p);
    if (r.success) out.push(r.data);
  }
  return out;
}

export const EXIT_STYLES: readonly ExitStyle[] = [
  {
    name: "scalper",
    label: "Scalper",
    note: "Takes everything at a small gain with a tight stop, out within minutes.",
    grid: () => {
      const out: unknown[] = [];
      for (const take of [1.3, 1.5, 1.8])
        for (const stopMultiple of [0.8, 0.85, 0.9])
          for (const maxHoldMinutes of [5, 10, 20])
            for (const stall of [null, { afterMinutes: 2, belowMultiple: 1.05 }])
              out.push({
                stopMultiple,
                lockIns: [],
                trail: [],
                partials: [{ atMultiple: take, sellFraction: 1 }],
                maxHoldMinutes,
                stall,
              });
      return valid(out);
    },
  },
  {
    name: "ladder",
    label: "Ladder",
    note: "Sells in several fixed steps on the way up, a trail behind the rest.",
    grid: () => {
      const ladders: FdsaExitPlan["partials"][] = [
        [
          { atMultiple: 2, sellFraction: 0.35 },
          { atMultiple: 4, sellFraction: 0.3 },
          { atMultiple: 10, sellFraction: 0.25 },
        ],
        [
          { atMultiple: 1.5, sellFraction: 0.3 },
          { atMultiple: 3, sellFraction: 0.3 },
          { atMultiple: 6, sellFraction: 0.3 },
        ],
        [
          { atMultiple: 1.5, sellFraction: 0.25 },
          { atMultiple: 2, sellFraction: 0.25 },
          { atMultiple: 4, sellFraction: 0.25 },
        ],
        [
          { atMultiple: 2, sellFraction: 0.5 },
          { atMultiple: 5, sellFraction: 0.3 },
        ],
      ];
      const out: unknown[] = [];
      for (const partials of ladders)
        for (const stopMultiple of [0.5, 0.65, 0.8])
          for (const fraction of [0.3, 0.4])
            for (const stall of [null, { afterMinutes: 10, belowMultiple: 1.2 }])
              out.push({
                stopMultiple,
                lockIns: [{ atMultiple: 2, floorMultiple: 1 }],
                trail: [{ fromMultiple: partials[0]!.atMultiple, fraction }],
                partials,
                maxHoldMinutes: 180,
                stall,
              });
      return valid(out);
    },
  },
  {
    name: "runner",
    label: "Runner",
    note: "Sells little or nothing early and rides a wide trail, break-even locked from 2x.",
    grid: () => {
      const out: unknown[] = [];
      for (const partials of [[], [{ atMultiple: 2, sellFraction: 0.2 }]])
        for (const stopMultiple of [0.5, 0.65])
          for (const wide of [0.4, 0.5, 0.6])
            for (const maxHoldMinutes of [180, 600])
              for (const stall of [null, { afterMinutes: 30, belowMultiple: 1.2 }])
                out.push({
                  stopMultiple,
                  lockIns: [{ atMultiple: 2, floorMultiple: 1 }],
                  trail: [
                    { fromMultiple: 2, fraction: wide },
                    { fromMultiple: 10, fraction: Math.min(wide, 0.35) },
                  ],
                  partials,
                  maxHoldMinutes,
                  stall,
                });
      return valid(out);
    },
  },
  {
    name: "trailer",
    label: "Trailer",
    note: "No take-profits: a tight trail armed early decides the whole exit.",
    grid: () => {
      const out: unknown[] = [];
      for (const from of [1.15, 1.3, 1.5])
        for (const fraction of [0.15, 0.2, 0.3])
          for (const stopMultiple of [0.75, 0.8, 0.85])
            for (const maxHoldMinutes of [30, 60])
              out.push({
                stopMultiple,
                lockIns: [],
                trail: [{ fromMultiple: from, fraction }],
                partials: [],
                maxHoldMinutes,
                stall: null,
              });
      return valid(out);
    },
  },
];

/** One style's run: its pick on the earlier coins and how that pick did. */
export interface ExitRosterEntry {
  style: string;
  label: string;
  note: string;
  plansTried: number;
  plan: FdsaExitPlan;
  train: LabSummary;
  test: LabSummary;
  shortlistedTest: LabSummary;
}

/**
 * Tunes every style on `train` under `rule` (the rule the lab itself was picked by; "default", which
 * has no plan per style, scores as "all") and grades each pick on `test` and its shortlisted part.
 * A style with no tradeable coins is left out.
 */
export async function runExitRoster(
  train: readonly LabTrade[],
  test: readonly LabTrade[],
  fr: LabFrictions,
  opts: { rule?: ExitPickRule; pause?: () => Promise<void>; styles?: readonly ExitStyle[] } = {},
): Promise<ExitRosterEntry[]> {
  const rule: ExitPickRule = !opts.rule || opts.rule === "default" ? "all" : opts.rule;
  const day0 = train.length > 0 ? dayOf(train[0]!.alertAt) : 0;
  const days = train.length > 0 ? dayOf(train[train.length - 1]!.alertAt) - day0 + 1 : 0;
  const testShort = test.filter((t) => t.shortlisted);
  const out: ExitRosterEntry[] = [];
  for (const style of opts.styles ?? EXIT_STYLES) {
    const grid = style.grid();
    const stats = emptyPlanDayStats(days, grid.length);
    for (let p = 0; p < grid.length; p++) {
      for (const t of train) {
        const r = replayExitPlan(t, grid[p]!, fr);
        if (!r) continue;
        const d = dayOf(t.alertAt) - day0;
        stats.sums[d]![p]! += r.returnPct;
        stats.counts[d]![p]! += 1;
      }
    }
    let best = -1;
    let bestScore = -Infinity;
    for (let p = 0; p < grid.length; p++) {
      const s = planScore(rule, stats, p, days, null);
      if (s !== null && s > bestScore) {
        bestScore = s;
        best = p;
      }
    }
    await opts.pause?.();
    if (best < 0) continue;
    const plan = grid[best]!;
    out.push({
      style: style.name,
      label: style.label,
      note: style.note,
      plansTried: grid.length,
      plan,
      train: summarizeLab(replayAll(train, plan, fr)),
      test: summarizeLab(replayAll(test, plan, fr)),
      shortlistedTest: summarizeLab(replayAll(testShort, plan, fr)),
    });
  }
  return out;
}
