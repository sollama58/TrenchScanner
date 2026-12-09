import { setImmediate as yieldLoop } from "node:timers/promises";
import {
  createLogger,
  FDSA_LAB_FRICTIONS,
  goalHitFrom,
  labPointsFromPath,
  pathAgreement,
  prisma,
  tapePathRows,
  TAPE_WINDOW_AFTER_ANCHOR_MS,
  type TapePathTrade,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { packPath, unpackPath } from "./pricePathRecorder.js";

const logger = createLogger("price-path-backfill");

/**
 * The price path backfill (user decision 2026-12-08, "Backfill and keep 90 days"; core's
 * curation/tapePath.ts): every called coin's first alert since the trade tape began storing trades
 * (TAPE_TRADES_FROM) that has no recorded price path covering it gets one rebuilt from its trade
 * tape (TokenWalletActivity.trades), saved as a PricePathRecord with reason "tape". The entry
 * timer and the exit lab then train on them as on recorded ones. Database reads and inserts only:
 * no Helius, no outside call.
 *
 * A coin that already has a recorded path is not rebuilt; up to FIDELITY_SAMPLE of them a run are
 * rebuilt in memory and compared with their recording instead (the fidelity check): how far the
 * two paths' returns differ at 1, 5, 15 and 30 minutes, and how often they agree on the goal (2x
 * within 15 minutes from the fill, before -50%). The figures go on the run's heartbeat.
 *
 * Walks the alerts oldest first, BATCH a run, from a cursor kept on its own heartbeat (the last
 * alert it handled); done once the cursor reaches the recorder's own window (a day ago). A
 * backfilled row's createdAt is its path's end, so the cleanup (PRICE_PATH_RETENTION_DAYS, by
 * createdAt) ages it out on the coin's own clock.
 */

/** The first day the trade tape stored per-trade rows (migration 20261013060000_linked_wallets). */
export const TAPE_TRADES_FROM = new Date("2026-10-13T00:00:00Z");
/** Alerts handled a run. */
export const BACKFILL_BATCH = 400;
/** Recorded coins rebuilt and compared a run, for the fidelity check. */
export const FIDELITY_SAMPLE = 100;
/** Alerts newer than this are left to the recorder. */
const RECENT_MS = 24 * 3_600_000;
/** Seconds before the alert a rebuilt path reaches back (the learned trader reads a minute of run-in). */
const PRE_SEC = 120;
/** Horizons the fidelity check compares returns at, in seconds after the alert. */
const FIDELITY_HORIZONS_SEC = [60, 300, 900, 1_800] as const;

interface AlertRow {
  tokenId: string;
  mint: string;
  alertAt: Date;
}

/**
 * The cursor: the last alert handled, off the job's own heartbeat. A failed run's heartbeat holds
 * no cursor, so then the newest rebuilt path stands in (its start is a little before its alert, so
 * a few alerts are looked at again, which writes nothing twice); the tape's start before any.
 */
async function readCursor(): Promise<Date> {
  const row = await prisma.systemHeartbeat.findUnique({ where: { job: "price-path-backfill" } });
  const meta = (row?.meta ?? null) as Record<string, unknown> | null;
  const c = typeof meta?.cursor === "string" ? new Date(meta.cursor) : null;
  if (c && Number.isFinite(c.getTime())) return c;
  const newest = await prisma.pricePathRecord.findFirst({
    where: { reason: "tape" },
    orderBy: { startAt: "desc" },
    select: { startAt: true },
  });
  return newest?.startAt ?? TAPE_TRADES_FROM;
}

/** A call's tape trades, every stored wallet's, in one list. */
async function tapeTrades(tokenId: string): Promise<TapePathTrade[]> {
  const rows = await prisma.tokenWalletActivity.findMany({
    where: { tokenId },
    select: { trades: true },
  });
  const out: TapePathTrade[] = [];
  for (const r of rows) if (Array.isArray(r.trades)) for (const t of r.trades) out.push(t as never);
  return out;
}

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Number(s[Math.floor(s.length / 2)]!.toFixed(4));
};

export async function runPricePathBackfillJob(now = new Date()): Promise<JobRunMeta> {
  const cursor = await readCursor();
  const until = new Date(now.getTime() - RECENT_MS);
  if (cursor >= until) return { cursor: cursor.toISOString(), done: true, written: 0 };
  const alerts = await prisma.$queryRaw<AlertRow[]>`
    SELECT * FROM (
      SELECT DISTINCT ON (a."tokenId") a."tokenId", t."mintAddress" AS mint, a."createdAt" AS "alertAt"
      FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
      WHERE a."createdAt" >= ${TAPE_TRADES_FROM}
      ORDER BY a."tokenId", a."createdAt" ASC
    ) first
    WHERE "alertAt" > ${cursor} AND "alertAt" <= ${until}
    ORDER BY "alertAt" ASC
    LIMIT ${BACKFILL_BATCH}`;

  const meta = {
    alerts: alerts.length,
    written: 0,
    recorded: 0,
    noTape: 0,
    tooShort: 0,
    compared: 0,
    goalAgree: 0,
    goalBoth: 0,
  };
  const diffs: number[][] = FIDELITY_HORIZONS_SEC.map(() => []);
  const paths = await prisma.pricePathRecord.findMany({
    where: { mint: { in: alerts.map((a) => a.mint) } },
    select: { mint: true, startAt: true, endAt: true, data: true, reason: true },
  });
  const tapes = await prisma.tokenTradeTape.findMany({
    where: { tokenId: { in: alerts.map((a) => a.tokenId) }, status: { in: ["done", "partial"] } },
    select: { tokenId: true, windowEnd: true },
  });
  const tapeEnd = new Map(tapes.map((t) => [t.tokenId, t.windowEnd]));

  for (const a of alerts) {
    const alertMs = a.alertAt.getTime();
    const covering = paths.filter((p) => p.mint === a.mint && p.startAt <= a.alertAt && p.endAt > a.alertAt);
    // Rebuilt on an earlier run: nothing to do.
    if (covering.some((p) => p.reason === "tape")) continue;
    const recorded = covering[0];
    const windowEnd = tapeEnd.get(a.tokenId);
    if (recorded) meta.recorded += 1;
    if (!windowEnd) {
      if (!recorded) meta.noTape += 1;
      continue;
    }
    if (recorded && meta.compared >= FIDELITY_SAMPLE) continue;
    const toMs = Math.min(windowEnd.getTime(), alertMs + TAPE_WINDOW_AFTER_ANCHOR_MS);
    const built = tapePathRows(await tapeTrades(a.tokenId), alertMs - PRE_SEC * 1_000, toMs);
    const startAt = built ? new Date(built.startAt) : null;
    const points = built && startAt ? labPointsFromPath(built.rows, startAt, a.alertAt) : null;
    if (!built || !startAt || !points || points.length < 2) {
      if (!recorded) meta.tooShort += 1;
      continue;
    }
    if (recorded) {
      // The fidelity check: the rebuilt path against the recording of the same call.
      const rec = labPointsFromPath(unpackPath(Buffer.from(recorded.data)), recorded.startAt, a.alertAt);
      if (!rec) continue;
      meta.compared += 1;
      pathAgreement(rec, points, FIDELITY_HORIZONS_SEC).forEach((d, i) => {
        if (d !== null) diffs[i]!.push(d);
      });
      const trade = (pts: typeof points) => ({
        id: a.tokenId,
        mint: a.mint,
        alertAt: a.alertAt,
        points: pts,
      });
      const pen = FDSA_LAB_FRICTIONS.fillPenaltyPct;
      const x = goalHitFrom(trade(rec), FDSA_LAB_FRICTIONS.entryDelaySec, pen);
      const y = goalHitFrom(trade(points), FDSA_LAB_FRICTIONS.entryDelaySec, pen);
      if (x !== null && y !== null) {
        meta.goalBoth += 1;
        if (x === y) meta.goalAgree += 1;
      }
      continue;
    }
    const data = packPath(built.rows);
    const endAt = new Date(built.startAt + built.rows[built.rows.length - 1]!.sec * 1_000 + 1_000);
    // The tape vouches for its whole window, quiet stretches included.
    const coveredTo = new Date(Math.max(endAt.getTime(), toMs));
    await prisma.pricePathRecord.create({
      data: {
        mint: a.mint,
        startAt,
        endAt: coveredTo,
        seconds: built.rows.length,
        bytes: data.length,
        reason: "tape",
        data,
        // Aged out on the coin's own clock (the cleanup goes by createdAt).
        createdAt: coveredTo,
      },
    });
    meta.written += 1;
    await yieldLoop();
  }

  const last = alerts[alerts.length - 1];
  const next = last ? last.alertAt : until;
  const out: JobRunMeta = {
    ...meta,
    cursor: next.toISOString(),
    done: alerts.length < BACKFILL_BATCH,
    goalAgreeShare: meta.goalBoth > 0 ? Number((meta.goalAgree / meta.goalBoth).toFixed(3)) : null,
    ...Object.fromEntries(FIDELITY_HORIZONS_SEC.map((h, i) => [`medianAbsLogDiff${h}s`, median(diffs[i]!)])),
  };
  logger.info("price path backfill run", out);
  return out;
}
