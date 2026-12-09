import { describe, expect, it } from "vitest";
import { emptyPlanDayStats, pickPlanIndex, planScore, type PlanDayStats } from "./exitPick.js";

/** Two plans over `means.length` days, one trade a day each, with the given daily returns. */
function stats(means: [number, number][]): PlanDayStats {
  const s = emptyPlanDayStats(means.length, 2);
  means.forEach(([a, b], d) => {
    s.sums[d]![0] = a;
    s.sums[d]![1] = b;
    s.counts[d]![0] = 1;
    s.counts[d]![1] = 1;
  });
  return s;
}

describe("exit pick rules", () => {
  // Plan 0 paid big early and loses lately; plan 1 is steady and small.
  const s = stats([
    [50, 2],
    [50, 2],
    [50, 2],
    [50, 2],
    [-10, 1],
    [-10, 1],
    [-10, 1],
    [-10, 1],
  ]);

  it("all: the best mean over every day keeps the plan that paid early", () => {
    expect(pickPlanIndex("all", s, [0, 1], 8, null)).toBe(0);
  });

  it("recent3 follows the turn; recent7 still holds three hot days", () => {
    expect(pickPlanIndex("recent3", s, [0, 1], 8, null)).toBe(1);
    expect(pickPlanIndex("recent7", s, [0, 1], 8, null)).toBe(0);
  });

  it("steady scores each plan on its worse half", () => {
    expect(planScore("steady", s, 0, 8, null)).toBe(-10);
    expect(planScore("steady", s, 1, 8, null)).toBe(1);
    expect(pickPlanIndex("steady", s, [0, 1], 8, null)).toBe(1);
  });

  it("default always picks the default plan, and ranks the rest by all", () => {
    expect(pickPlanIndex("default", s, [0, 1], 8, 1)).toBe(1);
    expect(planScore("default", s, 0, 8, 1)).toBe(20);
  });

  it("only looks at days before toDay, and is -1 with nothing to go on", () => {
    expect(pickPlanIndex("recent3", s, [0, 1], 4, null)).toBe(0);
    expect(pickPlanIndex("all", s, [0, 1], 0, null)).toBe(-1);
  });
});
