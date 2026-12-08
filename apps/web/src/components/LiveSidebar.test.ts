import { describe, expect, it } from "vitest";
import { goalTrackAt } from "./AlertCard";
import { openPnlSol, signedSol } from "./PortfolioWidget";
import type { TradeCoin } from "./TradesDrawer";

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
