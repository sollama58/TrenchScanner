import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import {
  countCutFor,
  freshWalletShare,
  passesLocalRugScreen,
  passesWalletSafetyCuts,
  runRugScreen,
  SAFETY_COUNT_CUT_HOLDERS,
  SAFETY_MAX_FRESH_WALLET_PCT,
  SAFETY_MAX_LARGEST_HOLDER_PCT,
  SAFETY_REJECT_BLOCK_ZERO_HELD_PCT,
  SAFETY_REJECT_CEX_FUNDED_COUNT,
  SAFETY_REJECT_CEX_FUNDED_PCT,
  SAFETY_REJECT_EMPTY_WALLET_PCT,
  SAFETY_REJECT_LINKED_COUNT,
  SAFETY_REJECT_TOP10_HOLDER_PCT,
  walletSafetyCutsSql,
  blockZeroScreenPct,
} from "./rugScreen.js";
import type { OnChainProfile } from "../types.js";

const safeProfile: OnChainProfile = {
  mintAddress: "mint111",
  holderCount: 500,
  top10HolderPct: 25,
  devWalletPct: 3,
  mintAuthorityActive: false,
  freezeAuthorityActive: false,
  lpBurned: true,
  // Explicitly verified as NOT a Mayhem token. Deliberately not defaulted anywhere in the
  // production types either - an absent value means "unverified", which the screen rejects.
  isMayhemMode: false,
  // Read, and no Token-2022 extension at all (an absent list is unread, which the screen rejects).
  mintExtensions: [],
};

describe("runRugScreen", () => {
  it("passes a clean profile", () => {
    const result = runRugScreen(safeProfile);
    expect(result.passed).toBe(true);
    expect(result.reasons).toHaveLength(0);
  });

  it("rejects a mint whose Token-2022 extensions let the issuer take or freeze coins", () => {
    for (const trap of ["permanentDelegate", "transferHook", "pausableConfig", "nonTransferable"]) {
      const result = runRugScreen({
        ...safeProfile,
        mintExtensions: ["metadataPointer", "tokenMetadata", trap],
      });
      expect(result.passed).toBe(false);
      expect(result.reasons).toEqual([
        `token extensions let the issuer take or freeze holders' coins (${trap})`,
      ]);
    }
  });

  it("passes metadata and transfer-fee extensions", () => {
    expect(
      runRugScreen({
        ...safeProfile,
        mintExtensions: ["metadataPointer", "tokenMetadata", "transferFeeConfig"],
      }).passed,
    ).toBe(true);
  });

  it("fails closed on unread extensions, unless a local check failed or the coin is Mayhem", () => {
    const { mintExtensions: _unread, ...unread } = safeProfile;
    expect(runRugScreen(unread).reasons).toEqual(["token extensions not read - failing closed"]);
    expect(runRugScreen({ ...unread, lpBurned: false }).reasons.join(" ")).not.toMatch(/extensions/);
    expect(runRugScreen({ ...unread, isMayhemMode: true }).reasons.join(" ")).not.toMatch(/extensions/);
  });

  it("rejects a token with 20 or more of its top 25 holders linked, once measured", () => {
    const at = (n: number | undefined) =>
      runRugScreen({ ...safeProfile, linkedWalletCount: n, linkedWalletsChecked: 25 });
    expect(at(20).passed).toBe(false);
    expect(at(20).reasons[0]).toMatch(/20 of the 25 top holders are linked/);
    expect(at(19).passed).toBe(true);
    expect(at(undefined).passed).toBe(true);
  });

  it("rejects a token with 21 or more of its top 25 holders funded from an exchange, once measured", () => {
    const at = (n: number | undefined) =>
      runRugScreen({ ...safeProfile, cexFundedCount: n, cexFundedHolders: 25 });
    expect(at(21).passed).toBe(false);
    expect(at(21).reasons[0]).toMatch(/21 of the 25 top holders were funded from an exchange \(21 or more\)/);
    expect(at(20).passed).toBe(true);
    expect(at(undefined).passed).toBe(true);
  });

  it("cuts a reading over fewer than 25 holders at the same share, rounded up", () => {
    expect(countCutFor(20, 25)).toBe(20);
    expect(countCutFor(20, 30)).toBe(20);
    expect(countCutFor(20, 19)).toBe(16);
    expect(countCutFor(21, 20)).toBe(17);
    expect(countCutFor(20, undefined)).toBe(20);
    // Under SAFETY_COUNT_CUT_MIN_HOLDERS read, no count cut fires: 21/25 scaled to one holder read
    // was 1/1 (owner decision 2026-11-02, audit SW-3).
    expect(countCutFor(21, 1)).toBe(Number.POSITIVE_INFINITY);
    expect(countCutFor(20, 4)).toBe(Number.POSITIVE_INFINITY);
    expect(countCutFor(21, 5)).toBe(5);
    const linked = (n: number) =>
      runRugScreen({ ...safeProfile, linkedWalletCount: n, linkedWalletsChecked: 19 });
    expect(linked(16).passed).toBe(false);
    expect(linked(16).reasons[0]).toMatch(/16 of the 19 top holders are linked \(16 or more\)/);
    expect(linked(15).passed).toBe(true);
    const cex = (n: number) => runRugScreen({ ...safeProfile, cexFundedCount: n, cexFundedHolders: 20 });
    expect(cex(17).passed).toBe(false);
    expect(cex(16).passed).toBe(true);
  });

  it("rejects a token whose top-10 holders are over 70% fresh wallets, and only once measured", () => {
    expect(runRugScreen({ ...safeProfile, freshTop10WalletPct: 80 }).passed).toBe(false);
    expect(runRugScreen({ ...safeProfile, freshTop10WalletPct: 80 }).reasons[0]).toMatch(/fresh wallets/);
    expect(runRugScreen({ ...safeProfile, freshTop10WalletPct: 70 }).passed).toBe(true);
    expect(runRugScreen({ ...safeProfile, freshTop10WalletPct: undefined }).passed).toBe(true);
  });

  it("reads Fresh over the top 25 when counted: 18 of 25 rejects, 17 passes, over the top-10 share", () => {
    const at = (count: number, of = 25) =>
      runRugScreen({
        ...safeProfile,
        freshTop10WalletPct: 0,
        freshTopHolderCount: count,
        freshTopHoldersChecked: of,
      });
    expect(at(18).passed).toBe(false);
    expect(at(18).reasons[0]).toBe("18 of the 25 top holders are fresh wallets (over 70%)");
    expect(at(17).passed).toBe(true);
    // A shorter list keeps the share: 15 of 21 is 71%.
    expect(at(15, 21).passed).toBe(false);
    expect(at(14, 21).passed).toBe(true);
    // The top-25 count wins over a top-10 share that would reject.
    expect(
      runRugScreen({
        ...safeProfile,
        freshTop10WalletPct: 80,
        freshTopHolderCount: 10,
        freshTopHoldersChecked: 25,
      }).passed,
    ).toBe(true);
  });

  it("freshWalletShare: the top-25 count as a share, else the top-10 share, else unknown", () => {
    expect(
      freshWalletShare({ freshTopHolderCount: 8, freshTopHoldersChecked: 25, freshTop10WalletPct: 0 }),
    ).toBe(32);
    expect(
      freshWalletShare({ freshTopHolderCount: 8, freshTopHoldersChecked: 0, freshTop10WalletPct: 40 }),
    ).toBe(40);
    expect(freshWalletShare({ freshTopHolderCount: null, freshTop10WalletPct: 30 })).toBe(30);
    expect(freshWalletShare({})).toBeUndefined();
  });

  it("rejects a token whose top-10 holders are 80% or more empty wallets, and only once measured", () => {
    expect(runRugScreen({ ...safeProfile, emptyTop10WalletPct: 90 }).passed).toBe(false);
    expect(runRugScreen({ ...safeProfile, emptyTop10WalletPct: 80 }).passed).toBe(false);
    expect(runRugScreen({ ...safeProfile, emptyTop10WalletPct: 80 }).reasons[0]).toMatch(/empty wallets/);
    expect(runRugScreen({ ...safeProfile, emptyTop10WalletPct: 77.78 }).passed).toBe(true);
    expect(runRugScreen({ ...safeProfile, emptyTop10WalletPct: 70 }).passed).toBe(true);
    expect(runRugScreen({ ...safeProfile, emptyTop10WalletPct: undefined }).passed).toBe(true);
  });

  it("rejects a graduated token whose curve filled under 5s after launch, and only once measured", () => {
    const instant = runRugScreen({ ...safeProfile, preBondSeconds: 0 });
    expect(instant.passed).toBe(false);
    expect(instant.reasons[0]).toMatch(/bonding curve filled 0s after launch \(under 5s\)/);
    expect(runRugScreen({ ...safeProfile, preBondSeconds: 4.5 }).passed).toBe(false);
    expect(runRugScreen({ ...safeProfile, preBondSeconds: 5 }).passed).toBe(true);
    expect(runRugScreen({ ...safeProfile, preBondSeconds: undefined }).passed).toBe(true);
  });

  it("applies the configured pre-bond floor, and none at 0", () => {
    expect(runRugScreen({ ...safeProfile, preBondSeconds: 20, minPreBondSeconds: 30 }).passed).toBe(false);
    expect(runRugScreen({ ...safeProfile, preBondSeconds: 0, minPreBondSeconds: 0 }).passed).toBe(true);
  });

  it("fails closed when no profile is available", () => {
    const result = runRugScreen(null);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toMatch(/unavailable/);
  });

  it("fails on active mint authority", () => {
    const result = runRugScreen({ ...safeProfile, mintAuthorityActive: true });
    expect(result.passed).toBe(false);
    expect(result.reasons.some((r) => r.includes("mint authority"))).toBe(true);
  });

  it("fails on active freeze authority", () => {
    const result = runRugScreen({ ...safeProfile, freezeAuthorityActive: true });
    expect(result.passed).toBe(false);
    expect(result.reasons.some((r) => r.includes("freeze authority"))).toBe(true);
  });

  it("fails when liquidity is not burned/locked", () => {
    const result = runRugScreen({ ...safeProfile, lpBurned: false });
    expect(result.passed).toBe(false);
    expect(result.reasons.some((r) => r.includes("liquidity"))).toBe(true);
  });

  it("rejects a token whose top-10 holders own 40% or more of supply, and only once measured", () => {
    const concentrated = runRugScreen({ ...safeProfile, top10HolderPct: 40 });
    expect(concentrated.passed).toBe(false);
    expect(concentrated.reasons).toEqual(["top-10 holders own 40% of supply (40% or more)"]);
    expect(runRugScreen({ ...safeProfile, top10HolderPct: 95 }).passed).toBe(false);
    expect(runRugScreen({ ...safeProfile, top10HolderPct: 39.9 }).passed).toBe(true);
  });

  it("rejects a token whose largest holder owns over 10% of supply, and only once measured", () => {
    const whale = runRugScreen({ ...safeProfile, largestHolderPct: 12.34 });
    expect(whale.passed).toBe(false);
    expect(whale.reasons).toEqual(["largest holder owns 12.3% of supply (over 10%)"]);
    expect(runRugScreen({ ...safeProfile, largestHolderPct: 10 }).passed).toBe(true);
    expect(runRugScreen({ ...safeProfile, largestHolderPct: undefined }).passed).toBe(true);
  });

  // Dev wallet %, RugCheck's risk score, and its named risk flags used to be hard-gated here
  // too - they're now opt-in UserFilter criteria instead (see matchFilters.test.ts), so a profile
  // that would have failed on any of those alone now passes the automatic screen. Top-10
  // concentration is the same below SAFETY_REJECT_TOP10_HOLDER_PCT.

  // An unread holder list is not an unknown concentration to let through: none of the holder
  // checks could run (user report 2026-10-20, a rug passing with every holder check unread).
  it("fails closed when the top holders weren't read", () => {
    const result = runRugScreen({
      ...safeProfile,
      top10HolderPct: undefined,
      largestHolderPct: undefined,
      top10HolderAddresses: undefined,
    });
    expect(result.passed).toBe(false);
    expect(result.reasons).toEqual(["top holders not read - failing closed"]);
  });

  it("names only the local failure when holders went unread behind it", () => {
    const result = runRugScreen({ ...safeProfile, top10HolderPct: undefined, lpBurned: false });
    expect(result.reasons).toEqual(["liquidity not burned/locked (LP can be pulled)"]);
  });

  it("passes despite a large dev wallet - that's now opt-in, not automatic", () => {
    const result = runRugScreen({ ...safeProfile, devWalletPct: 90 });
    expect(result.passed).toBe(true);
  });

  it("passes despite a high RugCheck risk score - that's now opt-in, not automatic", () => {
    const result = runRugScreen({ ...safeProfile, riskScore: 100 });
    expect(result.passed).toBe(true);
  });

  it("passes despite a critical risk flag - that's now opt-in, not automatic", () => {
    const result = runRugScreen({ ...safeProfile, riskFlags: ["Creator history of rugged tokens"] });
    expect(result.passed).toBe(true);
  });
});

describe("runRugScreen - Pump.fun Mayhem Mode", () => {
  it("fails a Mayhem Mode token", () => {
    const result = runRugScreen({ ...safeProfile, isMayhemMode: true });
    expect(result.passed).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/Mayhem Mode/i);
  });

  it("fails closed when Mayhem status is unverified, rather than assuming it's clean", () => {
    const { isMayhemMode: _omitted, ...unverified } = safeProfile;
    const result = runRugScreen(unverified);
    expect(result.passed).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/unverified/i);
  });

  it("doesn't call Mayhem unverified on a coin a local check already rejected (it was never looked up)", () => {
    const { isMayhemMode: _omitted, ...unchecked } = safeProfile;
    const result = runRugScreen({ ...unchecked, lpBurned: false });
    expect(result.passed).toBe(false);
    expect(result.reasons.join(" ")).not.toMatch(/Mayhem/i);
    // A known Mayhem coin still says so alongside the local reason.
    expect(runRugScreen({ ...safeProfile, lpBurned: false, isMayhemMode: true }).reasons.join(" ")).toMatch(
      /Mayhem Mode token/,
    );
  });

  it("rejects a Mayhem token that is otherwise completely clean", () => {
    // The whole point: these tokens look great on every other axis precisely because their
    // volume and holder activity are manufactured by Pump.fun's AI agents.
    const result = runRugScreen({
      ...safeProfile,
      isMayhemMode: true,
      top10HolderPct: 5,
      devWalletPct: 0,
      riskScore: 0,
      riskFlags: [],
    });
    expect(result.passed).toBe(false);
    expect(result.reasons).toHaveLength(1);
  });

  it("reports Mayhem alongside any other failures rather than short-circuiting", () => {
    const result = runRugScreen({ ...safeProfile, isMayhemMode: true, lpBurned: false });
    expect(result.passed).toBe(false);
    expect(result.reasons).toHaveLength(2);
  });
});

describe("passesLocalRugScreen", () => {
  it("passes on the free conditions alone, without waiting on the Mayhem lookup", () => {
    // The whole point: this answers "is this mint worth spending an RPC call on?" before the one
    // screen condition that costs one has been resolved.
    const { isMayhemMode: _unverified, ...unchecked } = safeProfile;
    expect(passesLocalRugScreen(unchecked)).toBe(true);
    expect(runRugScreen(unchecked).passed).toBe(false); // ...but it is NOT admitted unverified
  });

  it.each([
    ["mint authority active", { mintAuthorityActive: true }],
    ["freeze authority active", { freezeAuthorityActive: true }],
    ["LP not burned", { lpBurned: false }],
  ] as const)("rejects on %s, so no Mayhem call is ever spent on it", (_label, overrides) => {
    expect(passesLocalRugScreen({ ...safeProfile, ...overrides })).toBe(false);
  });

  it("fails closed with no profile at all, same as the full screen", () => {
    expect(passesLocalRugScreen(null)).toBe(false);
    expect(passesLocalRugScreen(undefined)).toBe(false);
  });

  it("ignores Mayhem status entirely - that is the full screen's job", () => {
    expect(passesLocalRugScreen({ ...safeProfile, isMayhemMode: true })).toBe(true);
    expect(runRugScreen({ ...safeProfile, isMayhemMode: true }).passed).toBe(false);
  });
});

describe("passesWalletSafetyCuts", () => {
  it("applies today's wallet cuts to a banked row's stored features", () => {
    expect(passesWalletSafetyCuts({ emptyTop10WalletPct: 90, freshTop10WalletPct: 0 })).toBe(false);
    expect(passesWalletSafetyCuts({ emptyTop10WalletPct: 80 })).toBe(false);
    expect(passesWalletSafetyCuts({ cexFundedPct: 85 })).toBe(false);
    expect(passesWalletSafetyCuts({ cexFundedPct: 80 })).toBe(true);
    expect(passesWalletSafetyCuts({ linkedWalletCount: 20 })).toBe(false);
    expect(passesWalletSafetyCuts({ linkedWalletCount: 19 })).toBe(true);
    expect(passesWalletSafetyCuts({ linkedWalletCount: 16, linkedWalletsChecked: 19 })).toBe(false);
    expect(passesWalletSafetyCuts({ linkedWalletCount: 15, linkedWalletsChecked: 19 })).toBe(true);
    // The count where the row banked it, over the share.
    expect(passesWalletSafetyCuts({ cexFundedCount: 21, cexFundedHolders: 25, cexFundedPct: 84 })).toBe(
      false,
    );
    expect(passesWalletSafetyCuts({ cexFundedCount: 20, cexFundedHolders: 25, cexFundedPct: 80 })).toBe(true);
    expect(passesWalletSafetyCuts({ cexFundedCount: 16, cexFundedHolders: 18, cexFundedPct: 88.9 })).toBe(
      false,
    );
    expect(passesWalletSafetyCuts({ cexFundedCount: 15, cexFundedHolders: 18, cexFundedPct: 83.3 })).toBe(
      true,
    );
    expect(passesWalletSafetyCuts({ largestHolderPct: 10.5 })).toBe(false);
    expect(passesWalletSafetyCuts({ largestHolderPct: 10 })).toBe(true);
    expect(passesWalletSafetyCuts({ freshTop10WalletPct: 80 })).toBe(false);
    expect(
      passesWalletSafetyCuts({ freshTop10WalletPct: 0, freshTopHolderCount: 18, freshTopHoldersChecked: 25 }),
    ).toBe(false);
    expect(
      passesWalletSafetyCuts({
        freshTop10WalletPct: 80,
        freshTopHolderCount: 17,
        freshTopHoldersChecked: 25,
      }),
    ).toBe(true);
    expect(passesWalletSafetyCuts({ emptyTop10WalletPct: 70, freshTop10WalletPct: 70 })).toBe(true);
    // No cut on the first-buyer share since 2026-10-22; Block 0 held at 10% or more instead.
    expect(passesWalletSafetyCuts({ sniperTop10WalletPct: 100 })).toBe(true);
    expect(passesWalletSafetyCuts({ blockZeroHeldPct: 10 })).toBe(false);
    expect(passesWalletSafetyCuts({ blockZeroHeldPct: 9.9 })).toBe(true);
    expect(passesWalletSafetyCuts({ top10HolderPct: 40 })).toBe(false);
    expect(passesWalletSafetyCuts({ top10HolderPct: 35 })).toBe(true);
  });

  it("rejects a live token when block zero's wallets hold 10% of the supply or more", () => {
    const sniped = runRugScreen({ ...safeProfile, blockZeroHeldPct: 12.34 });
    expect(sniped.passed).toBe(false);
    expect(sniped.reasons).toEqual(["block-zero snipers hold 12.3% of supply (10% or more)"]);
    expect(runRugScreen({ ...safeProfile, blockZeroHeldPct: 9.99 }).passed).toBe(true);
    expect(runRugScreen({ ...safeProfile, blockZeroHeldPct: undefined }).passed).toBe(true);
    // The first-buyer share no longer cuts (user decision 2026-10-22).
    expect(runRugScreen({ ...safeProfile, sniperTop10WalletPct: 100 }).passed).toBe(true);
  });

  // User report 2026-12-10 (67mas): block zero's wallets bought 35% and held 0% at the alert, one
  // having washed its 15.2% to three fresh wallets in one slot that still held 11.6%.
  it("counts the washed bundle's holdings toward the Block 0 cut", () => {
    const washed = runRugScreen({ ...safeProfile, blockZeroHeldPct: 0, washHeldPct: 11.56 });
    expect(washed.passed).toBe(false);
    expect(washed.reasons).toEqual([
      "block-zero snipers and their washed bundle hold 11.6% of supply (10% or more)",
    ]);
    expect(runRugScreen({ ...safeProfile, blockZeroHeldPct: 6, washHeldPct: 4 }).passed).toBe(false);
    expect(runRugScreen({ ...safeProfile, blockZeroHeldPct: 6, washHeldPct: 3.9 }).passed).toBe(true);
    // No wash read yet: Block 0 alone, as before.
    expect(runRugScreen({ ...safeProfile, blockZeroHeldPct: 9.9, washHeldPct: undefined }).passed).toBe(true);
    // Block 0 unread: unknown, whatever the wash reads (the decision waits on Block 0 itself).
    expect(runRugScreen({ ...safeProfile, blockZeroHeldPct: undefined, washHeldPct: 50 }).passed).toBe(true);
    expect(blockZeroScreenPct(2, 8)).toBe(10);
    expect(blockZeroScreenPct(2, null)).toBe(2);
    expect(blockZeroScreenPct(undefined, 8)).toBeNull();
    // Banked rows carry it under its rule-2 name.
    expect(passesWalletSafetyCuts({ blockZeroHeldPct: 0, washHeldPct2: 11.6 })).toBe(false);
    expect(passesWalletSafetyCuts({ blockZeroHeldPct: 5, washHeldPct2: 4.9 })).toBe(true);
    expect(passesWalletSafetyCuts({ blockZeroHeldPct: null, washHeldPct2: 40 })).toBe(true);
  });

  it("keeps a row whose wallet checks were never measured", () => {
    expect(passesWalletSafetyCuts({})).toBe(true);
    expect(passesWalletSafetyCuts({ emptyTop10WalletPct: null, freshTop10WalletPct: null })).toBe(true);
    expect(passesWalletSafetyCuts({ top10HolderPct: null })).toBe(true);
  });
});

/** CI provisions Postgres; this skips rather than fails on a machine without a database. */
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

type Features = Record<string, number | null>;

/**
 * Feature rows on every side of every wallet cut: just under, on and just over each share cut,
 * each count cut on 1 to 26 holders read (and unread), null and absent readings, and a seeded mix
 * of all of them at once.
 */
function parityRows(): Features[] {
  const rows: Features[] = [{}];
  const around = (cut: number) => [cut - 0.1, cut - 1e-9, cut, cut + 1e-9, cut + 0.1, 0, 100];
  const shares: [string, number][] = [
    ["emptyTop10WalletPct", SAFETY_REJECT_EMPTY_WALLET_PCT],
    ["freshTop10WalletPct", SAFETY_MAX_FRESH_WALLET_PCT],
    ["blockZeroHeldPct", SAFETY_REJECT_BLOCK_ZERO_HELD_PCT],
    ["washHeldPct2", SAFETY_REJECT_BLOCK_ZERO_HELD_PCT],
    ["top10HolderPct", SAFETY_REJECT_TOP10_HOLDER_PCT],
    ["cexFundedPct", SAFETY_REJECT_CEX_FUNDED_PCT],
    ["largestHolderPct", SAFETY_MAX_LARGEST_HOLDER_PCT],
  ];
  for (const [name, cut] of shares) {
    rows.push({ [name]: null });
    for (const v of around(cut)) rows.push({ [name]: v });
  }
  // The count cuts, on the share of the holders read (countCutFor), and the fresh count over 25.
  const counts: [string, string, number][] = [
    ["linkedWalletCount", "linkedWalletsChecked", SAFETY_REJECT_LINKED_COUNT],
    ["cexFundedCount", "cexFundedHolders", SAFETY_REJECT_CEX_FUNDED_COUNT],
    ["freshTopHolderCount", "freshTopHoldersChecked", Math.floor((SAFETY_MAX_FRESH_WALLET_PCT * 25) / 100)],
  ];
  for (const [count, checked, cut] of counts) {
    for (const of of [null, -1, 0, 1, 2, 4, 5, 10, 19, 20, 24, SAFETY_COUNT_CUT_HOLDERS, 26]) {
      const at = countCutFor(cut, of);
      // Under the floor the cut is Infinity (no JSON number): every count must pass.
      const ns = Number.isFinite(at) ? [0, at - 1, at, at + 1] : [0, 1, of ?? 0, 25];
      for (const n of ns) rows.push({ [count]: n, [checked]: of });
    }
    rows.push({ [count]: null, [checked]: 25 });
  }
  // The exchange-funded count over its share, and the fresh count over the top-10 share.
  rows.push(
    { cexFundedCount: 20, cexFundedHolders: 25, cexFundedPct: 90 },
    { cexFundedCount: 21, cexFundedHolders: 25, cexFundedPct: 10 },
    { cexFundedCount: null, cexFundedHolders: 25, cexFundedPct: 90 },
    { freshTopHolderCount: 17, freshTopHoldersChecked: 25, freshTop10WalletPct: 90 },
    { freshTopHolderCount: 18, freshTopHoldersChecked: 25, freshTop10WalletPct: 0 },
    { freshTopHolderCount: 18, freshTopHoldersChecked: 0, freshTop10WalletPct: 60 },
    { freshTopHolderCount: 18, freshTopHoldersChecked: 0, freshTop10WalletPct: 80 },
    // Block 0 with the washed bundle's holdings (blockZeroScreenPct): the sum against the cut.
    { blockZeroHeldPct: 0, washHeldPct2: 11.6 },
    { blockZeroHeldPct: 6, washHeldPct2: 4 },
    { blockZeroHeldPct: 6, washHeldPct2: 3.9 },
    { blockZeroHeldPct: 9.9, washHeldPct2: null },
    { blockZeroHeldPct: null, washHeldPct2: 40 },
  );
  // Every field at once, seeded so a failure reproduces.
  let seed = 7;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const fields = [
    ...shares.map(([name, cut]) => [name, () => cut + (rand() - 0.5) * 20] as const),
    ...counts.flatMap(([count, checked]) => [
      [count, () => Math.floor(rand() * 26)] as const,
      [checked, () => Math.floor(rand() * 28) - 1] as const,
    ]),
  ];
  for (let i = 0; i < 400; i++) {
    const row: Features = {};
    for (const [name, value] of fields) if (rand() < 0.7) row[name] = rand() < 0.1 ? null : value();
    rows.push(row);
  }
  return rows;
}

// The reports' "passed the pre-checks" (Lighthouse, market bar, learning curve, market rows) read
// walletSafetyCutsSql, and training reads passesWalletSafetyCuts: a cut moved in one alone would
// leave the reports describing another screen (audit 2026-10-27, CH-2).
describe.skipIf(!dbAvailable)("walletSafetyCutsSql", () => {
  it("passes exactly the rows passesWalletSafetyCuts passes", async () => {
    const rows = parityRows();
    const sql = await prisma.$queryRaw<{ i: bigint; passed: boolean }[]>`
      SELECT t.i, (${walletSafetyCutsSql()}) AS passed
      FROM jsonb_array_elements(${JSON.stringify(rows)}::jsonb) WITH ORDINALITY AS t("features", i)
      ORDER BY t.i`;
    expect(sql).toHaveLength(rows.length);
    const differ = rows.flatMap((row, k) =>
      sql[k]!.passed === passesWalletSafetyCuts(row) ? [] : [{ row, sql: sql[k]!.passed }],
    );
    expect(differ).toEqual([]);
    // The grid reaches both verdicts on every cut.
    expect(sql.filter((r) => r.passed).length).toBeGreaterThan(50);
    expect(sql.filter((r) => !r.passed).length).toBeGreaterThan(50);
  });

  it("reads an aliased features column", async () => {
    const [row] = await prisma.$queryRaw<{ passed: boolean }[]>`
      SELECT (${walletSafetyCutsSql(Prisma.raw('co."f"'))}) AS passed
      FROM (SELECT '{"top10HolderPct": 40}'::jsonb AS "f") co`;
    expect(row?.passed).toBe(false);
  });
});
