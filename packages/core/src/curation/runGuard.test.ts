import { describe, expect, it } from "vitest";
import {
  findZeroEras,
  zeroEraAlarms,
  ZERO_ERA_MAX_ALARMS,
  assessTrainingRun,
  examRegressionAlarms,
  fillRateAlarms,
  firstNonFinite,
  liveShareAlarms,
  type IncumbentModel,
} from "./runGuard.js";
import { NEVER_EMIT_THRESHOLD, RULES_MODEL_KIND, runContestTraining } from "./trainingRun.js";
import { enabledContestants, CONTESTANT_IDS } from "./contestants.js";
import { syntheticMarket } from "./syntheticMarket.js";

const now = new Date("2026-10-05T12:00:00Z");
const HOUR = 3_600_000;

function incumbent(over: Partial<IncumbentModel> = {}): IncumbentModel {
  return {
    contestant: "linear",
    kind: "weighted-logistic-v1",
    threshold: 0.4,
    trainingRows: 80_000,
    activatedAt: new Date(now.getTime() - 2 * HOUR),
    ...over,
  };
}
const learner = (threshold: number, extra: Record<string, unknown> = {}) => ({
  contestant: "linear",
  kind: "weighted-logistic-v1",
  params: { threshold, weights: [0.1, -0.2], ...extra },
});
const base = { maxRows: 100_000, now, maxHoldMs: 24 * HOUR };

describe("assessTrainingRun", () => {
  it("accepts an ordinary run", () => {
    expect(
      assessTrainingRun({
        ...base,
        incumbents: [incumbent()],
        results: [learner(0.5)],
        trainingRows: 82_000,
      }),
    ).toEqual({ accept: true, reason: null });
  });

  it("accepts anything on the first run", () => {
    expect(
      assessTrainingRun({
        ...base,
        incumbents: [],
        results: [learner(NEVER_EMIT_THRESHOLD)],
        trainingRows: 300,
      }).accept,
    ).toBe(true);
  });

  it("never ships non-finite weights, whatever the hold", () => {
    const v = assessTrainingRun({
      ...base,
      maxHoldMs: 0,
      incumbents: [],
      results: [learner(0.5, { weights: [0.1, Number.NaN] })],
      trainingRows: 80_000,
    });
    expect(v.accept).toBe(false);
    expect(v.reason).toContain("params.weights[1]");
  });

  it("holds a run that lost half its rows, until the running models are maxHold old", () => {
    const shrunk = { ...base, results: [learner(0.5)], trainingRows: 30_000 };
    const held = assessTrainingRun({ ...shrunk, incumbents: [incumbent()] });
    expect(held.accept).toBe(false);
    expect(held.reason).toContain("under half");
    const stale = assessTrainingRun({
      ...shrunk,
      incumbents: [incumbent({ activatedAt: new Date(now.getTime() - 25 * HOUR) })],
    });
    expect(stale.accept).toBe(true);
    expect(stale.reason).toContain("accepted after holding 25h");
    // A running model with no activation time counts as activated now, not at the epoch.
    const legacy = assessTrainingRun({ ...shrunk, incumbents: [incumbent({ activatedAt: null })] });
    expect(legacy.accept).toBe(false);
  });

  it("compares rows only against running models trained under the current loading rules", () => {
    const shrunk = { ...base, results: [learner(0.5)], trainingRows: 30_000 };
    const rowRulesSince = new Date(now.getTime() - HOUR);
    // Live before the rules narrowed the set: its count says nothing about missing rows.
    expect(assessTrainingRun({ ...shrunk, rowRulesSince, incumbents: [incumbent()] })).toEqual({
      accept: true,
      reason: null,
    });
    expect(
      assessTrainingRun({ ...shrunk, rowRulesSince, incumbents: [incumbent({ activatedAt: null })] }).accept,
    ).toBe(true);
    // Live since: still held when rows go missing.
    const since = incumbent({ activatedAt: new Date(now.getTime() - HOUR / 2) });
    const held = assessTrainingRun({ ...shrunk, rowRulesSince, incumbents: [incumbent(), since] });
    expect(held.accept).toBe(false);
    expect(held.reason).toContain("under half");
    // The silence check doesn't depend on it.
    expect(
      assessTrainingRun({
        ...base,
        rowRulesSince,
        incumbents: [incumbent()],
        results: [learner(NEVER_EMIT_THRESHOLD)],
        trainingRows: 30_000,
      }).accept,
    ).toBe(false);
  });

  it("compares against the row cap when the cap was lowered", () => {
    expect(
      assessTrainingRun({
        ...base,
        maxRows: 40_000,
        incumbents: [incumbent()],
        results: [learner(0.5)],
        trainingRows: 40_000,
      }).accept,
    ).toBe(true);
  });

  it("holds a run that would silence every calling seat, but not one where none was calling", () => {
    const silent = [
      learner(NEVER_EMIT_THRESHOLD),
      { contestant: "rules", kind: RULES_MODEL_KIND, params: { rankCutoff: 80 } },
    ];
    expect(
      assessTrainingRun({ ...base, incumbents: [incumbent()], results: silent, trainingRows: 80_000 }).accept,
    ).toBe(false);
    expect(
      assessTrainingRun({
        ...base,
        incumbents: [incumbent({ threshold: NEVER_EMIT_THRESHOLD })],
        results: silent,
        trainingRows: 80_000,
      }).accept,
    ).toBe(true);
  });
});

describe("firstNonFinite", () => {
  it("allows nulls and finds the first bad number", () => {
    expect(firstNonFinite({ a: null, b: [1, 2, { c: 3 }] })).toBeNull();
    expect(firstNonFinite({ a: [1, { b: Infinity }] })).toBe("params.a[1].b");
  });

  it("passes every model a real contest run ships", async () => {
    const rows = syntheticMarket({ tokens: 1500, days: 30, truth: "interactions", seed: 5 });
    const results = await runContestTraining(rows, {
      targets: { winRate: 0.75, goalRate: 0.5, minSupport: 30, confidenceZ: 1 },
      targetPerHour: 6,
      heuristicMinScore: 55,
      minRowsToPromote: 1000,
      recencyHalfLifeDays: 14,
      cooldownHours: 24,
      heuristicPrecisionGate: true,
      contestants: enabledContestants([...CONTESTANT_IDS]),
    });
    expect(results.length).toBeGreaterThan(3);
    for (const r of results) expect(firstNonFinite(r.params)).toBeNull();
  }, 120_000);
});

describe("run alarms", () => {
  it("flags a seat whose exam fell sharply against the model it replaces", () => {
    const alarms = examRegressionAlarms(
      [
        { contestant: "trees", wins: 60, graded: 250 },
        { contestant: "forest", wins: 55, graded: 250 },
      ],
      [
        { contestant: "trees", wins: 30, graded: 250 },
        { contestant: "forest", wins: 50, graded: 250 },
        { contestant: "new-seat", wins: 1, graded: 250 },
      ],
    );
    expect(alarms).toHaveLength(1);
    expect(alarms[0]).toMatch(/^trees: exam 2x 12\.0% \(30\/250\) against 24\.0%/);
  });

  it("leaves thin exams alone", () => {
    expect(
      examRegressionAlarms(
        [{ contestant: "a", wins: 10, graded: 40 }],
        [{ contestant: "a", wins: 0, graded: 40 }],
      ),
    ).toEqual([]);
  });

  it("flags a seat calling far over its share, and most seats gone quiet", () => {
    const seat = (contestant: string, calls: number, calledBefore = true) => ({
      contestant,
      calls,
      calledBefore,
    });
    // 1,000 decision moments at a 20% share: 450 calls is far over, 230 is not.
    expect(liveShareAlarms([seat("loose", 450), seat("tight", 230)], 1000, 0.2)).toEqual([
      "loose: alerted on 45.0% of 1000 decision moments against a 20.0% share",
    ]);
    expect(
      liveShareAlarms(
        [seat("a", 0), seat("b", 0), seat("c", 0), seat("d", 150), seat("never", 0, false)],
        1000,
        0.2,
      ),
    ).toEqual(["3 of 4 alerting seats raised no alert in 1000 decision moments"]);
    expect(liveShareAlarms([seat("loose", 90)], 150, 0.2)).toEqual([]);
  });

  it("flags a read input gone dead and a retired one filled again", () => {
    const alarms = fillRateAlarms(
      [
        { feature: "liveInput", referencePct: 95, recentPct: 10 },
        { feature: "steady", referencePct: 95, recentPct: 93 },
        { feature: "textMemeAppeal", referencePct: 0, recentPct: 80 },
        { feature: "sparse", referencePct: 5, recentPct: 0 },
      ],
      new Set(["liveInput", "steady", "sparse"]),
      new Set(["textMemeAppeal"]),
    );
    expect(alarms).toEqual([
      "liveInput went dead: 10% of the newest rows against 95%",
      "textMemeAppeal (retired as dead) is filled again on 80% of the newest rows",
    ]);
  });

  it("flags a read input gone dead in one age bucket while full overall, naming the bucket", () => {
    const bucket = (name: string, referencePct: number, recentPct: number) => ({
      bucket: name,
      referencePct,
      recentPct,
      referenceRows: 500,
      recentRows: 120,
    });
    const alarms = fillRateAlarms(
      [
        {
          feature: "holderCount",
          referencePct: 97,
          recentPct: 82,
          buckets: [bucket("age under 5 min", 99, 6), bucket("age 5-20 min", 98, 95)],
        },
        // Sparse on young coins on both spans: steady, no alarm.
        { feature: "steady", referencePct: 80, recentPct: 78, buckets: [bucket("age under 5 min", 10, 2)] },
        // A pooled drop says so once, not once more per bucket.
        { feature: "liveInput", referencePct: 95, recentPct: 10, buckets: [bucket("age 60+ min", 95, 5)] },
      ],
      new Set(["holderCount", "steady", "liveInput"]),
      new Set(),
    );
    expect(alarms).toEqual([
      "holderCount went dead at age under 5 min: 6% of the newest 120 rows against 99%",
      "liveInput went dead: 10% of the newest rows against 95%",
    ]);
  });
});

describe("findZeroEras", () => {
  const T0 = Date.parse("2026-10-13T00:00:00Z");
  const HOUR = 3_600_000;
  // Ten days of decision moments, 10 an hour; `value` sets an input per row.
  const rows = (value: (hour: number, i: number) => number | null, kind = "event") =>
    Array.from({ length: 240 * 10 }, (_, i) => {
      const hour = Math.floor(i / 10);
      return {
        anchorAt: new Date(T0 + hour * HOUR + (i % 10) * 60_000),
        sampleKind: kind,
        features: { x: value(hour, i) },
      };
    });

  it("flags a six-hour block where an input read 0 on every row", () => {
    // Usually 0 on one row in ten; all zeros from hour 96 to 102 (one block).
    const eras = findZeroEras(
      rows((h, i) => (h >= 96 && h < 102 ? 0 : i % 10 === 0 ? 0 : 5)),
      ["x"],
    );
    expect(eras).toHaveLength(1);
    expect(eras[0]).toMatchObject({
      feature: "x",
      from: new Date(T0 + 96 * HOUR),
      until: new Date(T0 + 102 * HOUR),
    });
    expect(eras[0]!.usualZeroShare).toBeCloseTo(0.1);
    expect(zeroEraAlarms(eras)[0]).toMatch(
      /^x read 0 on \d+% of \d+ decision moments 2026-10-17 00:00-2026-10-17 06:00 UTC/,
    );
  });

  it("flags a mostly-zero input that stops reading anything else for days", () => {
    // Usually 15% non-zero (85% zero, so no 40-point step can happen); none at all for two days.
    const eras = findZeroEras(
      rows((h, i) => (h >= 96 && h < 144 ? 0 : i % 20 < 3 ? 3 : 0)),
      ["x"],
    );
    expect(eras).toHaveLength(1);
    expect(eras[0]!.zeroShare).toBe(1);
  });

  it("judges a block against the days around it, so a slow drift is not an era", () => {
    // 2026-12-24: winnerRecentBuyers drifted from about 50% zeros to 80% over the window; one quiet
    // block at 94% read as an era against the window's median of 64%.
    const share = (h: number) => (h < 120 ? 0.5 : 0.82);
    const eras = findZeroEras(
      rows((h, i) => {
        const z = h >= 204 && h < 210 ? 0.94 : share(h);
        return (i % 50) / 50 < z ? 0 : 2;
      }),
      ["x"],
    );
    expect(eras).toEqual([]);
  });

  it("does not flag one thin block of a rare input that happened to read all zeros", () => {
    // 15% non-zero; one six-hour block with none, as chance gives a rare input now and then.
    const eras = findZeroEras(
      rows((h, i) => (h >= 96 && h < 102 ? 0 : i % 20 < 3 ? 1 : 0)),
      ["x"],
    );
    expect(eras).toEqual([]);
  });

  it("ignores masked (missing) readings, rows that are not decision moments and the calendar inputs", () => {
    const masked = rows((h, i) => (h >= 96 && h < 102 ? null : i % 10 === 0 ? 0 : 5));
    expect(findZeroEras(masked, ["x"])).toEqual([]);
    const hourly = rows((h) => (h >= 96 && h < 102 ? 0 : 5), "hourly");
    expect(findZeroEras(hourly, ["x"])).toEqual([]);
    const weekend = rows((h) => (Math.floor(h / 24) % 7 >= 5 ? 1 : 0)).map((r) => ({
      ...r,
      features: { ctxWeekend: r.features.x },
    }));
    expect(findZeroEras(weekend, ["ctxWeekend"])).toEqual([]);
  });

  it("names each input once and caps the list", () => {
    const eras = Array.from({ length: ZERO_ERA_MAX_ALARMS + 3 }, (_, k) => ({
      feature: `in${k}`,
      from: new Date(T0),
      until: new Date(T0 + 6 * HOUR),
      zeroShare: 1,
      usualZeroShare: 0.1,
      filledRows: 100 + k,
    }));
    const lines = zeroEraAlarms([...eras, { ...eras[0]!, filledRows: 50 }]);
    expect(lines).toHaveLength(ZERO_ERA_MAX_ALARMS + 1);
    expect(lines.at(-1)).toBe("3 more inputs with a zero era");
    expect(lines.filter((l) => l.startsWith("in0 "))).toEqual([]);
  });
});
