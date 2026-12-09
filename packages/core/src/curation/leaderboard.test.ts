import { describe, expect, it } from "vitest";
import {
  BACKTEST_EVIDENCE_CAP,
  compositeScore,
  emptyRecord,
  explainScore,
  liveCatch,
  feedCatch,
  mixCatch,
  type AddCandidate,
  marketLift,
  noteRunners,
  pooledRecord,
  rankByComposite,
  rankByMarketLift,
  recordScore,
  scoreBand,
  scoreParts,
  summarizeRecord,
  tenXGradedOf,
  withLiveCatch,
  type CallRecord,
  type CompositeScore,
} from "./leaderboard.js";

const targets = { winRate: 0.75, goalRate: 0.5, minSupport: 30, confidenceZ: 1 };

function record(graded: number, wins: number, goals: number, avgLabel: number, tenX = 0): CallRecord {
  return { calls: graded, graded, wins, goals, tenX, sumLabel: avgLabel * graded };
}

/** The same with every call priced under the exit plan, averaging `avgReturnPct`. */
function simmed(base: CallRecord, avgReturnPct: number): CallRecord {
  return { ...base, simCalls: base.graded, sumSimReturnPct: avgReturnPct * base.graded };
}

/** The same with the runners its exam saw and caught. */
function examined(base: CallRecord, runnersSeen: number, runnersCaught: number): CallRecord {
  return { ...base, runnersSeen, runnersCaught };
}

describe("recordScore", () => {
  it("is null with nothing graded", () => {
    expect(recordScore(emptyRecord(), targets)).toBeNull();
  });

  it("is 100 for a long record that meets every target, and no more for beating them", () => {
    expect(recordScore(record(1000, 900, 700, 2.5, 300), targets)).toBe(100);
    expect(recordScore(record(1000, 1000, 1000, 3, 1000), targets)).toBe(100);
    expect(recordScore(simmed(examined(record(1000, 900, 700, 2.5, 300), 1000, 800), 40), targets)).toBe(100);
    // Without a single 10x it can't: that part is 10 of the 100.
    expect(recordScore(simmed(examined(record(1000, 900, 700, 2.5), 1000, 800), 40), targets)).toBe(90);
  });

  it("discounts a short perfect streak below a long good record", () => {
    const streak = recordScore(record(3, 3, 3, 3, 3), targets)!;
    const steady = recordScore(record(200, 150, 100, 1.6, 60), targets)!;
    expect(streak).toBeLessThan(steady);
    // 3 of 3 proves 3 / (3 + 10) = 23% of each rate.
    expect(scoreParts(record(3, 3, 3, 3), targets)).toMatchObject({ proven2xPct: 23.1, proven4xPct: 23.1 });
    // No catch rate or return tracked: the other parts are scaled to 100.
    expect(streak).toBeCloseTo((35 * (23.1 / 75) + 15 * (23.1 / 50) + 10 * (23.1 / 25)) / 0.6, 0);
    expect(steady).toBeGreaterThan(90);
  });

  it("orders records by how close they come to the targets", () => {
    const weak = recordScore(record(100, 30, 10, 0.4), targets)!;
    const better = recordScore(record(100, 60, 30, 0.9), targets)!;
    expect(better).toBeGreaterThan(weak);
  });

  it("no longer scores run size: the return pays for calls that keep running", () => {
    const short = recordScore(record(100, 40, 20, 0.5), targets)!;
    const long = recordScore(record(100, 40, 20, 1.5), targets)!;
    expect(long).toBe(short);
  });

  it("reads run size from sumRun when the record tracks it, sumLabel otherwise", () => {
    const base = record(100, 40, 20, 0.5);
    const runner = { ...base, sumRun: 150 };
    expect(scoreParts(base, targets)!.provenRunDoublings).toBeCloseTo(50 / 110, 2);
    expect(scoreParts(runner, targets)!.provenRunDoublings).toBeCloseTo(150 / 110, 2);
    expect(recordScore(runner, targets)!).toBe(recordScore(base, targets)!);
  });

  it("gives run size no points", () => {
    expect(scoreParts({ ...record(1000, 0, 0, 0), sumRun: 6000 }, targets)!.pointsRun).toBe(0);
  });

  it("is 35 points of 2x rate, 15 of 4x rate, 10 of 10x rate, 25 of return and 15 of catch rate, each the proven share of its target", () => {
    const exam = simmed(examined(record(400, 300, 100, 1, 20), 100, 40), 10);
    const parts = scoreParts(exam, targets)!;
    // 75% raw on 400 calls proves 300/410 = 73%; 25% raw proves 24%; 1 doubling a call proves 0.98.
    expect(parts.proven2xPct).toBeGreaterThan(70);
    expect(parts.proven2xPct).toBeLessThan(75);
    expect(parts.points2x).toBeCloseTo(35 * (parts.proven2xPct / 75), 0);
    expect(parts.points4x).toBeCloseTo(15 * (parts.proven4xPct / 50), 0);
    expect(parts.provenRunDoublings).toBeCloseTo(400 / 410, 2);
    expect(parts.pointsRun).toBe(0);
    // +10% a call on 400 calls, with 10 phantom calls at the floor: (4000 - 250) / 410 = +9.1%,
    // on the way from -25% (nothing) to +25% (full).
    expect(parts.provenReturnPct).toBeCloseTo(9.1, 1);
    expect(parts.pointsReturn!).toBeCloseTo(25 * ((9.15 + 25) / 50), 0);
    // 20 of 400 proves 20/410 = 4.9% against the 25% target.
    expect(parts.proven10xPct).toBeCloseTo(4.9, 1);
    expect(parts.points10x).toBeCloseTo(10 * (parts.proven10xPct / 25), 0);
    // 40 of 100 runners caught proves 40/110 = 36.4% against the 75% target.
    expect(parts.provenCatchPct).toBeCloseTo(36.4, 1);
    expect(parts.pointsCatch!).toBeCloseTo(15 * (36.4 / 75), 0);
    expect(recordScore(exam, targets)).toBeCloseTo(
      parts.points2x +
        parts.points4x +
        parts.points10x +
        parts.pointsRun +
        parts.pointsReturn! +
        parts.pointsCatch!,
      1,
    );
  });

  it("scores the trade: the same hit rates returning more score higher, a feed of full stops scores no return points", () => {
    const base = examined(record(400, 120, 40, 0.6, 10), 100, 40);
    const losing = recordScore(simmed(base, -30), targets)!;
    const paying = recordScore(simmed(base, 15), targets)!;
    expect(paying).toBeGreaterThan(losing + 10);
    expect(scoreParts(simmed(base, -25), targets)!.pointsReturn).toBe(0);
    expect(scoreParts(simmed(base, 200), targets)!.pointsReturn).toBe(25);
    // Break-even earns about half, less the phantom calls at the floor.
    expect(scoreParts(simmed(base, 0), targets)!.pointsReturn).toBeCloseTo(12.5 * (400 / 410) + 0, 0);
  });

  it("scores letting runners slip by: the same hit rates catching more runners score higher", () => {
    // The narrow model's 120 calls and the broad one's 400 hit at the same rates; the broad one
    // caught 60 of 100 runners, the narrow one 18.
    const narrow = recordScore(examined(record(120, 36, 12, 0.6, 3), 100, 18), targets)!;
    const broad = recordScore(examined(record(400, 120, 40, 0.6, 10), 100, 60), targets)!;
    expect(broad).toBeGreaterThan(narrow + 5);
  });

  it("scores a record that doesn't track runners on the other parts, scaled to 100", () => {
    const parts = scoreParts(record(400, 300, 100, 1, 20), targets)!;
    expect(parts.pointsCatch).toBeNull();
    expect(recordScore(record(400, 300, 100, 1, 20), targets)).toBeCloseTo(
      (parts.points2x + parts.points4x + parts.points10x) / 0.6,
      1,
    );
  });
});

describe("noteRunners", () => {
  it("counts distinct tokens that doubled, among the graded rows and among the calls", () => {
    const rec = emptyRecord();
    const graded = [
      { labelValue: 1, tokenId: "a" },
      { labelValue: 2, tokenId: "a" },
      { labelValue: 1, tokenId: "b" },
      { labelValue: 0, tokenId: "c" },
      { labelValue: 1, tokenId: "d" },
    ];
    // A call on "c" (no run) and on "b" at a winning moment: one runner caught of three.
    noteRunners(rec, graded, [graded[2]!, graded[3]!]);
    expect(rec).toMatchObject({ runnersSeen: 3, runnersCaught: 1 });
    // A slice with no cutoff still adds its runners, all missed.
    noteRunners(rec, [{ labelValue: 1, tokenId: "e" }], []);
    expect(rec).toMatchObject({ runnersSeen: 4, runnersCaught: 1 });
  });
});

describe("pooledRecord and the catch rate", () => {
  it("pools live runners with the backtest's, the backtest's capped like its calls", () => {
    const live = record(200, 60, 20, 0.6, 5);
    const exam = examined(record(600, 180, 60, 0.6, 15), 150, 75);
    // Without live runners: the backtest's 150 runners count as 30, its catch rate unchanged.
    expect(pooledRecord(live, exam).record).toMatchObject({ runnersSeen: 30, runnersCaught: 15 });
    expect(pooledRecord(live, record(600, 180, 60, 0.6)).record.runnersSeen).toBeUndefined();
    // With 100 live runners, 10 caught: (10 + 15) / (100 + 30).
    const withLive = withLiveCatch(live, { runners: 100, caught: 10, pct: 10 });
    expect(pooledRecord(withLive, exam).record).toMatchObject({ runnersSeen: 130, runnersCaught: 25 });
    // A live record alone scores its own catch.
    expect(scoreParts(withLive, targets)!.provenCatchPct).toBeCloseTo((10 / 110) * 100, 1);
    expect(withLiveCatch(live, { runners: 0, caught: 0, pct: null })).toBe(live);
  });
});

describe("scoreBand", () => {
  it("names the bands by round thresholds", () => {
    expect(scoreBand(null)).toBeNull();
    expect(scoreBand(0)!.id).toBe("far-off");
    expect(scoreBand(29.9)!.id).toBe("far-off");
    expect(scoreBand(30)!.id).toBe("getting-there");
    expect(scoreBand(60)!.id).toBe("closing-in");
    expect(scoreBand(90)!.id).toBe("on-target");
    expect(scoreBand(100)!.id).toBe("on-target");
  });
});

describe("pooledRecord", () => {
  it("adds the backtest as at most the cap's worth of calls, scaled down", () => {
    const live = record(10, 4, 1, 0.5);
    const exam = record(300, 150, 60, 0.8);
    const pooled = pooledRecord(live, exam);
    expect(pooled.backtestCalls).toBe(BACKTEST_EVIDENCE_CAP);
    expect(pooled.record.graded).toBe(10 + BACKTEST_EVIDENCE_CAP);
    expect(pooled.record.wins).toBeCloseTo(4 + 15, 6);
    expect(pooled.record.goals).toBeCloseTo(1 + 6, 6);
    // Neither record tracks sumRun, so both fall back to their label sums: 5 + 240 × 0.1.
    expect(pooled.record.sumRun).toBeCloseTo(5 + 24, 6);
  });

  it("pools a live run sum with the backtest's label sum", () => {
    const live = { ...record(10, 4, 1, 0.5), sumRun: 9 };
    const pooled = pooledRecord(live, record(30, 15, 6, 0.8));
    expect(pooled.record.sumRun).toBeCloseTo(9 + 24, 6);
  });

  it("uses a small backtest as it is", () => {
    const pooled = pooledRecord(emptyRecord(), record(12, 6, 3, 1));
    expect(pooled.backtestCalls).toBe(12);
    expect(pooled.record).toEqual({ ...record(12, 6, 3, 1), sumRun: 12, tenXGraded: 12 });
    expect(pooledRecord(record(10, 5, 2, 1, 2), record(12, 6, 3, 1, 1)).record.tenX).toBe(3);
  });

  it("pools the 10x tier over settled calls only", () => {
    const live = { ...record(10, 5, 2, 1, 2), tenXGraded: 8 };
    // A record from before the tier was counted adds nothing to either side of the 10x rate.
    const old = { calls: 12, graded: 12, wins: 6, goals: 3, sumLabel: 12 };
    expect(pooledRecord(live, old).record).toMatchObject({ tenX: 2, tenXGraded: 8 });
    expect(pooledRecord(live, record(12, 6, 3, 1, 1)).record).toMatchObject({ tenX: 3, tenXGraded: 20 });
  });
});

describe("tenXGradedOf", () => {
  it("reads the settled count, falls back to graded, and is 0 for a record with no 10x tier", () => {
    expect(tenXGradedOf({ ...record(20, 10, 4, 1, 2), tenXGraded: 15 })).toBe(15);
    expect(tenXGradedOf(record(20, 10, 4, 1, 2))).toBe(20);
    expect(tenXGradedOf({ calls: 20, graded: 20, wins: 10, goals: 4, sumLabel: 20 })).toBe(0);
  });

  it("scores a winner still inside its hour as not yet, not as a 10x miss", () => {
    const settled = { ...record(40, 20, 8, 1, 4), tenXGraded: 30 };
    const unsettled = { ...record(40, 20, 8, 1, 4), tenXGraded: 40 };
    expect(recordScore(settled, targets)).toBeGreaterThan(recordScore(unsettled, targets)!);
  });
});

describe("compositeScore", () => {
  it("uses the exam alone before any live call is graded, worth at most the cap in calls", () => {
    const exam = record(80, 50, 25, 1);
    const c = compositeScore(emptyRecord(), exam, targets);
    expect(c.liveWeight).toBe(0);
    expect(c.basis).toMatchObject({ liveCalls: 0, backtestCalls: BACKTEST_EVIDENCE_CAP, evidenceCalls: 30 });
    expect(c.score).toBe(recordScore(pooledRecord(emptyRecord(), exam).record, targets));
    // Trusting the backtest for 30 calls proves less than 80 live calls would.
    expect(c.score).toBeLessThan(recordScore(exam, targets)!);
  });

  it("weighs live and exam equally at the cap", () => {
    const exam = record(80, 70, 50, 2);
    const live = record(30, 10, 2, 0.3);
    const c = compositeScore(live, exam, targets);
    expect(c.liveWeight).toBe(0.5);
    expect(c.basis!.evidenceCalls).toBe(60);
  });

  it("is the live record alone with no exam", () => {
    const live = record(40, 20, 8, 0.7);
    const c = compositeScore(live, emptyRecord(), targets);
    expect(c.liveWeight).toBe(1);
    expect(c.score).toBe(recordScore(live, targets));
    expect(c.band).not.toBeNull();
  });

  it("is null when neither record has anything graded", () => {
    const c = compositeScore(emptyRecord(), emptyRecord(), targets);
    expect(c.score).toBeNull();
    expect(c.band).toBeNull();
    expect(c.basis).toBeNull();
    expect(c.liveWeight).toBe(0);
  });

  it("explains itself in a sentence", () => {
    const c = compositeScore(record(40, 20, 8, 0.7), record(100, 60, 30, 1), targets);
    const text = explainScore(c, targets);
    expect(text).toContain("40 graded live alerts plus the backtest counting as 30");
    expect(text).toContain(`= ${c.score!.toFixed(0)} of 100`);
    expect(explainScore(compositeScore(emptyRecord(), emptyRecord(), targets), targets)).toContain(
      "No graded alerts",
    );
  });
});

describe("rankByComposite", () => {
  it("ranks higher scores first, unscored last, and breaks ties on live evidence", () => {
    const entry = (id: string, live: CallRecord, exam: CallRecord) => ({
      id,
      composite: compositeScore(live, exam, targets),
    });
    const ranked = rankByComposite([
      entry("none", emptyRecord(), emptyRecord()),
      entry("low", emptyRecord(), record(50, 10, 2, 0.2)),
      entry("high", emptyRecord(), record(50, 40, 25, 1.8)),
    ]);
    expect(ranked.map((e) => e.id)).toEqual(["high", "low", "none"]);
  });

  it("ranks seasoned models above warming-up ones whatever their scores", () => {
    const entry = (id: string, live: CallRecord) => ({
      id,
      composite: compositeScore(live, emptyRecord(), targets),
    });
    const ranked = rankByComposite([
      entry("hot", record(12, 11, 9, 2)),
      entry("steady", record(80, 30, 10, 0.5)),
    ]);
    expect(ranked.map((e) => e.id)).toEqual(["steady", "hot"]);
  });
});

describe("marketLift", () => {
  const market = [
    { hour: "2026-10-05T10", graded: 100, wins: 7 },
    { hour: "2026-10-08T10", graded: 100, wins: 14 },
    { hour: "2026-10-08T11", graded: 5, wins: 5 },
  ];

  it("scores each model against the market in its own hours, so a cold start and a hot one compare fairly", () => {
    const lifts = marketLift(
      [
        // Called on the cold day: 15% when the market did 7%.
        { model: "old", hour: "2026-10-05T10", graded: 40, wins: 6 },
        // Called on the hot day: 30% when the market did 14%.
        { model: "new", hour: "2026-10-08T10", graded: 40, wins: 12 },
        // An hour with too few market rows to count is left out.
        { model: "new", hour: "2026-10-08T11", graded: 10, wins: 10 },
      ],
      market,
    );
    expect(lifts.get("old")).toEqual({ lift: 2.14, marketRatePct: 7, graded: 40 });
    expect(lifts.get("new")).toEqual({ lift: 2.14, marketRatePct: 14, graded: 40 });
  });

  it("shows no lift on too few graded calls", () => {
    const lifts = marketLift([{ model: "m", hour: "2026-10-08T10", graded: 5, wins: 2 }], market);
    expect(lifts.get("m")).toEqual({ lift: null, marketRatePct: 14, graded: 5 });
  });
});

describe("liveCatch", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 9, 10, h));

  it("counts each runner once, against each seat's own start, and the board's together", () => {
    const { byModel, field } = liveCatch(
      [
        { token: "a", at: at(1) },
        { token: "a", at: at(9) }, // the latest winning moment counts
        { token: "b", at: at(2) },
        { token: "c", at: at(10) },
        { token: "d", at: at(11) }, // a runner only a seat's call graded
      ],
      [
        { model: "old", token: "a" },
        { model: "old", token: "b" },
        { model: "new", token: "c" },
        { model: "new", token: "d" },
        { model: "retired", token: "a" }, // not on the board: neither its own line nor the field's
        { model: "old", token: "zz" }, // not a runner: ignored
      ],
      new Map([
        ["old", at(0)],
        ["new", at(5)],
        ["quiet", at(0)],
      ]),
    );
    expect(byModel.get("old")).toEqual({ runners: 4, caught: 2, pct: 50 });
    // Born at 05:00: b's only winning moment came before it, so b isn't charged to it.
    expect(byModel.get("new")).toEqual({ runners: 3, caught: 2, pct: 66.7 });
    expect(byModel.get("quiet")).toEqual({ runners: 4, caught: 0, pct: 0 });
    expect(byModel.has("retired")).toBe(false);
    expect(field).toEqual({ runners: 4, caught: 4, pct: 100 });
  });

  it("reads null with no runners", () => {
    const { byModel, field } = liveCatch([], [], new Map([["m", at(0)]]));
    expect(byModel.get("m")).toEqual({ runners: 0, caught: 0, pct: null });
    expect(field.pct).toBeNull();
  });
});

describe("mixCatch", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 9, 10, h));
  const { ledger } = liveCatch(
    [
      { token: "a", at: at(1) },
      { token: "b", at: at(2) },
      { token: "c", at: at(10) },
      { token: "d", at: at(11) },
      { token: "e", at: at(12) },
    ],
    [
      { model: "old", token: "a" },
      { model: "old", token: "c" },
      { model: "new", token: "c" },
      { model: "new", token: "d" },
      { model: "wide", token: "a" },
      { model: "wide", token: "b" },
      { model: "wide", token: "e" },
      { model: "spray", token: "b" },
      { model: "spray", token: "d" },
      { model: "spray", token: "e" },
      { model: "precise", token: "e" },
      { model: "loser", token: "e" },
      { model: "broke", token: "e" },
      { model: "warm", token: "e" },
      { model: "retired", token: "b" },
    ],
    new Map([
      ["old", at(0)],
      ["new", at(5)],
      ["wide", at(0)],
      ["spray", at(0)],
      ["precise", at(5)],
      ["loser", at(5)],
      ["broke", at(5)],
      ["warm", at(5)],
      ["quiet", at(0)],
    ]),
  );
  const good = { seasoned: true, winRatePct: 40, lift: 1.5, avgReturnPct: 12 };
  const candidates = new Map<string, AddCandidate>([
    ["old", { ...good, calls: 10 }],
    ["new", { ...good, calls: 10 }],
    ["wide", { ...good, calls: 20 }],
    // A runner every hundred calls: it fires at everything.
    ["spray", { ...good, calls: 200, winRatePct: 12, lift: 1 }],
    ["precise", { ...good, calls: 4 }],
    ["loser", { ...good, calls: 4, lift: 0.8 }],
    ["broke", { ...good, calls: 4, avgReturnPct: -5 }],
    ["warm", { ...good, calls: 4, seasoned: false }],
  ]);

  it("counts a runner caught when any seat in the mix caught it, since the mix's earliest start", () => {
    const mix = mixCatch(ledger, ["new", "old"], candidates);
    expect(mix).toMatchObject({ runners: 5, caught: 3, pct: 60, models: ["new", "old"] });
    expect(mix.since).toEqual(at(0));
    // c is caught by both, so it is neither seat's alone.
    expect(mix.members).toEqual([
      { id: "new", caught: 2, only: 1 },
      { id: "old", caught: 2, only: 1 },
    ]);
  });

  it("matches a seat's own catch rate for a mix of one", () => {
    expect(mixCatch(ledger, ["new"], candidates)).toMatchObject({ runners: 3, caught: 2, pct: 66.7 });
  });

  it("suggests only seats that beat the market and make money, ranked by runners added per call", () => {
    const mix = mixCatch(ledger, ["new"], candidates);
    // precise: +1 runner on 4 calls (0.25 a call). wide: +3 (a, b, e; it starts earlier, so a and
    // b join the runners) on 20 calls (0.15). spray: +2 (b, e) on 200 calls (0.01): last, though
    // it adds more than precise. old would lower the share; loser trails the market, broke loses
    // money, warm is still warming up, quiet has no record.
    expect(mix.additions.map((a) => [a.id, a.adds, a.addsPerCall, a.pct])).toEqual([
      ["precise", 1, 0.25, 100],
      ["wide", 3, 0.15, 100],
      ["spray", 2, 0.01, 80],
    ]);
    expect(mix.additions[0]).toMatchObject({
      caught: 3,
      runners: 3,
      calls: 4,
      winRatePct: 40,
      avgReturnPct: 12,
    });
  });

  it("leaves out seats not on the board and reads null with no seats", () => {
    expect(mixCatch(ledger, ["retired", "old"], candidates).models).toEqual(["old"]);
    const none = mixCatch(ledger, [], candidates);
    expect(none).toMatchObject({ runners: 0, caught: 0, pct: null, since: null, members: [] });
    expect(none.additions[0]?.id).toBe("precise");
  });

  it("suggests nothing without the seats' records", () => {
    expect(mixCatch(ledger, ["new"], new Map()).additions).toEqual([]);
  });
});

describe("rankByMarketLift", () => {
  const entry = (id: string, score: number, warmingUp: boolean, lift: number | null) => ({
    id,
    composite: { score, warmingUp, live: { graded: 100 } } as unknown as CompositeScore,
    vsMarket: lift === null ? null : { lift, marketRatePct: 10, graded: 100 },
  });

  it("puts the seasoned by lift, then those without one, then the warming-up by score", () => {
    const order = rankByMarketLift([
      entry("high-score", 30, false, 1.5),
      entry("high-lift", 25, false, 2.2),
      entry("no-lift", 40, false, null),
      entry("warming", 50, true, 3),
    ]).map((e) => e.id);
    expect(order).toEqual(["high-lift", "high-score", "no-lift", "warming"]);
  });
});

describe("feedCatch", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 9, 10, h));
  const { ledger } = liveCatch(
    [
      { token: "a", at: at(1) },
      { token: "b", at: at(2) },
      { token: "c", at: at(10) },
      { token: "d", at: at(11) },
    ],
    [
      { model: "m1", token: "a" },
      { model: "m2", token: "c" },
    ],
    new Map([
      ["m1", at(0)],
      ["m2", at(5)],
    ]),
  );

  it("adds the filters' runners to the models' and counts each runner once", () => {
    const fc = feedCatch(ledger, ["m1", "m2"], {
      count: 2,
      wins: [
        { token: "a", at: at(1) },
        { token: "d", at: at(11) },
        // A filter win the market read missed is a runner too.
        { token: "z", at: at(12) },
      ],
      since: at(0),
    });
    expect(fc).toMatchObject({ runners: 5, caught: 4, pct: 80 });
    expect(fc.models).toEqual({ count: 2, caught: 2 });
    expect(fc.filters).toEqual({ count: 2, caught: 3, only: 2 });
  });

  it("is the Coverage Meter's figure with no filters on", () => {
    const fc = feedCatch(ledger, ["m2"], { count: 0, wins: [], since: at(0) });
    const mix = mixCatch(ledger, ["m2"], new Map());
    expect(fc).toMatchObject({ runners: mix.runners, caught: mix.caught, pct: mix.pct });
    expect(fc.since).toEqual(at(5));
  });

  it("counts from the filters' start when model alerts are off, and is empty with nothing on", () => {
    expect(
      feedCatch(ledger, [], { count: 1, wins: [{ token: "b", at: at(2) }], since: at(0) }),
    ).toMatchObject({
      runners: 4,
      caught: 1,
      pct: 25,
    });
    expect(feedCatch(ledger, [], { count: 0, wins: [], since: at(0) })).toMatchObject({
      runners: 0,
      pct: null,
      since: null,
    });
  });
});

describe("summarizeRecord on the trading models", () => {
  it("averages the trades the entry model bought, and scores nothing on them", () => {
    const base = { ...emptyRecord(), calls: 4, graded: 4, wins: 2, simCalls: 4, sumSimReturnPct: -40 };
    const priced = summarizeRecord({ ...base, stack: { priced: 4, bought: 3, sumReturnPct: 10 } }, targets);
    expect(priced).toMatchObject({
      stackPriced: 4,
      stackBought: 3,
      avgStackReturnPct: 3.3,
      avgSimReturnPct: -10,
    });
    // Display only: the score is the same with or without the stack figures.
    expect(priced.score).toBe(summarizeRecord(base, targets).score);
    expect(summarizeRecord(base, targets)).toMatchObject({
      stackPriced: 0,
      stackBought: 0,
      avgStackReturnPct: null,
    });
  });
});
