import { prisma } from "../db.js";
import { readFdsaExitPlan, type FdsaExitPlan } from "./exitPlan.js";

/**
 * Which exit style FDSA's paper desk trades on (user pick 2026-12-10, "Best style's plan, after a
 * week": once the exit roster has a week of runs, FDSA trades on the style that did best on
 * held-out coins, in place of Claude's own exit plan).
 *
 * Every lab run (fdsaExitLabJob.ts, twice a day) tunes each roster style (exitRoster.ts) on its
 * earlier coins and grades it on the later ones, saved on ExitModel.exam.roster. The pick reads the
 * runs of the last EXIT_STYLE_LOOKBACK_DAYS and scores each style on the median of its per-run
 * held-out mean return, so one freak run can't carry it (the 2026-12-12 14:11 run graded every plan
 * at about +9,400% on one coin's path). A style needs EXIT_STYLE_MIN_RUNS graded runs to count, so
 * no style is picked until the roster has about a week behind it. The desk then trades the newest
 * run's plan for that style: the style is picked on its record, its settings come fresh.
 *
 * The learned trader isn't a candidate: it reads the coin's live tape on every tick, which the
 * desk doesn't feed it. The roster styles are plain FdsaExitPlans the desk's engine already runs.
 */

export const EXIT_STYLE_LOOKBACK_DAYS = 7;
/** Runs a style must be graded in: half the lab's two a day over the lookback. */
export const EXIT_STYLE_MIN_RUNS = 7;
/** A run's grade counts only on at least this many held-out trades. */
const MIN_TEST_TRADES = 100;

export interface ExitStyleRun {
  trainedAt: Date;
  /** ExitModel.exam: its `roster` is read, anything else ignored. */
  exam: unknown;
}

export interface ExitStylePick {
  style: string;
  /** The newest run's plan for the style. */
  plan: FdsaExitPlan;
  /** The median of its per-run held-out mean return, percent, and over how many runs. */
  medianTestReturnPct: number;
  runs: number;
}

interface RosterRow {
  style: string;
  plan: FdsaExitPlan | null;
  mean: number | null;
  trades: number;
}

function rosterOf(exam: unknown): RosterRow[] {
  const roster = exam && typeof exam === "object" ? (exam as { roster?: unknown }).roster : undefined;
  if (!Array.isArray(roster)) return [];
  const out: RosterRow[] = [];
  for (const r of roster as unknown[]) {
    if (!r || typeof r !== "object") continue;
    const o = r as { style?: unknown; plan?: unknown; test?: { meanReturnPct?: unknown; trades?: unknown } };
    if (typeof o.style !== "string") continue;
    const mean = o.test?.meanReturnPct;
    const trades = o.test?.trades;
    out.push({
      style: o.style,
      plan: readFdsaExitPlan(o.plan),
      mean: typeof mean === "number" && Number.isFinite(mean) ? mean : null,
      trades: typeof trades === "number" ? trades : 0,
    });
  }
  return out;
}

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The style to trade from `runs` (any order); null while none has EXIT_STYLE_MIN_RUNS graded runs. */
export function pickExitStyle(
  runs: readonly ExitStyleRun[],
  minRuns = EXIT_STYLE_MIN_RUNS,
): ExitStylePick | null {
  const newestFirst = [...runs].sort((a, b) => b.trainedAt.getTime() - a.trainedAt.getTime());
  const grades = new Map<string, number[]>();
  const plans = new Map<string, FdsaExitPlan>();
  for (const run of newestFirst) {
    for (const r of rosterOf(run.exam)) {
      if (r.plan && !plans.has(r.style)) plans.set(r.style, r.plan);
      if (r.mean === null || r.trades < MIN_TEST_TRADES) continue;
      grades.set(r.style, [...(grades.get(r.style) ?? []), r.mean]);
    }
  }
  let best: ExitStylePick | null = null;
  for (const [style, means] of grades) {
    const plan = plans.get(style);
    if (!plan || means.length < minRuns) continue;
    const m = median(means);
    if (!best || m > best.medianTestReturnPct)
      best = { style, plan, medianTestReturnPct: m, runs: means.length };
  }
  return best;
}

/** pickExitStyle over the saved runs of the last EXIT_STYLE_LOOKBACK_DAYS. */
export async function loadExitStyle(now = new Date()): Promise<ExitStylePick | null> {
  const runs = await prisma.exitModel.findMany({
    where: { trainedAt: { gte: new Date(now.getTime() - EXIT_STYLE_LOOKBACK_DAYS * 86_400_000) } },
    select: { trainedAt: true, exam: true },
  });
  return pickExitStyle(runs);
}
