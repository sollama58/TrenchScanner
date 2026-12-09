import { describe, expect, it } from "vitest";
import { stackProfit, stackProfitNote } from "./tradingProfit";

describe("Profit on the trading models", () => {
  it("reads a record's stack figures, and none from an older API build", () => {
    expect(stackProfit({ avgStackReturnPct: 4.2, stackBought: 12, stackPriced: 30 })).toEqual({
      value: 4.2,
      bought: 12,
      priced: 30,
    });
    expect(stackProfit({})).toEqual({ value: null, bought: 0, priced: 0 });
    expect(stackProfit(null)).toEqual({ value: null, bought: 0, priced: 0 });
  });

  it("says how many alerts the figure stands on", () => {
    expect(stackProfitNote({ value: 4.2, bought: 1200, priced: 3000 })).toBe("1,200 of 3,000 alerts traded");
    expect(stackProfitNote({ value: null, bought: 0, priced: 8 })).toBe("none of 8 alerts bought");
    expect(stackProfitNote({ value: null, bought: 0, priced: 0 })).toBe("no alerts priced yet");
  });
});
