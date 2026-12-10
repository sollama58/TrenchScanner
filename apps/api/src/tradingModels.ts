import { prisma } from "@trenchscanner/core";
import { buildExitModelReport } from "./routes/adminExitModel.js";
import { SharedCache } from "./sharedCache.js";

/**
 * The Trading Models page (web #tradingmodels; user asks 2026-12-09): the exit model, view-only,
 * the model every Profit figure is priced on (each call bought at its own alert and sold by the exit
 * model serving then, worker jobs/alertExitPricing.ts). The newest run's exam on held-out calls, each
 * alert model's calls on it, its live record against the fixed ladder, and the past runs. Aggregates
 * only, no call ids or trained trees. Read by /curated and /guest/trading-models; refreshed at most
 * every five minutes, as the model changes twice a day.
 */
export const TRADING_MODELS_DAYS = 7;
const TTL_MS = 5 * 60_000;
/** Exit model runs the page lists. */
const RUNS_SHOWN = 14;

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Live calls priced on the exit model over the window, beside the same calls on the fixed ladder. */
async function liveRecord(days: number, now = Date.now()) {
  const [r] = await prisma.$queryRaw<
    {
      priced: bigint;
      exit_sum: number | null;
      both: bigint;
      both_exit: number | null;
      both_ladder: number | null;
    }[]
  >`
    SELECT count(a."exitReturnPct") AS priced,
           sum(a."exitReturnPct")::float8 AS exit_sum,
           count(*) FILTER (WHERE a."exitReturnPct" IS NOT NULL AND a."simReturnPct" IS NOT NULL) AS both,
           sum(a."exitReturnPct") FILTER (WHERE a."simReturnPct" IS NOT NULL)::float8 AS both_exit,
           sum(a."simReturnPct") FILTER (WHERE a."exitReturnPct" IS NOT NULL)::float8 AS both_ladder
    FROM "CuratedAlert" a
    WHERE a."createdAt" >= ${new Date(now - days * 86_400_000)}`;
  const priced = Number(r?.priced ?? 0);
  const both = Number(r?.both ?? 0);
  return {
    /** Calls priced on the exit model, and their average net return. */
    priced,
    exitReturnPct: priced > 0 ? round1((r?.exit_sum ?? 0) / priced) : null,
    /** The calls graded on both, on each (the ladder is the fixed exit plan scores still read). */
    compared: both,
    exitOnComparedPct: both > 0 ? round1((r?.both_exit ?? 0) / both) : null,
    ladderOnComparedPct: both > 0 ? round1((r?.both_ladder ?? 0) / both) : null,
  };
}

export async function buildTradingModels() {
  const [exit, live] = await Promise.all([buildExitModelReport(), liveRecord(TRADING_MODELS_DAYS)]);
  const newest = exit.runs[0] ?? null;
  return {
    days: TRADING_MODELS_DAYS,
    exit: newest
      ? {
          trainedAt: newest.trainedAt,
          trainTrades: newest.trainTrades,
          testTrades: newest.testTrades,
          plansTried: newest.plansTried,
          plan: newest.plan,
          learner: newest.learner
            ? { cut: newest.learner.cut, fullCut: newest.learner.fullCut, net: newest.learner.net }
            : null,
          test: newest.test,
          rolling: newest.rolling,
          seats: newest.seats,
        }
      : null,
    live,
    runs: exit.runs.slice(0, RUNS_SHOWN).map((r) => ({
      trainedAt: r.trainedAt,
      tuned: (r.test.tuned as { meanReturnPct?: number | null } | null)?.meanReturnPct ?? null,
      ladder: (r.test.ladder as { meanReturnPct?: number | null } | null)?.meanReturnPct ?? null,
    })),
  };
}

export type TradingModels = Awaited<ReturnType<typeof buildTradingModels>>;

export function createTradingModelsCache() {
  const cache = new SharedCache<TradingModels>(TTL_MS);
  return () => cache.get(buildTradingModels);
}
