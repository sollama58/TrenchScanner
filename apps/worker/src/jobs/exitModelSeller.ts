import {
  readFdsaExitPlan,
  summarizeLab,
  type BoostedCuratorParams,
  type ExitSeller,
} from "@trenchscanner/core";

/**
 * A saved ExitModel row (fdsaExitLabJob.ts) as a seller (core's fdsa/exitSeller.ts): its tuned rule,
 * and the learned trader with the net and cuts its run picked (exam.learned) when it has one with a
 * cut; null when its plan doesn't read. Runs before 2026-12-10 carry no net or full cut: they rode
 * the tuned plan and sold everything at the cut, and read that way. The exit model's pricing of
 * every call (alertExitPricing.ts) keeps only the rule.
 */
export function exitSellerOf(row: {
  plan: unknown;
  learner: unknown;
  learnerCut: number | null;
  exam?: unknown;
}): ExitSeller | null {
  const plan = readFdsaExitPlan(row.plan);
  if (!plan) return null;
  const learned =
    row.exam && typeof row.exam === "object"
      ? ((row.exam as { learned?: { fullCut?: unknown; plan?: unknown; net?: unknown } | null }).learned ??
        null)
      : null;
  const net = learned?.plan !== undefined ? readFdsaExitPlan(learned.plan) : plan;
  const fullCut = typeof learned?.fullCut === "number" ? learned.fullCut : row.learnerCut;
  return {
    plan,
    // A trader whose cut is "never" sells as the rule alone does; one whose net doesn't read is
    // left out rather than run on a plan it wasn't fitted on.
    learned:
      row.learner && row.learnerCut !== null && net && fullCut !== null
        ? {
            model: row.learner as unknown as Omit<BoostedCuratorParams, "threshold">,
            cut: row.learnerCut,
            fullCut,
            plan: net,
            net: learned?.net === "wide" ? "wide" : "tuned",
            // Only the replay reads it (model, cuts, net); the fit-time figures stay on ExitModel.
            rows: 0,
            sellShare: 0,
            train: summarizeLab([]),
          }
        : null,
  };
}
