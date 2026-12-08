import { describe, expect, it } from "vitest";
import type { CuratedStats } from "../api";
import { goalTrackAt } from "./AlertCard";
import { headlineFigures } from "./FeedHeadline";
import { openPnlSol, signedSol } from "./PortfolioWidget";
import type { TradeCoin } from "./TradesDrawer";

const stats = (over: Partial<CuratedStats["feed"]> = {}, market: CuratedStats["market"] = null) =>
  ({
    curator: { active: "trader", phase: "live", modelTrainedAt: null },
    training: { finalizedSamples: 0, samples7d: 0, winners: 0, baseWinRatePct: null },
    feed: {
      alertsTotal: 100,
      alerts7d: 640,
      pace: { targetPerHour: 4, alerts24h: 92, actualPerHour24h: 3.8 },
      graded: 100,
      wins: 41,
      hitRatePct: 41,
      goalHits: 5,
      goalRatePct: 5,
      bestPeak24hReturnPct: null,
      ...over,
    },
    market,
  }) as CuratedStats;

describe("headlineFigures", () => {
  it("shows nothing before the stats land", () => {
    expect(headlineFigures(null, 75)).toEqual([]);
  });

  it("reads the pace, the 2x rate against the goal, and the market", () => {
    const market = {
      condition: "hot",
      recentRatePct: 15,
      trailingRatePct: 10,
      recentHours: 2,
      trailingDays: 7,
    };
    const figs = headlineFigures(stats({}, market as CuratedStats["market"]), 75);
    expect(figs.map((f) => [f.label, f.value])).toEqual([
      ["Alerts 24h", "92"],
      ["Alerts 7d", "640"],
      ["2x rate", "41%"],
      ["Goal", "75%"],
      ["Market", "Hot"],
    ]);
    expect(figs[2]?.tone).toBe("ember");
  });

  it("greens the rate once it meets the goal, and leaves out a rate with nothing graded", () => {
    expect(headlineFigures(stats({ hitRatePct: 80 }), 75)[2]?.tone).toBe("good");
    expect(headlineFigures(stats({ hitRatePct: null }), 75).some((f) => f.label === "2x rate")).toBe(false);
  });
});

describe("the sidebar portfolio", () => {
  const coin = (over: Partial<TradeCoin>) => ({ closed: false, held: 1, pnlSol: 0, ...over }) as TradeCoin;
  it("sums the open positions whose PnL can be told", () => {
    expect(openPnlSol([coin({ pnlSol: 0.86 }), coin({ pnlSol: -0.03 }), coin({ pnlSol: null })])).toBeCloseTo(
      0.83,
    );
    expect(openPnlSol([coin({ pnlSol: 5, mismatch: true }), coin({ pnlSol: 1, closed: true })])).toBeNull();
  });

  it("signs SOL amounts", () => {
    expect(signedSol(0.83)).toBe("+0.83 SOL");
    expect(signedSol(-1.5)).toBe("−1.5 SOL");
    expect(signedSol(0)).toBe("0 SOL");
  });
});

describe("goalTrackAt", () => {
  it("puts the -50% stop at 0, the alert at a third and 2x at 1, clamped", () => {
    expect(goalTrackAt(100, 50)).toBe(0);
    expect(goalTrackAt(100, 100)).toBeCloseTo(1 / 3);
    expect(goalTrackAt(100, 200)).toBe(1);
    expect(goalTrackAt(100, 900)).toBe(1);
    expect(goalTrackAt(100, 10)).toBe(0);
  });

  it("has no place without both market caps", () => {
    expect(goalTrackAt(0, 100)).toBeNull();
    expect(goalTrackAt(100, null)).toBeNull();
  });
});
