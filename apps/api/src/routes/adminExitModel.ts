import type { FastifyInstance } from "fastify";
import { prisma } from "@trenchscanner/core";

/**
 * GET /admin/models/exit (and /stats/ops/models/exit): the exit model's saved runs (worker's
 * fdsaExitLabJob.ts saveExitModel; user ask 2026-12-08, "Build a full stack of entry and exit
 * models"), newest first: each run's tuned rule, the learned trader's cut and size, and the
 * held-out figures of the plans that matter for comparing runs (the tuned rule, the learned trader
 * on it, the bot's ladder and FDSA's default), and the stack exam: the ladder against the exit
 * model on the same coins, each layer's net return with the goal hit rate beside it. The trader's trees
 * stay in the database. Read-only.
 */

type Summary = Record<string, unknown> | null;

interface ExamShape {
  tuned?: { test?: Summary } | null;
  baselines?: { name?: string; test?: Summary }[];
  learned?: {
    trees?: number;
    rows?: number;
    sellShare?: number;
    /** Since 2026-12-10: where it has sold everything (scaling out from the cut), and its net. */
    fullCut?: number | null;
    net?: string;
    test?: Summary;
  } | null;
  plansTried?: number;
  /** The stack exam (core's fdsa/stackExam.ts), on runs since it was added. */
  stack?: unknown;
  /** The exit roster (core's fdsa/exitRoster.ts), on runs since 2026-12-10. */
  roster?: { style?: string; label?: string; plan?: unknown; test?: Summary }[];
  /** The rolling exam (core's fdsa/exitRolling.ts), on runs since it was added. */
  rolling?: unknown;
  /** Each seat's calls on the stack's layers (core's StackSeatExam), on runs since it was added. */
  seats?: { seats?: unknown } | null;
}

/** The figures a run is compared on, from its stored exam. */
export function exitRunView(row: {
  id: string;
  trainedAt: Date;
  trainTrades: number;
  testTrades: number;
  testFrom: Date | null;
  plan: unknown;
  learnerCut: number | null;
  exam: unknown;
}) {
  const exam = (row.exam ?? {}) as ExamShape;
  const baseline = (name: string) => exam.baselines?.find((b) => b.name === name)?.test ?? null;
  return {
    id: row.id,
    trainedAt: row.trainedAt,
    trainTrades: row.trainTrades,
    testTrades: row.testTrades,
    testFrom: row.testFrom,
    plansTried: exam.plansTried ?? null,
    plan: row.plan,
    learner: exam.learned
      ? {
          cut: row.learnerCut,
          // Runs before 2026-12-10 sold everything at the cut, on the tuned plan.
          fullCut: exam.learned.fullCut !== undefined ? exam.learned.fullCut : row.learnerCut,
          net: exam.learned.net ?? "tuned",
          trees: exam.learned.trees ?? null,
          rows: exam.learned.rows ?? null,
          sellShare: exam.learned.sellShare ?? null,
        }
      : null,
    test: {
      tuned: exam.tuned?.test ?? null,
      learned: exam.learned?.test ?? null,
      ladder: baseline("ladder"),
      fdsaDefault: baseline("fdsa-default"),
    },
    // Each selling style's pick and its held-out figures (shadow; empty on runs before 2026-12-10).
    roster: (exam.roster ?? []).map((r) => ({
      style: r.style ?? null,
      label: r.label ?? null,
      plan: r.plan ?? null,
      test: r.test ?? null,
    })),
    stack: exam.stack ?? null,
    rolling: exam.rolling ?? null,
    seats: exam.seats?.seats ?? null,
  };
}

export async function buildExitModelReport() {
  const rows = await prisma.exitModel.findMany({
    orderBy: { trainedAt: "desc" },
    take: 30,
    select: {
      id: true,
      trainedAt: true,
      trainTrades: true,
      testTrades: true,
      testFrom: true,
      plan: true,
      learnerCut: true,
      exam: true,
    },
  });
  return { runs: rows.map(exitRunView) };
}

export async function registerAdminExitModelRoutes(app: FastifyInstance) {
  app.get("/models/exit", async () => buildExitModelReport());
}
