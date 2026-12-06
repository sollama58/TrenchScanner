// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@trenchscanner/core";
import { runOverhangJob, type OverhangJobDeps } from "./overhangJob.js";

const MIN = 60_000;
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `overhang-test-${Date.now()}`;
// A clock of its own, days ahead: no other suite's calls fall inside this one's windows.
const NOW = Date.now() + 10 * 24 * 60 * MIN;
const HOLDER = "u6PJ8DtQuPFnfmwHbGFULQ4u4EgjDiyYKjVEsynXq2w";
const TRADER = "9PHm2cYU8DhwBrbRsqqAjhW9uXVrNR1RaLsvo9oGVeaq";
const POOL = "EmDewJpfQaxWqxthX1FUyBCCPNGt8Ac5ek4M4pnGTgxC";

const holders = {
  data: {
    attributes: {
      last_updated_at: "2026-12-06T03:21:51.545Z",
      holders: [
        { rank: 1, address: POOL, amount: "500000000", average_buy_price_usd: "0.000001" },
        { rank: 2, address: HOLDER, amount: "1000000", average_buy_price_usd: "0.00001" },
      ],
    },
  },
};
const traders = {
  data: { attributes: { traders: [{ address: TRADER, realized_pnl_usd: "75", token_balance: "0" }] } },
};

function fakeClient(over: Partial<NonNullable<OverhangJobDeps["client"]>> = {}) {
  return {
    available: vi.fn(() => true),
    topHolders: vi.fn(() => Promise.resolve<unknown>(holders)),
    topTraders: vi.fn(() => Promise.resolve<unknown>(traders)),
    tokenMarket: vi.fn(() => Promise.resolve<unknown>(null)),
    ...over,
  };
}

describe.skipIf(!dbAvailable)("runOverhangJob", () => {
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.overhangReading.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
  });

  /** A coin called `minutesAgo` before the suite's clock, at $0.00003 with $20 of liquidity. */
  async function seedCall(name: string, minutesAgo: number, liquidityUsd: number | null = 20) {
    const mintAddress = `${TAG}-${name}`;
    const token = await prisma.token.create({ data: { mintAddress, symbol: name, pairAddress: POOL } });
    const createdAt = new Date(NOW - minutesAgo * MIN);
    const snapshot = await prisma.tokenSnapshot.create({
      data: {
        tokenId: token.id,
        priceUsd: 0.00003,
        marketCapUsd: 30_000,
        liquidityUsd,
        takenAt: createdAt,
      },
    });
    const call = await prisma.curatedAlert.create({
      data: {
        tokenId: token.id,
        snapshotId: snapshot.id,
        source: "test",
        confidence: 70,
        anchorPriceUsd: 0.00003,
        anchorMcapUsd: 30_000,
        createdAt,
      },
    });
    return { mintAddress, tokenId: token.id, callId: call.id, createdAt };
  }
  const readings = (mintAddress: string) =>
    prisma.overhangReading.findMany({ where: { mintAddress }, orderBy: { kind: "asc" } });

  it("idles without a client", async () => {
    await expect(runOverhangJob({ client: null, now: () => NOW })).resolves.toMatchObject({
      enabled: false,
      read: 0,
    });
  });

  it("records a called coin's reading at the call's price, once, leaving the pool out", async () => {
    const coin = await seedCall("fresh", 1);
    const client = fakeClient();
    const first = await runOverhangJob({ client, now: () => NOW });
    expect(first).toMatchObject({ enabled: true, read: 1, empty: 0, failed: 0, waiting: 0 });
    const [row] = await readings(coin.mintAddress);
    expect(row).toMatchObject({
      kind: "alert",
      curatedAlertId: coin.callId,
      priceUsd: 0.00003,
      liquidityUsd: 20,
      marketCapUsd: 30_000,
      holdersRead: 2,
      tradersRead: 1,
      walletsRead: 2,
      walletsWithBasis: 1,
      walletsInProfit: 1,
      realizedUsd: 75,
    });
    expect(row!.alertAt.getTime()).toBe(coin.createdAt.getTime());
    // 1,000,000 coins bought at $0.00001, now $0.00003: $20 unsold, against $20 of liquidity.
    expect(row!.unsoldProfitUsd).toBeCloseTo(20);
    expect(row!.overhang).toBeCloseTo(1);
    expect((row!.wallets as { a: string }[]).map((w) => w.a)).toEqual([HOLDER, TRADER]);

    await runOverhangJob({ client, now: () => NOW });
    expect(client.topHolders).toHaveBeenCalledTimes(1);
    expect(await readings(coin.mintAddress)).toHaveLength(1);
    // The scan had the liquidity, so CoinGecko's token data was not paid for.
    expect(client.tokenMarket).not.toHaveBeenCalled();
  });

  it("reads the liquidity from CoinGecko for a coin whose scan has none, keeping the call's price", async () => {
    const coin = await seedCall("curve", 1, null);
    const tokenMarket = vi.fn(() =>
      Promise.resolve<unknown>({
        data: { attributes: { price_usd: "0.00009", fdv_usd: "90000", total_reserve_in_usd: "40" } },
      }),
    );
    await runOverhangJob({ client: fakeClient({ tokenMarket }), now: () => NOW });
    expect(tokenMarket).toHaveBeenCalledWith(coin.mintAddress);
    const [row] = await readings(coin.mintAddress);
    expect(row).toMatchObject({ priceUsd: 0.00003, liquidityUsd: 40, marketCapUsd: 30_000 });
    expect(row!.overhang).toBeCloseTo(0.5);
  });

  it("takes the second reading five minutes on, at the newest snapshot's price", async () => {
    const coin = await seedCall("later", 1);
    const client = fakeClient();
    await runOverhangJob({ client, now: () => NOW });
    await prisma.tokenSnapshot.create({
      data: {
        tokenId: coin.tokenId,
        priceUsd: 0.00006,
        marketCapUsd: 60_000,
        liquidityUsd: 25,
        takenAt: new Date(NOW + 4 * MIN),
      },
    });
    // Four minutes after the call: too soon.
    await runOverhangJob({ client, now: () => NOW + 3 * MIN });
    expect(await readings(coin.mintAddress)).toHaveLength(1);
    await runOverhangJob({ client, now: () => NOW + 5 * MIN });
    const [after] = await readings(coin.mintAddress);
    expect(after).toMatchObject({ kind: "after", priceUsd: 0.00006, liquidityUsd: 25, marketCapUsd: 60_000 });
    expect(after!.unsoldProfitUsd).toBeCloseTo(50);
    expect(after!.overhang).toBeCloseTo(2);
  });

  it("keeps a reading CoinGecko had nothing for, and none for a failed call", async () => {
    const unknown = await seedCall("unknown", 1);
    const nothing = fakeClient({
      topHolders: vi.fn(() => Promise.resolve<unknown>(null)),
      topTraders: vi.fn(() => Promise.resolve<unknown>(null)),
    });
    await expect(runOverhangJob({ client: nothing, now: () => NOW })).resolves.toMatchObject({
      read: 1,
      empty: 1,
    });
    expect(await readings(unknown.mintAddress)).toMatchObject([{ walletsRead: 0, overhang: 0 }]);

    const broken = await seedCall("broken", 1);
    const failing = fakeClient({ topTraders: vi.fn(() => Promise.reject(new Error("HTTP 500"))) });
    await expect(runOverhangJob({ client: failing, now: () => NOW })).resolves.toMatchObject({
      read: 0,
      failed: 1,
    });
    expect(await readings(broken.mintAddress)).toHaveLength(0);
  });

  it("leaves coins for the next pass while the client rests, and skips calls older than the window", async () => {
    const resting = await seedCall("resting", 1);
    const old = await seedCall("old", 4);
    const client = fakeClient({ available: vi.fn(() => false) });
    const result = await runOverhangJob({ client, now: () => NOW });
    expect(result.read).toBe(0);
    expect(result.waiting).toBeGreaterThanOrEqual(1);
    expect(client.topHolders).not.toHaveBeenCalled();
    expect(await readings(resting.mintAddress)).toHaveLength(0);
    await runOverhangJob({ client: fakeClient(), now: () => NOW });
    expect(await readings(resting.mintAddress)).toHaveLength(1);
    expect(await readings(old.mintAddress)).toHaveLength(0);
  });
});
