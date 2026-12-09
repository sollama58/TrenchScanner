import { describe, expect, it } from "vitest";
import { onScale, rateScalePct, SHOWN_GOAL_PCT } from "./shownGoals";

describe("shown goals", () => {
  it("shows a 50% goal for 2x and none for 4x or 10x", () => {
    expect(SHOWN_GOAL_PCT).toEqual({ "2x": 50, "4x": null, "10x": null });
  });

  it("draws each tier on its floor, grown in round steps to fit a larger rate", () => {
    expect(rateScalePct("2x", 21.6)).toBe(60);
    expect(rateScalePct("2x", 61)).toBe(70);
    expect(rateScalePct("4x", 6.3, null)).toBe(20);
    expect(rateScalePct("4x", 31)).toBe(40);
    expect(rateScalePct("10x", 1)).toBe(5);
    expect(rateScalePct("10x", 7)).toBe(10);
    expect(rateScalePct("2x", 250)).toBe(100);
    expect(rateScalePct("4x", Number.NaN, undefined)).toBe(20);
  });

  it("places a rate on its scale, clamped to the track", () => {
    expect(onScale(30, 60)).toBe(50);
    expect(onScale(90, 60)).toBe(100);
    expect(onScale(null, 60)).toBe(0);
    expect(onScale(-5, 60)).toBe(0);
  });
});
