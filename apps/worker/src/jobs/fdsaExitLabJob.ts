import { setImmediate as yieldLoop } from "node:timers/promises";
import {
  createLogger,
  examStack,
  FDSA_LAB_FRICTIONS,
  LAB_PRE_SEC,
  LADDER_AS_FDSA_PLAN,
  labPointsFromPath,
  labPrePointsFromPath,
  loadDataOutages,
  PackedLabPoints,
  Prisma,
  prisma,
  readFdsaExitPlan,
  labSplit,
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
 * then learned"): every curated call of the last LAB_DAYS with a recorded price path covering it,
 * each at its own alert (every call since 2026-12-09, not just each coin's first: user ask "make
 * sure the Exit models truly operate independently of the Alert Models"), replayed under FDSA's default plan, the ladder and the tuned-rule grid. Database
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
/**
 * Most path points held at once, the latest calls kept: a second bound beside LAB_MAX_TRADES, since
 * a call's size is its path's, not one. Packed (core's PackedLabPoints, 28 bytes a point) this is
 * about 340 MB of the trainer's 2 GB, outside the thread's heap. Calls sampled on 2026-12-24 held a
 * few hundred points each, so 15,000 come to about 5 to 8 million; as objects (about 100 bytes a
 * point) they ran the 1 GB thread out of heap on every run from 2026-12-21 on.
 */
export const LAB_MAX_POINTS = 12_000_000;
/** Exit model runs kept (ExitModel): two a day, so about two weeks of picks to compare. */
export const EXIT_MODEL_KEEP = 30;
const MINT_BATCH = 500;
/** Points kept per coin: the first half hour after the alert, as far as the tape follows anyway. */
export const LAB_MAX_SEC_AFTER_ALERT = 30 * 60;
/**
 * The long window (owner ask 2026-12-09, "Make all fixes now", item 5): three hours, the plans'
 * own maxHoldMinutes. Paths reach it only for calls recorded since #1454 (a called coin's path is
 * saved while it is followed, 2 h and up to 6 h while it trades); before it they stopped at a
 * median 23.5 minutes and none reached an hour, so a longer window there would only sell more
 * runners at wherever the recording stopped.
 */
export const LAB_LONG_SEC_AFTER_ALERT = 3 * 3_600;
/** When #1454 (merged 2026-12-09 16:32 UTC) was serving: calls from here on carry long paths. */
export const LAB_LONG_PATHS_FROM = new Date("2026-12-09T17:00:00Z");
/**
 * Calls since LAB_LONG_PATHS_FROM the lab needs before it replays them alone on the long window:
 * the 6,000 the lab ran on before 2026-12-09, enough for its exams to tell a plan from noise.
 * Until then it replays every call on the half hour, as before. All or nothing, so one run never
 * mixes a half-hour call with a three-hour one.
 */
export const LAB_LONG_MIN_TRADES = 6_000;

/** The replay window, in seconds after the alert, a call is priced on by a model fitted on `windowSec`. */
export function labWindowFor(alertAt: Date, windowSec: number): number {
  return windowSec > LAB_MAX_SEC_AFTER_ALERT && alertAt >= LAB_LONG_PATHS_FROM
    ? windowSec
    : LAB_MAX_SEC_AFTER_ALERT;
}

interface AlertRow {
  id: string;
  tokenId: string;
  mint: string;
  alertAt: Date;
  mcapUsd: number | null;
}

/** The coin at the buy, for the learned trader's context inputs (core's learnedTrader.ts). */
export function labCallContext(a: { mcapUsd: number | null }): LabCallContext {
  return { mcapUsd: a.mcapUsd };
}

/** A stored price path as the lab reads it. */
export interface StoredPath {
  mint: string;
  startAt: Date;
  endAt: Date;
  reason: string;
  data: Uint8Array;
}

/** The PricePathRecord columns StoredPath reads. */
export const STORED_PATH_SELECT = {
  mint: true,
  startAt: true,
  endAt: true,
  reason: true,
  data: true,
} as const;

/** Each mint's stored paths. */
export function pathsByMint(paths: readonly StoredPath[]): Map<string, StoredPath[]> {
  const byMint = new Map<string, StoredPath[]>();
  for (const p of paths) byMint.set(p.mint, [...(byMint.get(p.mint) ?? []), p]);
  return byMint;
}

/**
 * One call as a lab trade on the stored path covering its alert: the half hour after it, the
 * minute before it and how far the recording reaches. `unpacked` keeps each path's seconds, since a
 * coin's several calls share one. "no-path" when nothing covers the alert or it doesn't read;
 * "cut-short" when only a path rebuilt from the trade tape covers it and its window (half an hour
 * from the coin's first call) ends inside this call's half hour, so the replay would sell at the
 * window's edge rather than where the coin went. `reachSec` is how far the path reaches past the
 * alert, uncapped.
 */
/**
 * The path covering a call, carried on through the mint's later segments (the curve tape's
 * "followed" and "pool" saves, user ask 2026-12-09: "track it till it dies") that pick up where it
 * ends: their seconds shifted onto the covering path's clock, the one each repeats where the last
 * ended dropped. Stops at the first gap. Null when a path doesn't read.
 */
export function stitchPath(
  covering: StoredPath,
  mintPaths: readonly StoredPath[],
  unpacked: Map<StoredPath, ReturnType<typeof unpackPath> | null>,
): { rows: ReturnType<typeof unpackPath>; endAt: Date } | null {
  const read = (p: StoredPath) => {
    if (!unpacked.has(p)) {
      try {
        unpacked.set(p, unpackPath(Buffer.from(p.data)));
      } catch (err) {
        logger.warn("unreadable price path", { mint: p.mint, error: String(err) });
        unpacked.set(p, null);
      }
    }
    return unpacked.get(p) ?? null;
  };
  const first = read(covering);
  if (!first) return null;
  const rows = [...first];
  let endAt = covering.endAt;
  const later = mintPaths
    .filter((p) => (p.reason === "followed" || p.reason === "pool") && p.startAt > covering.startAt)
    .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  for (const p of later) {
    if (p.endAt <= endAt) continue;
    if (p.startAt.getTime() > endAt.getTime() + SEGMENT_GAP_MS) break;
    const seg = read(p);
    if (!seg) break;
    const offset = Math.round((p.startAt.getTime() - covering.startAt.getTime()) / 1_000);
    for (const r of seg) {
      const sec = r.sec + offset;
      if (rows.length === 0 || sec > rows[rows.length - 1]!.sec) rows.push({ ...r, sec });
    }
    endAt = p.endAt;
  }
  return { rows, endAt };
}

/** Most time between one saved path's end and the next segment's start for them to be joined. */
const SEGMENT_GAP_MS = 2_000;

export function callLabTrade(
  c: { id: string; mint: string; alertAt: Date; mcapUsd: number | null },
  byMint: ReadonlyMap<string, readonly StoredPath[]>,
  unpacked: Map<StoredPath, ReturnType<typeof unpackPath> | null>,
  /** How far past the alert the replay runs (LAB_MAX_SEC_AFTER_ALERT, or the long window). */
  windowSec: number = LAB_MAX_SEC_AFTER_ALERT,
): { trade: LabTrade; reachSec: number } | "no-path" | "cut-short" {
  const mintPaths = byMint.get(c.mint) ?? [];
  const covering = mintPaths.find((p) => p.startAt <= c.alertAt && p.endAt > c.alertAt);
  if (!covering) return "no-path";
  const stitched = stitchPath(covering, mintPaths, unpacked);
  if (!stitched) return "no-path";
  const { rows } = stitched;
  const reachSec = Math.floor((stitched.endAt.getTime() - c.alertAt.getTime()) / 1_000);
  if (covering.reason === "tape" && reachSec < windowSec) return "cut-short";
  const points = labPointsFromPath(rows, covering.startAt, c.alertAt)?.filter((p) => p.sec <= windowSec);
  if (!points || points.length < 2) return "no-path";
  return {
    reachSec,
    trade: {
      id: c.id,
      mint: c.mint,
      alertAt: c.alertAt,
      // Packed (core's PackedLabPoints): the lab holds every call's path at once.
      points: new PackedLabPoints(points),
      // The learned trader's run-in inputs (the seconds before the call) and how far the recording reaches.
      pre: new PackedLabPoints(labPrePointsFromPath(rows, covering.startAt, c.alertAt, LAB_PRE_SEC)),
      coveredSec: Math.min(windowSec, reachSec),
      context: labCallContext(c),
    },
  };
}

/**
 * How far the replayed calls' paths reach past their alerts (uncapped), so the half-hour replay
 * window (LAB_MAX_SEC_AFTER_ALERT) can be weighed against what is recorded (user ask 2026-12-09).
 * Minutes at the quartiles, and the share reaching an hour and two hours.
 */
export function pathReach(reachSec: readonly number[]): {
  calls: number;
  p25Min: number | null;
  p50Min: number | null;
  p75Min: number | null;
  reach1h: number | null;
  reach2h: number | null;
} {
  const s = [...reachSec].sort((a, b) => a - b);
  const q = (f: number) =>
    s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(f * s.length))]! / 6) / 10 : null;
  const share = (sec: number) =>
    s.length ? Math.round((s.filter((v) => v >= sec).length / s.length) * 1000) / 1000 : null;
  return {
    calls: s.length,
    p25Min: q(0.25),
    p50Min: q(0.5),
    p75Min: q(0.75),
    reach1h: share(3_600),
    reach2h: share(7_200),
  };
}

export async function loadLabTrades(now = new Date()): Promise<{
  trades: LabTrade[];
  alerts: number;
  outageAlerts: number;
  cutShort: number;
  reach: ReturnType<typeof pathReach>;
  /** The replay window this run used (LAB_MAX_SEC_AFTER_ALERT or LAB_LONG_SEC_AFTER_ALERT). */
  windowSec: number;
  /** Path points the trades hold, and whether LAB_MAX_POINTS stopped the load. */
  points: number;
  pointsCapped: boolean;
}> {
  // The long window once enough calls carry long paths (LAB_LONG_MIN_TRADES), on those calls alone;
  // a call needs its whole window behind it before it can be replayed.
  const longReady = new Date(now.getTime() - (LAB_LONG_SEC_AFTER_ALERT + 15 * 60) * 1_000);
  const [counted] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "CuratedAlert"
    WHERE "createdAt" >= ${LAB_LONG_PATHS_FROM} AND "createdAt" <= ${longReady}`;
  const long = (counted?.n ?? 0) >= LAB_LONG_MIN_TRADES;
  const windowSec = long ? LAB_LONG_SEC_AFTER_ALERT : LAB_MAX_SEC_AFTER_ALERT;
  const since = long ? LAB_LONG_PATHS_FROM : new Date(now.getTime() - LAB_DAYS * 86_400_000);
  const until = long ? longReady : now;
  // An alert whose replayed half hour a Helius data gap touched (core's dataOutages.ts): the
  // path recorder's tape went quiet or thin through it, so the replay would trade on holes.
  const outages = await loadDataOutages(now.getTime());
  let outageAlerts = 0;
  let cutShort = 0;
  // Every curated call in the window, each at its own alert (user ask 2026-12-09): a coin called
  // by several models, or again later, is bought at each call. Before, only each coin's first
  // alert, which tied the exit model to whichever alert model tends to call first.
  const alerts = await prisma.$queryRaw<(AlertRow & { first: boolean })[]>`
    SELECT a.id, a."tokenId", t."mintAddress" AS mint, a."createdAt" AS "alertAt",
      a."anchorMcapUsd" AS "mcapUsd",
      a."createdAt" = MIN(a."createdAt") OVER (PARTITION BY a."tokenId") AS first
    FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
    WHERE a."createdAt" >= ${since} AND a."createdAt" <= ${until}
    ORDER BY a."createdAt" DESC`;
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
  const reachSec: number[] = [];
  let points = 0;
  const full = () => trades.length >= LAB_MAX_TRADES || points >= LAB_MAX_POINTS;
  // Batched by coin, so a coin's calls share one read of its paths.
  const mints = [...new Set(alerts.map((a) => a.mint))];
  const byCoin = new Map<string, typeof alerts>();
  for (const a of alerts) byCoin.set(a.mint, [...(byCoin.get(a.mint) ?? []), a]);
  for (let i = 0; i < mints.length && !full(); i += MINT_BATCH) {
    const batchMints = mints.slice(i, i + MINT_BATCH);
    const byMint = pathsByMint(
      await prisma.pricePathRecord.findMany({
        where: { mint: { in: batchMints } },
        select: STORED_PATH_SELECT,
      }),
    );
    const unpacked = new Map<StoredPath, ReturnType<typeof unpackPath> | null>();
    for (const mint of batchMints) {
      for (const a of byCoin.get(mint) ?? []) {
        if (full()) break;
        if (outages.overlaps(a.alertAt, a.alertAt.getTime() + windowSec * 1_000)) {
          outageAlerts += 1;
          continue;
        }
        const got = callLabTrade(a, byMint, unpacked, windowSec);
        if (got === "cut-short") cutShort += 1;
        if (typeof got === "string") continue;
        reachSec.push(got.reachSec);
        points += got.trade.points.length + (got.trade.pre?.length ?? 0);
        trades.push({
          ...got.trade,
          shortlisted: shortlisted.has(a.tokenId),
          // Claude planned the coin once, at FDSA's first look: its plan goes with the first call.
          claudePlan: a.first ? (claudePlans.get(a.tokenId) ?? null) : null,
        });
      }
    }
    await yieldLoop();
  }
  return {
    trades,
    alerts: alerts.length,
    outageAlerts,
    cutShort,
    reach: pathReach(reachSec),
    windowSec,
    points,
    pointsCapped: points >= LAB_MAX_POINTS,
  };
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
    meta.learned = {
      cut: l.cut,
      fullCut: l.fullCut !== undefined ? l.fullCut : l.cut,
      net: l.net ?? "tuned",
      trees: l.trees,
      rows: l.rows,
      sellShare: l.sellShare,
    };
    meta.learnedTrain = flat(l.train);
    meta.learnedTest = flat(l.test);
    meta.shortlisted_learnedTest = flat(l.shortlistedTest);
  }
  // The exit roster (core's fdsa/exitRoster.ts): each style's held-out figures and its pick.
  for (const r of report.roster ?? []) {
    meta[`roster_${r.style}Test`] = flat(r.test);
    meta[`roster_${r.style}Plan`] = JSON.stringify(r.plan);
  }
  if (report.claudePlans) {
    meta.claudePlans = flat(report.claudePlans.claude);
    meta.tunedOnClaudeCoins = flat(report.claudePlans.tunedOnSame);
  }
  return meta;
}

export async function runFdsaExitLabJob(now = new Date()): Promise<JobRunMeta> {
  const { trades, alerts, outageAlerts, cutShort, reach, windowSec, points, pointsCapped } =
    await loadLabTrades(now);
  if (trades.length < 30) {
    return { alerts, outageAlerts, trades: trades.length, skipped: "too few recorded paths cover an alert" };
  }
  // The rule picked fresh before each of the last two weeks' days, graded on the day (exitRolling.ts).
  // Every pick rule is walked; the one whose picks made the most on the days before the lab's own
  // split is the one the lab serves (exitPick.ts, 2026-12-09), so the split still grades it fresh.
  const { trainMints, test: splitTest } = labSplit(trades);
  const rolling = await rollingExitLab(trades, FDSA_LAB_FRICTIONS, {
    pause: () => yieldLoop().then(() => undefined),
    selectBefore: splitTest[0]?.alertAt ?? null,
  });
  const { learnedModel, ...lab } = await runExitLab(trades, {
    pause: () => yieldLoop(),
    pickRule: rolling?.chosenRule ?? "all",
  });
  const stackRun = await runStackExam(trades, lab, learnedModel ?? null);
  const stack = stackRun?.exam ?? null;
  // Each seat's own calls on the same models, from the split on (user ask 2026-12-09).
  const seatRun =
    stackRun && lab.testFrom
      ? await runSeatExam(
          new Date(lab.testFrom),
          new Date(now.getTime() - (windowSec + 300) * 1_000),
          trainMints,
          stackRun.models,
          windowSec,
        )
      : null;
  // windowSec rides on the saved exam: the alert pricing replays a call on its model's window.
  const report = { ...lab, stack, rolling, seats: seatRun, windowSec };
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
    pickRule: lab.pickRule,
    rollingRules: rolling
      ? JSON.stringify(
          rolling.rules.map((r) => ({
            rule: r.rule,
            mean: roundPct(r.pooled.meanReturnPct),
            selection: roundPct(r.selection?.meanReturnPct),
          })),
        )
      : null,
    outageAlerts,
    cutShortAlerts: cutShort,
    pathReach: reach,
    labPoints: points,
    labPointsCapped: pointsCapped,
    windowMin: windowSec / 60,
    exitModelId,
  };
}

/**
 * The exit exam (core's fdsa/stackExam.ts; user decision 2026-12-08, "Net return, hit rate
 * beside"): the exit model against the bot's ladder on the lab's later coins, each bought at its
 * alert. The exit model is the lab's own pick, fitted on the earlier coins only. Null when the lab
 * picked no plan. (The entry timer's layers left with the entry model, owner decision 2026-12-09.)
 */
export async function runStackExam(
  trades: readonly LabTrade[],
  lab: Omit<ExitLabReport, "learnedModel">,
  learnedModel: LearnedTraderModel | null,
): Promise<{ exam: StackExam; models: StackModels } | null> {
  if (!lab.tuned) return null;
  const { test } = labSplit(trades);
  const learned: LearnedTrader | null =
    learnedModel && lab.learned
      ? {
          model: learnedModel,
          cut: lab.learned.cut ?? Infinity,
          fullCut: lab.learned.fullCut ?? lab.learned.cut ?? Infinity,
          plan: lab.learned.plan ?? lab.tuned.plan,
          net: lab.learned.net ?? "tuned",
          rows: lab.learned.rows,
          sellShare: lab.learned.sellShare,
          train: lab.learned.train,
        }
      : null;
  const models: StackModels = {
    ladder: LADDER_AS_FDSA_PLAN,
    exitPlan: lab.tuned.plan,
    learned,
    frictions: lab.frictions,
  };
  return { exam: examStack(test, models), models };
}

/** The exit model and the ladder as the exam ran them: the model fitted on the lab's earlier coins only. */
type StackModels = ConstructorParameters<typeof StackSeatExam>[0];

/** Most seat calls replayed: each is one call's path in memory only while it is replayed. */
export const SEAT_EXAM_MAX_CALLS = 40_000;

/**
 * Every seat's calls since the lab's split on the ladder and the exit model (core's StackSeatExam):
 * each call at its own alert, on the recorded path covering it. Calls on a coin the lab trained on
 * (a call before the split) are left out, so every figure is on coins the model never saw.
 */
export async function runSeatExam(
  testFrom: Date,
  until: Date,
  trainMints: ReadonlySet<string>,
  models: StackModels,
  windowSec: number = LAB_MAX_SEC_AFTER_ALERT,
): Promise<{ seats: StackSeatRow[]; calls: number; replayed: number; noPath: number }> {
  const exam = new StackSeatExam(models);
  const outages = await loadDataOutages(until.getTime());
  const calls = await prisma.$queryRaw<(AlertRow & { model: string; modelName: string | null })[]>`
    SELECT a.id, a."tokenId", t."mintAddress" AS mint, a."createdAt" AS "alertAt", a.model, a."modelName",
      a."anchorMcapUsd" AS "mcapUsd"
    FROM "CuratedAlert" a JOIN "Token" t ON t.id = a."tokenId"
    WHERE a."createdAt" >= ${testFrom} AND a."createdAt" <= ${until} AND a.model IS NOT NULL
    ORDER BY a."createdAt" DESC
    LIMIT ${SEAT_EXAM_MAX_CALLS}`;
  let replayed = 0;
  let noPath = 0;
  for (let i = 0; i < calls.length; i += MINT_BATCH) {
    const batch = calls.slice(i, i + MINT_BATCH).filter((c) => !trainMints.has(c.mint));
    const byMint = pathsByMint(
      await prisma.pricePathRecord.findMany({
        where: { mint: { in: [...new Set(batch.map((c) => c.mint))] } },
        select: STORED_PATH_SELECT,
      }),
    );
    const unpacked = new Map<StoredPath, ReturnType<typeof unpackPath> | null>();
    for (const c of batch) {
      if (outages.overlaps(c.alertAt, c.alertAt.getTime() + windowSec * 1_000)) continue;
      const got = callLabTrade(c, byMint, unpacked, windowSec);
      if (typeof got === "string") {
        noPath += 1;
        continue;
      }
      if (exam.add(c.model, c.modelName, got.trade)) replayed += 1;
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
    windowSec?: number;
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
