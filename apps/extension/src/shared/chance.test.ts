import { describe, expect, it } from "vitest";
import {
  addMark,
  CHANCE_REFRESH_MS,
  hitWords,
  liveCoins,
  moveOver,
  noteView,
  readCoins,
  shownCoins,
  topMovers,
} from "./chance";
import { DEFAULT_TOOLTIP, cleanChance } from "./tooltip";
import type { ChanceCoin } from "./types";

const A = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";
const B = "So11111111111111111111111111111111111111112";
const prefs = DEFAULT_TOOLTIP.chance;
const stats = (mcap: number) => ({
  mint: A,
  symbol: "RING",
  name: null,
  image: null,
  liveMcapUsd: mcap,
  stats: null,
});

describe("Second Chance", () => {
  it("follows a viewed coin from its first look, and keeps it while looked at again", () => {
    let coins = noteView([], A, "axiom", 1_000);
    coins = noteView(coins, A, "axiom", 5_000);
    expect(coins).toHaveLength(1);
    expect(coins[0]).toMatchObject({ firstAt: 1_000, lastAt: 5_000, baseMcapUsd: null });
  });

  it("drops a coin once the window since its last look has passed", () => {
    const coins = noteView(noteView([], A, "axiom", 0), B, "gmgn", 30 * 60_000);
    // A one-hour window: A, last seen at 0, is gone at 61 minutes; B stays.
    expect(liveCoins(coins, prefs, 61 * 60_000).map((c) => c.mint)).toEqual([B]);
  });

  it("takes the first market cap as the base and alerts the highest level reached, once", () => {
    let coins: ChanceCoin[] = noteView([], A, "axiom", 0);
    ({ coins } = readCoins(coins, { [A]: stats(10_000) }, prefs));
    expect(coins[0]).toMatchObject({ baseMcapUsd: 10_000, peakX: 1 });
    // 2x and 4x are on (and 10x): a jump to 4.5x alerts 4x alone.
    let read = readCoins(coins, { [A]: stats(45_000) }, prefs);
    expect(read.hits.map((h) => h.level)).toEqual([4]);
    coins = read.coins;
    read = readCoins(coins, { [A]: stats(41_000) }, prefs);
    expect(read.hits).toEqual([]);
    expect(read.coins[0]!.peakX).toBe(4.5);
  });

  it("alerts the drop once, when it is on", () => {
    const down = cleanChance({ ...prefs, dropPct: 50 });
    let coins: ChanceCoin[] = readCoins(noteView([], A, "axiom", 0), { [A]: stats(10_000) }, down).coins;
    const read = readCoins(coins, { [A]: stats(4_000) }, down);
    expect(read.hits.map((h) => h.level)).toEqual([0]);
    coins = read.coins;
    expect(readCoins(coins, { [A]: stats(3_000) }, down).hits).toEqual([]);
  });

  it("marks a coin TrenchScanner has no numbers for", () => {
    const { coins } = readCoins(noteView([], A, "axiom", 0), {}, prefs);
    expect(coins[0]!.untracked).toBe(true);
  });

  it("keeps the window to 6 hours at most", () => {
    expect(cleanChance({ windowMinutes: 10_000 }).windowMinutes).toBe(360);
    expect(cleanChance(undefined)).toEqual(prefs);
  });

  it("words a hit", () => {
    const words = hitWords(
      { mint: A, symbol: "RING", level: 2, x: 2.3, baseMcapUsd: 10_000, nowMcapUsd: 23_000, firstAt: 0 },
      90 * 60_000,
    );
    expect(words).toEqual({
      title: "RING is 2.3x since you viewed it",
      message: "Viewed 1.5h ago at $10.0K, now $23.0K.",
    });
  });
});

describe("Second Chance's top movers (user ask 2026-12-17)", () => {
  const MIN = 60_000;
  it("keeps about a mark a minute for the last hour, however often the coins are read", () => {
    let marks: [number, number][] | undefined;
    for (let t = 0; t <= 70 * MIN; t += 15_000) marks = addMark(marks, t, 1_000 + t / 1_000);
    expect(marks!.length).toBeGreaterThan(60);
    expect(marks!.length).toBeLessThan(70);
    expect(marks![0]![0]).toBeGreaterThanOrEqual(5 * MIN);
    expect(marks![marks!.length - 1]).toEqual([70 * MIN, 1_000 + 4_200]);
    for (let i = 2; i < marks!.length; i++)
      expect(marks![i - 1]![0] - marks![i - 2]![0]).toBeGreaterThanOrEqual(MIN);
  });

  it("measures each coin's move over the span and ranks the biggest gains first", () => {
    const now = 60 * MIN;
    const coin = (mint: string, marks: [number, number][]): ChanceCoin => ({
      ...noteView([], mint, "axiom", 0)[0]!,
      marks,
    });
    const up = coin(A, [
      [now - 31 * MIN, 1_000],
      [now - 11 * MIN, 2_000],
      [now - 4 * MIN, 3_000],
      [now, 4_000],
    ]);
    const down = coin(B, [
      [now - 12 * MIN, 10_000],
      [now, 5_000],
    ]);
    // Over 10 minutes: from the last mark at or before the span's start.
    expect(moveOver(up, 10, now)).toBe(1);
    expect(moveOver(up, 30, now)).toBe(3);
    expect(moveOver(up, 3, now)).toBeCloseTo(1 / 3);
    // Read only inside the span: from its first mark.
    expect(moveOver(down, 60, now)).toBe(-0.5);
    expect(moveOver(coin(A, [[now, 1]]), 10, now)).toBeNull();
    expect(topMovers([down, up], 10, now).map((m) => m.coin.mint)).toEqual([A, B]);
    expect(topMovers([down, up], 10, now, 1)).toHaveLength(1);
  });

  it("records the market cap at each read", () => {
    const [coin] = noteView([], A, "axiom", 0);
    const first = readCoins([coin!], { [A]: stats(5_000) }, prefs, 1_000).coins;
    const second = readCoins(first, { [A]: stats(6_000) }, prefs, 2 * MIN).coins;
    expect(second[0]!.marks).toEqual([
      [1_000, 5_000],
      [2 * MIN, 6_000],
    ]);
  });
});

describe("Second Chance's list order (user ask 2026-12-17)", () => {
  const MIN = 60_000;
  it("puts a coin looked at again back on top only 30 minutes after it last went there", () => {
    let coins = noteView([], A, "axiom", 0);
    coins = noteView(coins, B, "gmgn", 5 * MIN);
    // A again 10 minutes in: still followed from this look, but B stays on top.
    coins = noteView(coins, A, "axiom", 10 * MIN);
    expect(liveCoins(coins, prefs, 11 * MIN).map((c) => c.mint)).toEqual([B, A]);
    expect(coins.find((c) => c.mint === A)).toMatchObject({ lastAt: 10 * MIN, listedAt: 0, firstAt: 0 });
    // A again once the cooldown has passed: back on top, its first look's base kept.
    coins = noteView(coins, A, "axiom", CHANCE_REFRESH_MS);
    expect(liveCoins(coins, prefs, 31 * MIN).map((c) => c.mint)).toEqual([A, B]);
    // A list saved before 0.26.0 has no listedAt: the first look stands in.
    const old = coins.map(({ listedAt: _, ...c }) => c);
    expect(liveCoins(old, prefs, 31 * MIN).map((c) => c.mint)).toEqual([B, A]);
  });
});

describe("Second Chance's untracked coins (user ask 2026-12-17)", () => {
  it("lists a coin only once TrenchScanner has a market cap for it, and picks it up when tracked later", () => {
    let coins = noteView([], A, "axiom", 0);
    coins = readCoins(coins, {}, prefs, 1_000).coins;
    expect(coins[0]!.untracked).toBe(true);
    expect(shownCoins(coins)).toEqual([]);
    // Tracked from a later read: listed from that read's market cap.
    coins = readCoins(coins, { [A]: stats(8_000) }, prefs, 60_000).coins;
    expect(shownCoins(coins).map((c) => [c.mint, c.baseMcapUsd])).toEqual([[A, 8_000]]);
  });
});
