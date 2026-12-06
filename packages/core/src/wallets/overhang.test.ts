import { describe, expect, it } from "vitest";
import {
  mergeOverhangWallets,
  packOverhangWallets,
  parseTokenMarket,
  parseTopHolders,
  parseTopTraders,
  summarizeOverhang,
  unsoldProfitUsd,
  type OverhangWallet,
} from "./overhang.js";

const A = "u6PJ8DtQuPFnfmwHbGFULQ4u4EgjDiyYKjVEsynXq2w";
const B = "28RWPC6XPxSxUVjd27KiNRtcHVxKtd6cjms7eBcxiqdV";
const C = "9PHm2cYU8DhwBrbRsqqAjhW9uXVrNR1RaLsvo9oGVeaq";
const POOL = "EmDewJpfQaxWqxthX1FUyBCCPNGt8Ac5ek4M4pnGTgxC";

const holdersAnswer = {
  data: {
    id: "solana_X",
    type: "top_holder",
    attributes: {
      last_updated_at: "2026-12-06T03:21:51.545Z",
      holders: [
        { rank: 1, address: POOL, label: "Wallet 1", amount: "310021323.44", percentage: "31.0041" },
        {
          rank: 2,
          address: A,
          label: null,
          amount: "1000000",
          percentage: "0.1",
          average_buy_price_usd: "0.00001",
          unrealized_pnl_usd: "25",
          realized_pnl_usd: "4.5",
        },
        { rank: 3, address: "not an address", amount: "5" },
        { rank: 4, address: B, amount: "2000000", average_buy_price_usd: null, unrealized_pnl_usd: null },
      ],
    },
  },
};
const tradersAnswer = {
  data: {
    attributes: {
      traders: [
        {
          address: A,
          name: "Known",
          realized_pnl_usd: "9",
          token_balance: "5",
          average_buy_price_usd: "0.5",
        },
        {
          address: C,
          label: null,
          realized_pnl_usd: "120.5",
          unrealized_pnl_usd: null,
          token_balance: null,
          average_buy_price_usd: "0.00002",
          total_buy_token_amount: "3000000",
          total_sell_token_amount: "2000000",
          total_buy_usd: "60",
          total_sell_usd: "180.5",
        },
      ],
    },
  },
};

describe("parseTopHolders / parseTopTraders", () => {
  it("reads CoinGecko's string numbers and drops rows without a Solana address", () => {
    const { updatedAt, holders } = parseTopHolders(holdersAnswer);
    expect(updatedAt?.toISOString()).toBe("2026-12-06T03:21:51.545Z");
    expect(holders.map((h) => h.address)).toEqual([POOL, A, B]);
    expect(holders[1]).toMatchObject({ rank: 2, amount: 1_000_000, avgBuyUsd: 0.00001, realizedUsd: 4.5 });
    expect(holders[2]).toMatchObject({ avgBuyUsd: null, unrealizedUsd: null });
    const traders = parseTopTraders(tradersAnswer);
    expect(traders).toHaveLength(2);
    expect(traders[0]).toMatchObject({ address: A, label: "Known", balance: 5 });
    expect(traders[1]).toMatchObject({ balance: null, buyTokens: 3_000_000, sellTokens: 2_000_000 });
  });

  it("answers empty lists for anything that is not the documented shape", () => {
    for (const raw of [
      null,
      undefined,
      "x",
      {},
      { data: null },
      { data: { attributes: { holders: "no" } } },
    ]) {
      expect(parseTopHolders(raw)).toEqual({ updatedAt: null, holders: [] });
      expect(parseTopTraders(raw)).toEqual([]);
    }
  });
});

describe("parseTokenMarket", () => {
  it("reads the price, the pools' reserve and the market cap, falling back to the diluted value", () => {
    const answer = (attributes: Record<string, unknown>) => ({ data: { attributes } });
    expect(
      parseTokenMarket(
        answer({
          symbol: "MeatProxy",
          name: "meatproxy.help",
          price_usd: "0.000007717043041",
          fdv_usd: "7717.0430406622",
          market_cap_usd: null,
          total_reserve_in_usd: "1690.6373871023",
        }),
      ),
    ).toEqual({
      symbol: "MeatProxy",
      name: "meatproxy.help",
      priceUsd: 0.000007717043041,
      liquidityUsd: 1690.6373871023,
      marketCapUsd: 7717.0430406622,
    });
    expect(parseTokenMarket(answer({ market_cap_usd: "9000", fdv_usd: "12000" })).marketCapUsd).toBe(9000);
  });

  it("answers nulls for anything else, and treats zero as not known", () => {
    const none = { symbol: null, name: null, priceUsd: null, liquidityUsd: null, marketCapUsd: null };
    expect(parseTokenMarket(null)).toEqual(none);
    expect(parseTokenMarket({ data: { attributes: "x" } })).toEqual(none);
    expect(
      parseTokenMarket({ data: { attributes: { symbol: 7, price_usd: "0", total_reserve_in_usd: "nope" } } }),
    ).toEqual(none);
  });
});

describe("mergeOverhangWallets", () => {
  const wallets = mergeOverhangWallets(
    parseTopHolders(holdersAnswer).holders,
    parseTopTraders(tradersAnswer),
    new Set([POOL]),
  );
  const by = new Map(wallets.map((w) => [w.address, w]));

  it("joins on the address, the holder row's balance and cost winning, and drops the pool", () => {
    expect(wallets.map((w) => w.address)).toEqual([A, B, C]);
    expect(by.get(A)).toMatchObject({
      held: 1_000_000,
      avgBuyUsd: 0.00001,
      realizedUsd: 4.5,
      label: "Known",
    });
  });

  it("estimates a trader's holding as bought minus sold when CoinGecko sends no balance", () => {
    expect(by.get(C)).toMatchObject({ held: 1_000_000, heldEstimated: true, holderRank: null });
    expect(by.get(A)!.heldEstimated).toBe(false);
  });
});

const wallet = (over: Partial<OverhangWallet>): OverhangWallet => ({
  address: A,
  label: null,
  holderRank: null,
  pct: null,
  held: null,
  heldEstimated: false,
  avgBuyUsd: null,
  realizedUsd: null,
  cgUnrealizedUsd: null,
  ...over,
});

describe("unsoldProfitUsd", () => {
  it("is the holding times the gap between the price and the average buy", () => {
    expect(unsoldProfitUsd(wallet({ held: 1_000, avgBuyUsd: 0.01 }), 0.03)).toBeCloseTo(20);
    expect(unsoldProfitUsd(wallet({ held: 1_000, avgBuyUsd: 0.05 }), 0.03)).toBeCloseTo(-20);
  });

  it("falls back to CoinGecko's figure without a holding, a cost or a price", () => {
    expect(unsoldProfitUsd(wallet({ held: 1_000, cgUnrealizedUsd: 7 }), 0.03)).toBe(7);
    expect(unsoldProfitUsd(wallet({ held: 1_000, avgBuyUsd: 0.01, cgUnrealizedUsd: 7 }), null)).toBe(7);
    expect(unsoldProfitUsd(wallet({ held: 1_000 }), 0.03)).toBeNull();
  });

  it("is nothing for a wallet that sold out", () => {
    expect(unsoldProfitUsd(wallet({ held: 0, avgBuyUsd: 0.01, cgUnrealizedUsd: 9 }), 0.03)).toBe(0);
  });
});

describe("summarizeOverhang", () => {
  const wallets = [
    wallet({ address: "w1", held: 1_000, avgBuyUsd: 0.01, realizedUsd: 50 }), // +20
    wallet({ address: "w2", held: 2_000, avgBuyUsd: 0.02 }), // +20
    wallet({ address: "w3", held: 1_000, avgBuyUsd: 0.05, realizedUsd: -8 }), // -20
    wallet({ address: "w4", held: 0, avgBuyUsd: 0.001, realizedUsd: 300 }), // sold out
    wallet({ address: "w5", held: 9_000 }), // no cost: sent its coins
  ];

  it("sums the unsold profit over liquidity and market cap", () => {
    const s = summarizeOverhang(wallets, { priceUsd: 0.03, liquidityUsd: 20, marketCapUsd: 400 });
    expect(s).toMatchObject({
      walletsRead: 5,
      walletsWithBasis: 3,
      walletsInProfit: 2,
      walletsUnderwater: 1,
      realizedUsd: 350,
      top5Share: 1,
    });
    expect(s.unsoldProfitUsd).toBeCloseTo(40);
    expect(s.underwaterUsd).toBeCloseTo(20);
    expect(s.overhang).toBeCloseTo(2);
    expect(s.overhangToMcap).toBeCloseTo(0.1);
    expect(s.underwaterShare).toBeCloseTo(1 / 3);
  });

  it("leaves the ratios null without liquidity, market cap or any wallet with a cost", () => {
    const s = summarizeOverhang([wallet({ held: 5 })], { priceUsd: 1, liquidityUsd: null, marketCapUsd: 0 });
    expect(s).toMatchObject({
      walletsRead: 1,
      walletsWithBasis: 0,
      unsoldProfitUsd: 0,
      top5Share: null,
      overhang: null,
      overhangToMcap: null,
      underwaterShare: null,
    });
  });

  it("measures how much of the unsold profit sits in the five largest wallets", () => {
    const many = [10, 9, 8, 7, 6, 5, 5].map((profit, i) =>
      wallet({ address: `w${i}`, held: profit, avgBuyUsd: 1 }),
    );
    // Price 2: each wallet's unsold profit is its holding.
    expect(summarizeOverhang(many, { priceUsd: 2, liquidityUsd: 1, marketCapUsd: 1 }).top5Share).toBeCloseTo(
      40 / 50,
    );
  });
});

describe("packOverhangWallets", () => {
  it("keeps short keys, rounds, and marks estimates", () => {
    const [packed] = packOverhangWallets([
      wallet({
        held: 1234.56789012345,
        avgBuyUsd: 0.000012345678,
        heldEstimated: true,
        holderRank: 3,
        label: "x",
      }),
    ]);
    expect(packed).toEqual({ a: A, h: 1234.56789, b: 0.0000123457, r: null, u: null, k: 3, l: "x", e: 1 });
  });
});
