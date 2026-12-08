import {
  createLogger,
  foldHolder,
  packHolderOverhangWallets,
  prisma,
  pumpCurveAddressOf,
  pumpSwapPoolOf,
  reconcileFold,
  summarizeHolderOverhang,
  tradesFromChainTransactions,
  WRAPPED_SOL_MINT,
  type ChainTx,
  type HeliusClient,
  type HolderOverhangWallet,
  type PoolVaults,
  type TapeTrade,
} from "@trenchscanner/core";
import type { Prisma } from "@prisma/client";
import { balanceMovesOf } from "./holderTransfers.js";

const logger = createLogger("own-overhang");

/**
 * Called coins' Overhang read from the chain, holders first (core's wallets/holderOverhang.ts;
 * owner ask 2026-12-08): a series of readings over the quarter hour after each model call, kept in
 * OwnOverhangReading beside CoinGecko's two (OverhangReading), so the two can be compared while
 * the Analyst key lasts and the series can be tested as an exit signal. Recorded only: nothing
 * screens, scores, alerts or exits on a reading.
 *
 * A coin's first reading asks for its largest holders (one call), its curve (one), each holder's
 * token-account signatures (one a holder) and the transactions behind them (one each, a handful a
 * wallet however busy the coin). Later readings ask again only for the holders whose balance
 * changed since, and only for signatures newer than the last one seen, so a minute's re-read of a
 * quiet coin is two calls. What was read is kept in memory for the coin's window; a restart reads
 * the coin again from the start.
 *
 * Spend is the job's own: OWN_OVERHANG_DAILY_CREDITS (0 is off) caps a UTC day's
 * Helius credits, counted here one per call asked and kept on each row, so the day's total
 * survives a restart. A reading that fails keeps no row: its spend is counted in memory and it is
 * not tried again. The job stops for the day at the cap; a reading under way finishes. One process
 * reads at a time (withJobLock in index.ts), so a deploy's overlap does not pay twice.
 *
 * The market a reading is set against (`market` on the row): a SOL curve's price and real SOL, or,
 * once the curve has graduated, its PumpSwap pool's (the first day's 15 coins, 2026-12-08: 12 had
 * no ratio, graduated or coin-quoted or launched elsewhere). The pool costs two calls the first
 * time and one after, in place of the curve's.
 *
 * Left for later: a coin-quoted curve or pool and a launch off Pump.fun (the reading keeps its
 * holders' cost but no ratio: "quote-coin", "none"), and a holder with over MAX_ACCOUNT_SIGNATURES
 * transactions in the coin (a bot: its tokens are counted without a cost rather than read at any
 * price).
 */

const MIN = 60_000;
/** Largest holders read, the holder-transfer map's count (core TRANSFER_TOP_N). */
const HOLDERS = 25;
/** Minutes after the call a reading is due at. The first two match CoinGecko's "alert" and "after". */
export const OWN_OVERHANG_MINUTES = [0, 1, 2, 3, 5, 7, 10, 15] as const;
/** How late a reading may still be taken for its minute: later, the next one is nearly due. */
const LATE_MS = 90_000;
/** A holder account with more signatures than this is a bot's: left uncosted. */
const MAX_ACCOUNT_SIGNATURES = 40;
/** Transactions read a reading at most, the largest holders' first. */
const MAX_TRANSACTIONS = 150;
/** Senders outside the holders whose own history is read for a transfer's cost, a reading. */
const MAX_SENDER_HOPS = 5;
/** Readings a pass at most. */
const MAX_READINGS_PER_RUN = 6;
/** Whole tokens per base unit, and SOL per lamport: Pump.fun coins have six decimals. */
const TOKEN_UNITS = 1e6;
const LAMPORTS = 1e9;

export type OwnOverhangReader = Pick<
  HeliusClient,
  | "getTopHoldersBatch"
  | "getAccountSignaturesBatch"
  | "getTransactionsBatch"
  | "getCurveStatesBatch"
  | "getPoolVaultsBatch"
  | "getTokenAmountsBatch"
>;

export interface OwnOverhangJobDeps {
  /** Null without a Helius key: the job idles. */
  reader: OwnOverhangReader | null;
  /** A UTC day's Helius credits at most; 0 is off. */
  dailyCredits: number;
  now?: () => number;
}

export interface OwnOverhangJobResult {
  enabled: boolean;
  read: number;
  failed: number;
  /** Helius credits this pass, and the UTC day's so far. */
  credits: number;
  creditsToday: number;
  /** Coins left for the next pass: over the pass's limit or the day's cap. */
  waiting: number;
  [key: string]: boolean | number;
}

interface AccountState {
  owner: string;
  /** Newest signature read, the next read's `until`. */
  lastSignature: string | null;
  /** Over MAX_ACCOUNT_SIGNATURES, or a page that came back full: not costed. */
  busy: boolean;
}

interface CoinState {
  alertAt: number;
  accounts: Map<string, AccountState>;
  /** Every leg read, by transaction, wallet and side. */
  trades: Map<string, TapeTrade>;
  /** Each holder's balance at the last reading, in whole tokens. */
  balances: Map<string, number>;
  /** Senders whose history has been read (or tried). */
  hopped: Set<string>;
  /** The graduated coin's pool vaults, once read: the curve is not asked again. */
  pool: PoolVaults | null;
}

/** Where a reading's price and liquidity came from, or why it has none. */
type Market = "curve" | "pool" | "quote-coin" | "none" | "failed";

const coins = new Map<string, CoinState>();
/**
 * Credits spent by readings that failed, by UTC day: they keep no row, so creditsToday adds them
 * (audit 2026-12-08: a failed reading's spend went uncounted and it was retried every pass). Kept
 * in memory, so a restart forgets them; the cap still holds within a process's day.
 */
const failedCredits = new Map<number, number>();
/** Readings (mint, call, minute) that failed: not tried again, so a failure is paid for once. */
const failedReadings = new Set<string>();
const readingKey = (d: { mintAddress: string; alertAt: Date; minute: number }) =>
  `${d.mintAddress}:${d.alertAt.getTime()}:${d.minute}`;

/** Test hook. */
export function resetOwnOverhang(): void {
  coins.clear();
  failedCredits.clear();
  failedReadings.clear();
}

interface Due {
  mintAddress: string;
  alertAt: Date;
  curatedAlertId: string;
  minute: number;
}

/** The reading minute due `elapsedMs` after a call: the latest scheduled one, unless it is too late for it. */
export function dueMinute(elapsedMs: number): number | null {
  if (elapsedMs < 0) return null;
  let due: number | null = null;
  for (const minute of OWN_OVERHANG_MINUTES) if (elapsedMs >= minute * MIN) due = minute;
  return due !== null && elapsedMs - due * MIN <= LATE_MS ? due : null;
}

async function dueReadings(now: number): Promise<Due[]> {
  const last = OWN_OVERHANG_MINUTES[OWN_OVERHANG_MINUTES.length - 1]!;
  const alerts = await prisma.curatedAlert.findMany({
    where: { createdAt: { gte: new Date(now - last * MIN - LATE_MS), lte: new Date(now) } },
    orderBy: { createdAt: "asc" },
    select: { id: true, createdAt: true, token: { select: { mintAddress: true } } },
  });
  // Each coin's earliest call in the window: a second seat calling it minutes later is the same run.
  const first = new Map<string, (typeof alerts)[number]>();
  for (const alert of alerts)
    if (!first.has(alert.token.mintAddress)) first.set(alert.token.mintAddress, alert);
  const due: Due[] = [];
  for (const alert of first.values()) {
    const minute = dueMinute(now - alert.createdAt.getTime());
    if (minute === null) continue;
    due.push({
      mintAddress: alert.token.mintAddress,
      alertAt: alert.createdAt,
      curatedAlertId: alert.id,
      minute,
    });
  }
  if (due.length === 0) return [];
  const done = await prisma.ownOverhangReading.findMany({
    where: { OR: due.map((d) => ({ mintAddress: d.mintAddress, alertAt: d.alertAt, minute: d.minute })) },
    select: { mintAddress: true },
  });
  const have = new Set(done.map((r) => r.mintAddress));
  // Newest calls first: their first reading cannot be taken later.
  return due
    .filter((d) => !have.has(d.mintAddress))
    .sort((a, b) => b.alertAt.getTime() - a.alertAt.getTime());
}

const tradeKey = (t: TapeTrade) => `${t.tx}:${t.wallet}:${t.side}`;

/**
 * One coin's reading; throws when a read it cannot do without failed. Adds the credits it asks for
 * to `spent` as it goes, so a reading that throws still reports what it cost.
 */
async function readCoin(
  reader: OwnOverhangReader,
  coin: Due,
  now: number,
  spent: { credits: number },
): Promise<void> {
  const mint = coin.mintAddress;
  let state = coins.get(mint);
  if (!state || state.alertAt !== coin.alertAt.getTime()) {
    state = {
      alertAt: coin.alertAt.getTime(),
      accounts: new Map(),
      trades: new Map(),
      balances: new Map(),
      hopped: new Set(),
      pool: null,
    };
    coins.set(mint, state);
  }
  const curveAddress = pumpCurveAddressOf(mint);
  const poolAddress = pumpSwapPoolOf(mint);
  const askCurve = curveAddress !== undefined && !state.pool;
  spent.credits += askCurve ? 2 : 1;
  const [topHolders, curves] = await Promise.all([
    reader.getTopHoldersBatch([mint], HOLDERS, { nowMs: now }),
    askCurve ? reader.getCurveStatesBatch([curveAddress]) : null,
  ]);
  const top = topHolders.get(mint);
  if (!top || top.status !== "found") throw new Error("holders not read");
  const supply = Number(top.supply ?? 0) / TOKEN_UNITS;
  const holders = top.holders
    .filter((h) => h.owner !== curveAddress && h.owner !== poolAddress)
    .map((h) => ({ owner: h.owner, held: (h.pct / 100) * supply, accounts: h.accounts ?? [] }));

  // Signatures: a new account from its start, a known one only when its owner's balance moved.
  const asks: { address: string; until?: string | null }[] = [];
  for (const h of holders) {
    const moved = Math.abs((state.balances.get(h.owner) ?? -1) - h.held) > 1e-6;
    for (const account of h.accounts) {
      const known = state.accounts.get(account);
      if (!known) state.accounts.set(account, { owner: h.owner, lastSignature: null, busy: false });
      if (!known || (moved && !known.busy))
        asks.push({ address: account, until: known?.lastSignature ?? null });
    }
  }
  spent.credits += asks.length;
  const pages = await reader.getAccountSignaturesBatch(asks);
  const wanted: string[] = [];
  for (const ask of asks) {
    const page = pages.get(ask.address);
    const account = state.accounts.get(ask.address)!;
    if (!page || page.status !== "found") {
      // Asked again from its start on the next reading: forgotten, it reads as a new account even
      // when its owner's balance has not moved.
      state.accounts.delete(ask.address);
      continue;
    }
    const ok = page.signatures.filter((s) => s.ok).map((s) => s.signature);
    if (page.full || ok.length > MAX_ACCOUNT_SIGNATURES) {
      account.busy = true;
      continue;
    }
    if (page.signatures[0]) account.lastSignature = page.signatures[0].signature;
    wanted.push(...ok);
  }
  const txs = new Map<string, ChainTx>();
  const read = async (signatures: string[]) => {
    const fresh = [...new Set(signatures)].filter((s) => !txs.has(s));
    if (fresh.length === 0) return;
    spent.credits += fresh.length;
    for (const [signature, tx] of await reader.getTransactionsBatch(fresh))
      if (tx && tx !== "failed") txs.set(signature, tx);
  };
  await read(wanted.slice(0, MAX_TRANSACTIONS));
  const fold = (list: readonly ChainTx[]) => {
    for (const t of tradesFromChainTransactions(mint, list).trades) state.trades.set(tradeKey(t), t);
  };
  fold([...txs.values()]);

  // One hop: a holder's transfer in from a wallet that is not itself read. The sender's token
  // account is in the transfer's own balances; its history before the transfer gives its cost.
  const holderSet = new Set(holders.map((h) => h.owner));
  const hops = new Map<string, { account: string; tokens: number }>();
  for (const [signature, tx] of txs) {
    const moves = balanceMovesOf(mint, tx);
    const legs = [...state.trades.values()].filter((t) => t.tx === signature && t.sol === 0);
    for (const sent of legs.filter((t) => t.side === "sell")) {
      if (holderSet.has(sent.wallet) || state.hopped.has(sent.wallet)) continue;
      if (!legs.some((t) => t.side === "buy" && holderSet.has(t.wallet))) continue;
      const account = moves.find((m) => m.owner === sent.wallet && m.post < m.pre)?.account;
      if (!account) continue;
      const known = hops.get(sent.wallet);
      hops.set(sent.wallet, { account, tokens: (known?.tokens ?? 0) + sent.tokens });
    }
  }
  const senders = [...hops].sort((a, b) => b[1].tokens - a[1].tokens).slice(0, MAX_SENDER_HOPS);
  if (senders.length > 0) {
    spent.credits += senders.length;
    const senderPages = await reader.getAccountSignaturesBatch(
      senders.map(([, s]) => ({ address: s.account })),
    );
    const senderSignatures: string[] = [];
    for (const [sender, { account }] of senders) {
      state.hopped.add(sender);
      const page = senderPages.get(account);
      if (!page || page.status !== "found" || page.full) continue;
      const ok = page.signatures.filter((s) => s.ok).map((s) => s.signature);
      if (ok.length <= MAX_ACCOUNT_SIGNATURES) senderSignatures.push(...ok);
    }
    const before = txs.size;
    await read(senderSignatures.slice(0, Math.max(0, MAX_TRANSACTIONS - before)));
    fold([...txs.values()]);
  }

  const trades = [...state.trades.values()];
  const wallets: HolderOverhangWallet[] = holders.map((h) => {
    const busy = h.accounts.some((a) => state.accounts.get(a)?.busy);
    const folded = busy
      ? { tokens: 0, costedTokens: 0, costSol: 0, inheritedTokens: 0, unknownTokens: 0 }
      : foldHolder(trades, h.owner);
    return { wallet: h.owner, ...reconcileFold(folded, h.held) };
  });
  for (const h of holders) state.balances.set(h.owner, h.held);

  const curve = askCurve ? curves?.get(curveAddress) : null;
  let market: { from: Market; priceSol: number | null; liquiditySol: number | null } = {
    from: curve === "failed" ? "failed" : "none",
    priceSol: null,
    liquiditySol: null,
  };
  if (curve && curve !== "failed" && !curve.quoteIsSol) market.from = "quote-coin";
  else if (curve && curve !== "failed" && !curve.complete && curve.virtualToken > 0)
    market = {
      from: "curve",
      priceSol: curve.virtualQuote / LAMPORTS / (curve.virtualToken / TOKEN_UNITS),
      liquiditySol: curve.realQuote / LAMPORTS,
    };
  else if (poolAddress && (state.pool || (curve && curve !== "failed" && curve.complete))) {
    // Graduated: the canonical SOL pool prices it, on its quote vault plus the virtual reserve.
    market.from = "failed";
    if (!state.pool) {
      spent.credits += 1;
      const vaults = (
        await reader.getPoolVaultsBatch(new Map([[poolAddress, { mint, quoteMint: WRAPPED_SOL_MINT }]]))
      ).get(poolAddress);
      if (vaults && vaults !== "failed") state.pool = vaults;
      else if (vaults === null) market.from = "none";
    }
    if (state.pool) {
      spent.credits += 1;
      const amounts = await reader.getTokenAmountsBatch([state.pool.base, state.pool.quote]);
      const base = amounts.get(state.pool.base);
      const quote = amounts.get(state.pool.quote);
      if (typeof base === "number" && typeof quote === "number" && base > 0) {
        const sol = (quote + state.pool.virtualQuote) / LAMPORTS;
        if (sol > 0) market = { from: "pool", priceSol: sol / (base / TOKEN_UNITS), liquiditySol: sol };
      }
    }
  }
  const summary = summarizeHolderOverhang(wallets, market);
  await prisma.ownOverhangReading.createMany({
    data: [
      {
        mintAddress: mint,
        alertAt: coin.alertAt,
        curatedAlertId: coin.curatedAlertId,
        minute: coin.minute,
        readAt: new Date(now),
        priceSol: market.priceSol,
        liquiditySol: market.liquiditySol,
        market: market.from,
        supplyTokens: supply > 0 ? supply : null,
        ...summary,
        credits: spent.credits,
        wallets: packHolderOverhangWallets(wallets) as unknown as Prisma.InputJsonValue,
      },
    ],
    // Another process's pass (a deploy's overlap) may have kept the same reading first.
    skipDuplicates: true,
  });
}

/** The UTC day's credits so far, from the rows: a restart does not forget them. */
async function creditsToday(now: number): Promise<number> {
  const dayStart = new Date(Math.floor(now / 86_400_000) * 86_400_000);
  const sum = await prisma.ownOverhangReading.aggregate({
    where: { readAt: { gte: dayStart } },
    _sum: { credits: true },
  });
  return (sum._sum.credits ?? 0) + (failedCredits.get(dayStart.getTime()) ?? 0);
}

export async function runOwnOverhangJob(deps: OwnOverhangJobDeps): Promise<OwnOverhangJobResult> {
  const enabled = deps.reader !== null && deps.dailyCredits > 0;
  const result: OwnOverhangJobResult = {
    enabled,
    read: 0,
    failed: 0,
    credits: 0,
    creditsToday: 0,
    waiting: 0,
  };
  const reader = deps.reader;
  if (!reader || !enabled) return result;
  const now = (deps.now ?? Date.now)();
  // Coins past their window: nothing more is read of them.
  const last = OWN_OVERHANG_MINUTES[OWN_OVERHANG_MINUTES.length - 1]!;
  for (const [mint, state] of coins) if (now - state.alertAt > (last + 5) * MIN) coins.delete(mint);
  for (const key of failedReadings)
    if (now - Number(key.split(":")[1]) > (last + 5) * MIN) failedReadings.delete(key);
  const today = Math.floor(now / 86_400_000) * 86_400_000;
  for (const day of failedCredits.keys()) if (day < today) failedCredits.delete(day);

  result.creditsToday = await creditsToday(now);
  const due = (await dueReadings(now)).filter((d) => !failedReadings.has(readingKey(d)));
  for (const [index, coin] of due.entries()) {
    if (result.read + result.failed >= MAX_READINGS_PER_RUN || result.creditsToday >= deps.dailyCredits) {
      result.waiting = due.length - index;
      break;
    }
    const spent = { credits: 0 };
    try {
      await readCoin(reader, coin, now, spent);
      result.read += 1;
    } catch (err) {
      result.failed += 1;
      failedReadings.add(readingKey(coin));
      failedCredits.set(today, (failedCredits.get(today) ?? 0) + spent.credits);
      logger.warn("Own Overhang reading failed", {
        mint: coin.mintAddress,
        minute: coin.minute,
        credits: spent.credits,
        error: String(err),
      });
    } finally {
      result.credits += spent.credits;
      result.creditsToday += spent.credits;
    }
  }
  return result;
}
