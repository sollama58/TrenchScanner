import {
  createLogger,
  streamCredits,
  tradesFromChainTransactions,
  type ChainTx,
  type HeliusAccountStream,
} from "@trenchscanner/core";

const logger = createLogger("tape-tx-shadow");

/**
 * A measurement, not a feed (Helius audit 2026-12-03, user decision "Reserve, plus test a cheaper
 * stream"). The live tape's logs feed (tapeLogsFeed.ts) pays for every transaction that mentions a
 * coin's curve, and on a busy curve most of those are failed swaps; it took about 45k credits a
 * day. Helius's transactionSubscribe can leave failed transactions out (`failed: false`, the "tx"
 * kind the holder stream already uses), at the same price per byte. Whether that is cheaper for
 * the same trades is not known: a transaction's accounts and balances may be as large as its
 * logs, and the trades are read a different way (balance changes, tradeTape.ts, against the
 * programs' swap events).
 *
 * So one coin at a time that the logs feed already covers is also followed here on a "tx" key,
 * and the two are counted side by side over the same stretch: messages, bytes, the transactions
 * each read a trade from, how many both read, and whether the SOL agrees. Nothing here reaches the
 * tape, a decision or a model. It stops for good once its own bytes have cost `creditBudget`
 * credits, or at SHADOW_ENDS_AT, whichever is first. The totals ride the scan heartbeat
 * (its `tapeShadow` block) and are picked up from it after a deploy (seed).
 */

export const SHADOW_KEY_PREFIX = "tape-shadow:";
/** The measurement is over at this time whatever it has spent: it is a test, not a standing cost. */
export const SHADOW_ENDS_AT = Date.UTC(2026, 11, 7);
/** How long a transaction one side read a trade from waits for the other side before it counts as missed. */
export const SETTLE_MS = 30_000;
/** Matched trades whose SOL is within this share of each other count as agreeing. */
const SOL_TOLERANCE = 0.05;
const MAX_PENDING = 5_000;

type Stream = Pick<HeliusAccountStream, "watch" | "unwatch" | "coveredSince">;

export interface ShadowCandidate {
  mint: string;
  curve: string;
  pool: string | null;
}

/** Running totals since the measurement began, across deploys. */
export type TapeTxShadowStats = {
  /** Coins measured so far. */
  coins: number;
  /** Milliseconds both streams covered the measured coin. */
  coveredMs: number;
  /** The logs feed's side: messages, those of failed transactions, bytes, transactions with a swap. */
  logsMessages: number;
  logsFailed: number;
  logsBytes: number;
  logsSwaps: number;
  /** The transaction stream's side: messages, bytes, transactions with a paid trade, and bare transfers. */
  txMessages: number;
  txBytes: number;
  txSwaps: number;
  txTransfers: number;
  /** Transactions both sides read a trade from, and of those the ones whose SOL agrees within 5%. */
  matched: number;
  solAgree: number;
  /** Transactions only one side read a trade from, after SETTLE_MS. */
  onlyLogs: number;
  onlyTx: number;
  /** 1 once the budget is spent or the end date has passed. */
  done: number;
};

const ZERO: TapeTxShadowStats = {
  coins: 0,
  coveredMs: 0,
  logsMessages: 0,
  logsFailed: 0,
  logsBytes: 0,
  logsSwaps: 0,
  txMessages: 0,
  txBytes: 0,
  txSwaps: 0,
  txTransfers: 0,
  matched: 0,
  solAgree: 0,
  onlyLogs: 0,
  onlyTx: 0,
  done: 0,
};

interface Pending {
  atMs: number;
  logsSol: number | null;
  txSol: number | null;
}

export class TapeTxShadow {
  private totals: TapeTxShadowStats = { ...ZERO };
  private coin: ShadowCandidate | null = null;
  /** Since when both streams have covered the coin, as of the last tick; null while either doesn't. */
  private countingSince: number | null = null;
  private lastTickAt: number | null = null;
  /** Transactions one side has read a trade from, by signature, waiting for the other. */
  private readonly pending = new Map<string, Pending>();
  /** Nothing is followed until the totals so far have been read back (seed), so a deploy can't restart the budget. */
  private seeded = false;

  constructor(
    private readonly stream: Stream,
    private readonly creditBudget: number,
  ) {}

  /**
   * The totals the last process left on the heartbeat (anything else starts from zero), which also
   * lets the measurement start.
   */
  seed(prior: unknown): void {
    if (this.seeded) return;
    this.seeded = true;
    if (typeof prior !== "object" || prior === null) return;
    const p = prior as Record<string, unknown>;
    for (const k of Object.keys(ZERO) as (keyof TapeTxShadowStats)[]) {
      const v = p[k];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) this.totals[k] = v;
    }
  }

  /**
   * Once a cycle, from the logs feed: `covered` are the coins its logs cover now. Keeps the measured
   * coin while it is among them, takes the first of them otherwise. Never throws.
   */
  tick(covered: readonly ShadowCandidate[], now: number): void {
    if (!this.seeded) return;
    if (this.countingSince !== null && this.lastTickAt !== null) {
      this.totals.coveredMs += Math.max(0, now - this.lastTickAt);
    }
    this.lastTickAt = now;
    this.settle(now);
    if (this.over(now)) {
      if (this.totals.done === 0) {
        logger.info("tape tx shadow: finished", { ...this.totals });
        this.totals.done = 1;
      }
      this.drop();
      return;
    }
    if (this.coin && !covered.some((c) => c.mint === this.coin!.mint)) this.drop();
    if (!this.coin) {
      const next = covered[0];
      if (!next) return;
      this.coin = { ...next };
      this.totals.coins += 1;
    }
    const key = SHADOW_KEY_PREFIX + this.coin.mint;
    const accounts = this.coin.pool ? [this.coin.curve, this.coin.pool] : [this.coin.curve];
    // Asked again every cycle, which keeps the stream's own unwatched-key eviction off it.
    this.stream.watch(key, accounts, now, "tx");
    const live = accounts.every((a) => this.stream.coveredSince(key, a, now) !== null);
    if (!live) this.countingSince = null;
    else if (this.countingSince === null) this.countingSince = now;
  }

  /** One of the logs feed's messages for `mint`: `swapSol` the SOL of the swaps it carried, null for none. */
  onLogs(
    mint: string,
    signature: string,
    bytes: number,
    failed: boolean,
    swapSol: number | null,
    now: number,
  ): void {
    if (this.countingSince === null || this.coin?.mint !== mint) return;
    this.totals.logsMessages += 1;
    this.totals.logsBytes += bytes;
    if (failed) this.totals.logsFailed += 1;
    if (swapSol === null) return;
    const p = this.entry(signature, now);
    // The curve's key and the pool's can both deliver one transaction.
    if (p.logsSol !== null) return;
    p.logsSol = swapSol;
    this.totals.logsSwaps += 1;
    this.pair(signature, p);
  }

  /** One transaction off the socket for the shadow's key. Returns whether the key was the shadow's. Never throws. */
  onTx(key: string, signature: string, tx: ChainTx, bytes: number, now: number = Date.now()): boolean {
    if (!key.startsWith(SHADOW_KEY_PREFIX)) return false;
    const mint = key.slice(SHADOW_KEY_PREFIX.length);
    // Billed whether or not it is counted: a message after its unsubscribe costs too.
    this.totals.txBytes += bytes;
    if (this.countingSince === null || this.coin?.mint !== mint) return true;
    this.totals.txMessages += 1;
    try {
      // The stream's transactions carry no block time; the parser only needs one to be there.
      const stamped = {
        ...tx,
        blockTime: typeof tx.blockTime === "number" ? tx.blockTime : Math.floor(now / 1000),
      };
      const { trades } = tradesFromChainTransactions(mint, [stamped]);
      if (trades.length === 0) return true;
      const sol = trades.reduce((a, t) => a + t.sol, 0);
      if (sol <= 0) {
        this.totals.txTransfers += 1;
        return true;
      }
      const p = this.entry(signature, now);
      if (p.txSol !== null) return true;
      p.txSol = sol;
      this.totals.txSwaps += 1;
      this.pair(signature, p);
    } catch (err) {
      logger.debug("tape tx shadow: transaction not read", { mint, error: String(err) });
    }
    return true;
  }

  /** The totals so far, with the credits each side's bytes cost. */
  stats(): TapeTxShadowStats & { logsCredits: number; txCredits: number } {
    return {
      ...this.totals,
      logsCredits: streamCredits(this.totals.logsBytes),
      txCredits: streamCredits(this.totals.txBytes),
    };
  }

  private over(now: number): boolean {
    return (
      this.totals.done === 1 ||
      now >= SHADOW_ENDS_AT ||
      streamCredits(this.totals.txBytes) >= this.creditBudget
    );
  }

  private entry(signature: string, now: number): Pending {
    let p = this.pending.get(signature);
    if (!p) {
      if (this.pending.size >= MAX_PENDING) this.settle(now, true);
      this.pending.set(signature, (p = { atMs: now, logsSol: null, txSol: null }));
    }
    return p;
  }

  private pair(signature: string, p: Pending): void {
    if (p.logsSol === null || p.txSol === null) return;
    this.pending.delete(signature);
    this.totals.matched += 1;
    const larger = Math.max(p.logsSol, p.txSol);
    if (larger === 0 || Math.abs(p.logsSol - p.txSol) / larger <= SOL_TOLERANCE) this.totals.solAgree += 1;
  }

  /**
   * Counts the transactions that waited SETTLE_MS for their other side as missed by it. One seen
   * within SETTLE_MS of the start of the stretch is left out: the other stream may not have been
   * covering yet. `all` settles everything now.
   */
  private settle(now: number, all = false): void {
    for (const [signature, p] of this.pending) {
      if (!all && now - p.atMs < SETTLE_MS) continue;
      this.pending.delete(signature);
      if (this.countingSince === null || p.atMs - this.countingSince < SETTLE_MS) continue;
      if (p.logsSol !== null) this.totals.onlyLogs += 1;
      else this.totals.onlyTx += 1;
    }
  }

  private drop(): void {
    if (this.coin) this.stream.unwatch(SHADOW_KEY_PREFIX + this.coin.mint);
    this.coin = null;
    this.countingSince = null;
    // What was still waiting may have lost its other side to the unsubscribe: not counted either way.
    this.pending.clear();
  }
}
