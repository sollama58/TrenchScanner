import {
  readFdsaExitPlan,
  summarizeLab,
  type BoostedCuratorParams,
  type ExitSeller,
} from "@trenchscanner/core";

/**
 * A saved ExitModel row (fdsaExitLabJob.ts) as a seller (core's fdsa/exitSeller.ts): its tuned rule,
 * and the learned trader on it when it has one with a cut; null when its plan doesn't read. Read by
 * the exit model's pricing of every call (alertExitPricing.ts).
 */
export function exitSellerOf(row: {
  plan: unknown;
  learner: unknown;
  learnerCut: number | null;
}): ExitSeller | null {
  const plan = readFdsaExitPlan(row.plan);
  if (!plan) return null;
  return {
    plan,
    // A trader whose cut is "never" sells as the rule alone does.
    learned:
      row.learner && row.learnerCut !== null
        ? {
            model: row.learner as unknown as Omit<BoostedCuratorParams, "threshold">,
            cut: row.learnerCut,
            plan,
            // Only the replay reads it (model, cut, plan); the fit-time figures stay on ExitModel.
            rows: 0,
            sellShare: 0,
            train: summarizeLab([]),
          }
        : null,
  };
}
