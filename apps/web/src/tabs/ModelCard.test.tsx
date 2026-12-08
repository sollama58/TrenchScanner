import { describe, expect, it } from "vitest";
import type { LeaderboardEntry } from "../api";
import { verdictOf } from "./ModelCard";

const entry = (over: {
  graded?: number;
  caught?: number | null;
  lift?: number | null;
  r2?: number | null;
  ret?: number | null;
}) =>
  ({
    composite: {
      live: { graded: over.graded ?? 100, winRatePct: over.r2 ?? 20, avgSimReturnPct: over.ret ?? null },
    },
    liveCatch: over.caught === null ? null : { runners: 100, caught: 50, pct: over.caught ?? 52.4 },
    vsMarket: over.lift === null ? null : { lift: over.lift ?? 1.44, marketRatePct: 15, graded: 90 },
  }) as unknown as LeaderboardEntry;

describe("verdictOf", () => {
  it("says what it catches, how it does against the market and whether it makes money", () => {
    expect(verdictOf(entry({ ret: -12.1 }), 7)).toBe(
      "Catches 52% of the runners and hits 2x 1.4 times as often as the market, but its alerts lose 12% on average.",
    );
    expect(verdictOf(entry({ lift: 1, ret: 5.5 }), 7)).toBe(
      "Catches 52% of the runners and hits 2x about as often as the market, and its alerts make 6% on average.",
    );
  });

  it("falls back to its 2x rate without a market figure, and says when nothing has graded", () => {
    expect(verdictOf(entry({ caught: null, lift: null, r2: 30 }), 7)).toBe("Hits 2x on 30% of its alerts.");
    expect(verdictOf(entry({ graded: 0 }), 1)).toBe("No graded alerts yet in the last 24 hours.");
  });
});
