/**
 * New Pairs discovery: find every token that graduated from a launchpad's bonding curve to a real
 * pool, by reading the transactions of one marker account per detector (launchpads.ts) and
 * matching the migration instruction (detectors.ts). Runs in the worker every 5 minutes.
 *
 * Two ways to read a marker's transactions:
 *
 *   free    getSignaturesForAddress + getTransaction on public RPCs (freeRpc.ts). No credits.
 *           The normal path once a detector is caught up.
 *   helius  getTransactionsForAddress, oldest first from the cursor. 10 credits per 100
 *           transactions and never less than 10 per call. Used for the first 14-day backfill
 *           (about 4,700 credits, once), to catch up after the worker was down longer than
 *           public RPCs keep history, and as the fallback when the free path fails.
 *
 * Because a Helius call costs 10 credits even when it returns one transaction, the fallback does
 * not poll every run: each detector waits until about 80 transactions are due
 * (fallbackIntervalMs), which keeps a whole day of fallback near 500 credits.
 *
 * Every credit is written to NewPairCreditDay under "newpairs:discover", and the feature's daily
 * cap is checked before each Helius page. The cursor is the newest transaction read with nothing
 * unread before it; re-reading its slot is harmless because inserts ignore a stored mint.
 *
 * Ported from HolDEX (newPairDiscover.js) on 2026-12-07.
 */

import { prisma } from "../db.js";
import { matchGraduation, type Graduation, type RawTransaction } from "./detectors.js";
import { enabledDetectors, type Detector } from "./launchpads.js";
import { insertGraduations } from "./market.js";
import { HOUR, DAY } from "./score.js";
import { RpcAnswerError, type FreeRpcCall } from "./freeRpc.js";
import { addCredits, creditsSpentToday } from "./credits.js";

const MIN = 60_000;
export const DISCOVER_CREDIT_SOURCE = "newpairs:discover";
export const BACKFILL_MS = 14 * DAY;
// Public RPCs kept about 36h of history when measured (publicnode, 2026-11-11). Past 20h behind,
// a free run could silently start after a gap, so Helius catches up.
export const FREE_MAX_LAG_MS = 20 * HOUR;
const FREE_FIRST_RUN_MS = 12 * HOUR;
const FREE_MAX_SIG_PAGES = 4;
const FREE_MAX_TX_PER_RUN = 400;
const FREE_TX_CONCURRENCY = 4;
const HELIUS_MAX_TX_PER_RUN = 3000;
const GTFA_MIN_CREDITS = 10;
const FALLBACK_TARGET_TXS = 80;

/** Credits one getTransactionsForAddress page of `returned` transactions costs. */
export function gtfaCredits(returned: number): number {
  return Math.max(GTFA_MIN_CREDITS, Math.ceil(returned / 100) * 10);
}

/** How long the paid fallback waits between calls for a detector. */
export function fallbackIntervalMs(detector: Pick<Detector, "txPerDay">): number {
  const perDay = Math.max(1, detector.txPerDay || 1);
  return Math.min(6 * HOUR, Math.max(15 * MIN, Math.round((FALLBACK_TARGET_TXS / perDay) * DAY)));
}

export type DiscoveryMode = "auto" | "free" | "helius";

interface DetectorState {
  cursorSig: string | null;
  cursorSlot: number | null;
  cursorTime: number | null;
  caughtUpAt: number | null;
  lastHeliusAt: number | null;
}

/** Which path a detector's run starts on. */
export function chooseSource({
  mode,
  state,
  now,
}: {
  mode: DiscoveryMode;
  state: DetectorState;
  now: number;
}): "free" | "helius" {
  if (mode === "free" || mode === "helius") return mode;
  if (state.cursorSlot == null) return "helius"; // first run: 14-day backfill
  const readThrough = Math.max(state.cursorTime ?? 0, state.caughtUpAt ?? 0);
  return now - readThrough > FREE_MAX_LAG_MS ? "helius" : "free";
}

interface Cursor {
  sig: string | null;
  slot: number;
  time: number | null;
}

const cursorOf = (tx: RawTransaction): Cursor | null =>
  Number.isFinite(tx.slot)
    ? {
        sig: tx.transaction?.signatures?.[0] ?? null,
        slot: tx.slot as number,
        time: tx.blockTime ? tx.blockTime * 1000 : null,
      }
    : null;

const ms = (d: Date | null) => (d ? d.getTime() : null);

async function getDetectorState(id: string): Promise<DetectorState> {
  const r = await prisma.newPairDetector.findUnique({ where: { id } });
  return {
    cursorSig: r?.cursorSig ?? null,
    cursorSlot: r?.cursorSlot != null ? Number(r.cursorSlot) : null,
    cursorTime: ms(r?.cursorTime ?? null),
    caughtUpAt: ms(r?.caughtUpAt ?? null),
    lastHeliusAt: ms(r?.lastHeliusAt ?? null),
  };
}

export interface DetectorTally {
  detector: string;
  source: "free" | "helius" | null;
  read: number;
  found: number;
  unhandled: number;
  credits: number;
  usedHelius: boolean;
  cursor: Cursor | null;
  caughtUpAt: number | null;
  capped?: boolean;
  error: string | null;
}

async function saveDetectorRun(id: string, t: DetectorTally, now: number): Promise<void> {
  const at = new Date(now);
  const cursor = t.cursor
    ? {
        cursorSig: t.cursor.sig,
        cursorSlot: BigInt(t.cursor.slot),
        cursorTime: t.cursor.time != null ? new Date(t.cursor.time) : null,
      }
    : {};
  const common = {
    lastRunAt: at,
    lastSource: t.source,
    lastError: t.error ? t.error.slice(0, 200) : null,
    ...(t.caughtUpAt != null ? { caughtUpAt: new Date(t.caughtUpAt) } : {}),
    ...(t.error ? {} : { lastOkAt: at }),
    ...(t.usedHelius ? { lastHeliusAt: at } : {}),
  };
  await prisma.newPairDetector.upsert({
    where: { id },
    create: { id, ...cursor, ...common, foundTotal: BigInt(t.found), unhandledTotal: BigInt(t.unhandled) },
    update: {
      ...cursor,
      ...common,
      foundTotal: { increment: BigInt(t.found) },
      unhandledTotal: { increment: BigInt(t.unhandled) },
    },
  });
}

export interface DiscoveryDeps {
  freeRpc: FreeRpcCall;
  /** HeliusClient.getAddressTransactionsPage, or null without a Helius key. */
  heliusPage:
    | ((
        address: string,
        opts: { fromSlot?: number; fromBlockTime?: number; paginationToken?: string },
      ) => Promise<
        | { status: "ok"; txs: RawTransaction[]; paginationToken: string | null }
        | { status: "unsupported" }
        | { status: "failed" }
      >)
    | null;
  dailyCap: () => Promise<number>;
  detectors?: string;
  mode?: DiscoveryMode;
  now?: () => number;
}

export function createDiscovery(deps: DiscoveryDeps) {
  const now = deps.now ?? Date.now;
  const mode = deps.mode ?? "auto";

  async function absorb(detector: Detector, txs: RawTransaction[], tally: DetectorTally): Promise<void> {
    const found: Graduation[] = [];
    for (const tx of txs) {
      if (!tx || tx.meta?.err) continue;
      const hit = matchGraduation(detector, tx);
      if (!hit) continue;
      if ("unhandled" in hit) {
        tally.unhandled++;
        continue;
      }
      found.push(hit);
    }
    if (found.length) tally.found += await insertGraduations(detector.id, detector.label, found);
  }

  async function fetchFreeTransaction(signature: string): Promise<RawTransaction> {
    const get = (version: number) =>
      deps.freeRpc("getTransaction", [
        signature,
        { encoding: "json", maxSupportedTransactionVersion: version },
      ]) as Promise<RawTransaction | null>;
    let tx: RawTransaction | null;
    try {
      tx = await get(0);
    } catch (error) {
      if (!(error instanceof RpcAnswerError) || error.rpcCode !== -32015) throw error; // -32015: version not supported
      tx = await get(1);
    }
    // null = this endpoint no longer has (or never had) the transaction: not a result
    if (!tx) throw new Error("transaction not available on the free RPC");
    return tx;
  }

  async function runFree(
    detector: Detector,
    state: DetectorState,
    deadline: number,
    tally: DetectorTally,
  ): Promise<void> {
    type Sig = { signature: string; slot: number; blockTime?: number | null; err?: unknown };
    const pending: Sig[] = [];
    let before: string | undefined;
    let reachedCursor = false;
    for (let page = 0; page < FREE_MAX_SIG_PAGES && !reachedCursor; page++) {
      const opts: Record<string, unknown> = { limit: 1000 };
      if (before) opts.before = before;
      if (state.cursorSig) opts.until = state.cursorSig;
      const sigs = (await deps.freeRpc("getSignaturesForAddress", [detector.marker, opts])) as Sig[] | null;
      if (!Array.isArray(sigs)) throw new Error("unexpected getSignaturesForAddress response");
      for (const s of sigs) {
        // `until` is ignored by an endpoint that has pruned the cursor signature, so the slot is the real stop
        if (s.signature === state.cursorSig || (state.cursorSlot != null && s.slot < state.cursorSlot)) {
          reachedCursor = true;
          break;
        }
        // No cursor (free-only mode, first run): no backfill, only what a public RPC certainly has
        if (state.cursorSlot == null && (!s.blockTime || s.blockTime * 1000 < now() - FREE_FIRST_RUN_MS)) {
          reachedCursor = true;
          break;
        }
        pending.push(s);
      }
      if (sigs.length < 1000) reachedCursor = true;
      else before = sigs[sigs.length - 1]?.signature;
    }
    if (!reachedCursor) throw new Error(`more than ${FREE_MAX_SIG_PAGES * 1000} transactions behind`);

    pending.reverse(); // oldest first
    const todo = pending.slice(0, FREE_MAX_TX_PER_RUN);
    let cursor: Cursor | null = null;
    let stopped = todo.length < pending.length;
    for (let i = 0; i < todo.length; i += FREE_TX_CONCURRENCY) {
      if (now() > deadline) {
        stopped = true;
        break;
      }
      const batch = todo.slice(i, i + FREE_TX_CONCURRENCY);
      // Failed transactions touch the marker too; they can't be a graduation
      const results = await Promise.allSettled(
        batch.map((s) => (s.err ? Promise.resolve(null) : fetchFreeTransaction(s.signature))),
      );
      const txs: RawTransaction[] = [];
      let failure: unknown = null;
      for (let j = 0; j < batch.length; j++) {
        const r = results[j] as PromiseSettledResult<RawTransaction | null>;
        const s = batch[j] as Sig;
        if (r.status === "rejected") {
          failure = r.reason;
          break;
        }
        if (r.value) txs.push(r.value);
        cursor = { sig: s.signature, slot: s.slot, time: s.blockTime ? s.blockTime * 1000 : null };
      }
      await absorb(detector, txs, tally);
      tally.read += txs.length;
      if (failure) {
        // Keep what was read in order before the failure, then report it
        if (cursor) tally.cursor = cursor;
        throw failure instanceof Error ? failure : new Error(String(failure));
      }
    }
    if (cursor) tally.cursor = cursor;
    if (!stopped) tally.caughtUpAt = now();
  }

  async function runHelius(
    detector: Detector,
    state: DetectorState,
    deadline: number,
    tally: DetectorTally,
  ): Promise<void> {
    if (!deps.heliusPage) throw new Error("Helius transaction history not available");
    tally.usedHelius = true;
    const from =
      state.cursorSlot != null
        ? { fromSlot: state.cursorSlot }
        : { fromBlockTime: Math.floor((now() - BACKFILL_MS) / 1000) };
    let token: string | undefined;
    let read = 0;
    for (;;) {
      if (now() > deadline || read >= HELIUS_MAX_TX_PER_RUN) return;
      const [spent, cap] = await Promise.all([creditsSpentToday(now()), deps.dailyCap()]);
      if (spent + GTFA_MIN_CREDITS > cap) {
        tally.capped = true;
        throw new Error(`daily Helius cap reached (${spent} of ${cap} credits)`);
      }
      const page = await deps.heliusPage(detector.marker, {
        ...from,
        ...(token ? { paginationToken: token } : {}),
      });
      if (page.status !== "ok") {
        // A refused or failed call may still have been billed: count the minimum
        await addCredits(DISCOVER_CREDIT_SOURCE, GTFA_MIN_CREDITS, now());
        tally.credits += GTFA_MIN_CREDITS;
        throw new Error(
          page.status === "unsupported" ? "Helius transaction history not available" : "Helius page failed",
        );
      }
      const credits = gtfaCredits(page.txs.length);
      await addCredits(DISCOVER_CREDIT_SOURCE, credits, now());
      tally.credits += credits;
      await absorb(detector, page.txs, tally);
      read += page.txs.length;
      tally.read += page.txs.length;
      const last = page.txs[page.txs.length - 1];
      const c = last ? cursorOf(last) : null;
      if (c) tally.cursor = c;
      token = page.paginationToken ?? undefined;
      if (!token || page.txs.length === 0) {
        tally.caughtUpAt = now();
        return;
      }
    }
  }

  async function runDetector(detector: Detector, deadline: number): Promise<DetectorTally> {
    const state = await getDetectorState(detector.id);
    const tally: DetectorTally = {
      detector: detector.id,
      source: null,
      read: 0,
      found: 0,
      unhandled: 0,
      credits: 0,
      usedHelius: false,
      cursor: null,
      caughtUpAt: null,
      error: null,
    };
    const fallbackDue = () => now() - (state.lastHeliusAt ?? 0) >= fallbackIntervalMs(detector);
    try {
      tally.source = chooseSource({ mode, state, now: now() });
      if (tally.source === "free") {
        try {
          await runFree(detector, state, deadline, tally);
        } catch (error) {
          if (mode !== "auto" || !fallbackDue() || !deps.heliusPage) throw error;
          tally.source = "helius";
          // Continue from wherever the free path got to
          const resume = tally.cursor
            ? { ...state, cursorSlot: tally.cursor.slot, cursorSig: tally.cursor.sig }
            : state;
          await runHelius(detector, resume, deadline, tally);
        }
      } else {
        await runHelius(detector, state, deadline, tally);
      }
    } catch (error) {
      tally.error = String(error instanceof Error ? error.message : error).slice(0, 200);
    }
    await saveDetectorRun(detector.id, tally, now());
    return tally;
  }

  /** One pass over every enabled detector. Never throws: each detector reports its own error. */
  async function run({ timeBudgetMs = 200_000 } = {}) {
    const detectors = enabledDetectors(deps.detectors);
    if (detectors.length === 0) return { detectors: [] as DetectorTally[], ms: 0 };
    const started = now();
    // Rotate who goes first so a slow detector can't starve the last one every run
    const offset = Math.floor(started / (5 * MIN)) % detectors.length;
    const ordered = [...detectors.slice(offset), ...detectors.slice(0, offset)];
    const results: DetectorTally[] = [];
    for (let i = 0; i < ordered.length; i++) {
      // Each detector gets an equal share of what is left
      const deadline = now() + Math.max(0, started + timeBudgetMs - now()) / (ordered.length - i);
      results.push(await runDetector(ordered[i] as Detector, deadline));
    }
    return { detectors: results, ms: now() - started };
  }

  return { run, runDetector };
}
