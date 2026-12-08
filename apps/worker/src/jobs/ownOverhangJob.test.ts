// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  prisma,
  pumpCurveAddressOf,
  pumpSwapPoolOf,
  type ChainTx,
  type PoolVaults,
} from "@trenchscanner/core";
import { dueMinute, resetOwnOverhang, runOwnOverhangJob, type OwnOverhangReader } from "./ownOverhangJob.js";

const MIN = 60_000;
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
// A clock of its own, days ahead: no other suite's calls fall inside this one's windows.
const NOW = Date.now() + 20 * 24 * 60 * MIN;
const MINT = "BCJWFXH82m1jchudMLQkmcYo9RrMgz81s4gow5Nhpump";
const CURVE = pumpCurveAddressOf(MINT)!;
const ALICE = "u6PJ8DtQuPFnfmwHbGFULQ4u4EgjDiyYKjVEsynXq2w";
const SIDE = "9PHm2cYU8DhwBrbRsqqAjhW9uXVrNR1RaLsvo9oGVeaq";
const DEV = "28RWPC6XPxSxUVjd27KiNRtcHVxKtd6cjms7eBcxiqdV";

const bal = (accountIndex: number, owner: string, tokens: number) => ({
  accountIndex,
  mint: MINT,
  owner,
  uiTokenAmount: { amount: String(tokens * 1e6), decimals: 6 },
});
/** `who` buys `tokens` from the curve for `sol`, `secondsAgo` before the suite's clock. */
const buy = (signature: string, who: string, tokens: number, sol: number, secondsAgo: number): ChainTx => ({
  blockTime: NOW / 1000 - secondsAgo,
  transaction: { signatures: [signature], message: { accountKeys: [who, `${who}-ata`, "curve-ata"] } },
  meta: {
    err: null,
    preTokenBalances: [bal(2, CURVE, 900_000_000)],
    postTokenBalances: [bal(2, CURVE, 900_000_000 - tokens), bal(1, who, tokens)],
    preBalances: [10e9, 0, 0],
    postBalances: [10e9 - sol * 1e9, 0, 0],
  },
});
const TXS: Record<string, ChainTx> = {
  devBuy: buy("devBuy", DEV, 100_000_000, 1, 300),
  aliceBuy: buy("aliceBuy", ALICE, 100_000_000, 2, 200),
  // The dev sends half its bag to a side wallet: no SOL beside it.
  split: {
    blockTime: NOW / 1000 - 100,
    transaction: { signatures: ["split"], message: { accountKeys: [DEV, `${DEV}-ata`, `${SIDE}-ata`] } },
    meta: {
      err: null,
      preTokenBalances: [bal(1, DEV, 100_000_000)],
      postTokenBalances: [bal(1, DEV, 50_000_000), bal(2, SIDE, 50_000_000)],
      preBalances: [9e9, 0, 0],
      postBalances: [9e9, 0, 0],
    },
  },
};
const SIGNATURES: Record<string, string[]> = {
  [`${ALICE}-ata`]: ["aliceBuy"],
  [`${SIDE}-ata`]: ["split"],
  [`${DEV}-ata`]: ["split", "devBuy"],
};

function fakeReader() {
  return {
    getTopHoldersBatch: vi.fn(() =>
      Promise.resolve(
        new Map([
          [
            MINT,
            {
              status: "found" as const,
              supply: String(1_000_000_000 * 1e6),
              holders: [
                { owner: ALICE, pct: 10, accounts: [`${ALICE}-ata`] },
                { owner: SIDE, pct: 5, accounts: [`${SIDE}-ata`] },
              ],
            },
          ],
        ]),
      ),
    ),
    // 4 SOL in the curve; 40 virtual SOL against 800M virtual tokens is 0.00000005 SOL a token.
    getCurveStatesBatch: vi.fn(() =>
      Promise.resolve(
        new Map([
          [
            CURVE,
            {
              virtualToken: 800_000_000 * 1e6,
              virtualQuote: 40e9,
              realQuote: 4e9,
              complete: false,
              quoteIsSol: true,
            },
          ],
        ]),
      ),
    ),
    getAccountSignaturesBatch: vi.fn((reads: readonly { address: string; until?: string | null }[]) =>
      Promise.resolve(
        new Map(
          reads.map((r) => [
            r.address,
            {
              status: "found" as const,
              full: false,
              signatures: (SIGNATURES[r.address] ?? []).map((signature) => ({
                signature,
                ok: true,
                atMs: NOW,
              })),
            },
          ]),
        ),
      ),
    ),
    getTransactionsBatch: vi.fn((signatures: readonly string[]) =>
      Promise.resolve(new Map(signatures.map((s) => [s, TXS[s] ?? null]))),
    ),
    getPoolVaultsBatch: vi.fn((pools: ReadonlyMap<string, unknown>) =>
      Promise.resolve(
        new Map<string, PoolVaults | null | "failed">(
          [...pools.keys()].map((pool) => [
            pool,
            { base: "vault-base", quote: "vault-quote", virtualQuote: 1e9 },
          ]),
        ),
      ),
    ),
    getTokenAmountsBatch: vi.fn(() =>
      Promise.resolve(
        new Map<string, number | null | "failed">([
          ["vault-base", 200_000_000 * 1e6],
          ["vault-quote", 19e9],
        ]),
      ),
    ),
  } satisfies OwnOverhangReader;
}

describe("dueMinute", () => {
  it("answers the latest scheduled minute, unless it is too late for it", () => {
    expect(dueMinute(-1)).toBeNull();
    expect(dueMinute(10_000)).toBe(0);
    expect(dueMinute(MIN + 5_000)).toBe(1);
    expect(dueMinute(5 * MIN + 80_000)).toBe(5);
    // Nothing is scheduled at minute 6, and minute 5's reading is no longer minute 5's.
    expect(dueMinute(6 * MIN + 40_000)).toBeNull();
    expect(dueMinute(15 * MIN + 30_000)).toBe(15);
    expect(dueMinute(18 * MIN)).toBeNull();
  });
});

describe.skipIf(!dbAvailable)("runOwnOverhangJob", () => {
  beforeEach(async () => {
    resetOwnOverhang();
    await prisma.ownOverhangReading.deleteMany({ where: { mintAddress: MINT } });
    await prisma.token.deleteMany({ where: { mintAddress: MINT } });
    const token = await prisma.token.create({ data: { mintAddress: MINT, symbol: "OWN" } });
    await prisma.curatedAlert.create({
      data: {
        tokenId: token.id,
        source: "test",
        confidence: 70,
        anchorPriceUsd: 0.00003,
        anchorMcapUsd: 30_000,
        createdAt: new Date(NOW - 10_000),
      },
    });
  });
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.ownOverhangReading.deleteMany({ where: { mintAddress: MINT } });
    await prisma.token.deleteMany({ where: { mintAddress: MINT } });
  });
  const rows = () =>
    prisma.ownOverhangReading.findMany({ where: { mintAddress: MINT }, orderBy: { minute: "asc" } });

  it("idles without a budget or a reader", async () => {
    const reader = fakeReader();
    await expect(runOwnOverhangJob({ reader, dailyCredits: 0, now: () => NOW })).resolves.toMatchObject({
      enabled: false,
      read: 0,
    });
    await expect(
      runOwnOverhangJob({ reader: null, dailyCredits: 500, now: () => NOW }),
    ).resolves.toMatchObject({
      enabled: false,
    });
    expect(reader.getTopHoldersBatch).not.toHaveBeenCalled();
  });

  it("costs each holder from its own history, a transferred bag at the sender's cost", async () => {
    const reader = fakeReader();
    const result = await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW });
    // Holders and curve (2), two holder accounts (2), their two transactions (2), then the dev's
    // account (1) and its buy (1).
    expect(result).toMatchObject({ enabled: true, read: 1, failed: 0, credits: 8, creditsToday: 8 });
    const [row] = await rows();
    expect(row).toMatchObject({
      minute: 0,
      holdersRead: 2,
      holdersCosted: 2,
      holdersInProfit: 2,
      heldTokens: 150_000_000,
      costedTokens: 150_000_000,
      inheritedTokens: 50_000_000,
      unknownTokens: 0,
      liquiditySol: 4,
      market: "curve",
      credits: 8,
    });
    expect(row!.priceSol).toBeCloseTo(0.00000005, 12);
    // Alice: 100M worth 5 SOL, bought for 2. The side wallet: 50M worth 2.5, at the dev's 0.5.
    expect(row!.unsoldSol).toBeCloseTo(3 + 2);
    expect(row!.overhang).toBeCloseTo(5 / 4);
    expect(row!.wallets).toEqual([
      { a: ALICE, h: 100_000_000, c: 100_000_000, s: 2 },
      { a: SIDE, h: 50_000_000, c: 50_000_000, s: 0.5, i: 50_000_000 },
    ]);

    // The same minute again: nothing to do.
    await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW });
    expect(await rows()).toHaveLength(1);
  });

  it("prices a graduated coin on its pool, and leaves the pool out of the holders", async () => {
    const reader = fakeReader();
    const graduated = { virtualToken: 0, virtualQuote: 0, realQuote: 0, complete: true, quoteIsSol: true };
    reader.getCurveStatesBatch.mockImplementation(() => Promise.resolve(new Map([[CURVE, graduated]])));
    const pool = pumpSwapPoolOf(MINT)!;
    reader.getTopHoldersBatch.mockImplementation(() =>
      Promise.resolve(
        new Map([
          [
            MINT,
            {
              status: "found" as const,
              supply: String(1_000_000_000 * 1e6),
              holders: [
                { owner: pool, pct: 20, accounts: ["vault-base"] },
                { owner: ALICE, pct: 10, accounts: [`${ALICE}-ata`] },
              ],
            },
          ],
        ]),
      ),
    );
    const first = await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW });
    // Holders and curve (2), the pool and its vaults (2), Alice's account and her buy (2).
    expect(first).toMatchObject({ read: 1, failed: 0, credits: 6 });
    const [row] = await rows();
    // 19 SOL in the vault and 1 virtual over 200M tokens: 0.0000001 SOL a token, 20 SOL behind it.
    expect(row).toMatchObject({ market: "pool", holdersRead: 1, liquiditySol: 20, heldTokens: 100_000_000 });
    expect(row!.priceSol).toBeCloseTo(0.0000001, 12);
    // Alice: 100M worth 10 SOL, bought for 2.
    expect(row!.overhang).toBeCloseTo(8 / 20);

    // A minute on, nothing moved: the holders and the vaults' balances, no curve and no pool.
    const second = await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW + MIN });
    expect(second).toMatchObject({ read: 1, credits: 2 });
    expect(reader.getCurveStatesBatch).toHaveBeenCalledTimes(1);
    expect(reader.getPoolVaultsBatch).toHaveBeenCalledTimes(1);
  });

  it("says why a coin-quoted curve has no ratio", async () => {
    const reader = fakeReader();
    const quoted = {
      virtualToken: 1e15,
      virtualQuote: 7e6,
      realQuote: 1e3,
      complete: false,
      quoteIsSol: false,
    };
    reader.getCurveStatesBatch.mockImplementation(() => Promise.resolve(new Map([[CURVE, quoted]])));
    await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW });
    const [row] = await rows();
    expect(row).toMatchObject({ market: "quote-coin", priceSol: null, liquiditySol: null, overhang: null });
    expect(reader.getPoolVaultsBatch).not.toHaveBeenCalled();
  });

  it("re-reads a coin whose holders have not moved for two calls", async () => {
    const reader = fakeReader();
    await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW });
    const later = await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW + MIN });
    expect(later).toMatchObject({ read: 1, credits: 2, creditsToday: 10 });
    const [, second] = await rows();
    expect(second).toMatchObject({ minute: 1, credits: 2, inheritedTokens: 50_000_000 });
    expect(second!.unsoldSol).toBeCloseTo(5);
  });

  it("stops for the day at its cap", async () => {
    const reader = fakeReader();
    await runOwnOverhangJob({ reader, dailyCredits: 5, now: () => NOW });
    const capped = await runOwnOverhangJob({ reader, dailyCredits: 5, now: () => NOW + MIN });
    expect(capped).toMatchObject({ read: 0, waiting: 1, creditsToday: 8 });
    expect(await rows()).toHaveLength(1);
  });

  it("keeps a holder with too many transactions without a cost, and a failed holder read as a failure", async () => {
    const reader = fakeReader();
    reader.getAccountSignaturesBatch.mockImplementationOnce((reads) =>
      Promise.resolve(
        new Map(
          reads.map((r) => [
            r.address,
            r.address === `${ALICE}-ata`
              ? {
                  status: "found" as const,
                  full: true,
                  signatures: [{ signature: "aliceBuy", ok: true, atMs: NOW }],
                }
              : { status: "found" as const, full: false, signatures: [] },
          ]),
        ),
      ),
    );
    await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW });
    const [row] = await rows();
    expect(row).toMatchObject({
      holdersCosted: 0,
      costedTokens: 0,
      unknownTokens: 150_000_000,
      unsoldSol: 0,
    });

    resetOwnOverhang();
    await prisma.ownOverhangReading.deleteMany({ where: { mintAddress: MINT } });
    reader.getTopHoldersBatch.mockImplementationOnce(
      () => Promise.resolve(new Map([[MINT, { status: "failed" as const }]])) as never,
    );
    await expect(runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW })).resolves.toMatchObject({
      read: 0,
      failed: 1,
    });
  });

  it("counts a failed reading's spend toward the day and does not pay for it again", async () => {
    const reader = fakeReader();
    reader.getTopHoldersBatch.mockImplementationOnce(
      () => Promise.resolve(new Map([[MINT, { status: "failed" as const }]])) as never,
    );
    const failed = await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW });
    expect(failed).toMatchObject({ read: 0, failed: 1 });
    expect(failed.credits).toBeGreaterThan(0);
    // The next pass inside the same minute's window: the failed reading is not asked again, and
    // the day's count still holds what it cost.
    const next = await runOwnOverhangJob({ reader, dailyCredits: 500, now: () => NOW + 20_000 });
    expect(next).toMatchObject({ read: 0, failed: 0, creditsToday: failed.credits });
    expect(reader.getTopHoldersBatch).toHaveBeenCalledTimes(1);
  });
});
