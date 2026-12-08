import { describe, expect, it } from "vitest";
import {
  foldHolder,
  holderUnsoldSol,
  packHolderOverhangWallets,
  reconcileFold,
  summarizeHolderOverhang,
  type HolderFold,
} from "./holderOverhang.js";
import type { TapeTrade } from "./tradeTape.js";

let n = 0;
const leg = (
  wallet: string,
  side: "buy" | "sell",
  tokens: number,
  sol: number,
  atMs: number,
  tx = `tx${n++}`,
) => ({ wallet, side, tokens, sol, atMs, tx }) satisfies TapeTrade;
/** `from` sends `tokens` to `to`: the tape's two 0-SOL legs of one transaction. */
const transfer = (from: string, to: string, tokens: number, atMs: number): TapeTrade[] => {
  const tx = `tx${n++}`;
  return [leg(from, "sell", tokens, 0, atMs, tx), leg(to, "buy", tokens, 0, atMs, tx)];
};
const fold = (over: Partial<HolderFold>): HolderFold => ({
  tokens: 0,
  costedTokens: 0,
  costSol: 0,
  inheritedTokens: 0,
  unknownTokens: 0,
  ...over,
});

describe("foldHolder", () => {
  it("adds buys at their cost and takes sells off at the average", () => {
    const trades = [leg("A", "buy", 100, 1, 1), leg("A", "buy", 100, 3, 2), leg("A", "sell", 50, 9, 3)];
    const a = foldHolder(trades, "A");
    expect(a.tokens).toBeCloseTo(150);
    expect(a.costedTokens).toBeCloseTo(150);
    // 200 tokens for 4 SOL, a quarter sold: 3 SOL of cost left.
    expect(a.costSol).toBeCloseTo(3);
    expect(a.unknownTokens).toBe(0);
  });

  it("orders by time whatever order the legs arrive in, and drops a leg read twice", () => {
    const buy = leg("A", "buy", 100, 2, 1);
    const sell = leg("A", "sell", 100, 5, 2);
    expect(foldHolder([sell, buy, buy], "A").tokens).toBeCloseTo(0);
  });

  it("carries the sender's cost at the moment it sent", () => {
    const trades = [
      leg("DEV", "buy", 1000, 2, 1),
      ...transfer("DEV", "SIDE", 400, 2),
      // The dev's later, dearer buy is not the side wallet's cost.
      leg("DEV", "buy", 1000, 20, 3),
    ];
    const side = foldHolder(trades, "SIDE");
    expect(side).toMatchObject({ tokens: 400, costedTokens: 400, inheritedTokens: 400, unknownTokens: 0 });
    expect(side.costSol).toBeCloseTo(0.8);
    // And the dev keeps the rest of its first cost, plus the second buy.
    const dev = foldHolder(trades, "DEV");
    expect(dev.tokens).toBeCloseTo(1600);
    expect(dev.costSol).toBeCloseTo(1.2 + 20);
  });

  it("leaves a transfer from a sender with no known cost without one", () => {
    const side = foldHolder(transfer("STRANGER", "SIDE", 400, 2), "SIDE");
    expect(side).toMatchObject({ tokens: 400, costedTokens: 0, costSol: 0, unknownTokens: 400 });
  });

  it("inherits one hop only", () => {
    const trades = [
      leg("DEV", "buy", 1000, 2, 1),
      ...transfer("DEV", "MID", 1000, 2),
      ...transfer("MID", "END", 1000, 3),
    ];
    expect(foldHolder(trades, "MID", { untilMs: 2 }).inheritedTokens).toBe(1000);
    expect(foldHolder(trades, "END")).toMatchObject({ costedTokens: 0, unknownTokens: 1000 });
    expect(foldHolder(trades, "END", { hops: 2 }).costSol).toBeCloseTo(2);
  });

  it("sells costed and uncosted tokens in proportion", () => {
    const trades = [
      leg("A", "buy", 100, 1, 1),
      ...transfer("STRANGER", "A", 100, 2),
      leg("A", "sell", 100, 4, 3),
    ];
    const a = foldHolder(trades, "A");
    expect(a.costedTokens).toBeCloseTo(50);
    expect(a.unknownTokens).toBeCloseTo(50);
    expect(a.costSol).toBeCloseTo(0.5);
  });
});

describe("reconcileFold", () => {
  it("scales a history that explains too much down to the balance", () => {
    const out = reconcileFold(fold({ tokens: 200, costedTokens: 200, costSol: 4 }), 100);
    expect(out).toMatchObject({ tokens: 100, costedTokens: 100, costSol: 2 });
  });

  it("counts a balance the history does not explain as tokens without a cost", () => {
    const out = reconcileFold(fold({ tokens: 100, costedTokens: 100, costSol: 2 }), 250);
    expect(out).toMatchObject({ tokens: 250, costedTokens: 100, costSol: 2, unknownTokens: 150 });
    expect(reconcileFold(fold({}), 40)).toMatchObject({ tokens: 40, unknownTokens: 40 });
    expect(reconcileFold(fold({ tokens: 10, costedTokens: 10, costSol: 1 }), 0).tokens).toBe(0);
  });
});

describe("summarizeHolderOverhang", () => {
  const wallets = [
    { wallet: "A", ...fold({ tokens: 1000, costedTokens: 1000, costSol: 1 }) },
    { wallet: "B", ...fold({ tokens: 1000, costedTokens: 1000, costSol: 5 }) },
    { wallet: "C", ...fold({ tokens: 500, unknownTokens: 500 }) },
  ];

  it("sums the profit not sold over the liquidity", () => {
    // At 0.003 SOL a token: A is 2 SOL up, B 2 SOL down, C has no cost to measure.
    expect(holderUnsoldSol(wallets[0]!, 0.003)).toBeCloseTo(2);
    const s = summarizeHolderOverhang(wallets, { priceSol: 0.003, liquiditySol: 4 });
    expect(s).toMatchObject({ holdersRead: 3, holdersCosted: 2, holdersInProfit: 1, heldTokens: 2500 });
    expect(s.unsoldSol).toBeCloseTo(2);
    expect(s.underwaterSol).toBeCloseTo(2);
    expect(s.unknownTokens).toBe(500);
    expect(s.overhang).toBeCloseTo(0.5);
    expect(s.top5Share).toBe(1);
  });

  it("leaves the ratio null without a price or liquidity", () => {
    expect(summarizeHolderOverhang(wallets, { priceSol: null, liquiditySol: 4 })).toMatchObject({
      unsoldSol: 0,
      overhang: null,
      top5Share: null,
    });
    expect(summarizeHolderOverhang(wallets, { priceSol: 0.003, liquiditySol: 0 }).overhang).toBeNull();
  });
});

describe("packHolderOverhangWallets", () => {
  it("keeps short keys and rounds", () => {
    expect(
      packHolderOverhangWallets([
        {
          wallet: "A",
          ...fold({ tokens: 10.4, costedTokens: 10.4, costSol: 0.12345678, inheritedTokens: 3.6 }),
        },
        { wallet: "B", ...fold({ tokens: 5, unknownTokens: 5 }) },
      ]),
    ).toEqual([
      { a: "A", h: 10, c: 10, s: 0.123457, i: 4 },
      { a: "B", h: 5, c: 0, s: 0 },
    ]);
  });
});
