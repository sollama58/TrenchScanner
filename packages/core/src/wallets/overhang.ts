/**
 * Overhang (owner pick 2026-12-06, the Long Tail hackathon): the profit a coin's largest wallets
 * have not yet sold, set against the liquidity that would have to pay for it. A buyer's question
 * no holder list answers: not who holds the coin, but what each holder paid, and so who is sitting
 * on a profit they can take out of the next buyer.
 *
 * Read from CoinGecko's top holders (with profit detail) and top traders
 * (datasources/coingeckoOverhang.ts), both Analyst-plan endpoints marked beta: any field can come
 * back null, so everything here is pure, tolerant of holes, and says how much it could read.
 * Recorded only (the worker's overhangJob.ts): nothing screens, scores or alerts on it yet.
 */

/** A top-holder row as CoinGecko sends it, numbers read. */
export interface OverhangHolderRow {
  address: string;
  rank: number | null;
  label: string | null;
  /** Tokens held. */
  amount: number | null;
  /** Share of supply, percent. */
  pct: number | null;
  avgBuyUsd: number | null;
  unrealizedUsd: number | null;
  realizedUsd: number | null;
}

/** A top-trader row as CoinGecko sends it, numbers read. */
export interface OverhangTraderRow {
  address: string;
  label: string | null;
  /** Tokens held now; null when CoinGecko didn't say. */
  balance: number | null;
  avgBuyUsd: number | null;
  unrealizedUsd: number | null;
  realizedUsd: number | null;
  buyTokens: number | null;
  sellTokens: number | null;
  buyUsd: number | null;
  sellUsd: number | null;
}

/** One wallet of a reading: a holder, a trader, or both joined on the address. */
export interface OverhangWallet {
  address: string;
  label: string | null;
  holderRank: number | null;
  pct: number | null;
  /** Tokens held; null when neither list said and it could not be estimated. */
  held: number | null;
  /**
   * Whether `held` is bought minus sold, from a trader row with no balance: transfers in or out
   * are not in it.
   */
  heldEstimated: boolean;
  avgBuyUsd: number | null;
  realizedUsd: number | null;
  /** CoinGecko's own unrealized figure, used when the holding or the cost is missing. */
  cgUnrealizedUsd: number | null;
}

function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function attributes(raw: unknown): Record<string, unknown> | null {
  return record(record(record(raw)?.data)?.attributes);
}
/** Solana addresses only: the rows are joined to our own wallet tables on it. */
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** CoinGecko's top_holders answer, read. Rows without a usable address are dropped. */
export function parseTopHolders(raw: unknown): { updatedAt: Date | null; holders: OverhangHolderRow[] } {
  const attrs = attributes(raw);
  const updated = text(attrs?.last_updated_at);
  const updatedAt = updated && Number.isFinite(Date.parse(updated)) ? new Date(updated) : null;
  const rows = Array.isArray(attrs?.holders) ? attrs.holders : [];
  const holders: OverhangHolderRow[] = [];
  for (const entry of rows) {
    const row = record(entry);
    const address = text(row?.address);
    if (!row || !address || !ADDRESS.test(address)) continue;
    holders.push({
      address,
      rank: num(row.rank),
      label: text(row.label),
      amount: num(row.amount),
      pct: num(row.percentage),
      avgBuyUsd: num(row.average_buy_price_usd),
      unrealizedUsd: num(row.unrealized_pnl_usd),
      realizedUsd: num(row.realized_pnl_usd),
    });
  }
  return { updatedAt, holders };
}

/** CoinGecko's top_traders answer, read. Rows without a usable address are dropped. */
/** What CoinGecko's token endpoint says of a coin's market; each null when it does not say. */
export interface OverhangTokenMarket {
  symbol: string | null;
  name: string | null;
  priceUsd: number | null;
  /** The USD in the coin's pools, both sides (total_reserve_in_usd): the scan's liquidityUsd counts the same. */
  liquidityUsd: number | null;
  /** The circulating market cap where CoinGecko has one, else the fully diluted value. */
  marketCapUsd: number | null;
}

/** Reads GET /networks/solana/tokens/{mint}. Untrusted: every field is checked, the texts capped. */
export function parseTokenMarket(raw: unknown): OverhangTokenMarket {
  const attributes = (raw as { data?: { attributes?: Record<string, unknown> } } | null)?.data?.attributes;
  const a = attributes !== null && typeof attributes === "object" ? attributes : {};
  const positive = (value: unknown) => {
    const n = num(value);
    return n !== null && n > 0 ? n : null;
  };
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, 64) : null;
  return {
    symbol: text(a.symbol),
    name: text(a.name),
    priceUsd: positive(a.price_usd),
    liquidityUsd: positive(a.total_reserve_in_usd),
    marketCapUsd: positive(a.market_cap_usd) ?? positive(a.fdv_usd),
  };
}

export function parseTopTraders(raw: unknown): OverhangTraderRow[] {
  const attrs = attributes(raw);
  const rows = Array.isArray(attrs?.traders) ? attrs.traders : [];
  const traders: OverhangTraderRow[] = [];
  for (const entry of rows) {
    const row = record(entry);
    const address = text(row?.address);
    if (!row || !address || !ADDRESS.test(address)) continue;
    traders.push({
      address,
      label: text(row.label) ?? text(row.name),
      balance: num(row.token_balance),
      avgBuyUsd: num(row.average_buy_price_usd),
      unrealizedUsd: num(row.unrealized_pnl_usd),
      realizedUsd: num(row.realized_pnl_usd),
      buyTokens: num(row.total_buy_token_amount),
      sellTokens: num(row.total_sell_token_amount),
      buyUsd: num(row.total_buy_usd),
      sellUsd: num(row.total_sell_usd),
    });
  }
  return traders;
}

/**
 * The two lists as one wallet list, joined on the address. A holder row's amount is the chain's
 * balance, so it wins over a trader row's; a trader with no balance gets bought minus sold (marked
 * estimated). `exclude` drops addresses that are not anyone's bag: the coin's pool or curve.
 */
export function mergeOverhangWallets(
  holders: readonly OverhangHolderRow[],
  traders: readonly OverhangTraderRow[],
  exclude: ReadonlySet<string> = new Set(),
): OverhangWallet[] {
  const byAddress = new Map<string, OverhangWallet>();
  for (const h of holders) {
    if (exclude.has(h.address) || byAddress.has(h.address)) continue;
    byAddress.set(h.address, {
      address: h.address,
      label: h.label,
      holderRank: h.rank,
      pct: h.pct,
      held: h.amount,
      heldEstimated: false,
      avgBuyUsd: h.avgBuyUsd,
      realizedUsd: h.realizedUsd,
      cgUnrealizedUsd: h.unrealizedUsd,
    });
  }
  for (const t of traders) {
    if (exclude.has(t.address)) continue;
    const known = byAddress.get(t.address);
    if (known) {
      known.label ??= t.label;
      known.held ??= t.balance;
      known.avgBuyUsd ??= t.avgBuyUsd;
      known.realizedUsd ??= t.realizedUsd;
      known.cgUnrealizedUsd ??= t.unrealizedUsd;
      continue;
    }
    const net =
      t.buyTokens !== null && t.sellTokens !== null ? Math.max(0, t.buyTokens - t.sellTokens) : null;
    byAddress.set(t.address, {
      address: t.address,
      label: t.label,
      holderRank: null,
      pct: null,
      held: t.balance ?? net,
      heldEstimated: t.balance === null && net !== null,
      avgBuyUsd: t.avgBuyUsd,
      realizedUsd: t.realizedUsd,
      cgUnrealizedUsd: t.unrealizedUsd,
    });
  }
  return [...byAddress.values()];
}

/**
 * A wallet's profit not yet sold, in USD (negative: it is under water). Its holding times the gap
 * between the price now and what it paid on average; CoinGecko's own unrealized figure when the
 * holding or the cost is missing; null when there is no cost to measure against (a wallet that was
 * sent its coins, the pool).
 */
export function unsoldProfitUsd(wallet: OverhangWallet, priceUsd: number | null): number | null {
  if (
    priceUsd !== null &&
    priceUsd > 0 &&
    wallet.held !== null &&
    wallet.held > 0 &&
    wallet.avgBuyUsd !== null &&
    wallet.avgBuyUsd > 0
  )
    return wallet.held * (priceUsd - wallet.avgBuyUsd);
  if (wallet.held === 0) return wallet.avgBuyUsd !== null ? 0 : null;
  return wallet.cgUnrealizedUsd;
}

export interface OverhangSummary {
  /** Wallets in the reading, after the join. */
  walletsRead: number;
  /** Of those, the ones still holding with a cost to measure against. */
  walletsWithBasis: number;
  walletsInProfit: number;
  walletsUnderwater: number;
  /** The sum of the unsold profits (the wallets in profit only), USD. */
  unsoldProfitUsd: number;
  /** The sum of the unsold losses (the wallets under water only), USD, as a positive number. */
  underwaterUsd: number;
  /** Profit the wallets read have already taken, USD (the positive realized figures). */
  realizedUsd: number;
  /** The share of the unsold profit in its five largest wallets, 0-1; null with no unsold profit. */
  top5Share: number | null;
  /** Unsold profit over the pool's liquidity; null when the liquidity is unknown. */
  overhang: number | null;
  /** Unsold profit over the market cap; null when the market cap is unknown. */
  overhangToMcap: number | null;
  /** Wallets under water over the wallets with a cost, 0-1; null with none. */
  underwaterShare: number | null;
}

export interface OverhangMarket {
  priceUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
}

const positive = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;

/** The coin-level reading over `wallets` at `market`'s price. */
export function summarizeOverhang(
  wallets: readonly OverhangWallet[],
  market: OverhangMarket,
): OverhangSummary {
  const profits: number[] = [];
  let underwaterUsd = 0;
  let walletsUnderwater = 0;
  let walletsWithBasis = 0;
  let realizedUsd = 0;
  for (const w of wallets) {
    if (w.realizedUsd !== null && w.realizedUsd > 0) realizedUsd += w.realizedUsd;
    if (w.held === 0) continue;
    const unsold = unsoldProfitUsd(w, market.priceUsd);
    if (unsold === null) continue;
    walletsWithBasis += 1;
    if (unsold > 0) profits.push(unsold);
    else if (unsold < 0) {
      underwaterUsd -= unsold;
      walletsUnderwater += 1;
    }
  }
  profits.sort((a, b) => b - a);
  const unsoldTotal = profits.reduce((sum, p) => sum + p, 0);
  return {
    walletsRead: wallets.length,
    walletsWithBasis,
    walletsInProfit: profits.length,
    walletsUnderwater,
    unsoldProfitUsd: unsoldTotal,
    underwaterUsd,
    realizedUsd,
    top5Share: unsoldTotal > 0 ? profits.slice(0, 5).reduce((sum, p) => sum + p, 0) / unsoldTotal : null,
    overhang: positive(market.liquidityUsd) ? unsoldTotal / market.liquidityUsd : null,
    overhangToMcap: positive(market.marketCapUsd) ? unsoldTotal / market.marketCapUsd : null,
    underwaterShare: walletsWithBasis > 0 ? walletsUnderwater / walletsWithBasis : null,
  };
}

/**
 * A wallet as a reading stores it (OverhangReading.wallets): short keys and rounded numbers, since
 * a row holds up to ~90 of them. `e` is 1 when the holding is an estimate.
 */
export interface PackedOverhangWallet {
  a: string;
  /** Tokens held. */
  h: number | null;
  /** Average buy price, USD. */
  b: number | null;
  /** Realized profit, USD. */
  r: number | null;
  /** CoinGecko's unrealized figure, USD. */
  u: number | null;
  /** Rank in the top-holder list. */
  k?: number;
  /** CoinGecko's label for the address. */
  l?: string;
  e?: 1;
}

const round = (n: number | null, digits: number): number | null =>
  n === null ? null : Number(n.toPrecision(digits));

export function packOverhangWallets(wallets: readonly OverhangWallet[]): PackedOverhangWallet[] {
  return wallets.map((w) => ({
    a: w.address,
    h: round(w.held, 9),
    b: round(w.avgBuyUsd, 6),
    r: round(w.realizedUsd, 6),
    u: round(w.cgUnrealizedUsd, 6),
    ...(w.holderRank !== null ? { k: w.holderRank } : {}),
    ...(w.label !== null ? { l: w.label.slice(0, 60) } : {}),
    ...(w.heldEstimated ? { e: 1 as const } : {}),
  }));
}
