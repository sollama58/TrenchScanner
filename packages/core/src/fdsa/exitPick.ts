/**
 * How the exit lab picks its rule from the grid (owner ask 2026-12-09, "make all fixes now", after
 * the shortlist in the "Find ways to raise alert accuracy and profit" thread).
 *
 * Until then the lab served the grid plan with the best mean return over every earlier trade. In
 * the three runs of 2026-12-09 that pick lost to FDSA's fixed default plan on the later coins every
 * time (-3.5% against +0.4% a trade at 13:39 UTC, on 4,997 calls): the earlier trades held the hot
 * days of 11-28..12-03, when a -50% stop and a wide trail made +15% to +53% a day, and the later
 * ones were the cold days after, when the same plan lost 5-18% a day. The mean over all history
 * keeps serving the last regime's plan long after it turned.
 *
 * So the lab now walks several pick rules forward day by day (exitRolling.ts) and serves the rule
 * whose picks did best on the days before its own graded split: a rule is chosen on how its picks
 * did out of sample, never on the mean it was fitted on.
 *
 * - `all`: the best mean over every earlier trade (the rule before 2026-12-09).
 * - `recent7` / `recent3`: the best mean over the last 7 or 3 days only, to follow a turn sooner.
 * - `steady`: the best worse half: each plan's mean over the earlier and the later half of the
 *   days, scored on the lower one, so a plan that only paid in one stretch is passed over.
 * - `default`: FDSA's fixed default plan, picked on nothing.
 *
 * Everything is kept per plan per UTC day (a sum and a count), so every window is a sum over days.
 */
export const EXIT_PICK_RULES = ["all", "recent7", "recent3", "steady", "default"] as const;
export type ExitPickRule = (typeof EXIT_PICK_RULES)[number];

const DAY_MS = 86_400_000;

/** The UTC day number of a time. */
export const dayOf = (at: Date): number => Math.floor(at.getTime() / DAY_MS);

/**
 * Per plan, per day: the sum of returns and the number of trades. `sums[d][p]` is day `d` (counted
 * from the first day the stats were built on) for plan `p`.
 */
export interface PlanDayStats {
  sums: Float64Array[];
  counts: Uint32Array[];
  plans: number;
}

export function emptyPlanDayStats(days: number, plans: number): PlanDayStats {
  return {
    sums: Array.from({ length: days }, () => new Float64Array(plans)),
    counts: Array.from({ length: days }, () => new Uint32Array(plans)),
    plans,
  };
}

/** Plan `p`'s mean over days [from, to); null with no trades there. */
function meanOver(s: PlanDayStats, p: number, from: number, to: number): number | null {
  let sum = 0;
  let n = 0;
  for (let d = Math.max(0, from); d < to; d++) {
    sum += s.sums[d]![p]!;
    n += s.counts[d]![p]!;
  }
  return n > 0 ? sum / n : null;
}

/**
 * Plan `p`'s score under `rule` on days [0, toDay): higher is better, null when the rule has
 * nothing to go on. `default` scores the default plan above every other and the rest by `all`, so
 * a ranking under it still has runners-up.
 */
export function planScore(
  rule: ExitPickRule,
  s: PlanDayStats,
  p: number,
  toDay: number,
  defaultIndex: number | null,
): number | null {
  switch (rule) {
    case "default":
      return p === defaultIndex ? Infinity : meanOver(s, p, 0, toDay);
    case "all":
      return meanOver(s, p, 0, toDay);
    case "recent7":
      return meanOver(s, p, toDay - 7, toDay) ?? meanOver(s, p, 0, toDay);
    case "recent3":
      return meanOver(s, p, toDay - 3, toDay) ?? meanOver(s, p, 0, toDay);
    case "steady": {
      const mid = Math.floor(toDay / 2);
      const early = meanOver(s, p, 0, mid);
      const late = meanOver(s, p, mid, toDay);
      if (early === null || late === null) return meanOver(s, p, 0, toDay);
      return Math.min(early, late);
    }
  }
}

/**
 * The index of the plan `rule` picks among `eligible` on days [0, toDay), or -1 when none scores.
 * Ties keep the earlier index.
 */
export function pickPlanIndex(
  rule: ExitPickRule,
  s: PlanDayStats,
  eligible: readonly number[],
  toDay: number,
  defaultIndex: number | null,
): number {
  let best = -1;
  let bestScore = -Infinity;
  for (const p of eligible) {
    const v = planScore(rule, s, p, toDay, defaultIndex);
    if (v !== null && v > bestScore) {
      bestScore = v;
      best = p;
    }
  }
  return best;
}
