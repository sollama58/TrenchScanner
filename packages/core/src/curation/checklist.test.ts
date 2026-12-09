import { describe, expect, it } from "vitest";
import {
  CHECKLIST_MIN_FIT_ROWS,
  checklistTarget,
  describeTally,
  examineChecklist,
  fitChecklist,
} from "./checklist.js";
import {
  CONTESTANTS,
  DOUBLE_CHECK_CONTESTANT,
  MOON_CHECK_CONTESTANT,
  PROFIT_CHECK_CONTESTANT,
  QUAD_CHECK_CONTESTANT,
  RULES_CONTESTANT,
  callsWithoutModel,
  contestantSpec,
  enabledContestants,
  isChecklist,
  type ChecklistSettings,
} from "./contestants.js";
import { modelProfile } from "./modelProfile.js";
import { rankRuleSet } from "./rulesDistill.js";
import { syntheticMarket } from "./syntheticMarket.js";
import { runEvolvingContest, type ContestTrainingConfig, type RulesCuratorParams } from "./trainingRun.js";
import type { TrainingRow } from "./trainer.js";

const T0 = Date.parse("2026-11-01T00:00:00Z");

/** Rows whose goal is planted on one input: buys5m >= 60 wins `hit` of the time, else `miss`. */
function planted(n: number, opts: { hit: number; miss: number; label: number; seed: number }): TrainingRow[] {
  let a = opts.seed;
  const rand = () => {
    a = (a * 1103515245 + 12345) % 2 ** 31;
    return a / 2 ** 31;
  };
  return Array.from({ length: n }, (_, i) => {
    const buys = Math.floor(rand() * 100);
    const won = rand() < (buys >= 60 ? opts.hit : opts.miss);
    const row: TrainingRow = {
      tokenId: `t${opts.seed}-${i}`,
      anchorPriceUsd: 0.0001,
      anchorMcapUsd: 30_000,
      anchorAt: new Date(T0 + i * 60_000),
      sampleKind: "event",
      labelValue: won ? opts.label : 0,
      ...(won && opts.label >= 2 ? { hit10x: opts.label >= Math.log2(10) } : {}),
      returnPct: won ? 80 : -40,
      features: { buys5m: buys, mcapUsd: 10_000 + rand() * 50_000, scoreTotal: 50 },
    };
    return row;
  });
}

const settings = (goal: ChecklistSettings["goal"]): ChecklistSettings => ({
  goal,
  cutoffShare: 0.08,
  maxChecks: 6,
  learnedFrom: "test outcomes",
});

describe("checklist goals", () => {
  it("trims the return so a few big runners can't own the fit", () => {
    const row = planted(1, { hit: 1, miss: 1, label: 1, seed: 1 })[0]!;
    expect(checklistTarget({ ...row, returnPct: 480 }, "return")).toBe(150);
    expect(checklistTarget({ ...row, returnPct: -95 }, "return")).toBe(-60);
    expect(checklistTarget(row, "2x")).toBe(1);
    expect(checklistTarget(row, "4x")).toBe(0);
  });

  it("finds the planted check for each goal, a rare 10x included", () => {
    const features = ["buys5m", "mcapUsd"] as const;
    for (const [goal, label, hit, miss] of [
      ["2x", 1, 0.5, 0.1],
      ["4x", 2, 0.2, 0.02],
      ["10x", 4, 0.04, 0.002],
      ["return", 1, 0.5, 0.1],
    ] as const) {
      const table = fitChecklist(planted(6000, { hit, miss, label, seed: 7 }), settings(goal), features);
      expect(table, goal).not.toBeNull();
      expect(table![0]).toMatchObject({ feature: "buys5m", op: "gte" });
      expect(table![0]!.value).toBeGreaterThanOrEqual(50);
      expect(table![0]!.value).toBeLessThanOrEqual(70);
    }
  });

  it("fits nothing on too few rows", () => {
    expect(
      fitChecklist(
        planted(CHECKLIST_MIN_FIT_ROWS - 1, { hit: 0.5, miss: 0.1, label: 1, seed: 3 }),
        settings("2x"),
        ["buys5m"],
      ),
    ).toBeNull();
  });

  it("describes a tally in a few words", () => {
    expect(describeTally({ calls: 40, wins: 10, goals: 3, meanReturnPct: -2.25 }, "4x")).toBe(
      "40 calls, 2x 25%, 4x 8%, -2.3% a call",
    );
    expect(describeTally({ calls: 0, wins: 0, goals: 0, meanReturnPct: null }, "2x")).toBe("no calls");
  });
});

describe("the checklist seats on the roster", () => {
  it("has one checklist per goal, none of them a fallback", () => {
    const checklists = CONTESTANTS.filter(isChecklist);
    expect(checklists.map((c) => [c.id, c.checklist!.goal])).toEqual([
      [DOUBLE_CHECK_CONTESTANT, "2x"],
      [QUAD_CHECK_CONTESTANT, "4x"],
      [MOON_CHECK_CONTESTANT, "10x"],
      [PROFIT_CHECK_CONTESTANT, "return"],
    ]);
    for (const c of checklists) {
      expect(c.role).toBe("rules");
      expect(callsWithoutModel(c)).toBe(false);
    }
    expect(callsWithoutModel(contestantSpec(RULES_CONTESTANT)!)).toBe(true);
  });

  it("reads as a checklist with its own goal and share", () => {
    const p = modelProfile(contestantSpec(QUAD_CHECK_CONTESTANT)!, 14);
    expect(p).toMatchObject({ goal: "rules", method: "rules", aimsToCallPct: 8 });
    expect(p.goalText).toContain("4x");
    expect(p.reads).toContain("past 4x runs");
  });
});

describe("a checklist seat in a training run", () => {
  const rows = syntheticMarket({ tokens: 2500, days: 30, truth: "interactions", seed: 11 });
  // The fast path's rows: another market's decision moments, relabeled.
  const entryRows = syntheticMarket({ tokens: 1500, days: 30, truth: "interactions", seed: 12 })
    .filter((r) => r.sampleKind === "event")
    .map((r) => ({ ...r, sampleKind: "entry" }));
  const cfg: ContestTrainingConfig = {
    targets: { winRate: 0.75, goalRate: 0.5, minSupport: 30, confidenceZ: 1 },
    targetPerHour: 6,
    heuristicMinScore: 55,
    minRowsToPromote: 1500,
    recencyHalfLifeDays: 14,
    cooldownHours: 24,
    heuristicPrecisionGate: true,
    contestants: enabledContestants(["linear", "trees", DOUBLE_CHECK_CONTESTANT]),
  };

  it("ships a table for each population, each with its own cutoff", async () => {
    const { results } = await runEvolvingContest(rows, { ...cfg, checklistEntryRows: entryRows });
    const seat = results.find((r) => r.contestant === DOUBLE_CHECK_CONTESTANT)!;
    expect(seat).toBeDefined();
    // The Rules seat still trains beside it, on the hand-tuned gates.
    expect(results.find((r) => r.contestant === RULES_CONTESTANT)).toBeDefined();
    const params = seat.params as RulesCuratorParams;
    expect(params.derived?.teacher.name).toBe("past coins that doubled");
    expect(params.rankCutoff).not.toBeNull();
    expect(params.entry?.rankCutoff).toBeGreaterThan(0);
    expect(params.entry!.derived.conditions.length).toBeGreaterThan(0);
    expect(seat.metrics.rulesInUse).toMatchObject({ source: "learned" });
    expect(seat.metrics.rulesInUse!.entryLines!.length).toBe(params.entry!.derived.conditions.length);
    expect(seat.metrics.exam!.graded).toBeGreaterThan(0);
    // The table calls only coins that pass at least one check.
    const passing = rows.filter((r) => rankRuleSet(params.derived!, r.features) >= params.rankCutoff!);
    expect(passing.length).toBeGreaterThan(0);
    expect(passing.length).toBeLessThan(rows.length);
  }, 120_000);

  it("has no fast-path table without the fast path's rows", async () => {
    const { results } = await runEvolvingContest(rows, cfg);
    const params = results.find((r) => r.contestant === DOUBLE_CHECK_CONTESTANT)!
      .params as RulesCuratorParams;
    expect(params.derived).toBeDefined();
    expect(params.entry).toBeUndefined();
  }, 120_000);

  it("grades each fold on a table fitted only on rows before it", () => {
    // Every fit row comes after the folds: a table fitted on the whole window would call, but no
    // fold has rows before it to learn from, so the exam calls nothing and nothing ships.
    const signal = planted(3000, { hit: 0.6, miss: 0.05, label: 1, seed: 5 });
    const reference = signal
      .slice(0, 1000)
      .map((r) => ({ ...r, anchorAt: new Date(r.anchorAt.getTime() - 10 * 86_400_000) }));
    const fold = (from: number, to: number) => ({
      testFrom: reference[from]!.anchorAt.toISOString(),
      testTo: reference[to - 1]!.anchorAt.toISOString(),
      trainRows: 0,
      testRows: to - from,
      decisionRows: to - from,
      baseWinRatePct: 0,
      meanLabelPerRow: 0,
      model: {} as never,
      heuristic: {} as never,
    });
    const input = {
      settings: settings("2x"),
      reference,
      folds: [fold(0, 500), fold(500, 1000)],
      entryRows: [],
      featureNames: ["buys5m", "mcapUsd"] as const,
      targets: cfg.targets,
      cooldownHours: 0,
      targetPerHour: 1000,
      now: new Date(T0),
    };
    expect(fitChecklist(signal, settings("2x"), input.featureNames)).not.toBeNull();
    expect(examineChecklist({ ...input, fitRows: signal }).event).toBeNull();
    // With the same rows before the folds, it learns and ships.
    const earlier = signal.map((r) => ({ ...r, anchorAt: new Date(r.anchorAt.getTime() - 30 * 86_400_000) }));
    const exam = examineChecklist({ ...input, fitRows: earlier });
    expect(exam.event?.set.conditions[0]).toMatchObject({ feature: "buys5m", op: "gte" });
    expect(exam.event!.tally.wins / exam.event!.tally.calls).toBeGreaterThan(0.4);
  });
});
