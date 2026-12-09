import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  prisma,
  summarizeStackLayer,
  type StackCallOutcomes,
  type StackLayer,
  type StackLayerName,
} from "@trenchscanner/core";
import { wilsonBounds } from "@trenchscanner/core/wilson";

/**
 * GET /admin/models/entry-timer (and /stats/ops/models/entry-timer): the entry timer's shadow
 * record (core's curation/entryTimer.ts; owner decision 2026-12-08, shadow first). Over the
 * graded calls of the last `days`: every call bought at the alert, against the calls the timer bought,
 * at the checkpoint it bought at. Plus the decisions not graded yet, the newest model's exam, and
 * the stack's layers on those calls (liveStack). Read-only.
 */

const querySchema = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) });

const Z95 = 1.96;
const round = (x: number, digits = 3) => Math.round(x * 10 ** digits) / 10 ** digits;

export interface Side {
  n: number;
  wins: number;
  hitRate: number | null;
  hitLower: number | null;
  hitUpper: number | null;
  meanReturnPct: number | null;
  /** 95% interval half-width of the mean return. */
  returnHalfWidthPct: number | null;
}

/** Hit rate with its Wilson interval, and the mean return with a normal interval. */
export function summarizeSide(rows: readonly { won: boolean; returnPct: number }[]): Side {
  const n = rows.length;
  if (n === 0)
    return {
      n,
      wins: 0,
      hitRate: null,
      hitLower: null,
      hitUpper: null,
      meanReturnPct: null,
      returnHalfWidthPct: null,
    };
  const wins = rows.filter((r) => r.won).length;
  const mean = rows.reduce((s, r) => s + r.returnPct, 0) / n;
  const sd = Math.sqrt(rows.reduce((s, r) => s + (r.returnPct - mean) ** 2, 0) / Math.max(1, n - 1));
  const { lower, upper } = wilsonBounds(wins, n, Z95);
  return {
    n,
    wins,
    hitRate: round(wins / n),
    hitLower: round(lower),
    hitUpper: round(upper),
    meanReturnPct: round(mean, 2),
    returnHalfWidthPct: n > 1 ? round((Z95 * sd) / Math.sqrt(n), 2) : null,
  };
}

export async function buildEntryTimerReport(days: number, now = Date.now()) {
  const since = new Date(now - days * 86_400_000);
  const [calls, model] = await Promise.all([
    prisma.entryTimerCall.findMany({
      where: { alertAt: { gte: since } },
      select: {
        status: true,
        buySec: true,
        gradedAt: true,
        won: true,
        returnPct: true,
        baseWon: true,
        baseReturnPct: true,
        stack: true,
      },
    }),
    prisma.entryTimerModel.findFirst({
      orderBy: { trainedAt: "desc" },
      select: { id: true, trainedAt: true, coins: true, rows: true, threshold: true, exam: true },
    }),
  ]);
  const byStatus: Record<string, number> = {};
  for (const c of calls) byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
  const graded = calls.filter((c) => c.gradedAt !== null && c.baseWon !== null && c.baseReturnPct !== null);
  const bought = graded.filter((c) => c.status === "buy" && c.won !== null && c.returnPct !== null);
  const buysBySec: Record<string, number> = {};
  for (const c of bought) buysBySec[String(c.buySec)] = (buysBySec[String(c.buySec)] ?? 0) + 1;
  return {
    days,
    calls: calls.length,
    byStatus,
    graded: graded.length,
    // Every graded call, bought at the alert: the pool the timer picks from.
    allAtAlert: summarizeSide(graded.map((c) => ({ won: c.baseWon!, returnPct: c.baseReturnPct! }))),
    // The calls the timer bought, at its own checkpoint.
    timerBuys: summarizeSide(bought.map((c) => ({ won: c.won!, returnPct: c.returnPct! }))),
    // The same calls, had they been bought at the alert instead: what the waiting itself was worth.
    timerBuysAtAlert: summarizeSide(bought.map((c) => ({ won: c.baseWon!, returnPct: c.baseReturnPct! }))),
    // The calls it passed on, bought at the alert.
    timerSkipsAtAlert: summarizeSide(
      graded
        .filter((c) => c.status === "skip")
        .map((c) => ({ won: c.baseWon!, returnPct: c.baseReturnPct! })),
    ),
    buysBySec,
    model,
    liveStack: liveStack(graded.map((c) => c.stack as StackCallOutcomes | null)),
  };
}

/**
 * The stack on live calls (user ask 2026-12-08: shadow exits): each graded call's layers as the
 * scanner replayed them on its tape (entryTimerJob.ts), summed the way the exit lab's stack exam
 * is (core's fdsa/stackExam.ts), so the two read side by side. Null before any call carries one.
 */
export function liveStack(
  stacks: readonly (StackCallOutcomes | null)[],
): { calls: number; layers: StackLayer[] } | null {
  const rows = stacks.filter((s): s is StackCallOutcomes => s !== null && typeof s === "object");
  if (rows.length === 0) return null;
  const names: StackLayerName[] = ["baseline", "entry", "exit", "stack"];
  return {
    calls: rows.length,
    layers: names.map((name) =>
      summarizeStackLayer(
        name,
        rows.length,
        rows.flatMap((r) => (r[name] ? [{ returnPct: r[name].returnPct, hit: r[name].hit }] : [])),
      ),
    ),
  };
}

export async function registerAdminEntryTimerRoutes(app: FastifyInstance) {
  app.get("/models/entry-timer", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success)
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    return buildEntryTimerReport(parsed.data.days);
  });
}
