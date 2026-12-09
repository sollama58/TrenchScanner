import { describe, expect, it } from "vitest";
import type { KolTypical, LeaderboardEntry } from "../api";
import { kolCompareRows, verdictOf } from "./ModelCard";

const entry = (over: {
  graded?: number;
  caught?: number | null;
  lift?: number | null;
  r2?: number | null;
  ret?: number | null;
}) =>
  ({
    composite: {
      live: { graded: over.graded ?? 100, winRatePct: over.r2 ?? 20, avgStackReturnPct: over.ret ?? null },
    },
    liveCatch: over.caught === null ? null : { runners: 100, caught: 50, pct: over.caught ?? 52.4 },
    vsMarket: over.lift === null ? null : { lift: over.lift ?? 1.44, marketRatePct: 15, graded: 90 },
  }) as unknown as LeaderboardEntry;

describe("verdictOf", () => {
  it("says what it catches, how it does against the market and whether it makes money", () => {
    expect(verdictOf(entry({ ret: -12.1 }), 7)).toBe(
      "Catches 52% of the runners and hits 2x 1.4 times as often as the market, but its trades lose 12% on average.",
    );
    expect(verdictOf(entry({ lift: 1, ret: 5.5 }), 7)).toBe(
      "Catches 52% of the runners and hits 2x about as often as the market, and its trades make 6% on average.",
    );
  });

  it("falls back to its 2x rate without a market figure, and says when nothing has graded", () => {
    expect(verdictOf(entry({ caught: null, lift: null, r2: 30 }), 7)).toBe("Hits 2x on 30% of its alerts.");
    expect(verdictOf(entry({ graded: 0 }), 1)).toBe("No graded alerts yet in the last 24 hours.");
  });
});

describe("kolCompareRows", () => {
  const kol = (ret: number | null | undefined): KolTypical => ({
    days: 5,
    minPicks: 8,
    kols: 12,
    active: 40,
    picks: 300,
    median: { r2x: 0, r4x: 0, r10x: 0, ret: -20 },
    mean: { r2x: 12.3, r4x: 3.1, r10x: null, ...(ret === undefined ? {} : { ret }) },
  });
  const model = {
    composite: {
      live: { graded: 168, winRatePct: 20.8, goalRatePct: 7.1, tenXRatePct: 0.6, avgSimReturnPct: -4.7 },
    },
  } as unknown as LeaderboardEntry;

  it("sets each of the model's figures against the mean KOL's, the gap in points", () => {
    expect(kolCompareRows(model, kol(-12.1))).toEqual([
      { label: "2x in 15 min", model: 20.8, kol: 12.3, gap: 8.5 },
      { label: "4x in 30 min", model: 7.1, kol: 3.1, gap: 4 },
      // No KOL has a settled 10x pick: no gap to show.
      { label: "10x in an hour", model: 0.6, kol: null, gap: null },
      { label: "Return per alert", model: -4.7, kol: -12.1, gap: 7.4 },
    ]);
  });

  it("has no KOL return from an API build without one", () => {
    expect(kolCompareRows(model, kol(undefined))[3]).toMatchObject({ kol: null, gap: null });
  });
});
