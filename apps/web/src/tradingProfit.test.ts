import { describe, expect, it } from "vitest";
import { exitProfit, exitProfitNote } from "./tradingProfit";

describe("Profit on the exit model", () => {
  it("reads a record's exit-model figures, and none from an older API build", () => {
    expect(exitProfit({ avgExitReturnPct: -4.2, exitPriced: 30 })).toEqual({ value: -4.2, priced: 30 });
    expect(exitProfit({})).toEqual({ value: null, priced: 0 });
    expect(exitProfit(null)).toEqual({ value: null, priced: 0 });
  });

  it("says how many alerts the figure stands on", () => {
    expect(exitProfitNote({ value: 4.2, priced: 3000 })).toBe("3,000 alerts priced");
    expect(exitProfitNote({ value: 1, priced: 1 })).toBe("1 alert priced");
    expect(exitProfitNote({ value: null, priced: 0 })).toBe("no alerts priced yet");
  });
});
