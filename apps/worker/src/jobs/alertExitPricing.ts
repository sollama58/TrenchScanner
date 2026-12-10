import { setImmediate as yieldLoop } from "node:timers/promises";
import {
  createLogger,
  FDSA_LAB_FRICTIONS,
  prisma,
  sellOn,
  type ExitSeller,
  type LabTrade,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { exitSellerOf } from "./exitModelSeller.js";
import {
  callLabTrade,
  labWindowFor,
  LAB_MAX_SEC_AFTER_ALERT,
  pathsByMint,
  STORED_PATH_SELECT,
  type StoredPath,
} from "./fdsaExitLabJob.js";
import { unpackPath } from "./pricePathRecorder.js";

const logger = createLogger("alert-exit-pricing");

/**
 * Prices every call on the exit model (user picks 2026-12-09: Profit "Exit model only, every
 * alert"): bought at the call's own alert, so each alert model is judged from its own moment, and
 * sold by the tuned rule of the exit model that was serving then (core fdsa/exitSeller.ts sellOn;
 * its learned trader left out since 2026-12-10, see pricingSeller), replayed on the call's
 * recorded price path with no delay, 1% paid each way (FDSA_LAB_FRICTIONS). A model trained after
 * the call never prices it, so the figure is out of sample. Writes CuratedAlert.exitReturnPct, the
 * alert model pages' Profit. Display only: scores stay on the ladder (owner decision 2026-12-09).
 */

/** Calls read back this far: the exit models kept (EXIT_MODEL_KEEP) reach about two weeks. */
export const EXIT_PRICING_LOOKBACK_MS = 7 * 86_400_000;
/** A call is priced once its replayed half hour has passed and its path has had time to be saved. */
export const EXIT_PRICING_MIN_AGE_MS = (LAB_MAX_SEC_AFTER_ALERT + 15 * 60) * 1_000;
/** With no recorded path this long after the call, it never will have one: decided unpriced. */
export const EXIT_PRICING_GIVE_UP_MS = 6 * 3_600_000;
/** Calls a run prices, oldest first. */
export const EXIT_PRICING_BATCH = 3_000;
const MINT_BATCH = 500;

interface CallRow {
  id: string;
  mint: string;
  alertAt: Date;
  mcapUsd: number | null;
}

/** The replay window an exit model was fitted on (its exam's windowSec); the half hour before it was saved. */
export function examWindowSec(exam: unknown): number {
  const w = exam && typeof exam === "object" ? (exam as { windowSec?: unknown }).windowSec : undefined;
  return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : LAB_MAX_SEC_AFTER_ALERT;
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

/** What prices Profit: the exit model's tuned rule, without its learned trader (see the job). */
export function pricingSeller(seller: ExitSeller): ExitSeller {
  return { plan: seller.plan, learned: null };
}

/** One call bought at its alert and sold on the exit model; null when the path can't replay it. */
export function priceOnExit(trade: LabTrade, seller: ExitSeller): number | null {
  const r = sellOn(seller, trade, { ...FDSA_LAB_FRICTIONS, entryDelaySec: 0 });
  return r ? Math.round(r.returnPct * 100) / 100 : null;
}

export async function runAlertExitPricingJob(opts: { now?: () => number } = {}): Promise<JobRunMeta> {
  const now = (opts.now ?? Date.now)();
  const exits = (
    await prisma.exitModel.findMany({
      orderBy: { trainedAt: "asc" },
      select: { trainedAt: true, plan: true, learner: true, learnerCut: true, exam: true },
    })
  ).flatMap((m) => {
    const seller = exitSellerOf(m);
    // The tuned rule alone (user pick 2026-12-10, "Keep tuned plan as the pricer"): Profit is a
    // steady yardstick for the alert models, so the learned trader, which since that day scales
    // out on a net of its own, is graded beside it in the lab and never moves it.
    return seller
      ? [{ trainedAt: m.trainedAt, seller: pricingSeller(seller), windowSec: examWindowSec(m.exam) }]
      : [];
  });
  const calls = await prisma.$queryRaw<CallRow[]>`
    SELECT a.id, t."mintAddress" AS mint, a."createdAt" AS "alertAt",
      a."anchorMcapUsd" AS "mcapUsd"
    FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
    WHERE a."exitPricedAt" IS NULL
      AND a."createdAt" >= ${new Date(now - EXIT_PRICING_LOOKBACK_MS)}
      AND a."createdAt" <= ${new Date(now - EXIT_PRICING_MIN_AGE_MS)}
    ORDER BY a."createdAt" ASC
    LIMIT ${EXIT_PRICING_BATCH}`;
  const meta = { calls: calls.length, priced: 0, noModel: 0, noPath: 0, waiting: 0 };
  const pricedAt = new Date(now);
  for (let i = 0; i < calls.length; i += MINT_BATCH) {
    const batch = calls.slice(i, i + MINT_BATCH);
    const byMint = pathsByMint(
      await prisma.pricePathRecord.findMany({
        where: { mint: { in: [...new Set(batch.map((c) => c.mint))] } },
        select: STORED_PATH_SELECT,
      }),
    );
    const unpacked = new Map<StoredPath, ReturnType<typeof unpackPath> | null>();
    for (const c of batch) {
      const decided = async (exitReturnPct: number | null) =>
        prisma.curatedAlert.update({
          where: { id: c.id },
          data: { exitPricedAt: pricedAt, exitReturnPct },
        });
      const exit = servedAt(exits, c.alertAt);
      if (!exit) {
        meta.noModel += 1;
        await decided(null);
        continue;
      }
      // Replayed on the window its model was fitted on (a long-window model prices a call recorded
      // with a long path on three hours, and waits until they have passed).
      const windowSec = labWindowFor(c.alertAt, exit.windowSec);
      if (now - c.alertAt.getTime() < (windowSec + 15 * 60) * 1_000) {
        meta.waiting += 1;
        continue;
      }
      // A call whose only path is one rebuilt from the trade tape for an earlier call, ending
      // inside this call's half hour, waits like one with no path: a recording may still land.
      const got = callLabTrade(c, byMint, unpacked, windowSec);
      const returnPct = typeof got === "string" ? null : priceOnExit(got.trade, exit.seller);
      if (returnPct === null) {
        // The path may still be on the tape: try again until it can't be.
        if (now - c.alertAt.getTime() < EXIT_PRICING_GIVE_UP_MS) {
          meta.waiting += 1;
          continue;
        }
        meta.noPath += 1;
        await decided(null);
        continue;
      }
      meta.priced += 1;
      await decided(returnPct);
    }
    await yieldLoop();
  }
  logger.info("calls priced on the exit model", meta);
  return meta;
}
