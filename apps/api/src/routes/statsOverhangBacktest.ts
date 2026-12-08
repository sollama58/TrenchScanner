import { prisma, Prisma } from "@trenchscanner/core";

/**
 * Overhang, backtested on the calls the trade tape already holds (owner ask 2026-12-08: "is there a
 * more efficient way to calculate it ... so we can use it as an input for Exits and keep it after
 * the 31st"). The hackathon's reading comes from CoinGecko's Analyst key, three days old and gone
 * on 2026-12-31; this asks the question of our own data first: over every called coin whose tape
 * is complete, did the profit its holders had not sold at the call, set against the SOL in the
 * curve, say anything about how the call ended?
 *
 * Built from TokenWalletActivity alone, with no dollar price:
 *  - the tokens out of the curve at the call are the holders' balances at the anchor summed, and
 *    Pump.fun's curve is a fixed constant product, so that sum gives the price in SOL and the real
 *    SOL in the curve (the liquidity a seller is paid from). Coins past the curve are left out.
 *  - a wallet's cost is its SOL in over its tokens bought.
 *
 * Two readings, because the tape's rows run to 30 minutes past the call:
 *  - "strict": only wallets holding exactly what they bought (never sold, nothing bought later, so
 *    every buy came before the call), scaled up to all holders. No look-ahead.
 *  - "loose": every holder with a buy. A buy made after the call is in its cost, and a coin that
 *    ran has dearer late buys, which makes winners read lighter than they were: read it as an
 *    upper bound on the effect, the strict one as the finding.
 *
 * Tokens that arrived by transfer have no cost here; their share of the holders' supply is
 * reported, since it is what a transfer-aware calculation would add.
 */

/** Pump.fun's curve at launch: 30 virtual SOL against 1,073,000,000 virtual tokens, 793,100,000 of them for sale. */
const VIRTUAL_SOL = 30;
const VIRTUAL_TOKENS = 1_073_000_000;
const CURVE_TOKENS = 793_100_000;
const CURVE_K = VIRTUAL_SOL * VIRTUAL_TOKENS;

/** The hackathon page's bands (routes/overhang.ts OVERHANG_BANDS), by unsold profit over liquidity. */
export const BACKTEST_BANDS = [0, 0.25, 1, 3] as const;
/** The strict reading needs this share of the holders' supply in wallets it can cost exactly. */
const STRICT_MIN_COVER = 0.5;

/** The curve's price (SOL a token) and real SOL once `sold` tokens are out of it; null off the curve. */
export function curveAt(sold: number): { priceSol: number; liquiditySol: number } | null {
  if (!Number.isFinite(sold) || sold <= 0 || sold >= CURVE_TOKENS) return null;
  const tokens = VIRTUAL_TOKENS - sold;
  const sol = CURVE_K / tokens;
  return { priceSol: sol / tokens, liquiditySol: sol - VIRTUAL_SOL };
}

export interface BacktestCoin {
  overhang: number | null;
  /** Tokens out of the curve at the call: how far the coin had already run. */
  sold?: number;
  won: boolean;
  /** Fell to the stop without reaching 2x first. */
  stopped: boolean;
}
export interface BacktestBand {
  from: number;
  to: number | null;
  calls: number;
  wins: number;
  stops: number;
  winPct: number | null;
  stopPct: number | null;
}

function band(from: number, to: number | null, coins: readonly BacktestCoin[]): BacktestBand {
  const wins = coins.filter((c) => c.won).length;
  const stops = coins.filter((c) => c.stopped).length;
  const pct = (n: number) => (coins.length === 0 ? null : Math.round((n / coins.length) * 1000) / 10);
  return { from, to, calls: coins.length, wins, stops, winPct: pct(wins), stopPct: pct(stops) };
}

/** The calls by fixed band and by quarter of the readings themselves (the fixed cuts may not fit our scale). */
export function bandBacktest(coins: readonly BacktestCoin[]): {
  fixed: BacktestBand[];
  quarters: BacktestBand[];
} {
  const read = coins
    .filter((c): c is BacktestCoin & { overhang: number } => c.overhang !== null)
    .sort((a, b) => a.overhang - b.overhang);
  const fixed = BACKTEST_BANDS.map((from, i) => {
    const to = BACKTEST_BANDS[i + 1] ?? null;
    return band(
      from,
      to,
      read.filter((c) => c.overhang >= from && (to === null || c.overhang < to)),
    );
  });
  const quarters: BacktestBand[] = [];
  if (read.length >= 4)
    for (let q = 0; q < 4; q++) {
      const slice = read.slice(Math.floor((q * read.length) / 4), Math.floor(((q + 1) * read.length) / 4));
      quarters.push(band(slice[0]!.overhang, q === 3 ? null : slice[slice.length - 1]!.overhang, slice));
    }
  return { fixed, quarters };
}

export interface BacktestCurveThird {
  /** The third's span of tokens out of the curve. */
  soldFrom: number;
  soldTo: number;
  /** The third's calls, the half with the lighter overhang and the half with the heavier. */
  lighter: BacktestBand;
  heavier: BacktestBand;
}

/**
 * The same question with the run held still: the calls in thirds by how far up the curve the coin
 * was, each third split at its own median overhang. Overhang grows as a coin climbs, and so does
 * its momentum (first run 2026-12-08: more overhang went with more wins), so only a difference
 * inside a third is overhang's own.
 */
export function bandByCurve(coins: readonly BacktestCoin[]): BacktestCurveThird[] {
  const read = coins
    .filter(
      (c): c is BacktestCoin & { overhang: number; sold: number } =>
        c.overhang !== null && c.sold !== undefined,
    )
    .sort((a, b) => a.sold - b.sold);
  if (read.length < 6) return [];
  return [0, 1, 2].map((t) => {
    const third = read.slice(Math.floor((t * read.length) / 3), Math.floor(((t + 1) * read.length) / 3));
    const byOverhang = [...third].sort((a, b) => a.overhang - b.overhang);
    const mid = Math.floor(byOverhang.length / 2);
    const lighter = byOverhang.slice(0, mid);
    const heavier = byOverhang.slice(mid);
    return {
      soldFrom: third[0]!.sold,
      soldTo: third[third.length - 1]!.sold,
      lighter: band(lighter[0]!.overhang, lighter[lighter.length - 1]!.overhang, lighter),
      heavier: band(heavier[0]!.overhang, null, heavier),
    };
  });
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

interface Row {
  won: boolean;
  stopped: boolean;
  sold: number;
  holders: bigint;
  heldCosted: number | null;
  heldStrict: number | null;
  heldTransferred: number | null;
  profitLoose: number | null;
  profitStrict: number | null;
}

export async function buildOverhangBacktest(days: number, now = Date.now()) {
  const since = new Date(now - days * 86_400_000);
  // One pass per coin: the holders' balances summed give the curve's place, then each holder's
  // profit at that price. Coins off the curve (sold >= CURVE_TOKENS) drop out in `curve`.
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    WITH coins AS (
      SELECT t."tokenId",
             o."hit2xIn15m" AS won,
             (o."stoppedAt" IS NOT NULL AND o."hit2xIn15m" IS NOT TRUE) AS stopped
      FROM "TokenTradeTape" t
      JOIN "CandidateOutcome" o ON o."id" = t."outcomeId"
      WHERE t."reason" = 'called' AND t."status" = 'done' AND t."anchorAt" >= ${since}
        AND o."finalizedAt" IS NOT NULL AND o."hit2xIn15m" IS NOT NULL AND o."disqualified" IS NOT TRUE
    ), sold AS (
      SELECT a."tokenId", SUM(a."heldAtAnchor") AS sold
      FROM "TokenWalletActivity" a
      JOIN coins c ON c."tokenId" = a."tokenId"
      WHERE a."heldAtAnchor" > 0
      GROUP BY a."tokenId"
    ), curve AS (
      SELECT "tokenId", sold,
             (${CURVE_K}::float8 / (${VIRTUAL_TOKENS}::float8 - sold)) / (${VIRTUAL_TOKENS}::float8 - sold) AS price
      FROM sold
      WHERE sold > 0 AND sold < ${CURVE_TOKENS}::float8
    )
    SELECT c.won, c.stopped, v.sold,
           COUNT(*) AS holders,
           SUM(a."heldAtAnchor") FILTER (WHERE a."tokensBought" > 0) AS "heldCosted",
           SUM(a."heldAtAnchor") FILTER (
             WHERE a."tokensBought" > 0 AND a."heldAtAnchor" BETWEEN a."tokensBought" * 0.999 AND a."tokensBought" * 1.001
           ) AS "heldStrict",
           SUM(a."heldAtAnchor") FILTER (WHERE a."tokensBought" <= 0) AS "heldTransferred",
           SUM(GREATEST(0, a."heldAtAnchor" * (v.price - a."solIn" / a."tokensBought")))
             FILTER (WHERE a."tokensBought" > 0) AS "profitLoose",
           SUM(GREATEST(0, a."heldAtAnchor" * (v.price - a."solIn" / a."tokensBought"))) FILTER (
             WHERE a."tokensBought" > 0 AND a."heldAtAnchor" BETWEEN a."tokensBought" * 0.999 AND a."tokensBought" * 1.001
           ) AS "profitStrict"
    FROM coins c
    JOIN curve v ON v."tokenId" = c."tokenId"
    JOIN "TokenWalletActivity" a ON a."tokenId" = c."tokenId" AND a."heldAtAnchor" > 0
    GROUP BY c."tokenId", c.won, c.stopped, v.sold
  `);

  const loose: BacktestCoin[] = [];
  const strict: BacktestCoin[] = [];
  const transferredShare: number[] = [];
  const strictCover: number[] = [];
  for (const row of rows) {
    const curve = curveAt(row.sold);
    if (!curve || curve.liquiditySol <= 0) continue;
    const outcome = { won: row.won, stopped: row.stopped, sold: row.sold };
    transferredShare.push((row.heldTransferred ?? 0) / row.sold);
    const costed = row.heldCosted ?? 0;
    // Scaled to every holder: wallets without a cost are taken to sit like the ones with.
    loose.push({
      ...outcome,
      overhang: costed > 0 ? ((row.profitLoose ?? 0) * (row.sold / costed)) / curve.liquiditySol : null,
    });
    const cover = (row.heldStrict ?? 0) / row.sold;
    strictCover.push(cover);
    strict.push({
      ...outcome,
      overhang:
        cover >= STRICT_MIN_COVER
          ? ((row.profitStrict ?? 0) * (row.sold / row.heldStrict!)) / curve.liquiditySol
          : null,
    });
  }
  const wins = loose.filter((c) => c.won).length;
  const stops = loose.filter((c) => c.stopped).length;
  return {
    since: since.toISOString(),
    days,
    note:
      "Unsold profit of holders at the call over the real SOL in the curve, from the trade tape. " +
      "strict: wallets that never sold and bought nothing later (no look-ahead), coins with at least half " +
      "their held supply in such wallets. loose: every holder with a buy; late buys leak in, so winners read lighter.",
    calls: loose.length,
    wins,
    stops,
    winPct: loose.length ? Math.round((wins / loose.length) * 1000) / 10 : null,
    stopPct: loose.length ? Math.round((stops / loose.length) * 1000) / 10 : null,
    /** The median share of the holders' supply that arrived by transfer (no cost on the tape). */
    medianTransferredShare: median(transferredShare),
    medianStrictCover: median(strictCover),
    strict: {
      read: strict.filter((c) => c.overhang !== null).length,
      ...bandBacktest(strict),
      byCurve: bandByCurve(strict),
    },
    loose: {
      read: loose.filter((c) => c.overhang !== null).length,
      ...bandBacktest(loose),
      byCurve: bandByCurve(loose),
    },
  };
}
