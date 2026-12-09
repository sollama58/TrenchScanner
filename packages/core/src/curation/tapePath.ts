/**
 * A called coin's second-by-second price path rebuilt from its trade tape (user decision
 * 2026-12-08, "Backfill and keep 90 days"; project thread "Build a full stack of entry and exit
 * models"). The entry timer and the exit lab train on recorded price paths (PricePathRecord),
 * which the curve tape has saved since 2026-10-18 and the cleanup kept 21 days. The trade tape
 * (TokenWalletActivity.trades, read for every called coin from its launch to 30 minutes after the
 * call, kept 90 days, stored since 2026-10-13) holds the same trades a wallet at a time, so a
 * called coin's path can be rebuilt from it: the 12-08 entry study was built exactly this way.
 *
 * Differences from a recorded path, which the backfill's fidelity check measures on coins that
 * have both (worker's jobs/pricePathBackfill.ts):
 *   - a trade's price is its own SOL over tokens, fees included, not the curve's state after it;
 *     a second's price is the second's volume-weighted price;
 *   - a wallet with more than TAPE_TRADES_PER_WALLET trades keeps only its first and last halves,
 *     and wallets under TAPE_MIN_SOL with no role are not stored, so a busy bot's middle trades and
 *     the smallest trades are missing (the price is still set by everyone else's);
 *   - times are block times, to the second.
 * A trade whose price is more than OUTLIER_FACTOR off the median of its neighbours (a mis-parsed
 * swap) is dropped, as the study did.
 *
 * Pure: rows in the recorder's own shape (pricePathRecorder.ts PathSecond), seconds from `startAt`.
 */

/** One stored trade (wallets/tradeTape.ts StoredTrade): [ms, 1 buy | -1 sell, SOL, tokens]. */
export type TapePathTrade = readonly [atMs: number, side: number, sol: number, tokens: number];

export interface TapePathSecond {
  sec: number;
  price: number;
  netSol: number;
  changes: number;
}

/** Neighbours each side the outlier filter's median looks at. */
const MEDIAN_HALF = 5;
/** A price more than this many times off its neighbours' median is dropped. */
const OUTLIER_FACTOR = 5;

/**
 * The tape's trades in [fromMs, toMs] folded to one row per second with a trade, starting with
 * the last trade before `fromMs` (the price the path opens at). Null with fewer than two rows.
 */
export function tapePathRows(
  trades: readonly TapePathTrade[],
  fromMs: number,
  toMs: number,
): { startAt: number; rows: TapePathSecond[] } | null {
  const clean = trades
    .filter(
      (t) =>
        Array.isArray(t) &&
        Number.isFinite(t[0]) &&
        (t[1] === 1 || t[1] === -1) &&
        t[2] > 0 &&
        t[3] > 0 &&
        Number.isFinite(t[2]) &&
        Number.isFinite(t[3]),
    )
    .map((t) => ({ at: t[0], buy: t[1] === 1, sol: t[2], tokens: t[3], price: t[2] / t[3] }))
    .sort((a, b) => a.at - b.at);
  // Drop prices far off their neighbours' median.
  const kept = clean.filter((t, i) => {
    const near = clean
      .slice(Math.max(0, i - MEDIAN_HALF), i + MEDIAN_HALF + 1)
      .map((x) => x.price)
      .sort((a, b) => a - b);
    if (near.length < 3) return true;
    const med = near[Math.floor(near.length / 2)]!;
    return t.price <= med * OUTLIER_FACTOR && t.price >= med / OUTLIER_FACTOR;
  });
  let opening: (typeof kept)[number] | null = null;
  const inWindow: typeof kept = [];
  for (const t of kept) {
    if (t.at < fromMs) opening = t;
    else if (t.at <= toMs) inWindow.push(t);
  }
  const all = opening ? [opening, ...inWindow] : inWindow;
  if (all.length === 0) return null;
  const startAt = Math.floor(all[0]!.at / 1_000) * 1_000;
  const rows: (TapePathSecond & { sol: number; tokens: number })[] = [];
  for (const t of all) {
    const sec = Math.floor((t.at - startAt) / 1_000);
    let row = rows[rows.length - 1];
    if (!row || row.sec !== sec) {
      row = { sec, price: 0, netSol: 0, changes: 0, sol: 0, tokens: 0 };
      rows.push(row);
    }
    row.sol += t.sol;
    row.tokens += t.tokens;
    row.price = row.sol / row.tokens;
    row.netSol += t.buy ? t.sol : -t.sol;
    row.changes += 1;
  }
  // The opening trade is the starting state, not a change into it (as the recorder's fold).
  if (opening) rows[0]!.changes -= 1;
  if (rows.length < 2) return null;
  return { startAt, rows: rows.map(({ sec, price, netSol, changes }) => ({ sec, price, netSol, changes })) };
}

/**
 * How closely two paths of the same call agree (the backfill's fidelity check): each as prices
 * relative to the alert second, compared at `horizonsSec` after the alert. Returns the absolute
 * difference of the two log-returns at each horizon both reach (null where either doesn't).
 */
export function pathAgreement(
  a: readonly { sec: number; rel: number }[],
  b: readonly { sec: number; rel: number }[],
  horizonsSec: readonly number[],
): (number | null)[] {
  const at = (pts: readonly { sec: number; rel: number }[], sec: number) => {
    if (pts.length === 0 || pts[pts.length - 1]!.sec < sec) return null;
    let v: number | null = null;
    for (const p of pts) {
      if (p.sec > sec) break;
      v = p.rel;
    }
    return v;
  };
  return horizonsSec.map((h) => {
    const x = at(a, h);
    const y = at(b, h);
    return x !== null && y !== null && x > 0 && y > 0 ? Math.abs(Math.log(x) - Math.log(y)) : null;
  });
}
