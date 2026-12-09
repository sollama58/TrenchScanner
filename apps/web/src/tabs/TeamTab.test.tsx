import { describe, expect, it } from "vitest";
import type { LeaderboardEntry } from "../api";
import { cardFigures, castSize, meterScale, metersOf, shelvesOf, topPicks } from "./TeamTab";

const entry = (
  id: string,
  goal: string,
  method: string,
  over: { score?: number | null; warmingUp?: boolean; graded?: number } = {},
): LeaderboardEntry =>
  ({
    id,
    name: id,
    rank: 1,
    profile: { goal, method },
    liveCatch: { runners: 100, caught: 40, pct: 40 },
    composite: {
      score: over.score === undefined ? 20 : over.score,
      warmingUp: over.warmingUp ?? false,
      live: {
        graded: over.graded ?? 50,
        winRatePct: 22.5,
        goalRatePct: 7,
        tenXRatePct: 1.5,
        avgSimReturnPct: -4,
        avgStackReturnPct: 3.5,
        stackBought: 12,
        stackPriced: 40,
      },
    },
  }) as unknown as LeaderboardEntry;

describe("topPicks", () => {
  it("keeps the board's order and skips models warming up, unscored or ungraded", () => {
    const picks = topPicks([
      entry("warm", "catch", "trees", { warmingUp: true }),
      entry("a", "catch", "trees"),
      entry("none", "2x", "trees", { score: null }),
      entry("b", "2x", "trees"),
      entry("silent", "return", "trees", { graded: 0 }),
      entry("c", "return", "forest"),
      entry("d", "return", "forest"),
    ]);
    expect(picks.map((e) => e.id)).toEqual(["a", "b", "c"]);
  });
});

describe("shelvesOf", () => {
  it("shelves each model under its style, in the styles' order, leaving out empty styles", () => {
    const shelves = shelvesOf([
      entry("forest", "return", "forest"),
      entry("catcher", "catch", "trees"),
      entry("forest2", "return", "forest"),
    ]);
    expect(shelves.map((s) => [s.style.name, s.items.map((e) => e.id)])).toEqual([
      ["Wide Net", ["catcher"]],
      ["Crowd Vote", ["forest", "forest2"]],
    ]);
  });
});

describe("cardFigures", () => {
  it("reads the live record and the live catch, Profit on the trading models", () => {
    expect(cardFigures(entry("a", "catch", "trees"))).toEqual({
      r2: 22.5,
      r4: 7,
      r10: 1.5,
      catches: 40,
      ret: 3.5,
      stack: { value: 3.5, bought: 12, priced: 40 },
      graded: 50,
    });
  });
});

describe("castSize", () => {
  it("shrinks the characters as the team grows, so a big team still fits the stage", () => {
    expect([1, 5, 6, 8, 9, 20].map(castSize)).toEqual([112, 112, 96, 96, 76, 76]);
  });
});

describe("metersOf", () => {
  it("fills each meter against the board's best, and reads a missing rate as empty", () => {
    const a = entry("a", "catch", "trees");
    const scale = meterScale([a]);
    expect(scale).toEqual({ r2: 22.5, r4: 7, r10: 1.5, catches: 40 });
    const half = { ...cardFigures(a), r2: 11.25, r10: null };
    expect(metersOf(half, scale).map((m) => [m.id, m.value, m.fill])).toEqual([
      ["r2", "11.3%", 50],
      ["r4", "7.0%", 100],
      ["r10", "–", 0],
      ["catch", "40%", 100],
    ]);
  });
});
