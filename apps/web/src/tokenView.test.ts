import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, HIDDEN_REV, defaultLook, normalizeAppearance, withPreset } from "./appearance";

describe("the token window's desktop layout", () => {
  it("opens in Pro unless Classic is picked (user ask 2026-10-19)", () => {
    expect(DEFAULT_APPEARANCE.tokenView).toBe("pro");
    expect(normalizeAppearance({}).tokenView).toBe("pro");
    expect(normalizeAppearance({ tokenView: "classic" }).tokenView).toBe("classic");
    expect(normalizeAppearance({ tokenView: "terminal" }).tokenView).toBe("pro");
  });

  it("shows the calibrated 2x pill for a new look, and keeps a saved hidden list", () => {
    const fresh = ["score", "sage", "snipers", "cohort", "cexFunded"];
    expect(DEFAULT_APPEARANCE.hidden).toEqual(fresh);
    expect(normalizeAppearance({}).hidden).toEqual(fresh);
    // Saved since Cohort went off by default (HIDDEN_REV): kept as saved.
    expect(
      normalizeAppearance({ hidden: ["score", "calibrated", "snipers"], hiddenRev: HIDDEN_REV }).hidden,
    ).toEqual(["score", "calibrated", "snipers"]);
    // Saved before: Cohort and CEX-funded hidden once, the rest as saved.
    expect(normalizeAppearance({ hidden: ["score", "sage", "calibrated", "snipers"] }).hidden).toEqual([
      "score",
      "sage",
      "calibrated",
      "snipers",
      "cohort",
      "cexFunded",
    ]);
    expect(normalizeAppearance({ hidden: ["cohort", "score"] }).hidden).toEqual([
      "cohort",
      "score",
      "cexFunded",
    ]);
    // Saved after Cohort went off but before Washed took CEX-funded's place: only CEX-funded hidden once.
    expect(normalizeAppearance({ hidden: ["score"], hiddenRev: 2 }).hidden).toEqual(["score", "cexFunded"]);
    expect(defaultLook(normalizeAppearance({})).hidden).toEqual(fresh);
  });

  it("keeps the reader's pick through a preset and the default look", () => {
    const classic = normalizeAppearance({ tokenView: "classic" });
    expect(withPreset(classic, {}).tokenView).toBe("classic");
    expect(defaultLook(classic).tokenView).toBe("classic");
  });
});
