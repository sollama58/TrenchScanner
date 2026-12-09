import { describe, expect, it } from "vitest";
import {
  buysByCheckpoint,
  describePlan,
  describeSavedPlan,
  entryExamRows,
  entryRollingRows,
  entryExitTabFromHash,
  exitMixText,
  exitRunFigures,
  hitText,
  labPlanLines,
  labRunInfo,
  learnedTraderInfo,
  readPlan,
  returnText,
  latestStack,
  stackLayerReturn,
  STACK_LAYER_LABEL,
} from "./adminEntryExitView";

const summary = (meanReturnPct: number, extra: Record<string, number> = {}) => ({
  trades: 100,
  meanReturnPct,
  medianReturnPct: -10,
  profitable: 0.4,
  stopLossMeanPct: -35,
  doubledMeanPct: 60,
  notDoubledMeanPct: -20,
  captureOfPeak: 0.5,
  medianHoldSec: 300,
  ...extra,
});

describe("entry figures", () => {
  it("writes a hit rate with its range and a signed return", () => {
    expect(hitText({ hitRate: 0.337, hitLower: 0.305, hitUpper: 0.37 })).toBe("33.7% (30.5-37.0%)");
    expect(hitText({ hitRate: null, hitLower: null, hitUpper: null })).toBe("–");
    expect(returnText(5.3, 4.5)).toBe("+5.3% ±4.5");
    expect(returnText(-9.12)).toBe("-9.1%");
    expect(returnText(null)).toBe("–");
  });

  it("reads the exam into the 16-second baseline and the timer's buys", () => {
    const rows = entryExamRows({
      coins: 200,
      baseWins: 40,
      baseReturnPct: -8,
      buys: 40,
      buyWins: 14,
      buyReturnPct: 5,
      buysBySec: {},
    });
    expect(rows.map((r) => [r.trades, r.hitRate, r.returnPct])).toEqual([
      [200, 0.2, -8],
      [40, 0.35, 5],
    ]);
    expect(entryExamRows(null)).toEqual([]);
    expect(entryExamRows({ coins: 0 })[1]!.hitRate).toBeNull();
  });

  it("lists every checkpoint in order with its share of the buys", () => {
    const rows = buysByCheckpoint({ "0": 3, "90": 1 });
    expect(rows[0]).toEqual({ sec: 0, buys: 3, share: 0.75 });
    expect(rows.find((r) => r.sec === 30)).toEqual({ sec: 30, buys: 0, share: 0 });
    expect(rows.map((r) => r.sec)).toEqual([0, 15, 30, 45, 60, 90, 120, 180, 240, 300]);
    // A stored model's buys at the old 16 s checkpoint still get a row.
    expect(buysByCheckpoint({ "16": 1 }).map((r) => r.sec)).toContain(16);
    expect(buysByCheckpoint({}).every((r) => r.share === 0)).toBe(true);
  });
});

describe("exit lab meta", () => {
  const plan = {
    stopMultiple: 0.7,
    lockIns: [{ atMultiple: 2, floorMultiple: 1 }],
    trail: [{ fromMultiple: 1.5, fraction: 0.25 }],
    partials: [{ atMultiple: 2, sellFraction: 0.5 }],
    maxHoldMinutes: 30,
    stall: { afterMinutes: 5, belowMultiple: 1.2 },
  };
  const report = {
    alerts: 900,
    trainTrades: 400,
    testTrades: 200,
    testFrom: "2026-12-04T00:00:00.000Z",
    plansTried: 120,
    tunedTrain: summary(8),
    tunedTest: summary(4, { exit_stop_loss: 30, exit_floor: 60, exit_path_end: 10 }),
    tunedPlan: JSON.stringify(plan),
    ladderTrain: summary(-6),
    ladderTest: summary(-9),
    fdsaDefaultTest: summary(1),
    runnerUp1Test: summary(3),
    runnerUp1Plan: JSON.stringify({ ...plan, stall: null, lockIns: [] }),
    learned: { cut: 0.62, trees: 80, rows: 50_000, sellShare: 0.04 },
    learnedTest: summary(5, { exit_learned: 20 }),
  };

  it("lists the live exits first, then the pick and the learned trader, then runners-up", () => {
    const lines = labPlanLines(report);
    expect(lines.map((l) => l.key)).toEqual(["ladder", "fdsaDefault", "tuned", "learned", "runnerUp1"]);
    expect(lines[0]!.test!.meanReturnPct).toBe(-9);
    expect(lines[1]!.train).toBeNull();
    expect(lines[2]!.test!.exits).toEqual({ stop_loss: 30, floor: 60, path_end: 10 });
    expect(lines[4]!.note).toBe("stop 0.7x · trail 25% from 1.5x · sell 50% at 2x · out at 30 min");
    expect(labPlanLines(null)).toEqual([]);
  });

  it("describes a plan in one line and refuses what isn't one", () => {
    expect(describePlan(readPlan(JSON.stringify(plan)))).toBe(
      "stop 0.7x · floor 1x once 2x · trail 25% from 1.5x · sell 50% at 2x · stall 5 min under 1.2x · out at 30 min",
    );
    expect(readPlan("not json")).toBeNull();
    expect(readPlan(JSON.stringify({ stopMultiple: 0.5 }))).toBeNull();
    expect(readPlan(undefined)).toBeNull();
  });

  it("reads the run and the learned trader", () => {
    expect(labRunInfo(report)).toMatchObject({
      trainTrades: 400,
      testTrades: 200,
      plansTried: 120,
      skipped: null,
    });
    expect(labRunInfo({ skipped: "too few recorded paths cover an alert", trades: 4 })?.skipped).toBe(
      "too few recorded paths cover an alert",
    );
    expect(learnedTraderInfo(report)).toEqual({ cut: 0.62, trees: 80, rows: 50_000, sellShare: 0.04 });
    expect(learnedTraderInfo({ learned: { cut: null, trees: 1, rows: 2, sellShare: 0 } })?.cut).toBeNull();
    expect(learnedTraderInfo({})).toBeNull();
  });

  it("writes the exit mix largest first", () => {
    expect(exitMixText({ stop_loss: 30, floor: 60, path_end: 10 })).toBe(
      "floor 60% · stop 30% · path ended 10%",
    );
    expect(exitMixText({})).toBe("–");
  });
});

describe("entry + exit tabs", () => {
  it("opens the tab the hash names, Stack otherwise", () => {
    expect(entryExitTabFromHash("#admin/entryexit/exit")).toBe("exit");
    expect(entryExitTabFromHash("#admin/entryexit/entry")).toBe("entry");
    expect(entryExitTabFromHash("#admin/entryexit")).toBe("stack");
    expect(entryExitTabFromHash("#admin/entryexit/nope")).toBe("stack");
  });
});

describe("saved exit model runs", () => {
  it("compares the tuned rule and the learned trader with the ladder", () => {
    const run = {
      id: "r",
      trainedAt: "2026-12-08T00:00:00Z",
      trainTrades: 400,
      testTrades: 200,
      testFrom: null,
      plansTried: 972,
      plan: { stopMultiple: 0.8, lockIns: [], trail: [], partials: [], maxHoldMinutes: 30, stall: null },
      learner: null,
      test: { tuned: summary(4), learned: null, ladder: summary(-9), fdsaDefault: summary(1) },
    };
    expect(exitRunFigures(run)).toEqual({
      tuned: 4,
      learned: null,
      ladder: -9,
      fdsaDefault: 1,
      tunedOverLadder: 13,
      learnedOverLadder: null,
    });
    expect(describeSavedPlan(run.plan)).toBe("stop 0.8x · out at 30 min");
    expect(describeSavedPlan(null)).toBeNull();
  });
});

describe("stack exam view", () => {
  const layer = (name: "baseline" | "entry" | "exit" | "stack", meanReturnPct: number) => ({
    name,
    trades: 10,
    skipped: 0,
    hitRate: 0.2,
    hitLower: 0.1,
    hitUpper: 0.3,
    meanReturnPct,
    returnHalfWidthPct: 2,
    totalReturnPct: meanReturnPct * 10,
  });
  const run = (id: string, stack: unknown) =>
    ({
      id,
      trainedAt: "2026-12-08T00:00:00Z",
      trainTrades: 1,
      testTrades: 1,
      testFrom: null,
      plansTried: 1,
      plan: null,
      learner: null,
      test: { tuned: null, learned: null, ladder: null, fdsaDefault: null },
      stack,
    }) as never;

  it("takes the newest run that has one and reads its layers", () => {
    const stack = {
      coins: 10,
      entryModel: true,
      learnedTrader: false,
      layers: [layer("baseline", -9), layer("stack", 4)],
    };
    const got = latestStack([run("new", null), run("old", stack)]);
    expect(got?.run.id).toBe("old");
    expect(stackLayerReturn(got?.stack, "stack")).toBe(4);
    expect(stackLayerReturn(got?.stack, "entry")).toBeNull();
    expect(latestStack([run("x", undefined)])).toBeNull();
    expect(STACK_LAYER_LABEL.stack.label).toBe("Full stack");
  });
});

describe("entry rolling rows", () => {
  const exam = (coins: number, buys: number, buyWins: number) => ({
    coins,
    baseWins: 0,
    baseReturnPct: -4,
    buys,
    buyWins,
    buyReturnPct: 6,
    buysBySec: {},
  });

  it("lists the days newest first, then the pooled total", () => {
    const rows = entryRollingRows({
      ...exam(40, 8, 2),
      rolling: {
        days: [
          { day: "2026-12-07", trainCoins: 300, exam: exam(20, 4, 1) },
          { day: "2026-12-08", trainCoins: 320, exam: exam(20, 0, 0) },
        ],
        pooled: exam(40, 4, 1),
      },
    });
    expect(rows.map((r) => r.day)).toEqual(["2026-12-08", "2026-12-07", "All days"]);
    expect(rows[0]).toMatchObject({ trainCoins: 320, buys: 0, buyHitRate: null, buyReturnPct: null });
    expect(rows[1]).toMatchObject({ coins: 20, baseReturnPct: -4, buyHitRate: 0.25, buyReturnPct: 6 });
    expect(rows[2]!.trainCoins).toBeNull();
  });

  it("is empty on a model without one", () => {
    expect(entryRollingRows(exam(1, 0, 0))).toEqual([]);
    expect(entryRollingRows(null)).toEqual([]);
  });
});
