import { describe, expect, it } from "vitest";
import { FDSA_DEFAULT_EXIT_PLAN } from "./exitPlan.js";
import { pickExitStyle, type ExitStyleRun } from "./exitStyle.js";

const plan = (stopMultiple: number) => ({ ...FDSA_DEFAULT_EXIT_PLAN, stopMultiple });

/** One lab run with each style's held-out mean return. */
function run(day: number, means: Record<string, number>, trades = 500): ExitStyleRun {
  return {
    trainedAt: new Date(Date.UTC(2026, 11, 10 + day)),
    exam: {
      roster: Object.entries(means).map(([style, m]) => ({
        style,
        plan: plan(0.6 + day / 100),
        test: { meanReturnPct: m, trades },
      })),
    },
  };
}

describe("pickExitStyle", () => {
  it("picks no style before it has enough graded runs", () => {
    const runs = [0, 1, 2].map((d) => run(d, { runner: 5, scalper: 1 }));
    expect(pickExitStyle(runs)).toBeNull();
    expect(pickExitStyle(runs, 3)?.style).toBe("runner");
  });

  it("scores on the median, so one freak run can't carry a style", () => {
    const runs = Array.from({ length: 7 }, (_, d) => run(d, { runner: d === 3 ? 9_400 : -3, scalper: 1 }));
    const pick = pickExitStyle(runs)!;
    expect(pick.style).toBe("scalper");
    expect(pick.medianTestReturnPct).toBe(1);
    expect(pick.runs).toBe(7);
  });

  it("trades the newest run's plan for the style, whatever order the runs come in", () => {
    const runs = Array.from({ length: 7 }, (_, d) => run(d, { ladder: 2 })).reverse();
    expect(pickExitStyle(runs)!.plan.stopMultiple).toBeCloseTo(0.66, 9);
  });

  it("ignores runs graded on too few trades, rosterless runs and plans that don't read", () => {
    const runs = [
      ...Array.from({ length: 7 }, (_, d) => run(d, { trailer: 4 }, 20)),
      { trainedAt: new Date(), exam: { learned: {} } },
      { trainedAt: new Date(), exam: null },
      {
        trainedAt: new Date(),
        exam: { roster: [{ style: "x", plan: { nonsense: 1 }, test: { meanReturnPct: 99, trades: 999 } }] },
      },
    ];
    expect(pickExitStyle(runs, 1)).toBeNull();
  });
});
