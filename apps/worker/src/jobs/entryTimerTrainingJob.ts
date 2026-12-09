import { setImmediate as yieldLoop } from "node:timers/promises";
import {
  createLogger,
  ENTRY_TIMER_MIN_COINS,
  ENTRY_TIMER_PRE_SEC,
  entryExitCheckpoints,
  entrySeries,
  FDSA_LAB_FRICTIONS,
  fitEntryOnExit,
  LADDER_AS_FDSA_PLAN,
  labPointsFromPath,
  labPrePointsFromPath,
  loadDataOutages,
  prisma,
  rollingEntryOnExit,
  type EntryExitCoin,
  type EntryTapeSecond,
  type EntryTimerExam,
  type ExitSeller,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { loadExitSeller } from "./exitModelSeller.js";
import { labCallContext, LAB_MAX_SEC_AFTER_ALERT } from "./fdsaExitLabJob.js";
import { unpackPath, type PathSecond } from "./pricePathRecorder.js";

const logger = createLogger("entry-timer-training");

/**
 * Fits the entry timer (core's curation/entryTimer.ts; owner decision 2026-12-08, shadow first)
 * every 12 hours on the trainer: each called coin's first alert in the last ENTRY_TIMER_DAYS, its
 * recorded price path (PricePathRecord, the curve tape the scanner scores it on live, folded to
 * one row per second), each checkpoint labelled by what a buy there returns sold on the newest exit
 * model (core's fdsa/entryOnExit.ts; user ask 2026-12-09; before, the fill target, an exit nothing
 * runs). Before the first exit model the ladder sells. Stores the model with its exam
 * (EntryTimerModel) and keeps the newest ENTRY_TIMER_KEEP_MODELS. Database reads only; nothing but
 * the scanner's shadow watch reads the model.
 */

/**
 * Days of calls fitted on: price paths are kept PRICE_PATH_RETENTION_DAYS (90 since 2026-12-08,
 * "Backfill and keep 90 days"; 21 before), matching the exit lab's LAB_DAYS.
 */
export const ENTRY_TIMER_DAYS = 90;
/**
 * Most coins fitted, the newest kept: each is ten checkpoints sold on the exit model (a replay
 * each) and its rows held for the boosting fit.
 */
export const ENTRY_TIMER_MAX_COINS = 15_000;
/** Models kept: the newest serves, the rest are history for the read-out. */
export const ENTRY_TIMER_KEEP_MODELS = 10;
const MINT_BATCH = 500;

interface AlertRow {
  tokenId: string;
  mint: string;
  alertAt: Date;
  confidence: number | null;
  calibratedPct: number | null;
  mcapUsd: number | null;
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

/** Before the first saved exit model, positions sell on the ladder (what live alerts quote). */
const LADDER_SELLER: ExitSeller = { plan: LADDER_AS_FDSA_PLAN, learned: null };

export async function loadEntryTimerCoins(
  seller: ExitSeller,
  now = new Date(),
): Promise<{ coins: EntryExitCoin[]; alerts: number; outageAlerts: number; noPath: number }> {
  const since = new Date(now.getTime() - ENTRY_TIMER_DAYS * 86_400_000);
  // A call has to be past the exit's replayed half hour for its path to be complete.
  const until = new Date(now.getTime() - (LAB_MAX_SEC_AFTER_ALERT + 300) * 1_000);
  const outages = await loadDataOutages(now.getTime());
  const alerts = await prisma.$queryRaw<AlertRow[]>`
    SELECT * FROM (
      SELECT DISTINCT ON (a."tokenId") a."tokenId", t."mintAddress" AS mint, a."createdAt" AS "alertAt",
        a.confidence, a."calibratedPct", a."anchorMcapUsd" AS "mcapUsd"
      FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
      WHERE a."createdAt" >= ${since} AND a."createdAt" <= ${until}
      ORDER BY a."tokenId", a."createdAt" ASC
    ) first
    ORDER BY "alertAt" DESC`;
  const coins: EntryExitCoin[] = [];
  let outageAlerts = 0;
  let noPath = 0;
  for (let i = 0; i < alerts.length && coins.length < ENTRY_TIMER_MAX_COINS; i += MINT_BATCH) {
    const batch = alerts.slice(i, i + MINT_BATCH);
    const paths = await prisma.pricePathRecord.findMany({
      where: { mint: { in: batch.map((a) => a.mint) } },
      select: { mint: true, startAt: true, endAt: true, data: true },
    });
    const byMint = new Map<string, typeof paths>();
    for (const p of paths) byMint.set(p.mint, [...(byMint.get(p.mint) ?? []), p]);
    for (const a of batch) {
      if (coins.length >= ENTRY_TIMER_MAX_COINS) break;
      const alertMs = a.alertAt.getTime();
      // The recorder's tape went quiet or thin through a Helius data gap (core's dataOutages.ts).
      if (
        outages.overlaps(alertMs - ENTRY_TIMER_PRE_SEC * 1_000, alertMs + LAB_MAX_SEC_AFTER_ALERT * 1_000)
      ) {
        outageAlerts += 1;
        continue;
      }
      const covering = (byMint.get(a.mint) ?? []).find((p) => p.startAt <= a.alertAt && p.endAt > a.alertAt);
      if (!covering) {
        noPath += 1;
        continue;
      }
      try {
        const rows = unpackPath(Buffer.from(covering.data));
        const series = entrySeries(tapeSecondsOf(rows, covering.startAt), alertMs, covering.endAt.getTime());
        // The exit lab's view of the same path (fdsaExitLabJob.ts loadLabTrades), for the sale.
        const points = labPointsFromPath(rows, covering.startAt, a.alertAt)?.filter(
          (p) => p.sec <= LAB_MAX_SEC_AFTER_ALERT,
        );
        if (!series || !points || points.length < 2) {
          noPath += 1;
          continue;
        }
        const trade = {
          id: a.tokenId,
          mint: a.mint,
          alertAt: a.alertAt,
          points,
          pre: labPrePointsFromPath(rows, covering.startAt, a.alertAt, ENTRY_TIMER_PRE_SEC),
          coveredSec: Math.min(
            LAB_MAX_SEC_AFTER_ALERT,
            Math.floor((covering.endAt.getTime() - alertMs) / 1_000),
          ),
          // The exit model's learned trader reads the call's context (learnedTrader.ts).
          context: labCallContext(a),
        };
        const checkpoints = entryExitCheckpoints(trade, series, seller, FDSA_LAB_FRICTIONS);
        if (checkpoints.length > 0) coins.push({ tokenId: a.tokenId, alertAt: a.alertAt, checkpoints });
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

/**
 * The exam as heartbeat meta: goal hit rates and net returns (sold on the exit model) of the
 * buy at the alert and the timer's buys.
 */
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

/** The rolling exam's pooled figures as heartbeat meta, beside the held-out quarter's. */
function rollingMeta(exam: EntryTimerExam): JobRunMeta {
  return Object.fromEntries(
    Object.entries(examMeta(exam)).map(([k, v]) => [k.replace(/^exam/, "rolling"), v]),
  );
}

export async function runEntryTimerTrainingJob(opts: { now?: () => number } = {}): Promise<JobRunMeta> {
  const now = new Date((opts.now ?? Date.now)());
  const started = Date.now();
  const exitModel = await loadExitSeller();
  const { coins, alerts, outageAlerts, noPath } = await loadEntryTimerCoins(
    exitModel?.seller ?? LADDER_SELLER,
    now,
  );
  const readMs = Date.now() - started;
  // Too few to fit is a quiet run: the newest stored model (if any) keeps serving.
  if (coins.length < ENTRY_TIMER_MIN_COINS)
    return { skipped: "too few called coins with a recorded path", coins: coins.length, alerts, noPath };
  const fit = await fitEntryOnExit(coins);
  // A timer refitted each day of the last two weeks, run on that day's calls (entryOnExit.ts).
  const rolling = await rollingEntryOnExit(coins, { pause: () => yieldLoop().then(() => undefined) });
  const stored = await prisma.entryTimerModel.create({
    data: {
      coins: fit.coins,
      rows: fit.rows,
      threshold: fit.params.threshold,
      params: fit.params as never,
      // Which exit the labels and the exam's returns were sold on (null: the ladder).
      exam: { ...fit.exam, exitModelId: exitModel?.id ?? null, rolling } as never,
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
    exitModelId: exitModel?.id ?? null,
    alerts,
    coins: fit.coins,
    rows: fit.rows,
    noPath,
    outageAlerts,
    threshold: round3(fit.params.threshold),
    trees: fit.params.model.trees.length,
    ...examMeta(fit.exam),
    rollingDays: rolling?.days.length ?? 0,
    ...(rolling ? rollingMeta(rolling.pooled) : {}),
    readMs,
    totalMs: Date.now() - started,
  };
  logger.info("entry timer fitted", meta);
  return meta;
}
