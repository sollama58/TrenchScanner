import { describe, expect, it } from "vitest";
import { FDSA_LAB_FRICTIONS, LADDER_AS_FDSA_PLAN, labPrePointsFromPath, type LabTrade } from "./exitLab.js";
import { FDSA_DEFAULT_EXIT_PLAN } from "./exitPlan.js";
import { goalHitFrom } from "./exitSeller.js";
import { StackSeatExam, examStack } from "./stackExam.js";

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

describe("goal hit from the entry", () => {
  it("wins on 2x the fill inside 15 minutes, loses on the stop first", () => {
    expect(goalHitFrom(runner("r"), 0, 1)).toBe(true);
    expect(goalHitFrom(dud("d"), 0, 1)).toBe(false);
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

describe("exit exam", () => {
  const trades = [runner("a"), runner("b"), dud("c"), dud("d")];
  const opts = {
    ladder: LADDER_AS_FDSA_PLAN,
    exitPlan: FDSA_DEFAULT_EXIT_PLAN,
    learned: null,
    frictions: FDSA_LAB_FRICTIONS,
  };

  it("scores the ladder and the exit model on the same coins, with net return and the hit rate beside", () => {
    const exam = examStack(trades, opts);
    expect(exam.coins).toBe(4);
    expect(exam.learnedTrader).toBe(false);
    expect(exam.layers.map((l) => l.name)).toEqual(["baseline", "exit"]);
    const base = exam.layers[0]!;
    expect(base.trades).toBe(4);
    expect(base.hitRate).toBe(0.5);
    expect(base.hitLower).toBeLessThan(0.5);
    expect(base.meanReturnPct).not.toBeNull();
    // Every call is bought at the alert, so the goal hit rate is the same on both.
    expect(exam.layers[1]!.hitRate).toBe(base.hitRate);
  });

  it("leaves out a coin the ladder can't replay from the alert", () => {
    const exam = examStack([...trades, { ...runner("x"), points: [{ sec: 0, rel: 1 }] }], opts);
    expect(exam.coins).toBe(4);
  });
});

describe("exit exam by seat", () => {
  it("prices each seat's calls, each at its own alert, on the ladder and the exit model", () => {
    const exam = new StackSeatExam({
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
    expect(rows[0]!.layers.map((l) => l.name)).toEqual(["baseline", "exit"]);
    expect(rows[1]!.layers[0]!.meanReturnPct!).toBeGreaterThan(0);
  });
});
