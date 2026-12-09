import { setImmediate as yieldLoop } from "node:timers/promises";
import {
  createLogger,
  ENTRY_TIMER_PRE_SEC,
  examStack,
  FDSA_LAB_FRICTIONS,
  fitStackEntryTimer,
  LADDER_AS_FDSA_PLAN,
  labPointsFromPath,
  labPrePointsFromPath,
  loadDataOutages,
  Prisma,
  prisma,
  readFdsaExitPlan,
  rollingExitLab,
  runExitLab,
  type ExitLabReport,
  type ExitRollingExam,
  type LabCallContext,
  type LabSummary,
  type LabTrade,
  type LearnedTrader,
  type LearnedTraderModel,
  StackSeatExam,
  type StackExam,
  type StackSeatRow,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { unpackPath } from "./pricePathRecorder.js";

const logger = createLogger("fdsa-exit-lab");

/**
 * The FDSA exit lab's run (core's fdsa/exitLab.ts; owner decision 2026-11-07, "Lab, tuned rule,
 * then learned"): every curated coin of the last LAB_DAYS with a recorded price path covering its
 * first alert, replayed under FDSA's default plan, the ladder and the tuned-rule grid. Database
 * reads only, no outside call and no write but the heartbeat: the report is the run's heartbeat
 * meta (Admin > Worker, /stats/ops/worker, /fdsa/lab) and the log line. It also trains and grades
 * the learned trader (core's fdsa/learnedTrader.ts) on the tuned plan, in shadow: nothing here
 * changes what the desk runs.
 */

/**
 * Days of alerts replayed: the price paths' whole retention (PRICE_PATH_RETENTION_DAYS, 90 since
 * 2026-12-09, with paths rebuilt from the trade tape back to 2026-10-13; owner decision
 * 2026-12-08, "Backfill and keep 90 days"). 14 before.
 */
export const LAB_DAYS = 90;
/**
 * Most coins replayed, the latest kept: a few hundred points each in memory, and 972 plans over
 * each on the trainer's CPU (about a minute and a half at 6,000, the loop handed back between
 * plans; 6,000 before 2026-12-09, raised with the window so the exams can tell a plan from noise).
 */
export const LAB_MAX_TRADES = 15_000;
/** Exit model runs kept (ExitModel): two a day, so about two weeks of picks to compare. */
export const EXIT_MODEL_KEEP = 30;
const MINT_BATCH = 500;
/** Points kept per coin: the first half hour after the alert, as far as the tape follows anyway. */
export const LAB_MAX_SEC_AFTER_ALERT = 30 * 60;

interface AlertRow {
  id: string;
  tokenId: string;
  mint: string;
  alertAt: Date;
  confidence: number | null;
  calibratedPct: number | null;
  mcapUsd: number | null;
}

/** The first alert's call, for the learned trader's context inputs (core's learnedTrader.ts). */
export function labCallContext(a: {
  confidence: number | null;
  calibratedPct: number | null;
  mcapUsd: number | null;
}): LabCallContext {
  return { confidence: a.confidence, calibratedPct: a.calibratedPct, mcapUsd: a.mcapUsd };
}

export async function loadLabTrades(
  now = new Date(),
): Promise<{ trades: LabTrade[]; alerts: number; outageAlerts: number }> {
  const since = new Date(now.getTime() - LAB_DAYS * 86_400_000);
  // An alert whose replayed half hour a Helius data gap touched (core's dataOutages.ts): the
  // path recorder's tape went quiet or thin through it, so the replay would trade on holes.
  const outages = await loadDataOutages(now.getTime());
  let outageAlerts = 0;
  // Each coin's first curated alert in the window: the moment FDSA would have first seen it.
  const alerts = await prisma.$queryRaw<AlertRow[]>`
    SELECT * FROM (
      SELECT DISTINCT ON (a."tokenId") a.id, a."tokenId", t."mintAddress" AS mint, a."createdAt" AS "alertAt",
        a.confidence, a."calibratedPct", a."anchorMcapUsd" AS "mcapUsd"
      FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
      WHERE a."createdAt" >= ${since}
      ORDER BY a."tokenId", a."createdAt" ASC
    ) first
    ORDER BY "alertAt" DESC`;
  const shortlistedRows = await prisma.$queryRaw<{ tokenId: string }[]>`
    SELECT DISTINCT "tokenId" FROM "FdsaReview"
    WHERE stage = 'screen' AND decision = 'shortlist' AND "createdAt" >= ${since}`;
  const shortlisted = new Set(shortlistedRows.map((r) => r.tokenId));
  const planRows = await prisma.$queryRaw<{ tokenId: string; exitPlan: unknown }[]>`
    SELECT DISTINCT ON ("tokenId") "tokenId", "exitPlan" FROM "FdsaReview"
    WHERE stage = 'decide' AND decision = 'trade' AND "exitPlan" IS NOT NULL AND "createdAt" >= ${since}
    ORDER BY "tokenId", "createdAt" ASC`;
  const claudePlans = new Map(planRows.map((r) => [r.tokenId, readFdsaExitPlan(r.exitPlan)]));

  const trades: LabTrade[] = [];
  for (let i = 0; i < alerts.length && trades.length < LAB_MAX_TRADES; i += MINT_BATCH) {
    const batch = alerts.slice(i, i + MINT_BATCH);
    const paths = await prisma.pricePathRecord.findMany({
      where: { mint: { in: batch.map((a) => a.mint) } },
      select: { mint: true, startAt: true, endAt: true, data: true },
    });
    const byMint = new Map<string, typeof paths>();
    for (const p of paths) byMint.set(p.mint, [...(byMint.get(p.mint) ?? []), p]);
    for (const a of batch) {
      if (trades.length >= LAB_MAX_TRADES) break;
      if (outages.overlaps(a.alertAt, a.alertAt.getTime() + LAB_MAX_SEC_AFTER_ALERT * 1_000)) {
        outageAlerts += 1;
        continue;
      }
      const covering = (byMint.get(a.mint) ?? []).find((p) => p.startAt <= a.alertAt && p.endAt > a.alertAt);
      if (!covering) continue;
      let rows;
      try {
        rows = unpackPath(Buffer.from(covering.data));
      } catch (err) {
        logger.warn("unreadable price path", { mint: a.mint, error: String(err) });
        continue;
      }
      const points = labPointsFromPath(rows, covering.startAt, a.alertAt)?.filter(
        (p) => p.sec <= LAB_MAX_SEC_AFTER_ALERT,
      );
      if (!points || points.length < 2) continue;
      trades.push({
        id: a.id,
        mint: a.mint,
        alertAt: a.alertAt,
        points,
        // For the stack exam's entry timer: its pre-call inputs and how far the recording reaches.
        pre: labPrePointsFromPath(rows, covering.startAt, a.alertAt, ENTRY_TIMER_PRE_SEC),
        coveredSec: Math.min(
          LAB_MAX_SEC_AFTER_ALERT,
          Math.floor((covering.endAt.getTime() - a.alertAt.getTime()) / 1_000),
        ),
        context: labCallContext(a),
        shortlisted: shortlisted.has(a.tokenId),
        claudePlan: claudePlans.get(a.tokenId) ?? null,
      });
    }
  }
  return { trades, alerts: alerts.length, outageAlerts };
}

const roundPct = (x: number | null | undefined) => (x == null ? null : Math.round(x * 100) / 100);

/** A summary as one flat heartbeat value. */
function flat(s: LabSummary | null | undefined): Record<string, number | null> | null {
  if (!s) return null;
  return {
    trades: s.trades,
    meanReturnPct: s.meanReturnPct,
    medianReturnPct: s.medianReturnPct,
    profitable: s.profitable,
    stopLossMeanPct: s.stopLossMeanPct,
    doubledMeanPct: s.doubledMeanPct,
    notDoubledMeanPct: s.notDoubledMeanPct,
    captureOfPeak: s.captureOfPeak,
    medianHoldSec: s.medianHoldSec,
    ...Object.fromEntries(Object.entries(s.byReason).map(([k, v]) => [`exit_${k}`, v ?? 0])),
  };
}

/** A plan's name as a meta key: "fdsa-default" -> "fdsaDefault". */
const keyOf = (name: string) => name.replace(/[^a-zA-Z0-9]+(.)/g, (_, c: string) => c.toUpperCase());

/** The report as heartbeat meta: one level of nesting, plans as JSON text. */
export function exitLabMeta(report: ExitLabReport, alerts: number): JobRunMeta {
  const meta: JobRunMeta = {
    alerts,
    trainTrades: report.trades.train,
    testTrades: report.trades.test,
    shortlistedTrades: report.trades.shortlisted,
    plansTried: report.plansTried,
    testFrom: report.testFrom,
    frictions: { ...report.frictions },
  };
  const named = [...(report.tuned ? [report.tuned] : []), ...report.baselines];
  for (const r of named) {
    const key = keyOf(r.name);
    meta[`${key}Train`] = flat(r.train);
    meta[`${key}Test`] = flat(r.test);
    if (r.testStream) meta[`${key}TestEverySecond`] = flat(r.testStream);
  }
  if (report.tuned) meta.tunedPlan = JSON.stringify(report.tuned.plan);
  report.runnersUp.forEach((r, i) => {
    meta[`runnerUp${i + 1}Test`] = flat(r.test);
    meta[`runnerUp${i + 1}Plan`] = JSON.stringify(r.plan);
  });
  for (const s of report.shortlisted) {
    meta[`shortlisted_${keyOf(s.name)}Test`] = flat(s.test);
  }
  if (report.learned) {
    const l = report.learned;
    meta.learned = { cut: l.cut, trees: l.trees, rows: l.rows, sellShare: l.sellShare };
    meta.learnedTrain = flat(l.train);
    meta.learnedTest = flat(l.test);
    meta.shortlisted_learnedTest = flat(l.shortlistedTest);
  }
  if (report.claudePlans) {
    meta.claudePlans = flat(report.claudePlans.claude);
    meta.tunedOnClaudeCoins = flat(report.claudePlans.tunedOnSame);
  }
  return meta;
}

export async function runFdsaExitLabJob(now = new Date()): Promise<JobRunMeta> {
  const { trades, alerts, outageAlerts } = await loadLabTrades(now);
  if (trades.length < 30) {
    return { alerts, outageAlerts, trades: trades.length, skipped: "too few recorded paths cover an alert" };
  }
  const { learnedModel, ...lab } = await runExitLab(trades, { pause: () => yieldLoop() });
  const stackRun = await runStackExam(trades, lab, learnedModel ?? null);
  const stack = stackRun?.exam ?? null;
  // Each seat's own calls on the same models, from the split on (user ask 2026-12-09).
  const trainMints = new Set(
    [...trades]
      .sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime())
      .slice(0, lab.trades.train)
      .map((t) => t.mint),
  );
  const seatRun =
    stackRun && lab.testFrom
      ? await runSeatExam(
          new Date(lab.testFrom),
          new Date(now.getTime() - (LAB_MAX_SEC_AFTER_ALERT + 300) * 1_000),
          trainMints,
          stackRun.models,
        )
      : null;
  // The rule picked fresh before each of the last two weeks' days, graded on the day (exitRolling.ts).
  const rolling = await rollingExitLab(trades, FDSA_LAB_FRICTIONS, {
    pause: () => yieldLoop().then(() => undefined),
  });
  const report = { ...lab, stack, rolling, seats: seatRun };
  logger.info("exit lab run", { report: JSON.stringify(report), outageAlerts });
  const exitModelId = await saveExitModel(report, learnedModel ?? null);
  return {
    ...exitLabMeta(lab, alerts),
    ...stackMeta(stack),
    seatCalls: seatRun?.calls ?? null,
    seatReplayed: seatRun?.replayed ?? null,
    seatNoPath: seatRun?.noPath ?? null,
    rollingDays: rolling?.days.length ?? 0,
    rollingTrades: rolling?.pooled.trades ?? null,
    rollingMeanReturnPct: roundPct(rolling?.pooled.meanReturnPct),
    rollingLadderMeanPct: roundPct(rolling?.pooled.ladderMeanPct),
    rollingPlanChanges: rolling?.pooled.planChanges ?? null,
    outageAlerts,
    exitModelId,
  };
}

/**
 * The stack exam (core's fdsa/stackExam.ts; user decision 2026-12-08, "Net return, hit rate
 * beside"): the entry timer and the exit model together on the lab's later coins. Both are fitted
 * on the lab's earlier coins only: the exit model is the lab's own pick, and an entry timer is
 * fitted here on the same earlier coins (the served one saw the later coins too), labelled by what
 * each buy returns sold on that exit model. Null when the
 * lab picked no plan.
 */
export async function runStackExam(
  trades: readonly LabTrade[],
  lab: Omit<ExitLabReport, "learnedModel">,
  learnedModel: LearnedTraderModel | null,
): Promise<{ exam: StackExam; models: StackModels } | null> {
  if (!lab.tuned) return null;
  const sorted = [...trades].sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
  const train = sorted.slice(0, lab.trades.train);
  const test = sorted.slice(lab.trades.train);
  const learned: LearnedTrader | null =
    learnedModel && lab.learned
      ? {
          model: learnedModel,
          cut: lab.learned.cut ?? Infinity,
          plan: lab.tuned.plan,
          rows: lab.learned.rows,
          sellShare: lab.learned.sellShare,
          train: lab.learned.train,
        }
      : null;
  // The timer learns on what a buy returns sold on this run's exit model (entryOnExit.ts).
  const entry = await fitStackEntryTimer(train, { plan: lab.tuned.plan, learned }, lab.frictions);
  await yieldLoop();
  const models: StackModels = {
    entry,
    ladder: LADDER_AS_FDSA_PLAN,
    exitPlan: lab.tuned.plan,
    learned,
    frictions: lab.frictions,
  };
  return { exam: examStack(test, models), models };
}

/** The stack's models as the exam ran them: fitted on the lab's earlier coins only. */
type StackModels = ConstructorParameters<typeof StackSeatExam>[0];

/** Most seat calls replayed: each is one call's path in memory only while it is replayed. */
export const SEAT_EXAM_MAX_CALLS = 40_000;

/**
 * Every seat's calls since the lab's split on the stack's layers (core's StackSeatExam): each call
 * at its own alert, on the recorded path covering it. Calls on a coin the lab trained on (its first
 * alert before the split) are left out, so every figure is on coins neither model saw.
 */
export async function runSeatExam(
  testFrom: Date,
  until: Date,
  trainMints: ReadonlySet<string>,
  models: StackModels,
): Promise<{ seats: StackSeatRow[]; calls: number; replayed: number; noPath: number }> {
  const exam = new StackSeatExam(models);
  const outages = await loadDataOutages(until.getTime());
  const calls = await prisma.$queryRaw<(AlertRow & { model: string; modelName: string | null })[]>`
    SELECT a.id, a."tokenId", t."mintAddress" AS mint, a."createdAt" AS "alertAt", a.model, a."modelName",
      a.confidence, a."calibratedPct", a."anchorMcapUsd" AS "mcapUsd"
    FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
    WHERE a."createdAt" >= ${testFrom} AND a."createdAt" <= ${until} AND a.model IS NOT NULL
    ORDER BY a."createdAt" DESC
    LIMIT ${SEAT_EXAM_MAX_CALLS}`;
  let replayed = 0;
  let noPath = 0;
  for (let i = 0; i < calls.length; i += MINT_BATCH) {
    const batch = calls.slice(i, i + MINT_BATCH).filter((c) => !trainMints.has(c.mint));
    const paths = await prisma.pricePathRecord.findMany({
      where: { mint: { in: [...new Set(batch.map((c) => c.mint))] } },
      select: { mint: true, startAt: true, endAt: true, data: true },
    });
    const byMint = new Map<string, typeof paths>();
    for (const p of paths) byMint.set(p.mint, [...(byMint.get(p.mint) ?? []), p]);
    const unpacked = new Map<(typeof paths)[number], ReturnType<typeof unpackPath> | null>();
    for (const c of batch) {
      if (outages.overlaps(c.alertAt, c.alertAt.getTime() + LAB_MAX_SEC_AFTER_ALERT * 1_000)) continue;
      const covering = (byMint.get(c.mint) ?? []).find((p) => p.startAt <= c.alertAt && p.endAt > c.alertAt);
      if (!covering) {
        noPath += 1;
        continue;
      }
      if (!unpacked.has(covering)) {
        try {
          unpacked.set(covering, unpackPath(Buffer.from(covering.data)));
        } catch {
          unpacked.set(covering, null);
        }
      }
      const rows = unpacked.get(covering);
      const points = rows
        ? labPointsFromPath(rows, covering.startAt, c.alertAt)?.filter(
            (p) => p.sec <= LAB_MAX_SEC_AFTER_ALERT,
          )
        : null;
      if (!rows || !points || points.length < 2) {
        noPath += 1;
        continue;
      }
      const added = exam.add(c.model, c.modelName, {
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
      });
      if (added) replayed += 1;
    }
    await yieldLoop();
  }
  return { seats: exam.rows(), calls: calls.length, replayed, noPath };
}

/** The stack exam's layers as heartbeat meta: one flat object a layer. */
export function stackMeta(stack: StackExam | null): JobRunMeta {
  if (!stack) return {};
  const meta: JobRunMeta = { stackCoins: stack.coins };
  for (const l of stack.layers) {
    meta[`stack_${l.name}`] = {
      trades: l.trades,
      skipped: l.skipped,
      hitRate: l.hitRate,
      meanReturnPct: l.meanReturnPct,
      returnHalfWidthPct: l.returnHalfWidthPct,
      totalReturnPct: l.totalReturnPct,
    };
  }
  return meta;
}

/**
 * Saves the run as the exit model (user ask 2026-12-08, "Build a full stack of entry and exit
 * models"): the tuned rule, the learned trader riding on it and the exam, so a pick's history
 * outlives the next run's heartbeat. Keeps the newest EXIT_MODEL_KEEP. Null when no plan was
 * tuned (nothing to save).
 */
export async function saveExitModel(
  report: Omit<ExitLabReport, "learnedModel"> & {
    stack?: StackExam | null;
    rolling?: ExitRollingExam | null;
  },
  learner: LearnedTraderModel | null,
): Promise<string | null> {
  if (!report.tuned) return null;
  const row = await prisma.exitModel.create({
    data: {
      trainTrades: report.trades.train,
      testTrades: report.trades.test,
      testFrom: report.testFrom ? new Date(report.testFrom) : null,
      plan: report.tuned.plan as never,
      learnerCut: report.learned?.cut ?? null,
      learner: learner && report.learned ? (learner as never) : Prisma.DbNull,
      exam: report as never,
    },
    select: { id: true },
  });
  const stale = await prisma.exitModel.findMany({
    orderBy: { trainedAt: "desc" },
    skip: EXIT_MODEL_KEEP,
    select: { id: true },
  });
  if (stale.length > 0) await prisma.exitModel.deleteMany({ where: { id: { in: stale.map((r) => r.id) } } });
  return row.id;
}
