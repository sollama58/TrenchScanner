import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FDSA_DEFAULT_EXIT_PLAN, packedLabPoints, prisma } from "@trenchscanner/core";
import {
  callLabTrade,
  EXIT_MODEL_KEEP,
  exitLabMeta,
  LAB_LONG_PATHS_FROM,
  LAB_LONG_SEC_AFTER_ALERT,
  LAB_MAX_SEC_AFTER_ALERT,
  labWindowFor,
  loadLabTrades,
  pathReach,
  runFdsaExitLabJob,
  saveExitModel,
  stitchPath,
  type StoredPath,
} from "./fdsaExitLabJob.js";
import { packPath, type PathSecond } from "./pricePathRecorder.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
if (!dbAvailable && process.env.REQUIRE_TEST_DB === "1")
  throw new Error("REQUIRE_TEST_DB=1 but Postgres is unreachable");

const TAG = `exitlab-${Date.now()}`;
const NOW = new Date("2026-11-07T12:00:00Z");

/** A coin that pops to 1.6x over a minute, then bleeds to 0.3x. */
function popAndDie(): PathSecond[] {
  const rows: PathSecond[] = [];
  for (let sec = 0; sec <= 600; sec += 5) {
    const rel = sec <= 120 ? 1 + (0.6 * sec) / 120 : Math.max(0.3, 1.6 - ((sec - 120) / 300) * 1.3);
    rows.push({ sec, price: 1e-6 * rel, netSol: 0, changes: 1 });
  }
  return rows;
}

async function coin(i: number, opts: { path: boolean; shortlist?: boolean; plan?: boolean; tape?: boolean }) {
  const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${i}`, symbol: `C${i}` } });
  // The path starts a minute before the alert, so it covers it.
  const alertAt = new Date(NOW.getTime() - (i + 1) * 3_600_000);
  const startAt = new Date(alertAt.getTime() - 60_000);
  const alert = await prisma.curatedAlert.create({
    data: {
      tokenId: token.id,
      source: "cm_test",
      confidence: 50,
      anchorPriceUsd: 1e-6,
      anchorMcapUsd: 10_000,
      createdAt: alertAt,
    },
  });
  // A later alert on the same coin: the lab replays it too, at its own moment.
  await prisma.curatedAlert.create({
    data: {
      tokenId: token.id,
      source: "cm_test",
      confidence: 50,
      anchorPriceUsd: 1e-6,
      anchorMcapUsd: 10_000,
      createdAt: new Date(alertAt.getTime() + 300_000),
    },
  });
  if (opts.path) {
    const rows = popAndDie();
    const data = packPath(rows);
    await prisma.pricePathRecord.create({
      data: {
        mint: token.mintAddress,
        startAt,
        // A path rebuilt from the trade tape vouches for half an hour from the first alert only.
        endAt: opts.tape ? new Date(alertAt.getTime() + 1_800_000) : new Date(startAt.getTime() + 600_000),
        seconds: rows.length,
        bytes: data.length,
        reason: opts.tape ? "tape" : "aged",
        data,
      },
    });
  }
  if (opts.shortlist || opts.plan) {
    await prisma.fdsaReview.create({
      data: {
        tokenId: token.id,
        curatedAlertId: alert.id,
        stage: opts.plan ? "decide" : "screen",
        model: "test",
        effort: "none",
        promptVersion: "test",
        latencyMs: 0,
        alertAt: alert.createdAt,
        anchorPriceUsd: 1e-6,
        anchorMcapUsd: 10_000,
        decision: opts.plan ? "trade" : "shortlist",
        exitPlan: opts.plan ? FDSA_DEFAULT_EXIT_PLAN : undefined,
      },
    });
  }
  return { token, alert };
}

describe("stitchPath", () => {
  const T0 = Date.UTC(2026, 11, 9, 12, 0, 0);
  const rows = (from: number, to: number, price = 1e-6): PathSecond[] =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ sec: from + i, price, netSol: 0, changes: 1 }));
  const stored = (startSec: number, r: PathSecond[], reason: string): StoredPath => ({
    mint: "M",
    startAt: new Date(T0 + startSec * 1_000),
    endAt: new Date(T0 + (startSec + r[r.length - 1]!.sec) * 1_000),
    reason,
    data: packPath(r),
  });

  it("carries the covering path on through the segments that pick up where it ends", () => {
    const young = stored(0, rows(0, 600), "aged");
    // The first segment opens on the young path's last second; the next one two seconds on.
    const seg1 = stored(600, rows(0, 1_200, 2e-6), "followed");
    const seg2 = stored(1_802, rows(0, 300, 3e-6), "pool");
    // One past a gap is not joined.
    const late = stored(4_000, rows(0, 10), "followed");
    const got = stitchPath(young, [late, seg2, young, seg1], new Map())!;
    expect(got.endAt.getTime()).toBe(T0 + 2_102_000);
    const secs = got.rows.map((r) => r.sec);
    expect(secs[0]).toBe(0);
    expect(secs.at(-1)).toBe(2_102);
    // No second repeats where one path meets the next.
    expect(new Set(secs).size).toBe(secs.length);
    expect(got.rows.find((r) => r.sec === 601)!.price).toBeCloseTo(2e-6, 12);
    expect(got.rows.find((r) => r.sec === 1_802)!.price).toBeCloseTo(3e-6, 12);
  });

  it("joins nothing to a path no segment follows", () => {
    const only = stored(0, rows(0, 100), "aged");
    expect(stitchPath(only, [only, stored(50, rows(0, 10), "tape")], new Map())!.rows).toHaveLength(101);
  });
});

describe("the long replay window", () => {
  it("prices a call on its model's long window only when the call was recorded with long paths", () => {
    const after = new Date(LAB_LONG_PATHS_FROM.getTime() + 60_000);
    const before = new Date(LAB_LONG_PATHS_FROM.getTime() - 60_000);
    expect(labWindowFor(after, LAB_LONG_SEC_AFTER_ALERT)).toBe(LAB_LONG_SEC_AFTER_ALERT);
    expect(labWindowFor(before, LAB_LONG_SEC_AFTER_ALERT)).toBe(LAB_MAX_SEC_AFTER_ALERT);
    expect(labWindowFor(after, LAB_MAX_SEC_AFTER_ALERT)).toBe(LAB_MAX_SEC_AFTER_ALERT);
  });

  it("keeps a stitched path's points out to the window it is given", () => {
    const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    const rows = (n: number, price: number): PathSecond[] =>
      Array.from({ length: n + 1 }, (_, i) => ({ sec: i * 10, price, netSol: 0, changes: 1 }));
    const young: StoredPath = {
      mint: "L",
      startAt: new Date(T0),
      endAt: new Date(T0 + 1_200_000),
      reason: "aged",
      data: packPath(rows(120, 1e-6)),
    };
    // A followed segment from 20 minutes to an hour and 20, at twice the price.
    const seg: StoredPath = {
      mint: "L",
      startAt: new Date(T0 + 1_200_000),
      endAt: new Date(T0 + 4_800_000),
      reason: "followed",
      data: packPath(rows(360, 2e-6)),
    };
    const byMint = new Map([["L", [young, seg]]]);
    const call = { id: "c", mint: "L", alertAt: new Date(T0 + 60_000), mcapUsd: 10_000 };
    const short = callLabTrade(call, byMint, new Map());
    const long = callLabTrade(call, byMint, new Map(), LAB_LONG_SEC_AFTER_ALERT);
    if (typeof short === "string" || typeof long === "string") throw new Error("no trade");
    expect(
      Math.max(
        ...packedLabPoints(short.trade.points)
          .toArray()
          .map((p) => p.sec),
      ),
    ).toBeLessThanOrEqual(LAB_MAX_SEC_AFTER_ALERT);
    expect(
      Math.max(
        ...packedLabPoints(long.trade.points)
          .toArray()
          .map((p) => p.sec),
      ),
    ).toBeGreaterThan(3_600);
    expect(long.trade.coveredSec).toBe(long.reachSec);
  });
});

describe("path reach", () => {
  it("gives the quartiles in minutes and the share reaching an hour and two", () => {
    expect(pathReach([600, 1_800, 3_600, 7_200])).toEqual({
      calls: 4,
      p25Min: 30,
      p50Min: 60,
      p75Min: 120,
      reach1h: 0.5,
      reach2h: 0.25,
    });
    expect(pathReach([])).toMatchObject({ calls: 0, p50Min: null, reach1h: null });
  });
});

describe.skipIf(!dbAvailable)("fdsa exit lab job", () => {
  beforeAll(async () => {
    for (let i = 0; i < 40; i++) await coin(i, { path: i < 36, shortlist: i % 3 === 0, plan: i === 1 });
    await coin(40, { path: true, tape: true });
  });
  afterAll(async () => {
    await prisma.pricePathRecord.deleteMany({ where: { mint: { startsWith: TAG } } });
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.$disconnect();
  });

  it("loads every alert with the path covering it, each at its own moment", async () => {
    const { trades, cutShort, reach } = await loadLabTrades(NOW);
    const ours = trades.filter((t) => t.mint.startsWith(TAG));
    // Both alerts of the 36 recorded coins, and the tape-rebuilt coin's first alert only: its
    // window ends 25 minutes into the second alert's half hour.
    expect(ours).toHaveLength(36 * 2 + 1);
    expect(ours.filter((t) => t.mint === `${TAG}-40`)).toHaveLength(1);
    expect(cutShort).toBeGreaterThanOrEqual(1);
    const byTime = (mint: string) =>
      ours.filter((t) => t.mint === mint).sort((a, b) => a.alertAt.getTime() - b.alertAt.getTime());
    const [first, later] = byTime(`${TAG}-0`);
    expect(first!.alertAt.toISOString()).toBe(new Date(NOW.getTime() - 3_600_000).toISOString());
    // The path started 60 s before the alert: replay starts at the alert's own price.
    expect(packedLabPoints(first!.points).toArray()[0]).toEqual({ sec: 0, rel: 1 });
    expect(first!.shortlisted).toBe(true);
    // The later alert is bought at its own price, five minutes on.
    expect(later!.alertAt.getTime() - first!.alertAt.getTime()).toBe(300_000);
    expect(packedLabPoints(later!.points).rel(0)).toBe(1);
    expect(later!.coveredSec).toBe(240);
    // Claude planned the coin once: the plan goes with its first alert.
    const [planned, plannedLater] = byTime(`${TAG}-1`);
    expect(planned!.claudePlan).toEqual(FDSA_DEFAULT_EXIT_PLAN);
    expect(plannedLater!.claudePlan).toBeNull();
    // How far the paths reach past their alerts.
    expect(reach.calls).toBe(trades.length);
    expect(reach.p50Min).not.toBeNull();
  });

  it("reports the tuned plan, the baselines and Claude's plans as heartbeat meta", async () => {
    const meta = await runFdsaExitLabJob(NOW);
    expect(meta.plansTried).toBe(972);
    expect(meta.auditTrailTest).toBeTruthy();
    expect(meta.auditTakeTest).toBeTruthy();
    expect(typeof meta.tunedPlan).toBe("string");
    const tuned = meta.tunedTest as Record<string, number>;
    const preLab = meta.preLabDefaultTest as Record<string, number>;
    // On coins that pop and die, the tuned plan banks something the pre-lab default (waiting for 2x) can't.
    expect(tuned.meanReturnPct!).toBeGreaterThan(preLab.meanReturnPct!);
    expect(meta.claudePlans).not.toBeNull();
    expect(meta.fdsaDefaultTestEverySecond).toBeTruthy();
    // The run is saved as the exit model: the tuned rule and its exam, without the trader's trees.
    const saved = await prisma.exitModel.findUniqueOrThrow({ where: { id: meta.exitModelId as string } });
    expect(saved.plan).toEqual(JSON.parse(meta.tunedPlan as string));
    expect(saved.trainTrades + saved.testTrades).toBeGreaterThan(0);
    const exam = saved.exam as Record<string, unknown>;
    expect(exam.tuned).toBeTruthy();
    expect(exam.learnedModel).toBeUndefined();
    expect(saved.learner === null).toBe(exam.learned === null);
    // The stack exam on the later coins: every call at its alert, sold on the ladder (baseline)
    // and on the exit model, each with net return and the goal hit rate. No entry layers since the
    // entry model's removal (2026-12-09).
    const stack = exam.stack as { coins: number; entryModel?: boolean; layers: { name: string }[] };
    expect(stack.entryModel).toBeUndefined();
    expect(stack.layers.map((l) => l.name)).toEqual(["baseline", "exit"]);
    expect(meta.stackCoins).toBe(stack.coins);
    expect(meta.stack_baseline).toMatchObject({ trades: stack.coins });
  });

  it("carries each trade's pre-call seconds and how far its recording reaches", async () => {
    const { trades } = await loadLabTrades(NOW);
    const t = trades.find((x) => x.mint === `${TAG}-1` && x.claudePlan)!;
    // The path starts 60 s before the alert.
    expect(t.pre!.length).toBeGreaterThan(0);
    expect(
      packedLabPoints(t.pre!)
        .toArray()
        .every((p) => p.sec < 0 && p.sec >= -60),
    ).toBe(true);
    expect(t.coveredSec).toBeGreaterThan(0);
  });

  it("keeps the newest exit models only", async () => {
    const { trades } = await loadLabTrades(NOW);
    const { runExitLab } = await import("@trenchscanner/core");
    const { learnedModel, ...report } = await runExitLab(trades, { learned: false });
    expect(learnedModel).toBeUndefined();
    for (let i = 0; i < EXIT_MODEL_KEEP + 2; i++) expect(await saveExitModel(report, null)).toBeTruthy();
    expect(await prisma.exitModel.count()).toBe(EXIT_MODEL_KEEP);
    const newest = await prisma.exitModel.findFirstOrThrow({ orderBy: { trainedAt: "desc" } });
    expect(newest.learner).toBeNull();
    expect(newest.learnerCut).toBeNull();
    expect(await saveExitModel({ ...report, tuned: null }, null)).toBeNull();
  });

  it("flattens to one level of nesting", async () => {
    const { trades } = await loadLabTrades(NOW);
    const { runExitLab } = await import("@trenchscanner/core");
    const report = await runExitLab(trades);
    // The learned trader, when it had enough to learn from, as its own keys.
    const summary = report.tuned!.test;
    const meta = exitLabMeta(
      {
        ...report,
        learned: {
          cut: 0.7,
          trees: 12,
          rows: 900,
          sellShare: 0.3,
          train: summary,
          test: summary,
          shortlistedTest: summary,
        },
      },
      0,
    );
    // The exit roster's styles, each its held-out figures and its pick as JSON text.
    expect(report.roster!.length).toBeGreaterThan(0);
    for (const r of report.roster!) {
      expect((meta[`roster_${r.style}Test`] as Record<string, number>).trades).toBe(r.test.trades);
      expect(JSON.parse(meta[`roster_${r.style}Plan`] as string)).toEqual(r.plan);
    }
    expect(meta.learned).toEqual({
      cut: 0.7,
      fullCut: 0.7,
      net: "tuned",
      trees: 12,
      rows: 900,
      sellShare: 0.3,
    });
    expect((meta.learnedTest as Record<string, number>).trades).toBe(summary.trades);
    expect(meta.shortlisted_learnedTest).toBeTruthy();
    for (const v of Object.values(meta)) {
      if (v && typeof v === "object")
        for (const w of Object.values(v)) expect(typeof w === "object" && w !== null).toBe(false);
    }
  });
});
