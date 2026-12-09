import { describe, expect, it } from "vitest";
import { FDSA_LAB_FRICTIONS, LADDER_AS_FDSA_PLAN, type LabTrade } from "./exitLab.js";
import type { FdsaExitPlan } from "./exitPlan.js";
import { rollingExitLab } from "./exitRolling.js";

const START = Date.parse("2026-12-01T00:00:00Z");

function trade(id: string, at: number, rel: (sec: number) => number): LabTrade {
  const points = [{ sec: 0, rel: 1 }];
  for (let sec = 10; sec <= 1_800; sec += 10) points.push({ sec, rel: rel(sec) });
  return { id, mint: id, alertAt: new Date(at), points };
}
const runner = (id: string, at: number) => trade(id, at, (s) => 1 + Math.min(2, (2 * s) / 600));
const dipRunner = (id: string, at: number) =>
  trade(id, at, (s) => (s <= 60 ? 1 - (0.4 * s) / 60 : Math.min(3, 0.6 + (2.4 * (s - 60)) / 600)));
const dud = (id: string, at: number) => trade(id, at, (s) => Math.max(0.3, 1 - (0.7 * s) / 300));

const tight: FdsaExitPlan = { ...LADDER_AS_FDSA_PLAN, stopMultiple: 0.8 };
const loose: FdsaExitPlan = { ...LADDER_AS_FDSA_PLAN, stopMultiple: 0.5 };

/** `perDay` trades a day for `days` days, one in three a runner. */
function tradesOver(days: number, perDay: number): LabTrade[] {
  const out: LabTrade[] = [];
  for (let d = 0; d < days; d++)
    for (let k = 0; k < perDay; k++) {
      const at = START + d * 86_400_000 + k * 60_000;
      out.push(k % 3 === 0 ? runner(`r${d}-${k}`, at) : dud(`d${d}-${k}`, at));
    }
  return out;
}

describe("rolling exit lab", () => {
  it("picks each day's plan on the trades before it and grades it on the day's", async () => {
    const r = (await rollingExitLab(tradesOver(20, 10), FDSA_LAB_FRICTIONS, {
      days: 14,
      grid: [loose, tight],
    }))!;
    expect(r.days).toHaveLength(14);
    expect(r.days[0]).toMatchObject({ day: "2026-12-07", trainTrades: 60, trades: 10 });
    expect(r.days[13]!.trainTrades).toBe(190);
    // On mostly duds the tighter stop wins before every day, and beats the ladder on the day.
    expect(r.days.every((d) => d.plan.stopMultiple === 0.8)).toBe(true);
    expect(r.pooled.trades).toBe(140);
    expect(r.pooled.planChanges).toBe(0);
    expect(r.pooled.meanReturnPct!).toBeGreaterThan(r.pooled.ladderMeanPct!);
  });

  it("is null without enough trades before the first day", async () => {
    expect(
      await rollingExitLab(tradesOver(15, 2), FDSA_LAB_FRICTIONS, { days: 14, grid: [tight] }),
    ).toBeNull();
    expect(await rollingExitLab([], FDSA_LAB_FRICTIONS)).toBeNull();
  });

  it("serves the pick rule whose picks did best on the days before the split", async () => {
    // Ten hot days (every coin dips to 0.6x, which stops the tight plan out, then runs to 3x), then
    // ten cold ones (every coin a dud, where the tight stop loses less).
    const out: LabTrade[] = [];
    for (let d = 0; d < 20; d++)
      for (let k = 0; k < 10; k++) {
        const at = START + d * 86_400_000 + k * 60_000;
        out.push(d < 10 ? dipRunner(`r${d}-${k}`, at) : dud(`d${d}-${k}`, at));
      }
    const r = (await rollingExitLab(out, FDSA_LAB_FRICTIONS, {
      days: 14,
      grid: [loose, tight],
      selectBefore: new Date(START + 17 * 86_400_000),
    }))!;
    const all = r.rules.find((x) => x.rule === "all")!;
    const recent3 = r.rules.find((x) => x.rule === "recent3")!;
    // After the turn, the all-history mean keeps the hot days' plan longer than the last 3 days do.
    expect(recent3.selection!.meanReturnPct!).toBeGreaterThan(all.selection!.meanReturnPct!);
    expect(r.chosenRule).not.toBe("all");
    const chosen = r.rules.find((x) => x.rule === r.chosenRule)!;
    expect(r.pooled).toEqual(chosen.pooled);
    // Days 6..16 are wholly before the split: 110 selection trades.
    expect(all.selection!.trades).toBe(110);
  });

  it("chooses the all-history rule when there is no split to choose on", async () => {
    const r = (await rollingExitLab(tradesOver(20, 10), FDSA_LAB_FRICTIONS, {
      days: 14,
      grid: [loose, tight],
    }))!;
    expect(r.chosenRule).toBe("all");
    expect(r.rules.every((x) => x.selection === null)).toBe(true);
  });
});
