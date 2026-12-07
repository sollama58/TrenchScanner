/**
 * New Pairs safety cuts: each reason, its order, and the complete-name rule.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_BLOCKED_NAMES, normalizeName, unlistedReason, type SafetyInput } from "./safety.js";

const blocked = new Set(DEFAULT_BLOCKED_NAMES.map(normalizeName));
const clean = { mintAuthorityDisabled: true, freezeAuthorityDisabled: true };
const reason = (t: Partial<SafetyInput>) =>
  unlistedReason({ name: "Fine Coin", market: { audit: clean }, sample: null, ...t }, blocked);
const sample = (top10: number | null, equalBags = false) => ({ sample: { top10, equalBags } });

describe("unlistedReason", () => {
  it("lists a clean token with or without a sample", () => {
    expect(reason({})).toBeNull();
    expect(reason(sample(22))).toBeNull();
    expect(reason({ market: null })).toBeNull();
  });

  it("blocks whole names only, case and spacing ignored", () => {
    expect(reason({ name: "GOTF" })).toBe("blocked_name");
    expect(reason({ name: "NATIONAL OIL FUND " })).toBe("blocked_name");
    expect(reason({ name: "United  States Oil Fund" })).toBe("blocked_name");
    expect(reason({ name: "United States Oil Venutres" })).toBe("blocked_name");
    expect(reason({ name: "United States Oil Ventures" })).toBe("blocked_name");
    expect(reason({ name: "National Oil Fund 2" })).toBeNull();
    expect(reason({ name: "UBF Cat" })).toBeNull();
    expect(reason({ name: "G0TF" })).toBeNull();
    expect(reason({ name: null })).toBeNull();
  });

  it("checks authorities, then the name, then Jupiter, then holders", () => {
    expect(reason({ name: "GOTF", market: { audit: { mintAuthorityDisabled: false } } })).toBe(
      "authority_enabled",
    );
    expect(reason({ name: "GOTF", market: { audit: { ...clean, isSus: true } } })).toBe("blocked_name");
    expect(reason({ market: { audit: { ...clean, isSus: true } }, ...sample(0.5) })).toBe(
      "jupiter_suspicious",
    );
  });

  it("cuts a top ten at 40% or more, and a near-empty top ten as fake", () => {
    expect(reason(sample(40))).toBe("concentrated");
    expect(reason(sample(39.9))).toBeNull();
    expect(reason(sample(0.49))).toBe("fake_holders");
    expect(reason(sample(1.99))).toBe("fake_holders");
    expect(reason(sample(3.2, true))).toBe("fake_holders");
    // The lowest real token seen on 2026-12-07
    expect(reason(sample(3.8))).toBeNull();
    expect(reason(sample(5, true))).toBeNull();
    expect(reason(sample(null))).toBeNull();
  });
});
