import { describe, expect, it } from "vitest";
import {
  FDSA_LAB_FRICTIONS,
  replayAll,
  runExitLab,
  summarizeLab,
  type LabPoint,
  type LabTrade,
} from "./exitLab.js";
import { FDSA_DEFAULT_EXIT_PLAN, fdsaExitPlanSchema } from "./exitPlan.js";
import { EXIT_STYLES, runExitRoster } from "./exitRoster.js";

const FR = FDSA_LAB_FRICTIONS;

/** A coin that pops to `top` in five minutes, then fades back to 0.6x over the next ten. */
function coin(i: number, top: number): LabTrade {
  const points: LabPoint[] = [];
  for (let sec = 0; sec <= 900; sec += 5) {
    const rel =
      sec <= 300 ? 1 + ((top - 1) * sec) / 300 : Math.max(0.6, top - ((top - 0.6) * (sec - 300)) / 600);
    points.push({ sec, rel: rel * (1 + 0.005 * Math.sin(sec + i)) });
  }
  return {
    id: `c${i}`,
    mint: `M${i}`,
    alertAt: new Date(Date.UTC(2026, 10, 1 + Math.floor(i / 10), 0, i)),
    points,
  };
}

const coins = Array.from({ length: 60 }, (_, i) => coin(i, [1.4, 2.5, 6][i % 3]!));

describe("exit roster", () => {
  it("gives every style a grid of plans the desk could run", () => {
    expect(new Set(EXIT_STYLES.map((s) => s.name)).size).toBe(EXIT_STYLES.length);
    for (const style of EXIT_STYLES) {
      const grid = style.grid();
      expect(grid.length, style.name).toBeGreaterThan(10);
      for (const p of grid) expect(fdsaExitPlanSchema.safeParse(p).success).toBe(true);
    }
  });

  it("tunes each style on the earlier coins only and grades its pick on the later ones", async () => {
    const train = coins.slice(0, 40);
    const test = coins.slice(40);
    const roster = await runExitRoster(train, test, FR);
    expect(roster.map((r) => r.style)).toEqual(EXIT_STYLES.map((s) => s.name));
    for (const r of roster) {
      const style = EXIT_STYLES.find((s) => s.name === r.style)!;
      // The pick is the style's best mean on train, and its test figures are its own replay.
      const best = Math.max(...style.grid().map((p) => summarizeLab(replayAll(train, p, FR)).meanReturnPct!));
      expect(r.train.meanReturnPct).toBe(best);
      expect(r.test).toEqual(summarizeLab(replayAll(test, r.plan, FR)));
      expect(r.plansTried).toBe(style.grid().length);
    }
    // A scalper takes everything at once: its pick has one full take.
    const scalper = roster.find((r) => r.style === "scalper")!;
    expect(scalper.plan.partials).toHaveLength(1);
    expect(scalper.plan.partials[0]!.sellFraction).toBe(1);
  });

  it("is in the lab's report, and off when asked", async () => {
    const on = await runExitLab(coins, { grid: [FDSA_DEFAULT_EXIT_PLAN], learned: false });
    expect(on.roster!.length).toBe(EXIT_STYLES.length);
    const off = await runExitLab(coins, { grid: [FDSA_DEFAULT_EXIT_PLAN], learned: false, roster: false });
    expect(off.roster).toEqual([]);
  });
});
