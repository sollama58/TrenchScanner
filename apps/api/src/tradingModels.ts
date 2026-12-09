import { buildEntryTimerReport } from "./routes/adminEntryTimer.js";
import { buildExitModelReport } from "./routes/adminExitModel.js";
import { SharedCache } from "./sharedCache.js";

/**
 * The Trading Models page (web #tradingmodels; user ask 2026-12-09: "similar to the alert model
 * page, except it is view-only … showing the Entry and Exit models"). The entry timer and the exit
 * model as the trainer saved them, and their shadow record on live calls: the same reports Admin >
 * Entry & Exit reads, trimmed to what a subscriber page shows. Aggregates only, no call ids. Read
 * by /curated/trading-models; refreshed at most every five minutes, as the models change twice a day.
 */
export const TRADING_MODELS_DAYS = 7;
const TTL_MS = 5 * 60_000;
/** Exit model runs the page charts. */
const RUNS_SHOWN = 14;

export async function buildTradingModels() {
  const [entry, exit] = await Promise.all([
    buildEntryTimerReport(TRADING_MODELS_DAYS),
    buildExitModelReport(),
  ]);
  const newest = exit.runs[0] ?? null;
  return {
    days: TRADING_MODELS_DAYS,
    entry: {
      model: entry.model
        ? {
            trainedAt: entry.model.trainedAt,
            coins: entry.model.coins,
            exam: entry.model.exam,
          }
        : null,
      live: {
        graded: entry.graded,
        allAtAlert: entry.allAtAlert,
        timerBuys: entry.timerBuys,
        timerSkipsAtAlert: entry.timerSkipsAtAlert,
        buysBySec: entry.buysBySec,
      },
      liveStack: entry.liveStack,
    },
    exit: newest
      ? {
          trainedAt: newest.trainedAt,
          trainTrades: newest.trainTrades,
          testTrades: newest.testTrades,
          plansTried: newest.plansTried,
          plan: newest.plan,
          learner: newest.learner ? { cut: newest.learner.cut } : null,
          test: newest.test,
          stack: newest.stack,
          rolling: newest.rolling,
          seats: newest.seats,
        }
      : null,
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
