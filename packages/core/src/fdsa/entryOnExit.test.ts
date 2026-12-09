import { describe, expect, it } from "vitest";
import { BOOSTED_MODEL_KIND } from "../curation/boosting.js";
import { CURRENT_FEATURE_TRANSFORM } from "../curation/featureTransform.js";
import {
  ENTRY_TIMER_FEATURE_NAMES,
  ENTRY_TIMER_FIRST_SEC,
  ENTRY_TIMER_MIN_COINS,
  type EntryTimerParams,
} from "../curation/entryTimer.js";
import { FDSA_LAB_FRICTIONS, LADDER_AS_FDSA_PLAN, type LabTrade } from "./exitLab.js";
import {
  entryExitCheckpoints,
  entryExitRows,
  examEntryOnExit,
  fitEntryOnExit,
  poolEntryExams,
  rollingEntryOnExit,
  type EntryExitCoin,
  type ExitSeller,
} from "./entryOnExit.js";
import { entrySeriesOfTrade } from "./stackExam.js";

const ALERT = new Date("2026-12-01T00:00:00Z");

function trade(id: string, rel: (sec: number) => number, alertAt = ALERT, secs = 1_800): LabTrade {
  const points = [{ sec: 0, rel: 1 }];
  for (let sec = 1; sec <= secs; sec++) points.push({ sec, rel: rel(sec), netSol: 0.1, changes: 1 } as never);
  const pre = Array.from({ length: 60 }, (_, i) => ({ sec: i - 60, rel: 1, netSol: 0, changes: 1 }));
  return { id, mint: id, alertAt, points, pre, coveredSec: secs };
}

const runner = (id: string, at = ALERT) => trade(id, (s) => 1 + Math.min(2, (2 * s) / 600), at);
const dud = (id: string, at = ALERT) => trade(id, (s) => Math.max(0.3, 1 - (0.7 * s) / 300), at);

const LADDER: ExitSeller = { plan: LADDER_AS_FDSA_PLAN, learned: null };

function coinOf(t: LabTrade): EntryExitCoin {
  return {
    tokenId: t.id,
    alertAt: t.alertAt,
    checkpoints: entryExitCheckpoints(t, entrySeriesOfTrade(t)!, LADDER, FDSA_LAB_FRICTIONS),
  };
}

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

describe("entry checkpoints sold on the exit model", () => {
  it("labels each checkpoint by the net return of a buy there sold on the seller", () => {
    const up = coinOf(runner("r"));
    const down = coinOf(dud("d"));
    expect(up.checkpoints[0]!.sec).toBe(ENTRY_TIMER_FIRST_SEC);
    expect(up.checkpoints[0]!.returnPct).toBeGreaterThan(0);
    expect(up.checkpoints[0]!.hit).toBe(true);
    expect(down.checkpoints[0]!.returnPct).toBeLessThan(0);
    expect(down.checkpoints[0]!.hit).toBe(false);
    // A row wins when the buy made money.
    expect(entryExitRows(up).map((r) => r.labelValue)).toEqual(
      up.checkpoints.map((c) => (c.returnPct > 0 ? 1 : 0)),
    );
    expect(entryExitRows(down)[0]!.labelValue).toBe(0);
  });

  it("leaves out checkpoints past what the recording covers", () => {
    const short = trade("s", () => 1.1, ALERT, 40);
    const c = entryExitCheckpoints(short, entrySeriesOfTrade(short)!, LADDER, FDSA_LAB_FRICTIONS);
    expect(c.every((x) => x.sec <= 40)).toBe(true);
  });
});

describe("exam on the exit model", () => {
  it("scores the 16-second buy beside the timer's buys", () => {
    const coins = [coinOf(runner("r")), coinOf(dud("d"))];
    const all = examEntryOnExit(constantTimer(0.4), coins);
    expect(all).toMatchObject({ coins: 2, baseWins: 1, buys: 2, buyWins: 1 });
    expect(all.buyReturnPct).toBeCloseTo(all.baseReturnPct, 6);
    const none = examEntryOnExit(constantTimer(0.6), coins);
    expect(none).toMatchObject({ coins: 2, buys: 0, buyReturnPct: 0 });
  });

  it("fits on the older coins, examines the newest, and buys runners over duds", async () => {
    const coins: EntryExitCoin[] = [];
    const n = ENTRY_TIMER_MIN_COINS + 20;
    for (let i = 0; i < n; i++) {
      const at = new Date(ALERT.getTime() + i * 3_600_000);
      coins.push(coinOf(i % 3 === 0 ? runner(`r${i}`, at) : dud(`d${i}`, at)));
    }
    const fit = await fitEntryOnExit(coins);
    expect(fit.coins).toBe(n);
    expect(fit.exam.coins).toBeGreaterThan(0);
    expect(fit.exam.buys).toBeGreaterThan(0);
    expect(fit.exam.buyReturnPct).toBeGreaterThan(fit.exam.baseReturnPct);
    await expect(fitEntryOnExit(coins.slice(0, 3))).rejects.toThrow(/too few/);
  }, 60_000);
});

describe("rolling exam", () => {
  it("refits each day on every coin before it and grades that day's coins", async () => {
    const coins: EntryExitCoin[] = [];
    // 30 coins a day for 14 days: the first day with 300 coins before it is day 11.
    for (let i = 0; i < 30 * 14; i++) {
      const at = new Date(ALERT.getTime() + Math.floor(i / 30) * 86_400_000 + (i % 30) * 60_000);
      coins.push(coinOf(i % 3 === 0 ? runner(`r${i}`, at) : dud(`d${i}`, at)));
    }
    const rolling = (await rollingEntryOnExit(coins, { days: 14 }))!;
    expect(rolling.days.map((d) => d.day)).toEqual(["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(rolling.days.map((d) => d.trainCoins)).toEqual([300, 330, 360, 390]);
    expect(rolling.days.every((d) => d.exam.coins === 30)).toBe(true);
    expect(rolling.pooled.coins).toBe(120);
    expect(rolling.pooled.buyReturnPct).toBeGreaterThan(rolling.pooled.baseReturnPct);
    expect(await rollingEntryOnExit(coins.slice(0, 200))).toBeNull();
  }, 60_000);

  it("pools exams with the returns weighted by their trades", () => {
    const a = {
      coins: 1,
      baseWins: 1,
      baseReturnPct: 10,
      buys: 1,
      buyWins: 1,
      buyReturnPct: 10,
      buysBySec: { "16": 1 },
    };
    const b = {
      coins: 3,
      baseWins: 0,
      baseReturnPct: -10,
      buys: 0,
      buyWins: 0,
      buyReturnPct: 0,
      buysBySec: {},
    };
    expect(poolEntryExams([a, b])).toEqual({
      coins: 4,
      baseWins: 1,
      baseReturnPct: -5,
      buys: 1,
      buyWins: 1,
      buyReturnPct: 10,
      buysBySec: { "16": 1 },
    });
  });
});
