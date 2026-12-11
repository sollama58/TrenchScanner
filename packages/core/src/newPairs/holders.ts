/**
 * New Pairs top-50 holder tier: the only part of the finder that spends Helius credits on
 * purpose. It checks who holds the tokens at the top of the list (the shortlist, 50 by default)
 * and nothing else.
 *
 * One check (about 4 credits for a token with under 10,000 token accounts):
 *   1. Every token account of the mint and the mint's supply (HeliusClient.getMintTokenAccounts:
 *      getProgramAccountsV2, 1 credit a page of 10,000, plus 1 for the mint account).
 *   2. The largest 100 wallets, minus burn wallets, LP programs and authorities and the
 *      launchpads' own vault authorities (launchpads.ts).
 *   3. One getMultipleAccounts over those wallets (1 credit): every program-owned one is
 *      dropped. That removes bonding curves, pools, lockers and vesting vaults without a list.
 *   4. The top 50 that remain give the shares; compared with the previous sample they give
 *      retention, new entrants and whale exits.
 *
 * Budget: every credit goes to NewPairCreditDay under "newpairs:holders", and a check only
 * starts while the day's total is under the daily cap minus a reserve kept for discovery's
 * fallback. Ported from HolDEX (newPairHolders.js) on 2026-12-07.
 */

import { HOUR, DAY, type HolderSample } from "./score.js";
import { VAULT_AUTHORITIES } from "./launchpads.js";

export const HOLDERS_CREDIT_SOURCE = "newpairs:holders";
export const TOP_N = 50;
/** Wallets stored per sample: the top 50 plus the ranks just below. */
export const KEEP_N = 100;
/** Largest wallets looked at before exclusions (one owner lookup). */
const CANDIDATES = 100;
/** Credits a day left for discovery's fallback. */
export const DISCOVERY_RESERVE = 600;
const EARLY_MS = 3 * DAY;
const EARLY_EVERY_MS = 6 * HOUR; // a token's first 3 days
const LATE_EVERY_MS = 12 * HOUR;
const RETENTION_GAP_MS = [3 * HOUR, 48 * HOUR] as const;
const EQUAL_BAG_SPREAD = 1.02; // five of the top ten within 2% of each other
const EQUAL_BAG_COUNT = 5;
/** A wallet under $1 of the token is dust; without a price, under a millionth of supply. */
const DUST_USD = 1;
const DUST_SUPPLY_DIVISOR = 1_000_000n;

export const BURN_WALLETS: ReadonlySet<string> = new Set([
  "1nc1nerator11111111111111111111111111111111", // Solana incinerator
  "1111111111111111111111111111111111111111111", // Null address (43 ones)
  "burnedFi11111111111111111111111111111111111", // burnedFi vanity address
]);

/** Programs that own AMM pool accounts: token accounts they own are pools, not holdings. */
const LP_PROGRAMS = [
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", // Raydium AMM v4
  "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", // Raydium CLMM
  "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", // Raydium CPMM
  "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", // Orca Whirlpool
  "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", // Meteora DLMM
  "Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB", // Meteora Pools
  "2wT8Yq49kHgDzXuPxZSaeLaH1qbmGXtEyPy64bL7aD3c", // Lifinity v2
  "9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP", // Orca Token Swap v2
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", // Pump.fun bonding curve
  "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", // PumpSwap AMM
];
const LP_AUTHORITIES = [
  "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1", // Raydium AMM v4 authority
  "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL", // Raydium CPMM authority
];
/** Owner of every ordinary (keypair) wallet; anything else owning the owner is a program vault. */
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

export const STATIC_EXCLUDE: ReadonlySet<string> = new Set([
  ...BURN_WALLETS,
  ...LP_PROGRAMS,
  ...LP_AUTHORITIES,
  ...VAULT_AUTHORITIES,
]);

const pct = (part: bigint, whole: bigint): number | null =>
  whole > 0n ? Number((part * 1_000_000n) / whole) / 10_000 : null;

export interface Holding {
  wallet: string;
  amount: bigint;
}

/** The largest `n` wallets of a balance map, biggest first. */
export function largest(balances: ReadonlyMap<string, bigint>, n: number): Holding[] {
  const all: Holding[] = [];
  for (const [wallet, amount] of balances) all.push({ wallet, amount });
  all.sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : a.wallet < b.wallet ? -1 : 1));
  return all.slice(0, n);
}

/** Five or more of the top ten holding near-identical bags: the sign of a bundled launch. */
export function hasEqualBags(top: readonly Holding[]): boolean {
  const amounts = top
    .slice(0, 10)
    .map((h) => Number(h.amount))
    .filter((a) => a > 0)
    .sort((a, b) => a - b);
  for (let i = 0; i + EQUAL_BAG_COUNT <= amounts.length; i++) {
    if ((amounts[i + EQUAL_BAG_COUNT - 1] as number) <= (amounts[i] as number) * EQUAL_BAG_SPREAD)
      return true;
  }
  return false;
}

export interface PreviousSample {
  takenAt: number;
  entries: { wallet: string; amount: bigint }[];
}

/**
 * What changed since the previous sample. retention12: of the previous top 50, the share still
 * holding at least half of what they held, averaged by headcount and by balance, then expressed
 * per 12 hours so samples 6 and 12 hours apart compare. null when the gap is under 3h or over 48h.
 */
export function compareSamples({
  top,
  balances,
  prev,
  takenAt,
}: {
  top: Holding[];
  balances: ReadonlyMap<string, bigint>;
  prev: PreviousSample | null;
  takenAt: number;
}): { retention12: number | null; newIn: number | null; exits: number | null } {
  if (!prev || prev.entries.length === 0) return { retention12: null, newIn: null, exits: null };
  const prevTop = prev.entries.slice(0, TOP_N);
  const prevAll = new Map(prev.entries.map((e) => [e.wallet, e.amount]));
  let kept = 0;
  let keptBalance = 0n;
  let total = 0n;
  for (const e of prevTop) {
    total += e.amount;
    if ((balances.get(e.wallet) ?? 0n) * 2n >= e.amount) {
      kept++;
      keptBalance += e.amount;
    }
  }
  const raw =
    (kept / prevTop.length + (total > 0n ? Number((keptBalance * 1_000_000n) / total) / 1_000_000 : 0)) / 2;
  const gap = takenAt - prev.takenAt;
  const retention12 =
    gap >= RETENTION_GAP_MS[0] && gap <= RETENTION_GAP_MS[1] ? Math.pow(raw, (12 * HOUR) / gap) : null;
  // New: in the top 50 now, and last time absent from the stored ranks or under a tenth of today's bag
  const newIn = top.filter((h) => (prevAll.get(h.wallet) ?? 0n) * 10n < h.amount).length;
  // Exit: a previous top-10 wallet that no longer holds enough to be in the top 50
  const floor = top.length >= TOP_N ? (top[top.length - 1] as Holding).amount : 0n;
  const exits = prevTop.slice(0, 10).filter((e) => {
    const now = balances.get(e.wallet) ?? 0n;
    return now === 0n || now < floor;
  }).length;
  return { retention12, newIn, exits };
}

/** The raw amount under which a balance is dust. */
export function dustThresholdRaw({
  priceUsd,
  decimals,
  supplyRaw,
}: {
  priceUsd: number | null;
  decimals: number | null;
  supplyRaw: bigint;
}): bigint | null {
  const price = Number(priceUsd);
  if (price > 0 && decimals != null && Number.isInteger(decimals) && decimals >= 0) {
    const raw = Math.ceil((DUST_USD / price) * Math.pow(10, decimals));
    if (Number.isFinite(raw) && raw > 0) return BigInt(raw);
  }
  if (supplyRaw > 0n) return supplyRaw / DUST_SUPPLY_DIVISOR || 1n;
  return null;
}

export interface Summary {
  takenAt: number;
  holderCount: number;
  dustCount: number | null;
  top1: number | null;
  top10: number | null;
  top50: number | null;
  devPct: number | null;
  equalBags: boolean;
  retention12: number | null;
  newIn: number | null;
  exits: number | null;
  entries: { rank: number; wallet: string; amount: bigint }[];
}

/** One full balance map → a sample. Pure. */
export function summarize({
  balances,
  supplyRaw,
  decimals,
  priceUsd,
  devWallet,
  programOwned = new Set(),
  prev = null,
  takenAt,
}: {
  balances: ReadonlyMap<string, bigint>;
  supplyRaw: bigint;
  decimals: number | null;
  priceUsd: number | null;
  devWallet: string | null;
  programOwned?: ReadonlySet<string>;
  prev?: PreviousSample | null;
  takenAt: number;
}): Summary {
  const exclude = new Set([...STATIC_EXCLUDE, ...programOwned]);
  let burned = 0n;
  for (const w of BURN_WALLETS) burned += balances.get(w) ?? 0n;
  // Shares are of supply less burned. Pool and vault balances stay in the denominator: they are
  // real supply, just not a holder.
  const supply = supplyRaw - burned;
  const kept = largest(balances, CANDIDATES)
    .filter((h) => !exclude.has(h.wallet))
    .slice(0, KEEP_N);
  const top = kept.slice(0, TOP_N);
  const sum = (list: Holding[]) => list.reduce((s, h) => s + h.amount, 0n);
  const dustRaw = dustThresholdRaw({ priceUsd, decimals, supplyRaw: supply });
  let holderCount = 0;
  let dust = 0;
  for (const [wallet, amount] of balances) {
    if (exclude.has(wallet) || amount <= 0n) continue;
    holderCount++;
    if (dustRaw != null && amount < dustRaw) dust++;
  }
  const devBalance = devWallet && !exclude.has(devWallet) ? (balances.get(devWallet) ?? 0n) : null;
  return {
    takenAt,
    holderCount,
    dustCount: dustRaw != null ? dust : null,
    top1: top[0] ? pct(top[0].amount, supply) : null,
    top10: top.length ? pct(sum(top.slice(0, 10)), supply) : null,
    top50: top.length ? pct(sum(top), supply) : null,
    devPct: devBalance == null ? null : pct(devBalance, supply),
    equalBags: hasEqualBags(top),
    ...compareSamples({ top, balances, prev, takenAt }),
    entries: kept.map((h, i) => ({ rank: i + 1, wallet: h.wallet, amount: h.amount })),
  };
}

/** A stored sample row as the score reads it. */
export function toScoreSample(row: {
  takenAt: Date;
  top1Pct: number | null;
  top10Pct: number | null;
  top50Pct: number | null;
  devPct: number | null;
  holderCount: number | null;
  dustCount: number | null;
  retention12: number | null;
  equalBags: boolean;
  walletsReadAt?: Date | null;
  walletsChecked?: number | null;
  linkedCount?: number | null;
  cexFundedCount?: number | null;
  cexFundedHolders?: number | null;
  freshCount?: number | null;
}): HolderSample {
  return {
    takenAt: row.takenAt.getTime(),
    top1: row.top1Pct,
    top10: row.top10Pct,
    top50: row.top50Pct,
    devPct: row.devPct,
    dustShare:
      row.holderCount && row.holderCount > 0 && row.dustCount != null
        ? row.dustCount / row.holderCount
        : null,
    retention12: row.retention12,
    equalBags: row.equalBags,
    wallets:
      row.walletsReadAt && row.walletsChecked
        ? {
            checked: row.walletsChecked,
            linked: row.linkedCount ?? null,
            cexFunded: row.cexFundedCount ?? null,
            cexHolders: row.cexFundedHolders ?? null,
            fresh: row.freshCount ?? null,
          }
        : null,
  };
}

/** Whether a shortlisted token is due a check. */
export function isDue(
  { graduatedAt, lastSampleAt }: { graduatedAt: number; lastSampleAt: number | null },
  now: number,
): boolean {
  if (lastSampleAt == null) return true;
  return now - lastSampleAt >= (now - graduatedAt < EARLY_MS ? EARLY_EVERY_MS : LATE_EVERY_MS);
}

/** Never-checked tokens first (best score first), then the longest-waiting. */
export function prioritize<T extends { graduatedAt: number; lastSampleAt: number | null; score: number }>(
  tokens: T[],
  now: number,
): T[] {
  return tokens
    .filter((t) => isDue(t, now))
    .sort((a, b) => {
      if ((a.lastSampleAt == null) !== (b.lastSampleAt == null)) return a.lastSampleAt == null ? -1 : 1;
      if (a.lastSampleAt == null || b.lastSampleAt == null) return b.score - a.score;
      return a.lastSampleAt - b.lastSampleAt;
    });
}
