import { describe, expect, it } from "vitest";
import type { LeaderboardEntry } from "../api";
import { meterFill, perfOrder, perfScales } from "./BrowsePerformance";

const entry = (
  name: string,
  over: { graded?: number; r2?: number | null; r4?: number | null; ret?: number | null; warming?: boolean },
) =>
  ({
    id: name,
    name,
    composite: {
      warmingUp: over.warming ?? false,
      live: {
        graded: over.graded ?? 100,
        winRatePct: over.r2 ?? null,
        goalRatePct: over.r4 ?? null,
        tenXRatePct: null,
        avgExitReturnPct: over.ret ?? null,
      },
    },
    liveCatch: null,
  }) as unknown as LeaderboardEntry;

const board = [
  entry("Low", { r2: 18, r4: 9, ret: -20 }),
  entry("High", { r2: 28, r4: 4, ret: -8 }),
  entry("Thin", { r2: 40, r4: 12, ret: 25, warming: true, graded: 12 }),
  entry("Empty", { graded: 0 }),
];

describe("perfOrder", () => {
  it("ranks seasoned models on the picked rate, warming-up ones after them", () => {
    expect(perfOrder(board, "r2").ranked.map((r) => r.e.name)).toEqual(["High", "Low", "Thin"]);
    expect(perfOrder(board, "r4").ranked.map((r) => r.e.name)).toEqual(["Low", "High", "Thin"]);
    expect(perfOrder(board, "profit").ranked.map((r) => r.e.name)).toEqual(["High", "Low", "Thin"]);
  });

  it("leaves models with no graded alerts out of the ranking", () => {
    expect(perfOrder(board, "r2").rest.map((r) => r.e.name)).toEqual(["Empty"]);
  });
});

describe("meterFill", () => {
  const s = perfScales(board);

  it("fills a rate against the board's best", () => {
    expect(s.r2).toBe(40);
    expect(meterFill("r2", 20, s)).toEqual({ left: 0, width: 50, tone: "" });
    expect(meterFill("r2", null, s).width).toBe(0);
  });

  it("draws profit from break-even: losses to the left, gains to the right", () => {
    expect(s.profit).toBe(25);
    expect(meterFill("profit", -12.5, s)).toEqual({ left: 25, width: 25, tone: "loss" });
    expect(meterFill("profit", 25, s)).toEqual({ left: 50, width: 50, tone: "gain" });
  });
});
