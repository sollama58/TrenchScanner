/**
 * New Pairs safety cuts: each reason, its order, and the complete-name rule.
 */
import { describe, expect, it } from "vitest";
import { mapJupiter } from "./market.js";
import {
  DEFAULT_BLOCKED_NAMES,
  normalizeName,
  unlistedReason,
  walletReason,
  type SafetyInput,
} from "./safety.js";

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

  it("cuts one wallet over 10% of the supply", () => {
    const top = (top1: number) => ({ sample: { top1, top10: 30, equalBags: false } });
    expect(reason(top(10))).toBeNull();
    expect(reason(top(10.1))).toBe("whale");
    // LIFT (2026-12-11): one dev-funded wallet on 76%
    expect(reason(top(76))).toBe("whale");
  });

  it("falls back to Jupiter's top-holder share when no sample was taken", () => {
    const audit = (topHoldersPercentage: number) => ({
      market: { audit: { ...clean, topHoldersPercentage } },
    });
    expect(reason(audit(86.6))).toBe("concentrated");
    expect(reason(audit(39.9))).toBeNull();
    // A sample, when there is one, decides instead
    expect(reason({ ...audit(86.6), ...sample(22) })).toBeNull();
  });

  it("cuts a pump.fun curve that filled in under five seconds", () => {
    const at = Date.parse("2026-12-07T00:40:18Z");
    const launch = (seconds: number) => ({
      market: { audit: clean, launchedAt: at },
      graduatedAt: at + seconds * 1000,
    });
    expect(reason(launch(2))).toBe("bundled_launch");
    expect(reason(launch(4.9))).toBe("bundled_launch");
    expect(reason(launch(5))).toBeNull();
    expect(reason({ market: { audit: clean }, graduatedAt: at })).toBeNull();
  });
});

describe("mapJupiter curve start", () => {
  const raw = (launchpad: string) => ({
    id: "64tHAhLRANfe2YPiq4nRcsgpdP5zG9M7oigxhQ3Hpump",
    launchpad,
    createdAt: "2026-12-07T00:40:18Z",
  });
  it("reads pump.fun's createdAt as the curve start and ignores other launchpads'", () => {
    expect(mapJupiter(raw("pump.fun")).market.launchedAt).toBe(Date.parse("2026-12-07T00:40:18Z"));
    expect(mapJupiter(raw("raydium-launchlab")).market.launchedAt).toBeNull();
    expect(mapJupiter({ ...raw("pump.fun"), createdAt: "soon" }).market.launchedAt).toBeNull();
  });
});

describe("wallet and extension cuts", () => {
  const w = (o: Partial<Parameters<typeof walletReason>[0] & object> = {}) => ({
    checked: 25,
    linked: 0,
    cexFunded: 0,
    cexHolders: 25,
    fresh: 0,
    ...o,
  });

  it("cuts a Token-2022 trap extension and lists a plain one", () => {
    expect(reason({ mintExtensions: ["transferHook"] })).toBe("risky_extensions");
    expect(reason({ mintExtensions: ["permanentDelegate", "metadataPointer"] })).toBe("risky_extensions");
    expect(reason({ mintExtensions: ["transferFeeConfig", "metadataPointer"] })).toBeNull();
    expect(reason({ mintExtensions: null })).toBeNull();
  });

  it("cuts 20 of 25 linked, 21 of 25 exchange-funded and over 70% fresh, as the alert screen does", () => {
    expect(walletReason(w({ linked: 19 }))).toBeNull();
    expect(walletReason(w({ linked: 20 }))).toBe("linked_wallets");
    expect(walletReason(w({ cexFunded: 20 }))).toBeNull();
    expect(walletReason(w({ cexFunded: 21 }))).toBe("cex_funded");
    expect(walletReason(w({ fresh: 17 }))).toBeNull(); // 68%
    expect(walletReason(w({ fresh: 18 }))).toBe("fresh_wallets"); // 72%
  });

  it("scales the counts to fewer holders and waits for five", () => {
    // 20/25 on 10 read is 8/10
    expect(walletReason(w({ checked: 10, cexHolders: 10, linked: 8 }))).toBe("linked_wallets");
    expect(walletReason(w({ checked: 10, cexHolders: 10, linked: 7 }))).toBeNull();
    expect(walletReason(w({ checked: 4, cexHolders: 4, linked: 4, cexFunded: 4, fresh: 4 }))).toBeNull();
    expect(walletReason(null)).toBeNull();
  });

  it("reaches the cuts through a sample's readings", () => {
    expect(reason({ sample: { top1: 3, top10: 20, equalBags: false, wallets: w({ linked: 22 }) } })).toBe(
      "linked_wallets",
    );
  });
});
