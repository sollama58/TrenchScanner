// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma, type Env } from "@trenchscanner/core";
import {
  marketFromHolders,
  registerOverhangRoutes,
  type OverhangCoinAnswer,
  type OverhangRecentRow,
  type OverhangStudyAnswer,
} from "./overhang.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const MIN = 60_000;
// A clock of its own, days ahead: other suites' readings stay outside what these reads count as new.
const NOW = Date.now() + 20 * 24 * 60 * MIN;
const KNOWN = "ovhKnown11111111111111111111111111111111111";
const STRANGER = "ovhStranger111111111111111111111111111111111";
const RECORDED = "ovhRecorded11111111111111111111111111111111";
const WON = "ovhWon1111111111111111111111111111111111111";
const HOLDER = "u6PJ8DtQuPFnfmwHbGFULQ4u4EgjDiyYKjVEsynXq2w";
const KOL = "28RWPC6XPxSxUVjd27KiNRtcHVxKtd6cjms7eBcxiqdV";
const POOL = "EmDewJpfQaxWqxthX1FUyBCCPNGt8Ac5ek4M4pnGTgxC";
const MINTS = [KNOWN, STRANGER, RECORDED, WON];

const holders = {
  data: {
    attributes: {
      holders: [
        { rank: 1, address: POOL, amount: "500000000", percentage: "50", value: "15000" },
        {
          rank: 2,
          address: HOLDER,
          amount: "1000000",
          percentage: "0.1",
          value: "30",
          average_buy_price_usd: "0.00001",
        },
        {
          rank: 3,
          address: KOL,
          label: "Wallet 3",
          amount: "2000000",
          percentage: "0.2",
          value: "60",
          average_buy_price_usd: "0.00005",
          realized_pnl_usd: "12",
        },
      ],
    },
  },
};
const traders = { data: { attributes: { traders: [] } } };

function fakeClient(over: Record<string, unknown> = {}) {
  return {
    available: vi.fn(() => true),
    topHolders: vi.fn(() => Promise.resolve<unknown>(holders)),
    topTraders: vi.fn(() => Promise.resolve<unknown>(traders)),
    tokenMarket: vi.fn(() => Promise.resolve<unknown>(null)),
    ...over,
  };
}

describe("marketFromHolders", () => {
  it("reads the price as a row's value over its amount, and the supply from its share", () => {
    const rows = [{ address: HOLDER, rank: 1, label: null, amount: 1_000_000, pct: 0.1 }].map((r) => ({
      ...r,
      avgBuyUsd: null,
      unrealizedUsd: null,
      realizedUsd: null,
    }));
    const raw = { data: { attributes: { holders: [{ address: HOLDER, value: "30" }] } } };
    const market = marketFromHolders(raw, rows);
    expect(market.priceUsd).toBeCloseTo(0.00003);
    expect(market.marketCapUsd).toBeCloseTo(30_000);
    expect(marketFromHolders({}, rows)).toEqual({ priceUsd: null, marketCapUsd: null });
  });
});

describe.skipIf(!dbAvailable)("overhang routes", () => {
  const apps: FastifyInstance[] = [];
  async function server(client: ReturnType<typeof fakeClient> | null, now = NOW) {
    const app = Fastify();
    await app.register(registerOverhangRoutes, {
      prefix: "/overhang",
      env: {} as Env,
      client,
      now: () => now,
    });
    apps.push(app);
    return app;
  }
  const clean = async () => {
    await prisma.overhangReading.deleteMany({ where: { mintAddress: { in: MINTS } } });
    await prisma.token.deleteMany({ where: { mintAddress: { in: MINTS } } });
    await prisma.kolWallet.deleteMany({ where: { wallet: KOL } });
  };

  beforeAll(async () => {
    await clean();
    await prisma.kolWallet.create({ data: { wallet: KOL, name: "Trencher", seenAt: new Date() } });
    const known = await prisma.token.create({
      data: { mintAddress: KNOWN, symbol: "KNOWN", pairAddress: POOL },
    });
    await prisma.tokenSnapshot.create({
      data: {
        tokenId: known.id,
        priceUsd: 0.00003,
        marketCapUsd: 30_000,
        liquidityUsd: 20,
        takenAt: new Date(NOW - MIN),
      },
    });
    // Two called coins with recorded readings: one graded a win at a low overhang, one a loss at a high one.
    for (const [mintAddress, overhang, won] of [
      [WON, 0.1, true],
      [RECORDED, 4, false],
    ] as const) {
      const token = await prisma.token.create({ data: { mintAddress, symbol: mintAddress.slice(3, 6) } });
      const alertAt = new Date(NOW - 30 * MIN);
      const call = await prisma.curatedAlert.create({
        data: {
          tokenId: token.id,
          source: "test",
          confidence: 70,
          anchorPriceUsd: 0.00003,
          anchorMcapUsd: 30_000,
          createdAt: alertAt,
          hit2xIn15m: won,
          outcomeFinalizedAt: new Date(NOW - 10 * MIN),
        },
      });
      await prisma.overhangReading.create({
        data: {
          mintAddress,
          kind: "alert",
          alertAt,
          curatedAlertId: call.id,
          readAt: alertAt,
          priceUsd: 0.00003,
          liquidityUsd: 20,
          marketCapUsd: 30_000,
          holdersRead: 3,
          tradersRead: 0,
          walletsRead: 3,
          walletsWithBasis: 3,
          walletsInProfit: 1,
          walletsUnderwater: 0,
          unsoldProfitUsd: overhang * 20,
          underwaterUsd: 0,
          realizedUsd: 0,
          overhang,
          wallets: [{ a: HOLDER, h: 1_000_000, b: 0.00001, r: null, u: null }],
        },
      });
    }
  });
  afterAll(async () => {
    await Promise.all(apps.map((a) => a.close()));
    if (dbAvailable) await clean();
  });

  it("reads a known coin at our newest scan's price, without its pool, naming a KOL", async () => {
    const client = fakeClient();
    const app = await server(client);
    const res = await app.inject({ url: `/overhang/coin/${KNOWN}` });
    expect(res.statusCode).toBe(200);
    const body = res.json<OverhangCoinAnswer>();
    expect(body).toMatchObject({
      symbol: "KNOWN",
      source: "live",
      market: { from: "scan", liquidityUsd: 20 },
    });
    // The holder is $20 up, the KOL $40 down: $20 unsold against $20 of liquidity.
    expect(body.summary.unsoldProfitUsd).toBeCloseTo(20);
    expect(body.summary.overhang).toBeCloseTo(1);
    expect(body.summary.walletsUnderwater).toBe(1);
    expect(body.wallets.map((w) => w.address)).toEqual([HOLDER, KOL]);
    expect(body.wallets[1]).toMatchObject({ label: "Trencher", kol: true, realizedUsd: 12 });
    // Served again from the two-minute copy.
    await app.inject({ url: `/overhang/coin/${KNOWN}` });
    expect(client.topHolders).toHaveBeenCalledTimes(1);
  });

  it("prices a coin we have never scanned from the holder list itself", async () => {
    const app = await server(fakeClient());
    const body = (await app.inject({ url: `/overhang/coin/${STRANGER}` })).json<OverhangCoinAnswer>();
    expect(body).toMatchObject({ symbol: null, market: { from: "holders", liquidityUsd: null } });
    expect(body.market.priceUsd).toBeCloseTo(0.00003);
    expect(body.market.marketCapUsd).toBeCloseTo(30_000);
    expect(body.summary.overhang).toBeNull();
    expect(body.summary.overhangToMcap).toBeGreaterThan(0);
  });

  it("sets a coin we have never scanned against CoinGecko's own count of its pools", async () => {
    const tokenMarket = vi.fn(() =>
      Promise.resolve<unknown>({
        data: {
          attributes: {
            symbol: "FAR",
            name: "Far coin",
            price_usd: "0.00003",
            fdv_usd: "30000",
            total_reserve_in_usd: "40",
          },
        },
      }),
    );
    const app = await server(fakeClient({ tokenMarket }));
    const body = (await app.inject({ url: `/overhang/coin/${STRANGER}` })).json<OverhangCoinAnswer>();
    expect(body).toMatchObject({
      symbol: "FAR",
      name: "Far coin",
      market: { from: "coingecko", liquidityUsd: 40, marketCapUsd: 30_000 },
    });
    // The same $20 of unsold profit, against $40 in the pools.
    expect(body.summary.overhang).toBeCloseTo(0.5);
  });

  it("still answers when the token data fails: the reading without its ratio", async () => {
    const app = await server(fakeClient({ tokenMarket: vi.fn(() => Promise.reject(new Error("HTTP 500"))) }));
    const body = (await app.inject({ url: `/overhang/coin/${STRANGER}` })).json<OverhangCoinAnswer>();
    expect(body).toMatchObject({ source: "live", market: { from: "holders", liquidityUsd: null } });
  });

  it("falls back to the recorded reading while the client rests, and says when there is nothing", async () => {
    const app = await server(fakeClient({ available: vi.fn(() => false) }));
    const body = (await app.inject({ url: `/overhang/coin/${RECORDED}` })).json<OverhangCoinAnswer>();
    expect(body).toMatchObject({ source: "recorded", market: { from: "recorded" } });
    expect(body.summary.unsoldProfitUsd).toBeCloseTo(20);
    expect((await app.inject({ url: `/overhang/coin/${STRANGER}` })).statusCode).toBe(404);
    const off = await server(null);
    expect((await off.inject({ url: `/overhang/coin/${STRANGER}` })).json()).toMatchObject({
      error: expect.stringContaining("off"),
    });
    expect((await app.inject({ url: "/overhang/coin/not-a-mint" })).statusCode).toBe(400);
  });

  it("answers 404 when CoinGecko has nothing for the coin", async () => {
    const empty = fakeClient({
      topHolders: vi.fn(() => Promise.resolve<unknown>(null)),
      topTraders: vi.fn(() => Promise.resolve<unknown>(null)),
    });
    const app = await server(empty);
    expect((await app.inject({ url: `/overhang/coin/${STRANGER}` })).statusCode).toBe(404);
  });

  it("lists recent recorded readings with their outcomes, no sooner than the guest feed shows a call", async () => {
    const app = await server(null);
    const rows = (await app.inject({ url: "/overhang/recent" })).json<{ rows: OverhangRecentRow[] }>().rows;
    const mine = rows.filter((r) => MINTS.includes(r.mintAddress));
    expect(mine.map((r) => [r.mintAddress, r.won])).toEqual(
      expect.arrayContaining([
        [WON, true],
        [RECORDED, false],
      ]),
    );
    // Twenty-eight minutes earlier the calls are two minutes old: inside the guest delay.
    const early = await server(null, NOW - 28 * MIN);
    const before = (await early.inject({ url: "/overhang/recent" })).json<{ rows: OverhangRecentRow[] }>()
      .rows;
    expect(before.some((r) => MINTS.includes(r.mintAddress))).toBe(false);
  });

  it("bands graded readings by overhang", async () => {
    const app = await server(null);
    const body = (await app.inject({ url: "/overhang/study" })).json<OverhangStudyAnswer>();
    expect(body.bands.map((b) => [b.from, b.to])).toEqual([
      [0, 0.25],
      [0.25, 1],
      [1, 3],
      [3, null],
    ]);
    expect(body.bands[0]!.wins).toBeGreaterThanOrEqual(1);
    expect(body.bands[3]!.graded).toBeGreaterThanOrEqual(1);
    expect(body.graded).toBeGreaterThanOrEqual(2);
    expect(body.readings).toBeGreaterThanOrEqual(2);
  });
});
