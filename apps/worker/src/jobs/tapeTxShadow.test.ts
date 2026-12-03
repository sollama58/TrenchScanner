import { describe, expect, it, vi } from "vitest";
import { pumpCurveAddressOf, type ChainTx } from "@trenchscanner/core";
import { SETTLE_MS, SHADOW_ENDS_AT, SHADOW_KEY_PREFIX, TapeTxShadow } from "./tapeTxShadow.js";

const MINT = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const MINT2 = "bwamJzztZsepfkteWRChggmXuiiCQvpLqPietdNfSXa";
// A wallet (on the ed25519 curve) and the coin's bonding curve (a program address, off it).
const ALICE = "bwamJzztZsepfkteWRChggmXuiiCQvpLqPietdNfSXa";
const CURVE = pumpCurveAddressOf(MINT)!;
const KEY = SHADOW_KEY_PREFIX + MINT;
const T0 = Date.UTC(2026, 11, 4);

function fakeStream() {
  const covered = new Set<string>();
  return {
    covered,
    watch: vi.fn(),
    unwatch: vi.fn(),
    coveredSince: vi.fn((key: string) => (covered.has(key) ? 0 : null)),
  };
}

const bal = (accountIndex: number, owner: string, amount: number) => ({
  accountIndex,
  mint: MINT,
  owner,
  uiTokenAmount: { amount: String(amount * 1e6), decimals: 6 },
});

/** A buy of 10M tokens for `sol`, as the stream delivers it: no block time. */
function buy(sol: number): ChainTx {
  return {
    transaction: { signatures: [], message: { accountKeys: [ALICE, "aliceAta", "curveAta"] } },
    meta: {
      err: null,
      preTokenBalances: [bal(2, CURVE, 970_000_000)],
      postTokenBalances: [bal(2, CURVE, 960_000_000), bal(1, ALICE, 10_000_000)],
      preBalances: [2e9, 0, 0],
      postBalances: [2e9 - sol * 1e9, 0, 0],
    },
  } as ChainTx;
}

const COIN = { mint: MINT, curve: CURVE, pool: null };

/** A seeded shadow already counting MINT at T0. */
function counting(budget = 2000) {
  const stream = fakeStream();
  const shadow = new TapeTxShadow(stream, budget);
  shadow.seed(undefined);
  stream.covered.add(KEY);
  shadow.tick([COIN], T0);
  return { stream, shadow };
}

describe("tape tx shadow", () => {
  it("follows nothing until its totals so far are read back, then carries them on", () => {
    const stream = fakeStream();
    const shadow = new TapeTxShadow(stream, 2000);
    shadow.tick([COIN], T0);
    expect(stream.watch).not.toHaveBeenCalled();

    shadow.seed({ coins: 3, txBytes: 1_000_000, matched: 40, bogus: 9, onlyTx: "x" });
    shadow.tick([COIN], T0);
    expect(stream.watch).toHaveBeenCalledWith(KEY, [CURVE], T0, "tx");
    expect(shadow.stats()).toMatchObject({
      coins: 4,
      txBytes: 1_000_000,
      txCredits: 20,
      matched: 40,
      onlyTx: 0,
    });
  });

  it("counts both sides only while both cover the coin, and pairs trades by signature", () => {
    const stream = fakeStream();
    const shadow = new TapeTxShadow(stream, 2000);
    shadow.seed(undefined);
    shadow.tick([COIN], T0);
    // Not confirmed yet: nothing counts, though the transaction's bytes are billed.
    shadow.onLogs(MINT, "s0", 6000, false, 1, T0);
    expect(shadow.onTx(KEY, "s0", buy(1), 3000, T0)).toBe(true);
    expect(shadow.stats()).toMatchObject({ logsMessages: 0, txMessages: 0, txBytes: 3000 });

    stream.covered.add(KEY);
    shadow.tick([COIN], T0 + 60_000);
    const at = T0 + 60_000 + SETTLE_MS;
    shadow.onLogs(MINT, "fail", 5000, true, null, at);
    shadow.onLogs(MINT, "s1", 6000, false, 0.5, at);
    // The pool's key delivering the same transaction: its bytes, not a second trade.
    shadow.onLogs(MINT, "s1", 6000, false, 0.5, at);
    shadow.onTx(KEY, "s1", buy(0.51), 3000, at);
    shadow.onLogs(MINT, "s2", 6000, false, 1, at);
    shadow.onTx(KEY, "s2", buy(2), 3000, at);
    shadow.onLogs(MINT, "s3", 6000, false, 1, at);
    shadow.onTx(KEY, "s4", buy(1), 3000, at);
    // Another coin's logs are not this measurement's.
    shadow.onLogs(MINT2, "s9", 6000, false, 1, at);

    shadow.tick([COIN], at + SETTLE_MS);
    expect(shadow.stats()).toMatchObject({
      coins: 1,
      coveredMs: 2 * SETTLE_MS,
      logsMessages: 5,
      logsFailed: 1,
      logsBytes: 29_000,
      logsSwaps: 3,
      txMessages: 3,
      txBytes: 12_000,
      txSwaps: 3,
      matched: 2,
      solAgree: 1,
      onlyLogs: 1,
      onlyTx: 1,
      done: 0,
    });
  });

  it("counts a move of the coin with nothing paid as a transfer, not a trade to match", () => {
    const { shadow } = counting();
    shadow.onTx(KEY, "t1", buy(0), 3000, T0 + SETTLE_MS);
    shadow.tick([COIN], T0 + 3 * SETTLE_MS);
    expect(shadow.stats()).toMatchObject({ txMessages: 1, txTransfers: 1, txSwaps: 0, onlyTx: 0 });
  });

  it("leaves another process's key to the holders", () => {
    const { shadow } = counting();
    expect(shadow.onTx(MINT, "h1", buy(1), 3000, T0)).toBe(false);
    expect(shadow.stats().txBytes).toBe(0);
  });

  it("moves to another covered coin when the logs feed lets its coin go", () => {
    const { stream, shadow } = counting();
    shadow.onLogs(MINT, "s1", 6000, false, 1, T0 + 50_000);
    const other = { mint: MINT2, curve: "curve2", pool: "pool2" };
    shadow.tick([other], T0 + 60_000);
    expect(stream.unwatch).toHaveBeenCalledWith(KEY);
    expect(stream.watch).toHaveBeenLastCalledWith(
      SHADOW_KEY_PREFIX + MINT2,
      ["curve2", "pool2"],
      T0 + 60_000,
      "tx",
    );
    shadow.tick([other], T0 + 120_000);
    // What was waiting when the coin was dropped is not held against either side.
    expect(shadow.stats()).toMatchObject({ coins: 2, onlyLogs: 0, logsSwaps: 1 });
  });

  it("stops for good once its bytes have cost the budget, and at its end date", () => {
    const { stream, shadow } = counting(1);
    shadow.onTx(KEY, "s1", buy(1), 50_000, T0 + 1);
    shadow.tick([COIN], T0 + 60_000);
    expect(stream.unwatch).toHaveBeenCalledWith(KEY);
    expect(shadow.stats().done).toBe(1);
    stream.watch.mockClear();
    shadow.tick([COIN], T0 + 120_000);
    expect(stream.watch).not.toHaveBeenCalled();

    const late = fakeStream();
    const ended = new TapeTxShadow(late, 2000);
    ended.seed(undefined);
    ended.tick([COIN], SHADOW_ENDS_AT);
    expect(late.watch).not.toHaveBeenCalled();
    expect(ended.stats().done).toBe(1);
  });
});
