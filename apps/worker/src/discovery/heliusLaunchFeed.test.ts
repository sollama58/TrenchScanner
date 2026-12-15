import { describe, expect, it, vi } from "vitest";
import { PUMP_FUN_MINT_AUTHORITY, launchesFromLogs } from "@trenchscanner/core";
import { HeliusLaunchFeed, LAUNCH_FEED_KEY } from "./heliusLaunchFeed.js";

const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
/** A mainnet CreateV2's Pump.fun frame (2026-12-05; core's pumpCreateEvents.test.ts has the whole log). */
const CREATE = [
  `Program ${PUMP} invoke [1]`,
  "Program log: Instruction: CreateV2",
  "Program data: G3KpTd7rY3YNAAAAU29vIGRpZCBqZXN1cwkAAABTb28gamVzdXNQAAAAaHR0cHM6Ly9pcGZzLmlvL2lwZnMvYmFma3JlaWNocXI3M3I0Z3F0ZWxsdDQza25rM3FyZmhoeTVneXBlcHh3dzRwZ25odnVtN2Fwdmx5NHGb45sbgbIVbSlYZyNChpsoF6f0MaA40U9KSvU3eeZB790NnWRcJaMUQFOLsWh2Ib4im73bOrUkFfeRxOQWoK1LH+WTSjEBu+QjBtGCBfuvUSbSufZpMA+xEVwVvbryMvwf5ZNKMQG75CMG0YIF+69RJtK59mkwD7ERXBW9uvIy/FtNFGsAAAAAABDYR+PPAwAArCP8BgAAAAB4xftR0QIAAIDGpH6NAwAG3fbh7nWP3hhCXbzkbM3athr8TYO5DSf+vfko2KGL/AEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAArCP8BgAAAAAAAAAAAAAAAAA=",
  `Program ${PUMP} success`,
];
const MINT = "BVXVMquVbi7CtKVP3nE6TMYHwtTmRo4sQni6omFPpump";

function fakeStream(covered = true) {
  return {
    watch: vi.fn(),
    unwatch: vi.fn(),
    coveredSince: vi.fn(() => (covered ? 1 : null)),
  };
}

describe("HeliusLaunchFeed", () => {
  it("follows the mint authority's logs, and keeps asking so the stream never lets it go", () => {
    vi.useFakeTimers();
    try {
      const stream = fakeStream();
      const feed = new HeliusLaunchFeed(stream);
      feed.start();
      expect(stream.watch).toHaveBeenCalledWith(
        LAUNCH_FEED_KEY,
        [PUMP_FUN_MINT_AUTHORITY],
        expect.any(Number),
        "logs",
      );
      vi.advanceTimersByTime(60_000);
      expect(stream.watch).toHaveBeenCalledTimes(3);
      feed.stop();
      expect(stream.unwatch).toHaveBeenCalledWith(LAUNCH_FEED_KEY);
      vi.advanceTimersByTime(60_000);
      expect(stream.watch).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("buffers each launch as the stream's create event, once, until the scan drains it", () => {
    const feed = new HeliusLaunchFeed(fakeStream());
    feed.start(1_000);
    feed.onLogs("sig1", CREATE, 9_000, 5_000);
    // Delivered twice (a resubscribe's overlap): one launch.
    feed.onLogs("sig1", CREATE, 9_000, 5_500);
    // A failed create comes with no logs; a trade-only log has no create.
    feed.onLogs("sig2", [], 1_000, 6_000);
    expect(feed.pendingLaunches()).toEqual([MINT]);
    expect(feed.pendingLaunch(MINT)).toEqual({
      kind: "create",
      source: "helius",
      mintAddress: MINT,
      symbol: "Soo jesus",
      name: "Soo did jesus",
      metadataUri: "https://ipfs.io/ipfs/bafkreichqr73r4gqtellt43knk3qrfhhy5gypepxww4pgnhvum7apvly4q",
      launchpad: "pumpfun",
      creator: "39WgDrVwJ8irBQuvhJ296ZSUs6Wsw1H9rtxb88ZbuC59",
      at: new Date(5_000),
    });
    expect(feed.takeStats(65_000)).toEqual({
      covered: 1,
      launchAgeSec: 60,
      launches: 1,
      txs: 3,
      credits: 0.4,
    });
    expect(feed.drain().map((e) => e.mintAddress)).toEqual([MINT]);
    expect(feed.drain()).toEqual([]);
    expect(feed.pendingLaunch(MINT)).toBeUndefined();
    // Its Mayhem flag, off the CreateEvent, outlives the drain for the relay; an unseen mint has none.
    expect(feed.relayedMayhem(MINT)).toBe(true);
    expect(feed.relayedMayhem("55C6RnbP2HjM6VVC5TDqnkyDJg7efsoD9zi16RzWpump")).toBeUndefined();
    // So does its creation time, the CreateEvent's own clock (not the delivery time), for
    // TokenSage's created_at hint.
    const createdAtMs = launchesFromLogs(CREATE)[0]!.atMs;
    expect(createdAtMs).toBeGreaterThan(1_700_000_000_000);
    expect(feed.relayedLaunchAt(MINT)).toBe(createdAtMs);
    expect(feed.relayedLaunchAt("55C6RnbP2HjM6VVC5TDqnkyDJg7efsoD9zi16RzWpump")).toBeUndefined();
    // Counters reset; the age counts on, and an uncovered key reads 0.
    const quiet = new HeliusLaunchFeed(fakeStream(false));
    quiet.start(1_000);
    expect(quiet.takeStats(31_000)).toEqual({
      covered: 0,
      launchAgeSec: 30,
      launches: 0,
      txs: 0,
      credits: 0,
    });
    quiet.stop();
    feed.stop();
  });
});
