import { describe, expect, it } from "vitest";
import {
  buildCandidateFeatures,
  CANDIDATE_FEATURE_NAMES,
  LEARNER_FEATURE_NAMES,
  scoredFromFeatures,
  TRADE_FLOW_FEATURES,
  TRADE_FLIP_FEATURES,
  TRADE_SHAPE_FEATURES,
} from "./features.js";
import {
  chainLaunchBags,
  chainTradeShape,
  chainWindowFlow,
  EMPTY_TRADE_FLOW,
  resolveDevHolding,
  TradeFlowBook,
  withLaunchBags,
  withWindowFlow,
  type FlowTrade,
} from "./tradeFlow.js";
import type { ScoredToken } from "../types.js";

const MINT = "mintA";
const T0 = 1_000_000_000_000;
const sec = (s: number) => T0 + s * 1000;

function trade(
  wallet: string,
  side: "buy" | "sell",
  sol: number,
  at: number,
  extra: Partial<FlowTrade> = {},
): FlowTrade {
  return { mint: MINT, wallet, side, sol, tokenAmount: sol * 1_000_000, at, ...extra };
}

describe("TradeFlowBook", () => {
  it("vouches a mint quiet only since a time it followed it, with no trade or stream gap after", () => {
    const book = new TradeFlowBook();
    book.watch([MINT], T0);
    book.trade(trade("a", "buy", 1, sec(60)));
    expect(book.quietSince(MINT, sec(30))).toBe(false);
    expect(book.quietSince(MINT, sec(60))).toBe(true);
    expect(book.quietSince(MINT, T0 - 1)).toBe(false);
    expect(book.quietSince("other", sec(60))).toBe(false);
    book.streamGap(sec(90));
    expect(book.quietSince(MINT, sec(60))).toBe(false);
    expect(book.quietSince(MINT, sec(90))).toBe(true);
  });

  it("summarizes the last 5 minutes of a launch it saw: buyers, sizes, whales, fresh demand, net flow", () => {
    const book = new TradeFlowBook();
    book.launch({
      mint: MINT,
      creator: "dev",
      initialBuyTokens: 50_000_000,
      initialBuySol: 1.5,
      marketCapSol: 30,
      at: T0,
    });
    book.trade(trade("a", "buy", 1, sec(60), { marketCapSol: 40 }));
    book.trade(trade("a", "buy", 1, sec(70)));
    book.trade(trade("b", "buy", 2, sec(80)));
    book.trade(trade("c", "sell", 1, sec(90), { marketCapSol: 40 }));
    const f = book.features(MINT, sec(120));
    expect(f.uniqueBuyers5m).toBe(2);
    expect(f.buysPerBuyer5m).toBe(1.5);
    expect(f.avgBuySol5m).toBeCloseTo(4 / 3);
    expect(f.topBuyerShare5m).toBe(0.5);
    expect(f.newBuyerShare5m).toBe(1);
    expect(f.netFlow5mToMcap).toBeCloseTo(3 / 40);
    expect(f.tradesPerMin5m).toBe(2); // 4 trades over the 2 minutes it has existed
    expect(f.devInitialBuySol).toBe(1.5);
  });

  it("reads a busy mint's trade rate off the span its window buffer still holds", () => {
    // 10 trades a second for 5 minutes: 3,000 trades, more than the buffer keeps.
    const book = new TradeFlowBook();
    book.launch({ mint: MINT, creator: "dev", marketCapSol: 30, at: T0 });
    for (let i = 0; i < 3_000; i += 1) book.trade(trade(`w${i % 50}`, "buy", 0.1, T0 + i * 100));
    const f = book.features(MINT, T0 + 300_000);
    expect(f.tradesPerMin5m).toBeCloseTo(600, -1);
  });

  it("keeps the dev's sells when a create message arrives twice", () => {
    const book = new TradeFlowBook();
    const create = { mint: MINT, creator: "dev", initialBuyTokens: 100, initialBuySol: 1, at: T0 };
    book.launch(create);
    book.trade(trade("dev", "sell", 1, sec(10), { tokenAmount: 100 }));
    book.launch(create);
    expect(book.features(MINT, sec(20)).devSoldShare).toBe(1);
  });

  it("tracks the launch's early buyers and the dev's bag", () => {
    const book = new TradeFlowBook();
    book.launch({ mint: MINT, creator: "dev", initialBuyTokens: 50_000_000, at: T0 });
    // Two snipers inside 30s, one regular buyer after.
    book.trade(trade("s1", "buy", 1, sec(1), { tokenAmount: 30_000_000, newTokenBalance: 30_000_000 }));
    book.trade(trade("s2", "buy", 1, sec(2), { tokenAmount: 20_000_000, newTokenBalance: 20_000_000 }));
    book.trade(trade("late", "buy", 1, sec(45), { tokenAmount: 10_000_000 }));
    // s1 dumps half, the dev dumps everything.
    book.trade(trade("s1", "sell", 0.5, sec(100), { tokenAmount: 15_000_000, newTokenBalance: 15_000_000 }));
    book.trade(trade("dev", "sell", 2, sec(110), { tokenAmount: 50_000_000, newTokenBalance: 0 }));
    const f = book.features(MINT, sec(120));
    expect(f.earlyBuyerCount).toBe(2);
    expect(f.earlyBuyerHoldPct).toBeCloseTo(3.5); // 35M of 1B
    expect(f.earlyBuyerSoldShare).toBeCloseTo(15 / 50);
    expect(f.devSoldShare).toBe(1);
  });

  it("counts how many of the first 25 buyers after launch still hold, dust and dev aside", () => {
    const book = new TradeFlowBook();
    book.launch({ mint: MINT, creator: "dev", initialBuyTokens: 50_000_000, at: T0 });
    book.trade(trade("dev", "buy", 1, sec(1), { tokenAmount: 1_000_000 }));
    for (let i = 0; i < 30; i++) {
      book.trade(
        trade(`w${i}`, "buy", 1, sec(2 + i), { tokenAmount: 1_000_000, newTokenBalance: 1_000_000 }),
      );
    }
    let f = book.features(MINT, sec(60));
    expect(f.firstBuyersSeen).toBe(25);
    expect(f.firstBuyersHolding).toBe(25);
    // Each bought exactly 0.1% of the supply, the card's cut.
    expect(f.firstBuyersHoldingCut).toBe(25);
    // w0 sells out, w1 leaves dust, w2 sells half, w29 (not a first buyer) sells out.
    book.trade(trade("w0", "sell", 1, sec(70), { tokenAmount: 1_000_000, newTokenBalance: 0 }));
    book.trade(trade("w1", "sell", 1, sec(71), { tokenAmount: 995_000, newTokenBalance: 5_000 }));
    book.trade(trade("w2", "sell", 0.5, sec(72), { tokenAmount: 500_000, newTokenBalance: 500_000 }));
    book.trade(trade("w29", "sell", 1, sec(73), { tokenAmount: 1_000_000, newTokenBalance: 0 }));
    f = book.features(MINT, sec(80));
    expect(f.firstBuyersHolding).toBe(23);
    // w2's half bag is under 0.1% of the supply: still holding for the models, not for the card.
    expect(f.firstBuyersHoldingCut).toBe(22);
    expect(f.firstBuyersSeen).toBe(25);
    const features = buildCandidateFeatures({
      mintAddress: MINT,
      priceUsd: 1,
      marketCapUsd: 100_000,
      narrativeTags: [],
      rugScreen: { passed: true, reasons: [] },
      score: { momentum: 0, holderHealth: 0, age: 0, narrative: 0, total: 0 },
      tradeFlow: f,
    } as ScoredToken);
    expect(features.firstBuyersHolding).toBe(23);
    // Recorded on the row since 2026-10-16 (LAUNCH_FACT_FEATURES), not read by the learners yet.
    expect(features.firstBuyersSeen).toBe(f.firstBuyersSeen);
    expect(features.firstBuyersHoldingCut).toBe(f.firstBuyersHoldingCut);
  });

  it("only counts first buyers on a launch it saw", () => {
    const book = new TradeFlowBook();
    book.watch([MINT], T0);
    book.trade(trade("a", "buy", 1, sec(10)));
    expect(book.features(MINT, sec(20)).firstBuyersHolding).toBeNull();
  });

  it("says nothing it didn't watch: no launch seen, and under 5 minutes of watching", () => {
    const book = new TradeFlowBook();
    book.watch([MINT], T0);
    book.trade(trade("a", "buy", 1, sec(10)));
    const early = book.features(MINT, sec(60));
    expect(early.uniqueBuyers5m).toBeNull();
    expect(early.earlyBuyerCount).toBeNull();
    expect(early.devSoldShare).toBeNull();
    const later = book.features(MINT, sec(6 * 60));
    expect(later.uniqueBuyers5m).toBe(0); // watched the whole window, and the one buy aged out
    expect(later.earlyBuyerCount).toBeNull();
    expect(book.features("unknown", sec(0)).uniqueBuyers5m).toBeNull();
  });

  it("leaves the window and the bags unknown after a stream gap, not short of the missed trades", () => {
    const book = new TradeFlowBook();
    book.launch({ mint: MINT, creator: "dev", initialBuyTokens: 100, initialBuySol: 1, at: T0 });
    book.trade(trade("a", "buy", 1, sec(10)));
    // The socket drops at 20s and comes back at 140s; the dev may have sold in between.
    book.streamGap(sec(140));
    book.trade(trade("b", "buy", 1, sec(150)));
    const after = book.features(MINT, sec(200));
    expect(after.uniqueBuyers5m).toBeNull();
    expect(after.tradesPerMin5m).toBeNull();
    expect(after.devSoldShare).toBeNull();
    expect(after.earlyBuyerCount).toBeNull();
    expect(after.firstBuyersHolding).toBeNull();
    expect(after.devInitialBuySol).toBe(1);
    // Five minutes past the reconnect the window is whole again; the bags stay unknown.
    const later = book.features(MINT, sec(140 + 300));
    expect(later.uniqueBuyers5m).toBe(1);
    expect(later.devSoldShare).toBeNull();
  });

  it("hands the live tape a bonding coin's newest trades, and says when they are its whole history", () => {
    const book = new TradeFlowBook();
    book.launch({ mint: MINT, creator: "dev", marketCapSol: 30, at: T0 });
    book.trade(trade("a", "buy", 1, sec(1), { tx: "sig-1", venue: "pump" }));
    book.trade(trade("b", "buy", 2, sec(2), { venue: "pump" }));
    const page = book.recentTrades(MINT)!;
    expect(page).toMatchObject({ sinceMs: T0, complete: true, bonding: true });
    expect(page.trades.map((t) => [t.wallet, t.side, t.sol, t.tokens, t.atMs])).toEqual([
      ["a", "buy", 1, 1_000_000, sec(1)],
      ["b", "buy", 2, 2_000_000, sec(2)],
    ]);
    expect(page.trades[0]!.tx).toBe("sig-1");
    // A trade without a signature still has a key of its own.
    expect(page.trades[1]!.tx).not.toBe(page.trades[0]!.tx);
    expect(book.recentTrades("other")).toBeNull();

    // A stream gap cuts the record: no longer the whole history, covered from the gap on.
    book.streamGap(sec(10));
    book.trade(trade("c", "sell", 1, sec(11), { venue: "pump" }));
    expect(book.recentTrades(MINT)).toMatchObject({ sinceMs: sec(10), complete: false, bonding: true });
    expect(book.recentTrades(MINT)!.trades.map((t) => t.wallet)).toEqual(["c"]);

    // Graduated: the page is no longer the curve's. Helius reads it from here.
    book.migrated(MINT, sec(20));
    expect(book.recentTrades(MINT)!.bonding).toBe(false);
  });

  it("reads a coin it joined late as bonding only on the curve's own trades, never complete", () => {
    const book = new TradeFlowBook();
    book.watch([MINT], sec(100));
    expect(book.recentTrades(MINT)).toBeNull();
    book.trade(trade("a", "buy", 1, sec(101)));
    // No venue given: the stream can't say the trade was on the curve.
    expect(book.recentTrades(MINT)).toMatchObject({ sinceMs: sec(100), complete: false, bonding: false });
    book.trade(trade("a", "buy", 1, sec(102), { venue: "pump-amm" }));
    expect(book.recentTrades(MINT)!.bonding).toBe(false);
    book.trade(trade("a", "buy", 1, sec(103), { venue: "pump" }));
    expect(book.recentTrades(MINT)!.bonding).toBe(true);
    // Only the newest page's worth is kept.
    for (let i = 0; i < 150; i++) book.trade(trade(`w${i}`, "buy", 1, sec(200 + i), { venue: "pump" }));
    const page = book.recentTrades(MINT)!;
    expect(page.trades).toHaveLength(100);
    expect(page.trades[0]!.wallet).toBe("w50");
  });

  it("drops idle mints and launches that never took off, but keeps what the scan watches", () => {
    const book = new TradeFlowBook({ idleMs: 15 * 60_000, launchGraceMs: 10 * 60_000, minMcapSol: 45 });
    book.launch({ mint: "dud", marketCapSol: 30, at: T0 });
    book.launch({ mint: "runner", marketCapSol: 30, at: T0 });
    book.trade({ mint: "runner", wallet: "x", side: "buy", sol: 5, marketCapSol: 120, at: sec(500) });
    book.watch(["kept"], sec(600));
    expect(book.evict(sec(11 * 60)).sort()).toEqual(["dud"]);
    expect(book.has("runner")).toBe(true);
    expect(book.evict(sec(26 * 60)).sort()).toEqual(["kept", "runner"]);
  });

  it("caps the number of mints, dropping the least recently traded", () => {
    const book = new TradeFlowBook({ maxMints: 2 });
    for (const [i, m] of ["m1", "m2", "m3"].entries()) {
      book.launch({ mint: m, marketCapSol: 100, at: T0 });
      book.trade({ mint: m, wallet: "w", side: "buy", sol: 1, marketCapSol: 100, at: sec(i) });
    }
    expect(book.evict(sec(10))).toEqual(["m1"]);
    expect(book.size).toBe(2);
  });
});

describe("order-flow features in the vector", () => {
  it("are appended after every older feature and read from the token's tradeFlow", () => {
    const names = CANDIDATE_FEATURE_NAMES as readonly string[];
    // After every feature that predates them; only the later text, path, market, 5m-flow and
    // narrative inputs (and the narrative part of the score they feed), the livestream and the
    // pair's age, the top-10 snipers share, the launch's shape, the fresh quote, the launch buyers' fresh-wallet share, the wallet risk and win readings, the KOL counts, the screen's holder counts, the launchpad flag, the age's source, the wallet-risk coverage, the market source and TokenSage markers, the transfers, the launch facts, the Wallet Score, the clean winners' reading, the curve path, the dev launch reading, block zero, the same-size groups, the cohorts, the trade shape, the buyer mix, the washed bundle and block one, follow.
    const start = names.indexOf(TRADE_FLOW_FEATURES[0]);
    expect(names.slice(start, start + TRADE_FLOW_FEATURES.length)).toEqual([...TRADE_FLOW_FEATURES]);
    expect(
      names
        .slice(start + TRADE_FLOW_FEATURES.length)
        .every((n) =>
          /^(text|path|mkt|ctx|buys5m|sells5m|buyRatio5m|ns[A-Z]|scoreNarrativeV2$|livestream|pairAgeMinutes$|sniperTop10WalletPct$|firstBuyersSupplyPct$|launchBundledBuyers$|devBuySupplyPct$|freshGapPct$|freshQuoteAge|jup|freshLaunchBuyerPct$|walletRisk|knownDumperFirstBuyers$|linked|bundled|flagged|cexFunded|sameTime|walletWin|knownWinnerFirstBuyers$|winnerRecent|kol|largestHolderPct$|sniperTopHolder|top10WalletsChecked$|freshTopHolder|launchpadStonks$|transfer|ageSource$|walletRiskScoredTop10$|firstBuyersSeen$|firstBuyersHoldingCut$|preBondSeconds$|relaunchSibling|walletScoreRecentBuyers|cleanWinner|recentBuyers|curve|devLaunch|vol|px|launchAge|bandDwell|decisionMcap|tradesPerMin|blockZero|sameSizeGroup|launchSameSizeWallets$|cohort|shape[A-Z]|mix[A-Z]|wash[A-Z]|blockOne)/.test(
            n,
          ),
        ),
    ).toBe(true);
    const scored = {
      mintAddress: MINT,
      priceUsd: 1,
      marketCapUsd: 100_000,
      narrativeTags: [],
      rugScreen: { passed: true, reasons: [] },
      score: { momentum: 0, holderHealth: 0, age: 0, narrative: 0, total: 0 },
    } as ScoredToken;
    expect(buildCandidateFeatures(scored).uniqueBuyers5m).toBeNull();
    const book = new TradeFlowBook();
    book.launch({ mint: MINT, creator: "dev", initialBuySol: 2, at: T0 });
    scored.tradeFlow = book.features(MINT, sec(30));
    expect(buildCandidateFeatures(scored).devInitialBuySol).toBe(2);
  });
});

describe("resolveDevHolding", () => {
  it("prefers the trade stream's view of the dev's bag, then RugCheck's creator balance", () => {
    const flow = (devSoldShare: number | null) => ({ ...EMPTY_TRADE_FLOW, devSoldShare });
    expect(resolveDevHolding({ tradeFlow: flow(1), creatorHolding: true })).toBe(false);
    expect(resolveDevHolding({ tradeFlow: flow(0.5), creatorHolding: false })).toBe(true);
    expect(resolveDevHolding({ tradeFlow: flow(null), creatorHolding: false })).toBe(false);
    expect(resolveDevHolding({ tradeFlow: flow(null) })).toBeNull();
    expect(resolveDevHolding({})).toBeNull();
  });
});

describe("chainWindowFlow", () => {
  const now = 10 * 60_000;
  const t = (wallet: string, side: "buy" | "sell", sol: number, minutesAgo: number, tokens = sol * 1e6) => ({
    wallet,
    side,
    sol,
    tokens,
    atMs: now - minutesAgo * 60_000,
  });

  it("reads the last five minutes from a page that reaches back past them", () => {
    const flow = chainWindowFlow(
      [
        t("old", "buy", 1, 8),
        t("a", "buy", 1, 4),
        t("a", "buy", 3, 3),
        t("old", "buy", 1, 2),
        t("b", "sell", 2, 1),
      ],
      now,
      false,
    );
    expect(flow.uniqueBuyers5m).toBe(2);
    expect(flow.tradesPerMin5m).toBeCloseTo(4 / 5);
    expect(flow.buysPerBuyer5m).toBe(1.5);
    expect(flow.avgBuySol5m).toBeCloseTo(5 / 3);
    expect(flow.topBuyerShare5m).toBeCloseTo(4 / 5);
    // "old" traded before the window: only "a" is new.
    expect(flow.newBuyerShare5m).toBe(0.5);
    // 1e-6 SOL a token on a 1B supply is a 1,000 SOL cap; net flow is 5 - 2 SOL.
    expect(flow.netFlow5mToMcap).toBeCloseTo(3 / 1_000);
    expect(flow.earlyBuyerCount).toBeNull();
  });

  it("reads a busy page that lies inside the window over the span it covers, new buyers unknown", () => {
    const flow = chainWindowFlow([t("a", "buy", 1, 2), t("b", "buy", 1, 1)], now, false);
    expect(flow.tradesPerMin5m).toBeCloseTo(1);
    expect(flow.newBuyerShare5m).toBeNull();
  });

  it("reads a young coin's whole history over its life, and no trades at all as a quiet window", () => {
    const flow = chainWindowFlow([t("a", "buy", 1, 2), t("b", "buy", 1, 1)], now, true);
    expect(flow.tradesPerMin5m).toBeCloseTo(1);
    expect(flow.newBuyerShare5m).toBe(1);
    expect(chainWindowFlow([], now, true)).toMatchObject({ uniqueBuyers5m: 0, tradesPerMin5m: 0 });
    expect(chainWindowFlow([], now, false).uniqueBuyers5m).toBeNull();
  });
});

describe("withWindowFlow", () => {
  it("takes the 5m fields from the window reading, keeping the rest, and leaves them unknown without one", () => {
    const stream = { ...EMPTY_TRADE_FLOW, uniqueBuyers5m: 0, tradesPerMin5m: 0, firstBuyersHolding: 7 };
    const window = { ...EMPTY_TRADE_FLOW, uniqueBuyers5m: 12, tradesPerMin5m: 3 };
    expect(withWindowFlow(stream, window)).toMatchObject({
      uniqueBuyers5m: 12,
      tradesPerMin5m: 3,
      firstBuyersHolding: 7,
    });
    expect(withWindowFlow(stream, null)).toMatchObject({
      uniqueBuyers5m: null,
      tradesPerMin5m: null,
      firstBuyersHolding: 7,
    });
  });
});

describe("chainLaunchBags (model audit 2026-10-26, §16)", () => {
  const launch = 1_000_000;
  const t = (wallet: string, side: "buy" | "sell", tokens: number, secondsAfterLaunch: number) => ({
    wallet,
    side,
    sol: tokens / 1e6,
    tokens,
    atMs: launch + secondsAfterLaunch * 1000,
  });
  // The dev's create buy, two snipers inside 30s, a late buyer, then the bags move.
  const history = [
    t("dev", "buy", 50_000_000, 0),
    t("s1", "buy", 20_000_000, 5),
    t("s2", "buy", 10_000_000, 29),
    t("late", "buy", 30_000_000, 31),
    t("s1", "sell", 15_000_000, 120),
    t("dev", "sell", 25_000_000, 200),
    t("s2", "buy", 10_000_000, 300),
  ];

  it("reads the early buyers' and the dev's bags off a whole history, as the stream's book keeps them", () => {
    const bags = chainLaunchBags(history, "dev", true);
    expect(bags).not.toBeNull();
    // s1 and s2 bought within 30s of the launch; "late" at 31s and the dev don't count.
    expect(bags!.earlyBuyerCount).toBe(2);
    // s1 holds 5M, s2 holds 20M: 25M of 1B.
    expect(bags!.earlyBuyerHoldPct).toBeCloseTo(2.5);
    // Sold 15M of the 40M they bought.
    expect(bags!.earlyBuyerSoldShare).toBeCloseTo(15 / 40);
    expect(bags!.devSoldShare).toBeCloseTo(0.5);
  });

  it("reads the same bags from a newest-first page: the launch is the oldest trade", () => {
    expect(chainLaunchBags([...history].reverse(), "dev", true)).toEqual(
      chainLaunchBags(history, "dev", true),
    );
  });

  it("leaves the dev unknown without a creator, and reads a creator who never bought as no bag", () => {
    const bags = chainLaunchBags(history, null, true);
    expect(bags!.devSoldShare).toBeNull();
    // Without a creator the dev's buy is the launch's first buy: an early buyer like the others.
    expect(bags!.earlyBuyerCount).toBe(3);
    expect(chainLaunchBags(history, "someoneElse", true)!.devSoldShare).toBeNull();
  });

  it("says nothing about a page that isn't the whole history, and reads an unbought launch as no early buyers", () => {
    expect(chainLaunchBags(history, "dev", false)).toBeNull();
    expect(chainLaunchBags([], "dev", true)).toEqual({
      earlyBuyerCount: 0,
      earlyBuyerHoldPct: 0,
      earlyBuyerSoldShare: null,
      devSoldShare: null,
    });
  });

  it("never reads a sold bag below empty, and a sell before any buy opens no bag", () => {
    const bags = chainLaunchBags(
      [t("a", "buy", 1_000, 0), t("a", "sell", 5_000, 10), t("b", "sell", 10, 1)],
      null,
      true,
    );
    expect(bags).toMatchObject({ earlyBuyerCount: 1, earlyBuyerHoldPct: 0, earlyBuyerSoldShare: 1 });
  });
});

describe("withLaunchBags", () => {
  it("fills only the launch-bag fields the flow lacks, and leaves the flow alone without bags", () => {
    const bags = { earlyBuyerCount: 2, earlyBuyerHoldPct: 2.5, earlyBuyerSoldShare: 0.4, devSoldShare: 0.5 };
    const stream = { ...EMPTY_TRADE_FLOW, earlyBuyerCount: 7, uniqueBuyers5m: 3 };
    expect(withLaunchBags(stream, bags)).toMatchObject({
      earlyBuyerCount: 7,
      earlyBuyerHoldPct: 2.5,
      earlyBuyerSoldShare: 0.4,
      devSoldShare: 0.5,
      uniqueBuyers5m: 3,
    });
    expect(withLaunchBags(undefined, bags)).toMatchObject({ ...EMPTY_TRADE_FLOW, ...bags });
    expect(withLaunchBags(stream, null)).toBe(stream);
    expect(withLaunchBags(undefined, null)).toBeUndefined();
  });
});

/**
 * Program audit 2026-11-28, signal study SG-1 and card 4: the second-level trade shape just before
 * a decision, read off the live tape's page. The study's cautions are what these pin: the reading
 * is as of the page's read, and a busy coin's short page reads over what it covers instead of
 * going null.
 */
describe("chainTradeShape", () => {
  const now = sec(600);
  const ct = (wallet: string, side: "buy" | "sell", sol: number, secAgo: number, tokens = sol * 1_000) => ({
    wallet,
    side,
    sol,
    tokens,
    atMs: now - secAgo * 1000,
  });

  it("reads the last minute's buys, sizes and net SOL from a page that reaches back past it", () => {
    const shape = chainTradeShape(
      [
        ct("old", "buy", 5, 200),
        ct("a", "buy", 0.2, 50),
        ct("b", "buy", 2, 40),
        ct("a", "sell", 0.1, 35, 100),
        ct("c", "buy", 0.4, 20),
        ct("c", "buy", 0.6, 10),
        ct("d", "buy", 1, 4),
      ],
      now,
      false,
    );
    expect(shape).toMatchObject({
      shapeAgeSec: null,
      shapeTrades: 7,
      shapeWholeHistory: 0,
      shapeSecSinceTrade: 4,
      shapeBuys30s: 3,
      shapeBuys1m: 5,
      shapeSells1m: 1,
      shapeBuyers1m: 4,
      shapeNetSol30s: 2,
      shapeNetSol1m: 4.1,
      shapeMedBuySol30s: 0.6,
      shapeMedBuySol1m: 0.6,
      // 2 + 1 of the 4.2 SOL bought came in buys of 1 SOL or more; b's 2 SOL is the biggest buyer.
      shapeBigBuyShare1m: 0.714,
      shapeTopBuyerShare1m: 0.476,
      // Three buys in the newest 30 seconds against two in the 30 before.
      shapeBuyAccel30s: 1.333,
    });
  });

  it("says who has already sold out and how much the top five hold, from the bags built on the page", () => {
    const shape = chainTradeShape(
      [
        ct("a", "buy", 1, 50, 1_000),
        ct("a", "sell", 1, 40, 980),
        ct("b", "buy", 1, 30, 1_000),
        ct("c", "buy", 1, 20, 3_000),
        // Sold before buying on the page: its bag started before it, so it is not counted.
        ct("x", "sell", 1, 15, 5_000),
      ],
      now,
      false,
    );
    // a kept 2% of what it bought: out. b and c hold everything.
    expect(shape.shapeSoldOutShare).toBeCloseTo(1 / 3, 3);
    expect(shape.shapeTop5HoldShare).toBe(1);
  });

  it("reads a busy coin's short page over the span it covers instead of going null", () => {
    // Ten buys in the last ten seconds, with older trades behind the page.
    const trades = Array.from({ length: 10 }, (_, i) => ct(`w${i}`, "buy", 0.5, 10 - i));
    const shape = chainTradeShape(trades, now, false);
    // Ten buys over ten seconds is sixty a minute.
    expect(shape.shapeBuys1m).toBe(60);
    expect(shape.shapeBuyers1m).toBe(10);
    expect(shape.shapeMedBuySol1m).toBe(0.5);
    expect(shape.shapeTrades).toBe(10);
    // The same page as a whole history is ten buys in a minute: nothing came before.
    expect(chainTradeShape(trades, now, true).shapeBuys1m).toBe(10);
  });

  it("knows nothing from an empty page unless it is the coin's whole history", () => {
    expect(chainTradeShape([], now, false).shapeTrades).toBeNull();
    expect(chainTradeShape([], now, true)).toMatchObject({
      shapeTrades: 0,
      shapeWholeHistory: 1,
      shapeBuys1m: 0,
      shapeSecSinceTrade: null,
    });
    // Trades after the read are not part of it.
    expect(chainTradeShape([ct("a", "buy", 1, -5)], now, false).shapeTrades).toBeNull();
  });

  it("is recorded on the decision row, read back in a replay, and fed to the learners", () => {
    const shape = { ...chainTradeShape([ct("a", "buy", 1, 5)], now, true), shapeAgeSec: 3 };
    const base = {
      mintAddress: MINT,
      priceUsd: 1,
      marketCapUsd: 100_000,
      narrativeTags: [],
      rugScreen: { passed: true, reasons: [] },
      score: { momentum: 0, holderHealth: 0, age: 0, narrative: 0, total: 0 },
    } as unknown as ScoredToken;
    const features = buildCandidateFeatures({ ...base, tradeShape: shape });
    for (const name of TRADE_SHAPE_FEATURES) {
      expect(CANDIDATE_FEATURE_NAMES).toContain(name);
      expect(LEARNER_FEATURE_NAMES).toContain(name);
      expect(features[name]).toBe(shape[name]);
    }
    expect(scoredFromFeatures(features, 1, 100_000).tradeShape).toEqual(shape);
    // A row without the reading carries nulls, not zeros.
    const none = buildCandidateFeatures(base);
    for (const name of TRADE_SHAPE_FEATURES) expect(none[name]).toBeNull();
  });

  // Drift study 2026-12-11: who trades both sides of the last 30 s to 2 minutes.
  it("reads the flips: buys per wallet, the sell share, wallets in and out, same-size buys", () => {
    const shape = chainTradeShape(
      [
        ct("old", "buy", 5, 200),
        ct("a", "buy", 1, 100),
        ct("a", "buy", 1, 90),
        ct("a", "sell", 2, 80),
        ct("b", "buy", 0.5, 50),
        ct("c", "buy", 0.5, 40),
        ct("d", "buy", 0.5, 25),
        ct("d", "sell", 0.3, 20),
        ct("e", "buy", 0.5, 15),
        ct("f", "buy", 0.8, 10),
        ct("g", "sell", 1, 5),
        // Dust is left out, as on the trade tape the study read.
        ct("dust", "buy", 0.01, 3),
        ct("dust", "sell", 0.01, 2),
      ],
      now,
      false,
    );
    expect(shape).toMatchObject({
      // a bought twice, b to f once each: 7 buys by 6 wallets in two minutes.
      shapeBuysPerBuyer2m: 1.167,
      // Last minute: 2.8 SOL bought, 1.3 sold.
      shapeSellShare1m: 0.317,
      // Two minutes: 4.8 bought, 3.3 sold.
      shapeSellShare2m: 0.407,
      // d and g sold in the last 30 s.
      shapeSellers30s: 2,
      // Of d, e and f (the last 30 s's buyers), d also sold: 0.3 of the 1.8 SOL bought.
      shapeFlipShare30s: 0.333,
      shapeFlipSol30s: 0.167,
      // a and d of six buyers over two minutes.
      shapeFlipShare2m: 0.333,
      // Four of the minute's five buys were 0.5 SOL.
      shapeSameSizeShare1m: 0.8,
      shapeMedBuySol2m: 0.5,
    });
  });

  it("reads the flips over a short page's span and leaves the same-size share to five buys", () => {
    // Four buys and a seller in the last ten seconds, with older trades behind the page.
    const shape = chainTradeShape(
      [
        ct("a", "buy", 1, 10),
        ct("b", "buy", 1, 8),
        ct("b", "sell", 1, 6),
        ct("c", "buy", 1, 4),
        ct("d", "buy", 2, 2),
      ],
      now,
      false,
    );
    // One seller over ten seconds is three over thirty.
    expect(shape.shapeSellers30s).toBe(3);
    expect(shape.shapeFlipShare30s).toBe(0.25);
    expect(shape.shapeSameSizeShare1m).toBeNull();
  });

  it("records the flips on the decision row and keeps them from the learners", () => {
    const shape = {
      ...chainTradeShape([ct("a", "buy", 1, 5), ct("a", "sell", 1, 2)], now, true),
      shapeAgeSec: 3,
    };
    const base = {
      mintAddress: MINT,
      priceUsd: 1,
      marketCapUsd: 100_000,
      narrativeTags: [],
      rugScreen: { passed: true, reasons: [] },
      score: { momentum: 0, holderHealth: 0, age: 0, narrative: 0, total: 0 },
    } as unknown as ScoredToken;
    const features = buildCandidateFeatures({ ...base, tradeShape: shape });
    for (const name of TRADE_FLIP_FEATURES) {
      expect(CANDIDATE_FEATURE_NAMES).toContain(name);
      expect(LEARNER_FEATURE_NAMES).not.toContain(name);
      expect(features[name]).toBe(shape[name]);
    }
    expect(features.shapeFlipShare2m).toBe(1);
    expect(scoredFromFeatures(features, 1, 100_000).tradeShape).toEqual(shape);
    const none = buildCandidateFeatures(base);
    for (const name of TRADE_FLIP_FEATURES) expect(none[name]).toBeNull();
  });
});
