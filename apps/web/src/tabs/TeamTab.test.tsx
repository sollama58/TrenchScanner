import { describe, expect, it } from "vitest";
import type { LeaderboardEntry } from "../api";
import { cardFigures, shelvesOf, topPicks } from "./TeamTab";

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
  it("reads the live record and the live catch", () => {
    expect(cardFigures(entry("a", "catch", "trees"))).toEqual({
      r2: 22.5,
      r4: 7,
      r10: 1.5,
      catches: 40,
      ret: -4,
      graded: 50,
    });
  });
});
