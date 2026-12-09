import { describe, expect, it } from "vitest";
import {
  ENTRY_TIMER_CHECKPOINTS_SEC,
  ENTRY_TIMER_FEATURE_NAMES,
  ENTRY_TIMER_MIN_COINS,
  ENTRY_TIMER_PRE_SEC,
  ENTRY_TIMER_WINDOW_SEC,
  entryFillPrice,
  entrySeries,
  entryTimerDecision,
  entryTimerFeatures,
  entryTimerRows,
  examEntryTimer,
  fitEntryTimer,
  gradeEntry,
  type EntryTapeSecond,
  type EntryTimerCoin,
} from "./entryTimer.js";
import { FILL_NET_FACTOR } from "./fillTarget.js";

const ALERT = Date.UTC(2026, 11, 1, 12, 0, 0);
const at = (sec: number) => ALERT + sec * 1_000;

/** A tape with one change a second at `price(sec)` from `from` to `to` seconds after the call. */
function tape(
  price: (sec: number) => number,
  from = -ENTRY_TIMER_PRE_SEC,
  to = ENTRY_TIMER_WINDOW_SEC,
  netSol = 0.1,
) {
  const out: EntryTapeSecond[] = [];
  for (let s = from; s <= to; s++) out.push({ at: at(s), price: price(s), netSol, changes: 1 });
  return out;
}
const full = at(ENTRY_TIMER_WINDOW_SEC + 1);

describe("entrySeries", () => {
  it("carries the last price through quiet seconds and smooths over five", () => {
    const series = entrySeries(
      [
        { at: at(-5), price: 1, netSol: 0, changes: 1 },
        { at: at(20), price: 2, netSol: 1, changes: 3 },
      ],
      ALERT,
      full,
    )!;
    const p = (s: number) => series.price[s + ENTRY_TIMER_PRE_SEC]!;
    expect(p(0)).toBe(1);
    expect(p(19)).toBe(1);
    // One second of 2 in the five-second window.
    expect(p(20)).toBeCloseTo(1.2);
    expect(p(24)).toBe(2);
    expect(series.netSol[20 + ENTRY_TIMER_PRE_SEC]).toBe(1);
    expect(series.changes[20 + ENTRY_TIMER_PRE_SEC]).toBe(3);
  });

  it("uses a price from before the series as the basis", () => {
    const series = entrySeries([{ at: at(-600), price: 3, netSol: 0, changes: 1 }], ALERT, full)!;
    expect(series.price[ENTRY_TIMER_PRE_SEC + 16]).toBe(3);
  });

  it("is null with no price by the first checkpoint, or a tape that ends before it", () => {
    expect(entrySeries([{ at: at(30), price: 1, netSol: 0, changes: 1 }], ALERT, full)).toBeNull();
    expect(
      entrySeries(
        tape(() => 1),
        ALERT,
        at(-5),
      ),
    ).toBeNull();
  });
});

describe("entryTimerFeatures", () => {
  it("reads nothing later than its checkpoint", () => {
    const a = entrySeries(
      tape((s) => 1 + Math.max(0, s) / 100),
      ALERT,
      full,
    )!;
    const b = entrySeries(
      tape((s) => (s <= 60 ? 1 + Math.max(0, s) / 100 : 50)),
      ALERT,
      full,
    )!;
    expect(entryTimerFeatures(a, 60)).toEqual(entryTimerFeatures(b, 60));
    expect(entryTimerFeatures(a, 90)).not.toEqual(entryTimerFeatures(b, 90));
  });

  it("gives every named input", () => {
    const f = entryTimerFeatures(
      entrySeries(
        tape(() => 1),
        ALERT,
        full,
      )!,
      30,
    );
    expect(Object.keys(f).sort()).toEqual([...ENTRY_TIMER_FEATURE_NAMES].sort());
    expect(f.etSec).toBe(30);
    expect(f.etRetSinceCallPct).toBeCloseTo(0);
    expect(f.etNetSol30s).toBeCloseTo(3);
    expect(f.etPreNetSol60s).toBeCloseTo(6);
  });

  it("measures the move since the call and the fall from its high", () => {
    // Up 50% by 30 s, back to +20% by 60 s.
    const series = entrySeries(
      tape((s) => (s <= 0 ? 1 : s <= 30 ? 1.5 : 1.2)),
      ALERT,
      full,
    )!;
    const f = entryTimerFeatures(series, 60);
    expect(f.etRetSinceCallPct).toBeCloseTo(20);
    expect(f.etHighSinceCallPct).toBeCloseTo(50);
    expect(f.etFromHighPct).toBeCloseTo(-20);
  });
});

describe("gradeEntry", () => {
  it("wins on 2x the entry before the stop, within the window from the call", () => {
    const series = entrySeries(
      tape((s) => (s < 100 ? 1 : 2.5)),
      ALERT,
      full,
    )!;
    const g = gradeEntry(series, 16)!;
    expect(g.won).toBe(true);
    expect(g.exit).toBe("win");
    expect(g.returnPct).toBeCloseTo((2 * FILL_NET_FACTOR - 1) * 100);
  });

  it("stops at 30% under the entry", () => {
    const series = entrySeries(
      tape((s) => (s < 100 ? 1 : 0.5)),
      ALERT,
      full,
    )!;
    const g = gradeEntry(series, 16)!;
    expect(g).toMatchObject({ won: false, exit: "stop" });
    expect(g.returnPct).toBeLessThan(-30);
  });

  it("holds to the window's end otherwise, and is null when the tape stops short", () => {
    const flat = entrySeries(
      tape(() => 1),
      ALERT,
      full,
    )!;
    expect(gradeEntry(flat, 16)).toMatchObject({ won: false, exit: "time" });
    const short = entrySeries(
      tape(() => 1, -60, 600),
      ALERT,
      at(600),
    )!;
    expect(gradeEntry(short, 16)).toBeNull();
  });

  it("grades a later entry from its own, higher price", () => {
    // 1 at the call, 1.5 by a minute, 2.5 at five minutes: 2x of 1 but not of 1.5 x 1.01.
    const series = entrySeries(
      tape((s) => (s < 60 ? 1 : s < 300 ? 1.5 : 2.5)),
      ALERT,
      full,
    )!;
    expect(entryFillPrice(series, 120)).toBeCloseTo(1.515);
    expect(gradeEntry(series, 16)!.won).toBe(true);
    expect(gradeEntry(series, 120)!.won).toBe(false);
  });
});

describe("entryTimerDecision", () => {
  it("buys at the first checkpoint over the cutoff, skips after the last, waits otherwise", () => {
    expect(
      entryTimerDecision(
        [
          { sec: 16, score: 0.1 },
          { sec: 30, score: 0.4 },
        ],
        0.3,
      ),
    ).toEqual({ decision: "buy", sec: 30 });
    expect(entryTimerDecision([{ sec: 16, score: 0.1 }], 0.3)).toBeNull();
    expect(
      entryTimerDecision(
        ENTRY_TIMER_CHECKPOINTS_SEC.map((sec) => ({ sec, score: 0.1 })),
        0.3,
      ),
    ).toEqual({
      decision: "skip",
    });
  });
});

describe("fitEntryTimer", () => {
  /** Coins whose run is told by their first minute's flow: a buyer surge wins, a quiet coin drifts. */
  function coins(n: number): EntryTimerCoin[] {
    const out: EntryTimerCoin[] = [];
    for (let i = 0; i < n; i++) {
      const surge = i % 3 === 0;
      const alertAt = new Date(ALERT + i * 3_600_000);
      const base = alertAt.getTime();
      const seconds: EntryTapeSecond[] = [];
      for (let s = -60; s <= ENTRY_TIMER_WINDOW_SEC; s++) {
        const price = surge ? (s < 400 ? 1 + Math.max(0, s) / 2000 : 3) : 1 - Math.max(0, s) / 4000;
        seconds.push({ at: base + s * 1_000, price, netSol: surge ? 0.5 : -0.05, changes: surge ? 3 : 1 });
      }
      const series = entrySeries(seconds, base, base + (ENTRY_TIMER_WINDOW_SEC + 1) * 1_000)!;
      out.push({ tokenId: `t${i}`, alertAt, series });
    }
    return out;
  }

  it("refuses too few coins", async () => {
    await expect(fitEntryTimer(coins(10))).rejects.toThrow(/too few/);
  });

  it("learns the surge and buys it, with an exam on the held-out newest coins", async () => {
    const all = coins(ENTRY_TIMER_MIN_COINS);
    expect(entryTimerRows(all[0]!).length).toBe(ENTRY_TIMER_CHECKPOINTS_SEC.length);
    const fit = await fitEntryTimer(all);
    expect(fit.coins).toBe(ENTRY_TIMER_MIN_COINS);
    expect(fit.exam.coins).toBe(ENTRY_TIMER_MIN_COINS / 4);
    expect(fit.exam.buys).toBeGreaterThan(0);
    expect(fit.exam.buyWins / fit.exam.buys).toBeGreaterThan(fit.exam.baseWins / fit.exam.coins);
    const exam = examEntryTimer(fit.params, all);
    expect(exam.buyWins).toBe(exam.buys);
  }, 60_000);
});
