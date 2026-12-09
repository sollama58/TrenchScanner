import { setImmediate as yieldLoop } from "node:timers/promises";
import {
  createLogger,
  ENTRY_TIMER_PRE_SEC,
  entrySeriesOfTrade,
  FDSA_LAB_FRICTIONS,
  labPointsFromPath,
  labPrePointsFromPath,
  prisma,
  sellOn,
  stackEntrySec,
  type EntryTimerParams,
  type ExitSeller,
  type LabTrade,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { exitSellerOf } from "./exitModelSeller.js";
import { labCallContext, LAB_MAX_SEC_AFTER_ALERT } from "./fdsaExitLabJob.js";
import { unpackPath } from "./pricePathRecorder.js";

const logger = createLogger("alert-stack-pricing");

/**
 * Prices every call on the trading models (user ask 2026-12-09: "switch the Profit stat … to
 * instead use the best Entry and Exit models"): the entry timer that was serving when the call
 * alerted decides whether and when it buys (core's stackExam.ts stackEntrySec), and the exit model
 * that was serving then sells it (entryOnExit.ts sellOn), replayed on the call's recorded price path
 * from the alert with no delay, 1% paid each way (FDSA_LAB_FRICTIONS). Models trained after the
 * call never price it, so the figure is out of sample. Writes CuratedAlert.stack*; the model pages
 * show it as Profit (display only: scores stay on the ladder, owner decision 2026-12-09).
 */

/** Calls read back this far: the newest entry timer models kept reach about five days. */
export const STACK_PRICING_LOOKBACK_MS = 7 * 86_400_000;
/** A call is priced once its replayed half hour has passed and its path has had time to be saved. */
export const STACK_PRICING_MIN_AGE_MS = (LAB_MAX_SEC_AFTER_ALERT + 15 * 60) * 1_000;
/** With no recorded path this long after the call, it never will have one: decided unpriced. */
export const STACK_PRICING_GIVE_UP_MS = 6 * 3_600_000;
/** Calls a run prices, oldest first. */
export const STACK_PRICING_BATCH = 3_000;
const MINT_BATCH = 500;

interface CallRow {
  id: string;
  mint: string;
  alertAt: Date;
  confidence: number | null;
  calibratedPct: number | null;
  mcapUsd: number | null;
}

/** The newest of `models` (oldest first) trained at or before `at`. */
export function servedAt<T extends { trainedAt: Date }>(models: readonly T[], at: Date): T | null {
  let found: T | null = null;
  for (const m of models) {
    if (m.trainedAt > at) break;
    found = m;
  }
  return found;
}

/** One call on the stack: whether the timer bought, where, and what the exit model sold it for. */
export function priceOnStack(
  trade: LabTrade,
  entry: EntryTimerParams,
  seller: ExitSeller,
): { bought: boolean; buySec: number | null; returnPct: number | null } | null {
  const series = entrySeriesOfTrade(trade);
  if (!series) return null;
  const buySec = stackEntrySec(entry, series);
  if (buySec === null) return { bought: false, buySec: null, returnPct: null };
  const r = sellOn(seller, trade, { ...FDSA_LAB_FRICTIONS, entryDelaySec: buySec });
  return r ? { bought: true, buySec, returnPct: Math.round(r.returnPct * 100) / 100 } : null;
}

export async function runAlertStackPricingJob(opts: { now?: () => number } = {}): Promise<JobRunMeta> {
  const now = (opts.now ?? Date.now)();
  const entries = (
    await prisma.entryTimerModel.findMany({
      orderBy: { trainedAt: "asc" },
      select: { trainedAt: true, params: true },
    })
  ).map((m) => ({ trainedAt: m.trainedAt, params: m.params as unknown as EntryTimerParams }));
  const exits = (
    await prisma.exitModel.findMany({
      orderBy: { trainedAt: "asc" },
      select: { trainedAt: true, plan: true, learner: true, learnerCut: true },
    })
  ).flatMap((m) => {
    const seller = exitSellerOf(m);
    return seller ? [{ trainedAt: m.trainedAt, seller }] : [];
  });
  const calls = await prisma.$queryRaw<CallRow[]>`
    SELECT a.id, t."mintAddress" AS mint, a."createdAt" AS "alertAt",
      a.confidence, a."calibratedPct", a."anchorMcapUsd" AS "mcapUsd"
    FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
    WHERE a."stackPricedAt" IS NULL
      AND a."createdAt" >= ${new Date(now - STACK_PRICING_LOOKBACK_MS)}
      AND a."createdAt" <= ${new Date(now - STACK_PRICING_MIN_AGE_MS)}
    ORDER BY a."createdAt" ASC
    LIMIT ${STACK_PRICING_BATCH}`;
  const meta = { calls: calls.length, priced: 0, bought: 0, skipped: 0, noModel: 0, noPath: 0, waiting: 0 };
  const pricedAt = new Date(now);
  for (let i = 0; i < calls.length; i += MINT_BATCH) {
    const batch = calls.slice(i, i + MINT_BATCH);
    const paths = await prisma.pricePathRecord.findMany({
      where: { mint: { in: [...new Set(batch.map((c) => c.mint))] } },
      select: { mint: true, startAt: true, endAt: true, data: true },
    });
    const byMint = new Map<string, typeof paths>();
    for (const p of paths) byMint.set(p.mint, [...(byMint.get(p.mint) ?? []), p]);
    for (const c of batch) {
      const entry = servedAt(entries, c.alertAt);
      const exit = servedAt(exits, c.alertAt);
      const decided = async (data: {
        stackBought?: boolean;
        stackBuySec?: number | null;
        stackReturnPct?: number | null;
      }) => prisma.curatedAlert.update({ where: { id: c.id }, data: { stackPricedAt: pricedAt, ...data } });
      if (!entry || !exit) {
        meta.noModel += 1;
        await decided({});
        continue;
      }
      const covering = (byMint.get(c.mint) ?? []).find((p) => p.startAt <= c.alertAt && p.endAt > c.alertAt);
      let priced: ReturnType<typeof priceOnStack> = null;
      if (covering) {
        try {
          const rows = unpackPath(Buffer.from(covering.data));
          const points = labPointsFromPath(rows, covering.startAt, c.alertAt)?.filter(
            (p) => p.sec <= LAB_MAX_SEC_AFTER_ALERT,
          );
          if (points && points.length >= 2)
            priced = priceOnStack(
              {
                id: c.id,
                mint: c.mint,
                alertAt: c.alertAt,
                points,
                pre: labPrePointsFromPath(rows, covering.startAt, c.alertAt, ENTRY_TIMER_PRE_SEC),
                coveredSec: Math.min(
                  LAB_MAX_SEC_AFTER_ALERT,
                  Math.floor((covering.endAt.getTime() - c.alertAt.getTime()) / 1_000),
                ),
                context: labCallContext(c),
              },
              entry.params,
              exit.seller,
            );
        } catch (err) {
          logger.warn("unreadable price path", { mint: c.mint, error: String(err) });
        }
      }
      if (!priced) {
        // The path may still be on the tape: try again until it can't be.
        if (now - c.alertAt.getTime() < STACK_PRICING_GIVE_UP_MS) {
          meta.waiting += 1;
          continue;
        }
        meta.noPath += 1;
        await decided({});
        continue;
      }
      meta.priced += 1;
      if (priced.bought) meta.bought += 1;
      else meta.skipped += 1;
      await decided({
        stackBought: priced.bought,
        stackBuySec: priced.buySec,
        stackReturnPct: priced.returnPct,
      });
    }
    await yieldLoop();
  }
  logger.info("calls priced on the trading models", meta);
  return meta;
}
