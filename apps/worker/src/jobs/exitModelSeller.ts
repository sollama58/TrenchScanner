import {
  prisma,
  readFdsaExitPlan,
  summarizeLab,
  type BoostedCuratorParams,
  type ExitSeller,
} from "@trenchscanner/core";

/**
 * The newest exit model (ExitModel, saved by fdsaExitLabJob.ts) as a seller (core's
 * fdsa/entryOnExit.ts): its tuned rule, and the learned trader on it when it has one with a cut.
 * Null before the first saved run. Read by the entry timer's training (entryTimerTrainingJob.ts)
 * and its live shadow (entryTimerJob.ts).
 */
export async function loadExitSeller(): Promise<{ id: string; seller: ExitSeller } | null> {
  const row = await prisma.exitModel.findFirst({
    orderBy: { trainedAt: "desc" },
    select: { id: true, plan: true, learner: true, learnerCut: true },
  });
  const plan = row ? readFdsaExitPlan(row.plan) : null;
  if (!row || !plan) return null;
  return {
    id: row.id,
    seller: {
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
    },
  };
}
