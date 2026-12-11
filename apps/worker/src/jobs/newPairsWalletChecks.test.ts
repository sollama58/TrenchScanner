// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  newPairs,
  prisma,
  type EarliestActivityResult,
  type FunderActivityResult,
  type FunderResult,
  type HeliusClient,
  type MintExtensionsResult,
} from "@trenchscanner/core";
import { resetLinkedWallets } from "./linkedWallets.js";
import { resetMintExtensions } from "./mintExtensions.js";
import { createNewPairsWalletChecks, holderShares } from "./newPairsWalletChecks.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

const HOUR = 3_600_000;
const TAG = `npw${Date.now().toString(36)}`;
const addr = (tag: string) => `${TAG}${tag}`.padEnd(44, "1");
const FARM = addr("Farm"); // every top holder paid for by one wallet
const TRAP = addr("Trap"); // a mint with a transfer hook
const ALL = [FARM, TRAP];

describe("holderShares", () => {
  it("scales each wallet to the top ten's share, top 25 only", () => {
    const entries = Array.from({ length: 30 }, (_, i) => ({ rank: i + 1, wallet: `w${i}`, amount: 100n }));
    const shares = holderShares(entries, 20); // ten wallets of 100 are 20%: 2% each
    expect(shares).toHaveLength(25);
    expect(shares[0]).toEqual({ owner: "w0", pct: 2 });
    expect(holderShares(entries, null)).toEqual([]);
  });
});

describe.skipIf(!dbAvailable)("New Pairs wallet checks on the database", () => {
  const now = Date.now();
  const holders = Array.from({ length: 25 }, (_, i) => addr(`h${String.fromCharCode(65 + i)}`));
  const funder = addr("funder");

  const helius = {
    gtfaUsable: true,
    getFundersBatch: vi.fn(
      async (wallets: string[]) =>
        new Map<string, FunderResult>(
          wallets.map((x) => [
            x,
            { status: "found", funder, amountSol: 1, fundedAt: new Date(now - 48 * HOUR) },
          ]),
        ),
    ),
    getFunderActivityBatch: vi.fn(
      async (addresses: string[]) =>
        new Map<string, FunderActivityResult>(
          addresses.map((a) => [a, { status: "found", fullPageSpanMs: null }]),
        ),
    ),
    getEarliestActivityBatch: vi.fn(
      async (addresses: string[]) =>
        new Map<string, EarliestActivityResult>(
          addresses.map((a) => [
            a,
            {
              status: "found",
              earliestActivityAt: new Date(now - 30 * 24 * HOUR),
              lastActivityAt: new Date(now),
            },
          ]),
        ),
    ),
    getMintExtensionsBatch: vi.fn(
      async (mints: string[]) =>
        new Map<string, MintExtensionsResult>(
          mints.map((m) => [m, { status: "found", extensions: m === TRAP ? ["transferHook"] : [] }]),
        ),
    ),
    earliestActivityMethod: "getSignaturesForAddress",
  } as unknown as HeliusClient;

  const cleanup = async () => {
    await prisma.newPairToken.deleteMany({ where: { mint: { in: ALL } } });
    await prisma.walletFunder.deleteMany({ where: { wallet: { startsWith: TAG } } });
    await prisma.funderActivity.deleteMany({ where: { address: { startsWith: TAG } } });
    await prisma.walletActivityCache.deleteMany({ where: { address: { startsWith: TAG } } });
  };

  beforeAll(async () => {
    resetLinkedWallets();
    resetMintExtensions();
    await cleanup();
    for (const mint of ALL) {
      const token = await prisma.newPairToken.create({
        data: {
          mint,
          detector: "test",
          graduatedAt: new Date(now - 30 * HOUR),
          graduatedSource: "test",
          status: "active",
          score: 99,
          mcap: 50_000,
          holderCount: 400,
          scoredAt: new Date(now),
        },
      });
      await prisma.newPairHolderSample.create({
        data: {
          tokenId: token.id,
          takenAt: new Date(now - HOUR),
          top10Pct: 20,
          entries: {
            create: holders.map((wallet, i) => ({ rank: i + 1, wallet, amount: 1_000_000 })),
          },
        },
      });
    }
  });
  afterAll(async () => {
    if (dbAvailable) await cleanup();
  });

  it("reads the top 25 and the mint, stores the readings, and marks the coin for a rescore", async () => {
    const checks = createNewPairsWalletChecks({ helius, dailyCap: async () => 1_000_000, now: () => now });
    const tally = await checks.run();
    expect(tally.stopped).toBeNull();
    expect(tally.read).toBeGreaterThanOrEqual(2);

    const rows = await prisma.newPairToken.findMany({
      where: { mint: { in: ALL } },
      select: {
        mint: true,
        scoredAt: true,
        mintExtensions: true,
        samples: {
          select: {
            linkedCount: true,
            walletsChecked: true,
            cexFundedCount: true,
            freshCount: true,
            walletsReadAt: true,
          },
        },
      },
    });
    const by = Object.fromEntries(rows.map((r) => [r.mint, r]));
    expect(by[TRAP]?.mintExtensions).toEqual(["transferHook"]);
    expect(by[FARM]?.mintExtensions).toEqual([]);
    const s = by[FARM]?.samples[0];
    expect(s?.walletsReadAt).not.toBeNull();
    expect(s?.walletsChecked).toBe(25);
    expect(s?.linkedCount).toBe(25);
    expect(s?.cexFundedCount).toBe(0);
    expect(s?.freshCount).toBe(0);
    expect(by[FARM]?.scoredAt).toBeNull();

    // The cuts these readings make
    const sample = s && {
      walletsReadAt: s.walletsReadAt,
      walletsChecked: s.walletsChecked,
      linkedCount: s.linkedCount,
      cexFundedCount: s.cexFundedCount,
      cexFundedHolders: 25,
      freshCount: s.freshCount,
    };
    expect(
      newPairs.walletReason(
        newPairs.toScoreSample({
          takenAt: new Date(),
          top1Pct: 2,
          top10Pct: 20,
          top50Pct: null,
          devPct: null,
          holderCount: null,
          dustCount: null,
          retention12: null,
          equalBags: false,
          ...sample,
        }).wallets,
      ),
    ).toBe("linked_wallets");
    expect(
      newPairs.unlistedReason({ name: "x", market: null, sample: null, mintExtensions: ["transferHook"] }),
    ).toBe("risky_extensions");

    // Read once: the next run finds nothing to do
    const again = await checks.run();
    expect(again.candidates).toBe(0);
    expect(again.extensions).toBe(0);
  });

  it("starts nothing without room under the day's credits", async () => {
    const checks = createNewPairsWalletChecks({ helius, dailyCap: async () => 0, now: () => now });
    expect((await checks.run()).stopped).toBe("daily credit budget");
  });
});
