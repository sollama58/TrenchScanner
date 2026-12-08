import { setImmediate as yieldLoop } from "node:timers/promises";
import {
  createLogger,
  ENTRY_TIMER_MIN_COINS,
  ENTRY_TIMER_PRE_SEC,
  ENTRY_TIMER_WINDOW_SEC,
  entrySeries,
  fitEntryTimer,
  loadDataOutages,
  prisma,
  type EntryTapeSecond,
  type EntryTimerCoin,
  type EntryTimerExam,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { unpackPath, type PathSecond } from "./pricePathRecorder.js";

const logger = createLogger("entry-timer-training");

/**
 * Fits the entry timer (core's curation/entryTimer.ts; owner decision 2026-12-08, shadow first)
 * every 12 hours on the trainer: each called coin's first alert in the last ENTRY_TIMER_DAYS, its
 * recorded price path (PricePathRecord, the curve tape the scanner scores it on live, folded to
 * one row per second), its checkpoints graded on the fill target from each entry. Stores the model
 * with its exam (EntryTimerModel) and keeps the newest ENTRY_TIMER_KEEP_MODELS. Database reads
 * only; nothing but the scanner's shadow watch reads the model.
 */

/** Days of calls fitted on; price paths are kept PRICE_PATH_RETENTION_DAYS (21). */
export const ENTRY_TIMER_DAYS = 21;
/** Models kept: the newest serves, the rest are history for the read-out. */
export const ENTRY_TIMER_KEEP_MODELS = 10;
const MINT_BATCH = 500;

interface AlertRow {
  tokenId: string;
  mint: string;
  alertAt: Date;
}

/** A recorded path as the timer's tape seconds (the recorder stores offsets from its start). */
export function tapeSecondsOf(rows: readonly PathSecond[], startAt: Date): EntryTapeSecond[] {
  const base = startAt.getTime();
  return rows.map((r) => ({
    at: base + r.sec * 1_000,
    price: r.price,
    netSol: r.netSol,
    changes: r.changes,
  }));
}

export async function loadEntryTimerCoins(
  now = new Date(),
): Promise<{ coins: EntryTimerCoin[]; alerts: number; outageAlerts: number; noPath: number }> {
  const since = new Date(now.getTime() - ENTRY_TIMER_DAYS * 86_400_000);
  // A call has to be past its graded window for its path to be complete.
  const until = new Date(now.getTime() - (ENTRY_TIMER_WINDOW_SEC + 300) * 1_000);
  const outages = await loadDataOutages(now.getTime());
  const alerts = await prisma.$queryRaw<AlertRow[]>`
    SELECT DISTINCT ON (a."tokenId") a."tokenId", t."mintAddress" AS mint, a."createdAt" AS "alertAt"
    FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
    WHERE a."createdAt" >= ${since} AND a."createdAt" <= ${until}
    ORDER BY a."tokenId", a."createdAt" ASC`;
  const coins: EntryTimerCoin[] = [];
  let outageAlerts = 0;
  let noPath = 0;
  for (let i = 0; i < alerts.length; i += MINT_BATCH) {
    const batch = alerts.slice(i, i + MINT_BATCH);
    const paths = await prisma.pricePathRecord.findMany({
      where: { mint: { in: batch.map((a) => a.mint) } },
      select: { mint: true, startAt: true, endAt: true, data: true },
    });
    const byMint = new Map<string, typeof paths>();
    for (const p of paths) byMint.set(p.mint, [...(byMint.get(p.mint) ?? []), p]);
    for (const a of batch) {
      const alertMs = a.alertAt.getTime();
      // The recorder's tape went quiet or thin through a Helius data gap (core's dataOutages.ts).
      if (outages.overlaps(alertMs - ENTRY_TIMER_PRE_SEC * 1_000, alertMs + ENTRY_TIMER_WINDOW_SEC * 1_000)) {
        outageAlerts += 1;
        continue;
      }
      const covering = (byMint.get(a.mint) ?? []).find((p) => p.startAt <= a.alertAt && p.endAt > a.alertAt);
      if (!covering) {
        noPath += 1;
        continue;
      }
      try {
        const seconds = tapeSecondsOf(unpackPath(Buffer.from(covering.data)), covering.startAt);
        const series = entrySeries(seconds, alertMs, covering.endAt.getTime());
        if (series) coins.push({ tokenId: a.tokenId, alertAt: a.alertAt, series });
        else noPath += 1;
      } catch (err) {
        logger.warn("unreadable price path", { mint: a.mint, error: String(err) });
        noPath += 1;
      }
    }
    await yieldLoop();
  }
  return { coins, alerts: alerts.length, outageAlerts, noPath };
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** The exam as heartbeat meta: hit rates and returns of the 16-second buy and the timer's buys. */
export function examMeta(exam: EntryTimerExam): JobRunMeta {
  return {
    examCoins: exam.coins,
    examBaseHit: exam.coins > 0 ? round3(exam.baseWins / exam.coins) : null,
    examBaseReturnPct: round3(exam.baseReturnPct),
    examBuys: exam.buys,
    examBuyHit: exam.buys > 0 ? round3(exam.buyWins / exam.buys) : null,
    examBuyReturnPct: round3(exam.buyReturnPct),
  };
}

export async function runEntryTimerTrainingJob(opts: { now?: () => number } = {}): Promise<JobRunMeta> {
  const now = new Date((opts.now ?? Date.now)());
  const started = Date.now();
  const { coins, alerts, outageAlerts, noPath } = await loadEntryTimerCoins(now);
  const readMs = Date.now() - started;
  // Too few to fit is a quiet run: the newest stored model (if any) keeps serving.
  if (coins.length < ENTRY_TIMER_MIN_COINS)
    return { skipped: "too few called coins with a recorded path", coins: coins.length, alerts, noPath };
  const fit = await fitEntryTimer(coins);
  const stored = await prisma.entryTimerModel.create({
    data: {
      coins: fit.coins,
      rows: fit.rows,
      threshold: fit.params.threshold,
      params: fit.params as never,
      exam: fit.exam as never,
    },
    select: { id: true },
  });
  const old = await prisma.entryTimerModel.findMany({
    orderBy: { trainedAt: "desc" },
    skip: ENTRY_TIMER_KEEP_MODELS,
    select: { id: true },
  });
  if (old.length > 0)
    await prisma.entryTimerModel.deleteMany({ where: { id: { in: old.map((m) => m.id) } } });
  const meta: JobRunMeta = {
    modelId: stored.id,
    alerts,
    coins: fit.coins,
    rows: fit.rows,
    noPath,
    outageAlerts,
    threshold: round3(fit.params.threshold),
    trees: fit.params.model.trees.length,
    ...examMeta(fit.exam),
    readMs,
    totalMs: Date.now() - started,
  };
  logger.info("entry timer fitted", meta);
  return meta;
}
