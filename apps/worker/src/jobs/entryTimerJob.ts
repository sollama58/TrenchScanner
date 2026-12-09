import {
  createLogger,
  ENTRY_TIMER_CHECKPOINTS_SEC,
  ENTRY_TIMER_FIRST_SEC,
  ENTRY_TIMER_LAST_SEC,
  ENTRY_TIMER_PRE_SEC,
  ENTRY_TIMER_WINDOW_SEC,
  entryFillPrice,
  entrySeries,
  entryTimerDecision,
  entryTimerFeatures,
  FDSA_LAB_FRICTIONS,
  gradeEntry,
  LADDER_AS_FDSA_PLAN,
  labPointsFromPath,
  labPrePointsFromPath,
  prisma,
  scoreEntryTimer,
  stackCallOutcomes,
  type CurveTape,
  type FdsaExitPlan,
  type LabCallContext,
  type LabTrade,
  type LearnedTrader,
  type EntrySeries,
  type EntryTapeSecond,
  type EntryTimerParams,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { loadExitSeller } from "./exitModelSeller.js";
import { foldSeconds } from "./pricePathRecorder.js";

const logger = createLogger("entry-timer");

/**
 * The entry timer's shadow watch, on the scanner (core's curation/entryTimer.ts; owner decision
 * 2026-12-08, "Separate entry model, shadow first"). Each coin's first alert is watched from the
 * curve tape the scanner already follows called coins on (curveTape.ts, CURVE_TAPE_ALERTED_*):
 * at each checkpoint of its first five minutes the newest fitted model (EntryTimerModel) scores
 * "a buy now wins" from nothing later than that second, and the first score over the cutoff is
 * the call's "buy". Half an hour after the alert the call is graded on the fill target from its
 * entry, beside the same coin bought at the alert. Everything lands on EntryTimerCall. No outside call,
 * and nothing a user sees or a bot trades reads it.
 */

/** What the watch reads of the curve tape (the worker's curveTapeView). */
export interface EntryTimerTape {
  ticksAfter(mint: string, after: number): ReturnType<CurveTape["ticksAfter"]>;
}

/** How long past its last checkpoint a call may stay "watching" before it is counted lost. */
export const ENTRY_TIMER_WATCH_GRACE_SEC = 120;
/** The newest model is looked up again at most this often. */
const MODEL_REFRESH_MS = 10 * 60_000;
/**
 * A call is graded within this many seconds past its window's end: the tape keeps 31 minutes
 * (curveTape.ts keepMs), so later it no longer reaches back to the call's first checkpoint.
 */
export const ENTRY_TIMER_GRADE_SLACK_SEC = 50;

interface Cached {
  id: string;
  params: EntryTimerParams;
  readAt: number;
}
let cached: Cached | null = null;
/** When the next checkpoint or grade falls due (ms epoch), for the scheduler's early start. */
let nextDueAt = 0;

export function entryTimerDueAt(): number {
  return nextDueAt;
}

/** Forgets the cached model and due time (tests). */
export function resetEntryTimer(): void {
  cached = null;
  cachedExit = null;
  nextDueAt = 0;
}

async function currentModel(now: number): Promise<Cached | null> {
  if (cached && now - cached.readAt < MODEL_REFRESH_MS) return cached;
  const row = await prisma.entryTimerModel.findFirst({
    orderBy: { trainedAt: "desc" },
    select: { id: true, params: true },
  });
  cached = row ? { id: row.id, params: row.params as unknown as EntryTimerParams, readAt: now } : null;
  return cached;
}

/** The newest exit model, as the stack's shadow grades a call with it (exitModelSeller.ts). */
interface CachedExit {
  id: string;
  plan: FdsaExitPlan;
  learned: LearnedTrader | null;
  readAt: number;
}
let cachedExit: CachedExit | null = null;

async function currentExitModel(now: number): Promise<CachedExit | null> {
  if (cachedExit && now - cachedExit.readAt < MODEL_REFRESH_MS) return cachedExit;
  const found = await loadExitSeller();
  cachedExit = found ? { id: found.id, ...found.seller, readAt: now } : null;
  return cachedExit;
}

/**
 * The call's tape as an exit lab trade (core's fdsa/exitLab.ts): the same per-second fold the
 * recorder saves, relative to the price at the alert. Null without a price at the alert.
 */
export function liveLabTrade(
  tape: EntryTimerTape,
  call: { id: string; mint: string; alertAt: Date },
  now: number,
  context?: LabCallContext,
): LabTrade | null {
  // From the pre-call seconds the learned trader's context reads (learnedTrader.ts), as in the lab.
  const read = tape.ticksAfter(call.mint, call.alertAt.getTime() - (ENTRY_TIMER_PRE_SEC + 1) * 1_000);
  if (!read) return null;
  const ticks = read.prior ? [read.prior, ...read.ticks] : read.ticks;
  const { startAt, rows } = foldSeconds(ticks, read.quoteIsSol);
  const points = labPointsFromPath(rows, new Date(startAt), call.alertAt)?.filter(
    (p) => p.sec <= ENTRY_TIMER_WINDOW_SEC,
  );
  if (!points || points.length < 2) return null;
  return {
    id: call.id,
    mint: call.mint,
    alertAt: call.alertAt,
    points,
    pre: labPrePointsFromPath(rows, new Date(startAt), call.alertAt, ENTRY_TIMER_PRE_SEC),
    coveredSec: Math.floor((Math.min(read.confirmedAt, now) - call.alertAt.getTime()) / 1_000),
    ...(context ? { context } : {}),
  };
}

/** The call's series off the live tape, from a minute before the alert to `now`; null without a price. */
export function liveSeries(
  tape: EntryTimerTape,
  mint: string,
  alertMs: number,
  now: number,
): EntrySeries | null {
  const read = tape.ticksAfter(mint, alertMs - (ENTRY_TIMER_PRE_SEC + 1) * 1_000);
  if (!read) return null;
  const ticks = read.prior ? [read.prior, ...read.ticks] : read.ticks;
  // The recorder's own fold, so the seconds read here are the ones the model was fitted on.
  const { startAt, rows } = foldSeconds(ticks, read.quoteIsSol);
  const seconds: EntryTapeSecond[] = rows.map((r) => ({
    at: startAt + r.sec * 1_000,
    price: r.price,
    netSol: r.netSol,
    changes: r.changes,
  }));
  return entrySeries(seconds, alertMs, Math.min(read.confirmedAt, now));
}

interface Score {
  sec: number;
  score: number;
  /** How long after the checkpoint it was scored: a buy is only as real as it was timely. */
  lateMs: number;
}

const readScores = (v: unknown): Score[] => (Array.isArray(v) ? (v as Score[]) : []);

export async function runEntryTimerPass(tape: EntryTimerTape, now = Date.now()): Promise<JobRunMeta> {
  const model = await currentModel(now);
  const meta = { started: 0, scored: 0, bought: 0, skipped: 0, noTape: 0, lost: 0, graded: 0 };
  let due = Infinity;

  if (model) {
    // Each coin's first alert, inside the watch window, not watched yet. A coin alerted again
    // later is not a new call: its first alert already decided.
    const since = new Date(now - (ENTRY_TIMER_LAST_SEC + ENTRY_TIMER_WATCH_GRACE_SEC) * 1_000);
    const fresh = await prisma.$queryRaw<{ id: string; tokenId: string; mint: string; alertAt: Date }[]>`
      SELECT a.id, a."tokenId", t."mintAddress" AS mint, a."createdAt" AS "alertAt"
      FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
      WHERE a."createdAt" >= ${since}
        AND NOT EXISTS (SELECT 1 FROM "EntryTimerCall" c WHERE c."tokenId" = a."tokenId")
        AND NOT EXISTS (
          SELECT 1 FROM "CuratedAlert" e
          WHERE e."tokenId" = a."tokenId" AND e."createdAt" < a."createdAt"
        )`;
    if (fresh.length > 0) {
      const { count } = await prisma.entryTimerCall.createMany({
        data: fresh.map((a) => ({
          tokenId: a.tokenId,
          curatedAlertId: a.id,
          mint: a.mint,
          alertAt: a.alertAt,
          modelId: model.id,
          status: "watching",
        })),
        skipDuplicates: true,
      });
      meta.started = count;
    }
  }

  const watching = await prisma.entryTimerCall.findMany({
    where: { status: "watching" },
    select: { id: true, mint: true, alertAt: true, scores: true },
  });
  for (const call of watching) {
    const alertMs = call.alertAt.getTime();
    const elapsedSec = (now - alertMs) / 1_000;
    // Watched across a restart (the tape is in memory) or never caught up. A call keeps the model
    // it started with in modelId; one refitted while it is watched is scored on by the new one.
    if (elapsedSec > ENTRY_TIMER_LAST_SEC + ENTRY_TIMER_WATCH_GRACE_SEC || !model) {
      await prisma.entryTimerCall.update({
        where: { id: call.id },
        data: { status: "lost", decidedAt: new Date(now) },
      });
      meta.lost += 1;
      continue;
    }
    const scores = readScores(call.scores);
    const pending = ENTRY_TIMER_CHECKPOINTS_SEC.filter((s) => !scores.some((x) => x.sec === s));
    const dueNow = pending.filter((s) => s + 1 <= elapsedSec);
    const series = dueNow.length > 0 ? liveSeries(tape, call.mint, alertMs, now) : null;
    if (
      dueNow.length > 0 &&
      series === null &&
      elapsedSec >= ENTRY_TIMER_FIRST_SEC + 30 &&
      scores.length === 0
    ) {
      await prisma.entryTimerCall.update({
        where: { id: call.id },
        data: { status: "no_tape", decidedAt: new Date(now) },
      });
      meta.noTape += 1;
      continue;
    }
    let added = false;
    for (const sec of dueNow) {
      // The tape has not caught up to this second yet: wait for it rather than score a stale one.
      if (!series || series.coveredSec < sec) break;
      scores.push({
        sec,
        score: scoreEntryTimer(model.params, entryTimerFeatures(series, sec)),
        lateMs: now - (alertMs + sec * 1_000),
      });
      meta.scored += 1;
      added = true;
      // Stop at the first buy: later checkpoints would score a coin already bought.
      if (entryTimerDecision(scores, model.params.threshold)?.decision === "buy") break;
    }
    const decision = entryTimerDecision(scores, model.params.threshold);
    if (decision?.decision === "buy" && series) {
      await prisma.entryTimerCall.update({
        where: { id: call.id },
        data: {
          scores: scores as never,
          status: "buy",
          buySec: decision.sec,
          buyPrice: entryFillPrice(series, decision.sec),
          decidedAt: new Date(now),
        },
      });
      meta.bought += 1;
    } else if (decision?.decision === "skip") {
      await prisma.entryTimerCall.update({
        where: { id: call.id },
        data: { scores: scores as never, status: "skip", decidedAt: new Date(now) },
      });
      meta.skipped += 1;
    } else {
      if (added)
        await prisma.entryTimerCall.update({ where: { id: call.id }, data: { scores: scores as never } });
      const next = ENTRY_TIMER_CHECKPOINTS_SEC.find((s) => !scores.some((x) => x.sec === s));
      if (next !== undefined) due = Math.min(due, Math.max(now + 1_000, alertMs + (next + 1) * 1_000));
    }
  }

  // Grade the decided calls whose window has just closed, while the tape still reaches back.
  const gradeFrom = new Date(now - (ENTRY_TIMER_WINDOW_SEC + ENTRY_TIMER_GRADE_SLACK_SEC) * 1_000);
  const gradeTo = new Date(now - (ENTRY_TIMER_WINDOW_SEC + 1) * 1_000);
  const toGrade = await prisma.entryTimerCall.findMany({
    where: { status: { in: ["buy", "skip"] }, gradedAt: null, alertAt: { gte: gradeFrom, lte: gradeTo } },
    select: { id: true, mint: true, alertAt: true, buySec: true, curatedAlertId: true },
  });
  // The calls' alerts, for the exit model's context inputs (learnedTrader.ts).
  const alertIds = toGrade.flatMap((c) => (c.curatedAlertId ? [c.curatedAlertId] : []));
  const alerts =
    alertIds.length > 0
      ? await prisma.curatedAlert.findMany({
          where: { id: { in: alertIds } },
          select: { id: true, confidence: true, calibratedPct: true, anchorMcapUsd: true },
        })
      : [];
  const contextOf = new Map(
    alerts.map((a) => [
      a.id,
      {
        confidence: a.confidence,
        calibratedPct: a.calibratedPct,
        mcapUsd: a.anchorMcapUsd,
      } as LabCallContext,
    ]),
  );
  for (const call of toGrade) {
    const series = liveSeries(tape, call.mint, call.alertAt.getTime(), now);
    if (!series) continue;
    const base = gradeEntry(series, ENTRY_TIMER_FIRST_SEC);
    const own = call.buySec === null ? null : gradeEntry(series, call.buySec);
    if (base === null || (call.buySec !== null && own === null)) continue;
    // The stack's layers on the same tape (user ask 2026-12-08: shadow exits on live calls): the
    // buy at the alert and the timer's buy, each sold on the bot's ladder and on the newest exit model.
    const exitModel = await currentExitModel(now);
    const trade = exitModel
      ? liveLabTrade(tape, call, now, call.curatedAlertId ? contextOf.get(call.curatedAlertId) : undefined)
      : null;
    const stack =
      exitModel && trade
        ? stackCallOutcomes(trade, call.buySec, {
            ladder: LADDER_AS_FDSA_PLAN,
            exitPlan: exitModel.plan,
            learned: exitModel.learned,
            frictions: FDSA_LAB_FRICTIONS,
          })
        : null;
    await prisma.entryTimerCall.update({
      where: { id: call.id },
      data: {
        gradedAt: new Date(now),
        baseWon: base.won,
        baseReturnPct: base.returnPct,
        ...(own ? { won: own.won, returnPct: own.returnPct, exit: own.exit } : {}),
        ...(stack ? { stack: stack as never, exitModelId: exitModel!.id } : {}),
      },
    });
    meta.graded += 1;
  }
  // The next decided call to come due for its grade.
  const nextGrade = await prisma.entryTimerCall.findFirst({
    where: { status: { in: ["buy", "skip"] }, gradedAt: null, alertAt: { gt: gradeTo } },
    orderBy: { alertAt: "asc" },
    select: { alertAt: true },
  });
  if (nextGrade) due = Math.min(due, nextGrade.alertAt.getTime() + (ENTRY_TIMER_WINDOW_SEC + 2) * 1_000);
  nextDueAt = Number.isFinite(due) ? due : 0;

  if (meta.bought + meta.skipped + meta.lost + meta.noTape + meta.graded > 0)
    logger.info("entry timer pass", meta);
  return { ...meta, modelId: model?.id ?? null, watching: watching.length };
}
