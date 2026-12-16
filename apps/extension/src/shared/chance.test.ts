import { describe, expect, it } from "vitest";
import { hitWords, liveCoins, noteView, readCoins } from "./chance";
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
