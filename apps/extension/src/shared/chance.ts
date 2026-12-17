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

/**
 * A coin looked at again goes back to the top of the list only this long after it last went there
 * (user ask 2026-12-17): flipping back to a coin's page no longer reshuffles the list.
 */
export const CHANCE_REFRESH_MS = 30 * 60_000;

/** When a coin last went to the top of the list. */
const listedAt = (c: ChanceCoin) => c.listedAt ?? c.firstAt;

/** The coins still inside the window, the one last put at the top first. */
export function liveCoins(coins: readonly ChanceCoin[], prefs: ChancePrefs, now: number): ChanceCoin[] {
  const windowMs = prefs.windowMinutes * 60_000;
  return coins
    .filter((c) => now - c.lastAt < windowMs)
    .sort((a, b) => listedAt(b) - listedAt(a))
    .slice(0, CHANCE_MAX_COINS);
}

/**
 * The coins the panel lists (user ask 2026-12-17): those TrenchScanner has a market cap for. One it
 * doesn't track stays in the kept list, unlisted and unalerted, and is read again with the rest, so
 * it shows from the read that first finds it tracked, measured from that read's market cap.
 */
export function shownCoins(coins: readonly ChanceCoin[]): ChanceCoin[] {
  return coins.filter((c) => c.baseMcapUsd !== null);
}

/**
 * A look at a coin's page: a new coin starts followed at the top of the list; one already followed
 * stays followed for the window from this look, and goes back to the top only once
 * CHANCE_REFRESH_MS has passed since it last went there. Its first look's market cap stays its base.
 */
export function noteView(coins: readonly ChanceCoin[], mint: string, site: Site, now: number): ChanceCoin[] {
  const known = coins.find((c) => c.mint === mint);
  if (known)
    return coins.map((c) =>
      c.mint === mint
        ? { ...c, lastAt: now, listedAt: now - listedAt(c) >= CHANCE_REFRESH_MS ? now : listedAt(c) }
        : c,
    );
  return [
    {
      mint,
      site,
      firstAt: now,
      lastAt: now,
      listedAt: now,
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
  now = Date.now(),
): { coins: ChanceCoin[]; hits: ChanceHit[] } {
  const levels = CHANCE_LEVELS.filter((l) => prefs.levels[l]);
  const hits: ChanceHit[] = [];
  const next = coins.map((coin): ChanceCoin => {
    const got = read[coin.mint];
    if (!got) return { ...coin, untracked: coin.baseMcapUsd === null };
    const token: OverlayToken = { ...got, modelCalls: [], filterMatches: [], ai: null };
    const mcap = got.liveMcapUsd ?? got.stats?.marketCapUsd ?? null;
    if (mcap === null || mcap <= 0) return { ...coin, token, untracked: false };
    const marks = addMark(coin.marks, now, mcap);
    if (coin.baseMcapUsd === null)
      return { ...coin, token, untracked: false, baseMcapUsd: mcap, nowMcapUsd: mcap, peakX: 1, marks };
    const x = mcap / coin.baseMcapUsd;
    const updated: ChanceCoin = {
      ...coin,
      token,
      untracked: false,
      nowMcapUsd: mcap,
      peakX: Math.max(coin.peakX ?? 1, x),
      marks,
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

/** The top movers' choices of span, in minutes (user ask 2026-12-17); 10 is the default. */
export const MOVER_SPANS = [5, 10, 30, 60] as const;
export type MoverSpan = (typeof MOVER_SPANS)[number];
/** Marks are kept this long: the longest span and a little more, to find its start. */
const MARKS_MS = 65 * 60_000;
/** Marks kept apart at least this far: the newest moves forward until it is this far past the one before. */
const MARK_EVERY_MS = 60_000;

/** A coin's marks with this read's market cap added, the old ones dropped. */
export function addMark(
  marks: readonly [number, number][] | undefined,
  now: number,
  mcap: number,
): [number, number][] {
  const kept = (marks ?? []).filter(([at]) => now - at <= MARKS_MS && at <= now);
  const last = kept[kept.length - 1];
  const before = kept[kept.length - 2];
  // About one a minute however often the coins are read (every 15 s while the panel is open).
  if (last && before && last[0] - before[0] < MARK_EVERY_MS) kept.pop();
  kept.push([now, mcap]);
  return kept;
}

/**
 * A coin's move over the last `minutes`, as a fraction (0.25 for +25%): its market cap now against
 * the last mark at or before the span's start, or its first mark when the coin was first read
 * inside the span. Null with under two marks.
 */
export function moveOver(coin: ChanceCoin, minutes: number, now: number): number | null {
  const marks = coin.marks ?? [];
  if (marks.length < 2) return null;
  const start = now - minutes * 60_000;
  let from = marks[0]!;
  for (const m of marks) {
    if (m[0] > start) break;
    from = m;
  }
  const last = marks[marks.length - 1]!;
  if (from === last || from[1] <= 0) return null;
  return last[1] / from[1] - 1;
}

/** The followed coins that moved most over the span, biggest gain first. */
export function topMovers(
  coins: readonly ChanceCoin[],
  minutes: number,
  now: number,
  count = 5,
): { coin: ChanceCoin; move: number }[] {
  return coins
    .flatMap((coin) => {
      const move = moveOver(coin, minutes, now);
      return move === null ? [] : [{ coin, move }];
    })
    .sort((a, b) => b.move - a.move)
    .slice(0, count);
}
