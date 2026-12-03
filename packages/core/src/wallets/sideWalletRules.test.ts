import { describe, expect, it } from "vitest";
import { HIGH_CONFIDENCE_SIDE_MIN_SHARED, isHighConfidenceSide, sideWalletRules } from "./sideWalletRules.js";

describe("isHighConfidenceSide", () => {
  it("holds 25+ shared coins or any transfer tie, not the 24-hour tier's thinnest match", () => {
    expect(HIGH_CONFIDENCE_SIDE_MIN_SHARED).toBe(25);
    expect(isHighConfidenceSide({ shared: 25, transfers: 0 })).toBe(true);
    expect(isHighConfidenceSide({ shared: 0, transfers: 6 })).toBe(true);
    expect(isHighConfidenceSide({ shared: 24, transfers: 0 })).toBe(false);
    expect(isHighConfidenceSide({ shared: 10, transfers: 0 })).toBe(false);
  });

  it("is served with the rest of the cutoffs", () => {
    expect(sideWalletRules()).toMatchObject({ holdDays: 90, highConfidenceMinShared: 25 });
  });
});
