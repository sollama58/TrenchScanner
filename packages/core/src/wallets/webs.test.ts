import { describe, expect, it } from "vitest";
import {
  behaviourTypeOf,
  buildWebs,
  buyerGroupOf,
  buyerMixReading,
  countCoPairs,
  EMPTY_BUYER_MIX,
  WEB_MAX_SIZE,
  type CoPair,
  type WalletProfile,
  type WebBookEntry,
} from "./webs.js";
import type { TapeTrade } from "./tradeTape.js";

const base: WalletProfile = {
  coins: 20,
  sinceLaunchSec: 240,
  preShare: 0.3,
  buySol: 0.2,
  holdSec: 100,
  exitMult: 0.85,
  closedProfitShare: 0.3,
  oneShotShare: 0.3,
};

describe("behaviourTypeOf", () => {
  it("places wallets on the nearest of the study's eight centres", () => {
    expect(behaviourTypeOf(base)).toBe("regular");
    expect(
      behaviourTypeOf({
        ...base,
        coins: 10,
        sinceLaunchSec: 3,
        preShare: 1,
        buySol: 0.9,
        holdSec: 8,
        exitMult: 1.1,
        closedProfitShare: 0.65,
      }),
    ).toBe("launchSniper");
    expect(
      behaviourTypeOf({
        ...base,
        coins: 40,
        sinceLaunchSec: 35,
        preShare: 0.65,
        buySol: 0.6,
        holdSec: 40,
        exitMult: 0.95,
      }),
    ).toBe("fastBot");
    expect(
      behaviourTypeOf({
        ...base,
        coins: 7,
        sinceLaunchSec: 700,
        preShare: 0,
        holdSec: 150,
        closedProfitShare: 0.35,
      }),
    ).toBe("latecomer");
    expect(
      behaviourTypeOf({
        ...base,
        coins: 8,
        sinceLaunchSec: 450,
        preShare: 0.2,
        holdSec: 420,
        exitMult: 0.65,
        closedProfitShare: 0.25,
      }),
    ).toBe("slowHolder");
    expect(
      behaviourTypeOf({
        ...base,
        coins: 7,
        sinceLaunchSec: 450,
        preShare: 0.15,
        holdSec: 280,
        exitMult: 0.5,
        closedProfitShare: 0,
      }),
    ).toBe("exitLiquidity");
  });

  it("splits quick flippers from single-shot wallets on one buy and one sell", () => {
    const flipper = {
      ...base,
      coins: 9,
      sinceLaunchSec: 170,
      preShare: 0.35,
      holdSec: 60,
      exitMult: 0.91,
      closedProfitShare: 0.35,
    };
    expect(behaviourTypeOf({ ...flipper, oneShotShare: 0.4 })).toBe("quickFlipper");
    expect(behaviourTypeOf({ ...flipper, oneShotShare: 0.9 })).toBe("singleShot");
  });

  it("leaves thin wallets untyped and reads a wallet that never sold on what it has", () => {
    expect(behaviourTypeOf({ ...base, coins: 4 })).toBeNull();
    expect(behaviourTypeOf({ ...base, holdSec: null, exitMult: null, closedProfitShare: null })).toBe(
      "regular",
    );
  });
});

describe("countCoPairs", () => {
  it("counts pairs whose first trades of a coin are within the gap, once per coin, keeping those met often enough", () => {
    // Coins 0-3. Wallets 0 and 1 trade within 2 s on coins 0, 1 and 2; wallet 2 joins them on
    // coin 0 only; wallet 3 is 5 s off on every coin.
    const rows: [number, number, number][] = [];
    for (const coin of [0, 1, 2]) {
      rows.push([coin, 0, 100], [coin, 1, 120], [coin, 3, 170]);
    }
    rows.push([0, 2, 110], [3, 0, 0], [3, 3, 10]);
    const events = {
      coin: Int32Array.from(rows.map((r) => r[0])),
      wallet: Int32Array.from(rows.map((r) => r[1])),
      atDs: Int32Array.from(rows.map((r) => r[2])),
      length: rows.length,
    };
    const out = countCoPairs(events, 30, 3);
    expect([...out.a]).toEqual([0]);
    expect([...out.b]).toEqual([1]);
    expect([...out.coins]).toEqual([3]);
    const loose = countCoPairs(events, 30, 1);
    const found = [...loose.a].map((a, i) => `${a}-${loose.b[i]}:${loose.coins[i]}`).sort();
    // 0-3 met on coin 3 (1 s apart); 1-3 on coins 0-2 are 5 s apart; 2 met 0 and 1 on coin 0.
    expect(found).toEqual(["0-1:3", "0-2:1", "0-3:1", "1-2:1"]);
  });
});

describe("buildWebs", () => {
  const wallets = ["w0", "w1", "w2", "w3", "w4", "w5", "w6"];
  it("joins tight links from either side into webs, ties a web to a creator, and keeps followers apart", () => {
    const buyCoins = [4, 4, 10, 20, 5, 3, 3];
    const sellCoins = [0, 0, 4, 0, 0, 3, 3];
    const buyPairs: CoPair[] = [
      { a: 0, b: 1, coins: 3 }, // 3 of 5: a link
      { a: 2, b: 3, coins: 4 }, // 4 of 26: too loose for a link; w2 shadows w3 (4 of its 10 < half)
      { a: 3, b: 4, coins: 4 }, // 4 of 21, and 4 of w4's 5: w4 follows w3
    ];
    const sellPairs: CoPair[] = [{ a: 5, b: 6, coins: 3 }]; // sell-side link: 3 of 3
    const rows = buildWebs({ wallets, buyCoins, sellCoins, buyPairs, sellPairs, creators: new Set([6]) });
    expect(rows).toEqual([
      { wallet: "w0", webId: "w0", size: 2, creatorTied: false, leader: null, coins: 4 },
      { wallet: "w1", webId: "w0", size: 2, creatorTied: false, leader: null, coins: 4 },
      { wallet: "w4", webId: null, size: 0, creatorTied: false, leader: "w3", coins: 5 },
      { wallet: "w5", webId: "w5", size: 2, creatorTied: true, leader: null, coins: 3 },
      { wallet: "w6", webId: "w5", size: 2, creatorTied: true, leader: null, coins: 3 },
    ]);
  });

  it("splits a component over the size cap into its communities", () => {
    // Two cliques of 150 joined by one weak link: one component of 300, two webs after the split.
    const n = 300;
    const names = Array.from({ length: n }, (_, i) => `w${String(i).padStart(3, "0")}`);
    const pairs: CoPair[] = [];
    for (const start of [0, 150])
      for (let i = start; i < start + 150; i++)
        for (let j = i + 1; j < start + 150; j++) pairs.push({ a: i, b: j, coins: 5 });
    pairs.push({ a: 149, b: 150, coins: 3 });
    const rows = buildWebs({
      wallets: names,
      buyCoins: new Array(n).fill(5),
      sellCoins: new Array(n).fill(0),
      buyPairs: pairs,
      sellPairs: [],
      creators: new Set(),
    });
    const sizes = [...new Set(rows.map((r) => `${r.webId}:${r.size}`))].sort();
    expect(sizes).toEqual(["w000:150", "w150:150"]);
    expect(Math.max(...rows.map((r) => r.size))).toBeLessThanOrEqual(WEB_MAX_SIZE);
  });
});

describe("buyerMixReading", () => {
  const trade = (wallet: string, side: "buy" | "sell", tokens: number, sol = 1): TapeTrade => ({
    wallet,
    side,
    sol,
    tokens,
    atMs: 0,
    tx: `${wallet}-${side}-${tokens}`,
  });
  const book: Record<string, WebBookEntry> = {
    webA: { webId: "A", creatorTied: false },
    webB: { webId: "A", creatorTied: false },
    tied: { webId: "T", creatorTied: true },
    sniper: { type: "launchSniper" },
    follower: { follower: true, type: "regular" },
    dev: { webId: "T", creatorTied: true },
  };
  const lookup = (w: string) => book[w];
  const seen = (w: string) => w in book || w === "thinny";

  it("groups buyers, nets each group's bag, and totals the webs", () => {
    const mix = buyerMixReading(
      [
        trade("webA", "buy", 50_000_000, 2),
        trade("webB", "buy", 30_000_000, 1.5),
        trade("webA", "sell", 20_000_000, 0.8),
        trade("tied", "buy", 10_000_000, 0.5),
        trade("sniper", "buy", 5_000_000),
        trade("sniper", "sell", 8_000_000), // sold more than bought on the page: the bag is 0, not negative
        trade("follower", "buy", 1_000_000),
        trade("thinny", "buy", 2_000_000),
        trade("fresh", "buy", 3_000_000),
      ],
      lookup,
      seen,
      true,
      "dev",
    );
    expect(mix).toMatchObject({
      mixBagWebPct: 6,
      mixBagWebCreatorPct: 1,
      mixBagLaunchSniperPct: 0,
      mixBagRegularPct: 0.1,
      mixBagThinPct: 0.2,
      mixBagNewWalletPct: 0.3,
      mixBagFastBotPct: 0,
      mixWebBuyers: 3,
      mixWebSolIn: 4,
      mixWebSoldSol: 0.8,
      mixWebCount: 2,
      mixWebMaxWallets: 2,
      mixFollowerBuyers: 1,
      mixDevInWeb: 1,
      mixPageBuyers: 7,
      mixPageComplete: 1,
    });
    expect(buyerMixReading([], lookup, seen, false, null)).toMatchObject({
      mixPageBuyers: 0,
      mixPageComplete: 0,
      mixDevInWeb: null,
      mixBagWebPct: 0,
    });
    expect(Object.keys(mix).sort()).toEqual(Object.keys(EMPTY_BUYER_MIX).sort());
  });

  it("reads a web wallet as its web whatever its type", () => {
    expect(buyerGroupOf({ webId: "A", creatorTied: false, type: "fastBot" }, true)).toBe("web");
    expect(buyerGroupOf({ type: "fastBot" }, true)).toBe("fastBot");
    expect(buyerGroupOf(undefined, true)).toBe("thin");
    expect(buyerGroupOf(undefined, false)).toBe("newWallet");
  });
});
