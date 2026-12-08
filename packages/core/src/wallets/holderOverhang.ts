import type { TapeTrade } from "./tradeTape.js";

/**
 * Overhang from the chain, holders first (owner ask 2026-12-08: a calculation that "includes
 * transfers, busy coins", cheap enough to keep after the CoinGecko Analyst key ends 2026-12-31 and
 * to feed exits). CoinGecko's reading (wallets/overhang.ts) knew the cost of a handful of wallets
 * on a minutes-old coin; the trade tape (tradeTape.ts) knows every wallet's but reads every trade
 * since launch, stops short on a busy coin, and cannot cost a bag that arrived by transfer.
 *
 * Only the wallets that still hold the coin can sell it, so only their cost matters. Each holder's
 * token account lists every transaction that moved it: its buys, its sells and the transfers in
 * and out, a handful of transactions for most wallets however many trades the coin has had. Folded
 * in order they give what the wallet holds and what that cost:
 *
 *  - a buy adds its tokens at the SOL paid;
 *  - a sell or a transfer out takes the same share off the cost as off the holding (average cost);
 *  - a transfer in carries the sender's average cost at that moment, when the sender's own buys
 *    are known (one hop: a dev splitting its bag over side wallets keeps the dev's cost). A sender
 *    whose cost is not known leaves the tokens without one, counted apart rather than guessed.
 *
 * Unsold profit is then each holder's costed tokens at the current price less their cost, and
 * Overhang that sum over the SOL a seller is paid from (the curve's real SOL). Everything is in
 * SOL and whole tokens: no dollar price enters. Pure; the reads are the worker's ownOverhangJob.ts.
 */

/** Smaller than any real holding: folds that land under it are treated as empty. */
const DUST_TOKENS = 1e-6;

export interface HolderFold {
  /** Tokens the history says the wallet holds, costed and not. */
  tokens: number;
  /** The part with a known cost, and that cost in SOL. */
  costedTokens: number;
  costSol: number;
  /** Of the costed part, tokens whose cost came from a sender (a transfer in). */
  inheritedTokens: number;
  /** Tokens that arrived by transfer from a sender with no known cost. */
  unknownTokens: number;
}

/** The transfer of the mint to `wallet` in one transaction: who sent it, by the tape's 0-SOL legs. */
function senderOf(trades: readonly TapeTrade[], transfer: TapeTrade): string | null {
  let best: TapeTrade | null = null;
  for (const t of trades)
    if (t.tx === transfer.tx && t.side === "sell" && t.sol === 0 && t.wallet !== transfer.wallet)
      if (!best || t.tokens > best.tokens) best = t;
  return best?.wallet ?? null;
}

/**
 * `wallet`'s holding and cost from `trades` (every wallet's legs of the transactions read, as
 * tradesFromChainTransactions returns them; any order, repeats of a transaction's leg dropped).
 * `untilMs`/`beforeTx`: stop before that moment and transaction, for a sender's cost at the time
 * it sent. `hops`: how many transfers deep a sender's own cost may be inherited (1: the sender's
 * buys only).
 */
export function foldHolder(
  trades: readonly TapeTrade[],
  wallet: string,
  opts: { untilMs?: number; beforeTx?: string; hops?: number } = {},
): HolderFold {
  const hops = opts.hops ?? 1;
  const seen = new Set<string>();
  const own = trades
    .filter((t) => t.wallet === wallet && (opts.untilMs === undefined || t.atMs <= opts.untilMs))
    .filter((t) => t.tx !== opts.beforeTx)
    .filter((t) => {
      const key = `${t.tx}:${t.side}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    // Buys before sells inside one moment, so a wallet that buys and sells in a block never dips below zero.
    .sort((a, b) => a.atMs - b.atMs || (a.side === b.side ? 0 : a.side === "buy" ? -1 : 1));
  const fold: HolderFold = { tokens: 0, costedTokens: 0, costSol: 0, inheritedTokens: 0, unknownTokens: 0 };
  for (const t of own) {
    if (!(t.tokens > 0)) continue;
    if (t.side === "buy") {
      if (t.sol > 0) {
        fold.costedTokens += t.tokens;
        fold.costSol += t.sol;
      } else {
        const sender = hops > 0 ? senderOf(trades, t) : null;
        const sent = sender
          ? foldHolder(trades, sender, { untilMs: t.atMs, beforeTx: t.tx, hops: hops - 1 })
          : null;
        if (sent && sent.costedTokens > DUST_TOKENS) {
          fold.costedTokens += t.tokens;
          fold.costSol += t.tokens * (sent.costSol / sent.costedTokens);
          fold.inheritedTokens += t.tokens;
        } else {
          fold.unknownTokens += t.tokens;
        }
      }
    } else {
      const total = fold.costedTokens + fold.unknownTokens;
      if (total <= DUST_TOKENS) continue;
      const keep = Math.max(0, 1 - t.tokens / total);
      fold.costedTokens *= keep;
      fold.costSol *= keep;
      fold.inheritedTokens *= keep;
      fold.unknownTokens *= keep;
    }
    fold.tokens = fold.costedTokens + fold.unknownTokens;
  }
  return fold;
}

/**
 * The fold set against what the chain says the wallet holds now. History that explains more than
 * the balance (a sell not read) is scaled down to it; a balance the history does not explain (a
 * page that stopped short, a buy not read) is tokens without a cost.
 */
export function reconcileFold(fold: HolderFold, held: number): HolderFold {
  if (!(held > DUST_TOKENS))
    return { tokens: 0, costedTokens: 0, costSol: 0, inheritedTokens: 0, unknownTokens: 0 };
  if (fold.tokens <= DUST_TOKENS)
    return { tokens: held, costedTokens: 0, costSol: 0, inheritedTokens: 0, unknownTokens: held };
  if (fold.tokens > held) {
    const keep = held / fold.tokens;
    return {
      tokens: held,
      costedTokens: fold.costedTokens * keep,
      costSol: fold.costSol * keep,
      inheritedTokens: fold.inheritedTokens * keep,
      unknownTokens: fold.unknownTokens * keep,
    };
  }
  return { ...fold, tokens: held, unknownTokens: fold.unknownTokens + (held - fold.tokens) };
}

export interface HolderOverhangWallet extends HolderFold {
  wallet: string;
}

export interface HolderOverhangSummary {
  holdersRead: number;
  /** Holders with a cost for at least half of what they hold. */
  holdersCosted: number;
  holdersInProfit: number;
  /** Whole tokens the read holders hold, and the parts with a cost, inherited, and without one. */
  heldTokens: number;
  costedTokens: number;
  inheritedTokens: number;
  unknownTokens: number;
  /** Profit not sold, and losses carried, on the costed tokens at the price, in SOL. */
  unsoldSol: number;
  underwaterSol: number;
  /** The five largest unsold profits' share of the sum; null with none. */
  top5Share: number | null;
  /** Unsold profit over the liquidity; null without a price or liquidity. */
  overhang: number | null;
}

/** A wallet's unsold profit (negative under water) on its costed tokens at `priceSol`. */
export function holderUnsoldSol(wallet: HolderFold, priceSol: number): number {
  return wallet.costedTokens * priceSol - wallet.costSol;
}

export function summarizeHolderOverhang(
  wallets: readonly HolderOverhangWallet[],
  market: { priceSol: number | null; liquiditySol: number | null },
): HolderOverhangSummary {
  const sum = (pick: (w: HolderOverhangWallet) => number) => wallets.reduce((s, w) => s + pick(w), 0);
  const priced = market.priceSol !== null && market.priceSol > 0;
  const profits = priced
    ? wallets
        .map((w) => holderUnsoldSol(w, market.priceSol!))
        .filter((p) => p > 0)
        .sort((a, b) => b - a)
    : [];
  const unsoldSol = profits.reduce((s, p) => s + p, 0);
  const underwaterSol = priced
    ? wallets.reduce((s, w) => s + Math.max(0, -holderUnsoldSol(w, market.priceSol!)), 0)
    : 0;
  return {
    holdersRead: wallets.length,
    holdersCosted: wallets.filter((w) => w.tokens > 0 && w.costedTokens >= w.tokens / 2).length,
    holdersInProfit: profits.length,
    heldTokens: sum((w) => w.tokens),
    costedTokens: sum((w) => w.costedTokens),
    inheritedTokens: sum((w) => w.inheritedTokens),
    unknownTokens: sum((w) => w.unknownTokens),
    unsoldSol,
    underwaterSol,
    top5Share: unsoldSol > 0 ? profits.slice(0, 5).reduce((s, p) => s + p, 0) / unsoldSol : null,
    overhang:
      priced && market.liquiditySol !== null && market.liquiditySol > 0
        ? unsoldSol / market.liquiditySol
        : null,
  };
}

/** A reading's wallets as stored: short keys, rounded. a address, h held, c costed, s cost SOL, i inherited. */
export interface PackedHolderOverhangWallet {
  a: string;
  h: number;
  c: number;
  s: number;
  i?: number;
}

export function packHolderOverhangWallets(
  wallets: readonly HolderOverhangWallet[],
): PackedHolderOverhangWallet[] {
  return wallets.map((w) => ({
    a: w.wallet,
    h: Math.round(w.tokens),
    c: Math.round(w.costedTokens),
    s: Math.round(w.costSol * 1e6) / 1e6,
    ...(w.inheritedTokens >= 1 ? { i: Math.round(w.inheritedTokens) } : {}),
  }));
}
