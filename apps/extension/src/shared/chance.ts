import { usdShort } from "./format";
import { CHANCE_LEVELS, type ChancePrefs } from "./tooltip";
import type { ChanceCoin, ChanceHit, OverlayToken, Site } from "./types";

/**
 * Second Chance's bookkeeping (user ask 2026-12-16), pure so the worker and the tests agree: which
 * coins are still followed, a look at a coin, and a read of their market caps with the moves it
 * brings. A coin is followed for the reader's window after they last had its page open, and its
 * move is measured from its market cap at the first look in that stretch.
 */

/** The most coins followed at once (the API's stats read takes 100). */
export const CHANCE_MAX_COINS = 100;

/** The coins still inside the window, newest look first. */
export function liveCoins(coins: readonly ChanceCoin[], prefs: ChancePrefs, now: number): ChanceCoin[] {
  const windowMs = prefs.windowMinutes * 60_000;
  return coins
    .filter((c) => now - c.lastAt < windowMs)
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, CHANCE_MAX_COINS);
}

/** A look at a coin's page: a new coin starts followed, one already followed is looked at again. */
export function noteView(coins: readonly ChanceCoin[], mint: string, site: Site, now: number): ChanceCoin[] {
  const known = coins.find((c) => c.mint === mint);
  if (known) return coins.map((c) => (c.mint === mint ? { ...c, lastAt: now } : c));
  return [
    {
      mint,
      site,
      firstAt: now,
      lastAt: now,
      baseMcapUsd: null,
      nowMcapUsd: null,
      peakX: null,
      hit: 0,
      dropped: false,
      untracked: false,
      token: null,
    },
    ...coins,
  ];
}

/**
 * A read of the followed coins' numbers (/stats, by mint; a coin missing from it isn't tracked):
 * the first number a coin gets is its base, and each later one is measured against it. A level is
 * alerted once per coin, the highest reached only (a coin that jumps past 2x and 4x in one read
 * brings one alert, for 4x); the drop once.
 */
export function readCoins(
  coins: readonly ChanceCoin[],
  read: Readonly<Record<string, Omit<OverlayToken, "modelCalls" | "filterMatches" | "ai">>>,
  prefs: ChancePrefs,
): { coins: ChanceCoin[]; hits: ChanceHit[] } {
  const levels = CHANCE_LEVELS.filter((l) => prefs.levels[l]);
  const hits: ChanceHit[] = [];
  const next = coins.map((coin): ChanceCoin => {
    const got = read[coin.mint];
    if (!got) return { ...coin, untracked: coin.baseMcapUsd === null };
    const token: OverlayToken = { ...got, modelCalls: [], filterMatches: [], ai: null };
    const mcap = got.liveMcapUsd ?? got.stats?.marketCapUsd ?? null;
    if (mcap === null || mcap <= 0) return { ...coin, token, untracked: false };
    if (coin.baseMcapUsd === null)
      return { ...coin, token, untracked: false, baseMcapUsd: mcap, nowMcapUsd: mcap, peakX: 1 };
    const x = mcap / coin.baseMcapUsd;
    const updated: ChanceCoin = {
      ...coin,
      token,
      untracked: false,
      nowMcapUsd: mcap,
      peakX: Math.max(coin.peakX ?? 1, x),
    };
    const reached = levels.filter((l) => x >= l).pop() ?? 0;
    const hit = {
      mint: coin.mint,
      symbol: got.symbol,
      x,
      baseMcapUsd: coin.baseMcapUsd,
      nowMcapUsd: mcap,
      firstAt: coin.firstAt,
    };
    if (reached > coin.hit) {
      hits.push({ ...hit, level: reached });
      updated.hit = reached;
    }
    if (prefs.dropPct > 0 && !coin.dropped && x <= 1 - prefs.dropPct / 100) {
      hits.push({ ...hit, level: 0 });
      updated.dropped = true;
    }
    return updated;
  });
  return { coins: next, hits };
}

/** A hit's words, for the notification and the toast. */
export function hitWords(hit: ChanceHit, now: number): { title: string; message: string } {
  const coin = hit.symbol ?? `${hit.mint.slice(0, 4)}…${hit.mint.slice(-4)}`;
  const mins = Math.max(1, Math.round((now - hit.firstAt) / 60_000));
  const since = mins < 60 ? `${mins}m` : `${(mins / 60).toFixed(mins < 600 ? 1 : 0)}h`;
  const title =
    hit.level > 0
      ? `${coin} is ${hit.x.toFixed(1)}x since you viewed it`
      : `${coin} is down ${Math.round((1 - hit.x) * 100)}% since you viewed it`;
  return {
    title,
    message: `Viewed ${since} ago at ${usdShort(hit.baseMcapUsd)}, now ${usdShort(hit.nowMcapUsd)}.`,
  };
}
