import { describe, expect, it } from "vitest";
import { BOOSTED_MODEL_KIND } from "../curation/boosting.js";
import { CURRENT_FEATURE_TRANSFORM } from "../curation/featureTransform.js";
import { ENTRY_TIMER_FEATURE_NAMES, type EntryTimerParams } from "../curation/entryTimer.js";
import { FDSA_LAB_FRICTIONS, LADDER_AS_FDSA_PLAN, labPrePointsFromPath, type LabTrade } from "./exitLab.js";
import { FDSA_DEFAULT_EXIT_PLAN } from "./exitPlan.js";
import { StackSeatExam, entrySeriesOfTrade, examStack, goalHitFrom, stackEntrySec } from "./stackExam.js";

/** A trade from a price function of seconds after the alert, one point a second for `secs`. */
function trade(id: string, rel: (sec: number) => number, secs = 1_800): LabTrade {
  const points = [{ sec: 0, rel: 1 }];
  for (let sec = 1; sec <= secs; sec++) points.push({ sec, rel: rel(sec), netSol: 0.1, changes: 1 } as never);
  const pre = Array.from({ length: 60 }, (_, i) => ({ sec: i - 60, rel: 1, netSol: 0, changes: 1 }));
  return { id, mint: id, alertAt: new Date("2026-12-01T00:00:00Z"), points, pre, coveredSec: secs };
}

/** Climbs to 3x over ten minutes. */
const runner = (id: string) => trade(id, (s) => 1 + Math.min(2, (2 * s) / 600));
/** Bleeds to 0.3x over five minutes. */
const dud = (id: string) => trade(id, (s) => Math.max(0.3, 1 - (0.7 * s) / 300));

/** A timer that scores every checkpoint `score`: a buy at 16 s under the cutoff, a skip over it. */
function constantTimer(threshold: number): EntryTimerParams {
  return {
    model: {
      kind: BOOSTED_MODEL_KIND,
      featureNames: [...ENTRY_TIMER_FEATURE_NAMES],
      transform: CURRENT_FEATURE_TRANSFORM,
      baseScore: 0,
      trees: [],
    },
    threshold,
  };
}

describe("goal hit from the entry", () => {
  it("wins on 2x the fill inside 15 minutes, loses on the stop first", () => {
    expect(goalHitFrom(runner("r"), 16, 1)).toBe(true);
    expect(goalHitFrom(dud("d"), 16, 1)).toBe(false);
  });

  it("measures from what the entry paid: a late buy on a runner needs 2x of a higher price", () => {
    // At 300 s the runner is at 2x, so a buy there needs 4x - beyond its 3x top.
    expect(goalHitFrom(runner("r"), 300, 1)).toBe(false);
  });

  it("is unknown when the path ends inside the window without either", () => {
    expect(
      goalHitFrom(
        trade("q", () => 1.1, 120),
        16,
        1,
      ),
    ).toBeNull();
  });
});

describe("entry series of a lab trade", () => {
  it("is the timer's series on the trade's own scale, covered to the recording's end", () => {
    const s = entrySeriesOfTrade(runner("r"))!;
    expect(s).not.toBeNull();
    expect(s.coveredSec).toBe(1_800);
    // No price at or before the alert: nothing to buy at.
    expect(entrySeriesOfTrade({ ...runner("r"), pre: [], points: [{ sec: 5, rel: 1 }] })).toBeNull();
  });

  it("buys at the first checkpoint at or over the cutoff, or skips", () => {
    const s = entrySeriesOfTrade(runner("r"))!;
    expect(stackEntrySec(constantTimer(0.4), s)).toBe(0);
    expect(stackEntrySec(constantTimer(0.6), s)).toBeNull();
  });
});

describe("pre-alert points", () => {
  it("keeps the seconds before the alert on the alert's scale", () => {
    const start = new Date("2026-12-01T00:00:00Z");
    const alert = new Date(start.getTime() + 100_000);
    const rows = [
      { sec: 10, price: 1 },
      { sec: 50, price: 2 },
      { sec: 90, price: 4 },
      { sec: 100, price: 8 },
      { sec: 110, price: 16 },
    ];
    expect(labPrePointsFromPath(rows, start, alert, 60)).toEqual([
      { sec: -50, rel: 0.25 },
      { sec: -10, rel: 0.5 },
    ]);
    // An alert before the first recorded price has no scale to put them on.
    expect(labPrePointsFromPath(rows, start, new Date(start.getTime() + 5_000), 60)).toEqual([]);
  });
});

describe("stack exam", () => {
  const trades = [runner("a"), runner("b"), dud("c"), dud("d")];
  const opts = {
    ladder: LADDER_AS_FDSA_PLAN,
    exitPlan: FDSA_DEFAULT_EXIT_PLAN,
    learned: null,
    frictions: FDSA_LAB_FRICTIONS,
  };

  it("scores every layer on the same coins, with net return and the hit rate beside", () => {
    const exam = examStack(trades, { ...opts, entry: constantTimer(0.4) });
    expect(exam.coins).toBe(4);
    expect(exam.layers.map((l) => l.name)).toEqual(["baseline", "entry", "exit", "stack"]);
    const base = exam.layers[0]!;
    expect(base.trades).toBe(4);
    expect(base.hitRate).toBe(0.5);
    expect(base.hitLower).toBeLessThan(0.5);
    expect(base.meanReturnPct).not.toBeNull();
    // A timer that buys every call at 16 s is the baseline's entry.
    expect(exam.layers[1]!.hitRate).toBe(base.hitRate);
    expect(exam.layers[1]!.meanReturnPct).toBe(base.meanReturnPct);
  });

  it("counts a skipped call as nothing made, and leaves the entry layers out with no timer", () => {
    const skipAll = examStack(trades, { ...opts, entry: constantTimer(0.6) });
    const entry = skipAll.layers.find((l) => l.name === "entry")!;
    expect(entry.trades).toBe(0);
    expect(entry.skipped).toBe(4);
    expect(entry.totalReturnPct).toBe(0);
    expect(entry.hitRate).toBeNull();
    const noTimer = examStack(trades, { ...opts, entry: null });
    expect(noTimer.entryModel).toBe(false);
    expect(noTimer.layers.map((l) => l.name)).toEqual(["baseline", "exit"]);
  });
});

describe("stack by seat", () => {
  it("prices each seat's calls on every layer, the timer's skips as no trade", () => {
    const exam = new StackSeatExam({
      entry: constantTimer(0.4),
      ladder: LADDER_AS_FDSA_PLAN,
      exitPlan: FDSA_DEFAULT_EXIT_PLAN,
      learned: null,
      frictions: FDSA_LAB_FRICTIONS,
    });
    expect(exam.add("a", "Alpha", runner("r1"))).toBe(true);
    expect(exam.add("a", "Alpha 2", dud("d1"))).toBe(true);
    expect(exam.add("b", null, runner("r2"))).toBe(true);
    expect(exam.add("b", null, { ...runner("x"), points: [{ sec: 0, rel: 1 }] })).toBe(false);
    const rows = exam.rows();
    expect(rows.map((r) => [r.seat, r.name, r.calls])).toEqual([
      ["a", "Alpha 2", 2],
      ["b", null, 1],
    ]);
    expect(rows[0]!.layers.map((l) => l.name)).toEqual(["baseline", "entry", "exit", "stack"]);
    expect(rows[1]!.layers[0]!.meanReturnPct!).toBeGreaterThan(0);
    const skipAll = new StackSeatExam({
      entry: constantTimer(0.6),
      ladder: LADDER_AS_FDSA_PLAN,
      exitPlan: FDSA_DEFAULT_EXIT_PLAN,
      learned: null,
      frictions: FDSA_LAB_FRICTIONS,
    });
    skipAll.add("a", null, runner("r"));
    expect(skipAll.rows()[0]!.layers.find((l) => l.name === "stack")).toMatchObject({
      trades: 0,
      skipped: 1,
    });
  });
});
