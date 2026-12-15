import {
  createLogger,
  launchesFromLogs,
  looksLikeSolanaAddress,
  PUMP_FUN_MINT_AUTHORITY,
  PUMPFUN_LAUNCHPAD,
  streamCredits,
  type HeliusAccountStream,
} from "@trenchscanner/core";
import type { StreamEvent } from "./pumpPortalStream.js";

const logger = createLogger("helius-launch-feed");

/**
 * Every Pump.fun launch off the chain, on the scanner's Helius socket (user decision 2026-12-05,
 * "Add Helius launch feed"). PumpPortal's free create feed had become lossy: in a 29-minute probe
 * on 2026-12-05 it sent 154 of the 914 launches Jupiter listed, and the chain showed ~1,960 an
 * hour against the 322 the stream counted. Jupiter's 15-second poller carried discovery, and it
 * stops with the Jupiter subscription.
 *
 * Every `create` and `create_v2` is signed by Pump.fun's mint authority and no trade is, so one
 * logsSubscribe on it is every launch and nothing else (core's pumpCreateEvents.ts decodes the
 * CreateEvent in its logs: name, symbol, metadata URI, mint, signer). About 8-9 KB a launch, so
 * roughly 8,500 credits a day at 20 credits a MB, metered under the socket's "launches" label.
 *
 * Like PumpPortal's stream it only buffers: the scan drains it beside the stream (same
 * StreamEvent, `source: "helius"`), so a launch takes the stream's path - the bare row, its
 * description and socials from the metadata URI (launchDetails.ts), the on-chain Mayhem check -
 * whichever of the two saw it. A failed create comes with no logs and is skipped. While the socket
 * is down or Helius's credits are out nothing arrives, and Jupiter's poller and PumpPortal carry on.
 */

/** The stream key the mint authority's logs come under. */
export const LAUNCH_FEED_KEY = "launches";
/** Asked again this often, well inside the stream's eviction windows (STALE_AT_CAP_MS, UNWATCHED_TTL_MS). */
const REWATCH_INTERVAL_MS = 30_000;
/** Enough for a burst between two scan cycles without letting a stalled scan grow it forever. */
const MAX_BUFFERED = 5_000;
/**
 * Launches whose Mayhem flag and creation time are kept (relayedMayhem, relayedLaunchAt): hours of
 * launches at ~30 a minute, as PumpPortal keeps.
 */
const MAX_MAYHEM_FLAGS = 20_000;

type Stream = Pick<HeliusAccountStream, "watch" | "unwatch" | "coveredSince">;

export class HeliusLaunchFeed {
  private readonly buffer = new Map<string, StreamEvent>();
  /**
   * Each recent launch's Mayhem flag from its CreateEvent, kept past the buffer's drain
   * (relayedMayhem). The chain's own event, so as good as the PDA read it spares; PumpPortal's
   * free feed relays the flag for only a fraction of launches (5 of 43 in a cycle on 2026-12-12).
   */
  private readonly mayhemFlags = new Map<string, boolean>();
  /** Each recent launch's CreateEvent clock (ms), for TokenSage's created_at hint (relayedLaunchAt). */
  private readonly launchTimes = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;
  private lastLaunchAt = 0;
  private stats = { launches: 0, txs: 0, bytes: 0 };

  constructor(private readonly stream: Stream) {}

  start(now: number = Date.now()): void {
    if (this.timer) return;
    this.startedAt = now;
    this.rewatch(now);
    this.timer = setInterval(() => this.rewatch(), REWATCH_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stream.unwatch(LAUNCH_FEED_KEY);
  }

  private rewatch(now: number = Date.now()): void {
    this.stream.watch(LAUNCH_FEED_KEY, [PUMP_FUN_MINT_AUTHORITY], now, "logs");
  }

  /** One transaction's logs under LAUNCH_FEED_KEY (the stream's onLogs). Visible for tests. */
  onLogs(signature: string, logs: string[], bytes: number, at: number = Date.now()): void {
    this.stats.txs += 1;
    this.stats.bytes += bytes;
    for (const launch of launchesFromLogs(logs)) {
      if (!looksLikeSolanaAddress(launch.mint)) continue;
      if (launch.isMayhemMode !== undefined && !this.mayhemFlags.has(launch.mint)) {
        this.mayhemFlags.set(launch.mint, launch.isMayhemMode);
        for (const old of this.mayhemFlags.keys()) {
          if (this.mayhemFlags.size <= MAX_MAYHEM_FLAGS) break;
          this.mayhemFlags.delete(old);
        }
      }
      if (launch.atMs > 0 && !this.launchTimes.has(launch.mint)) {
        this.launchTimes.set(launch.mint, launch.atMs);
        for (const old of this.launchTimes.keys()) {
          if (this.launchTimes.size <= MAX_MAYHEM_FLAGS) break;
          this.launchTimes.delete(old);
        }
      }
      if (this.buffer.has(launch.mint)) continue;
      if (this.buffer.size >= MAX_BUFFERED) {
        logger.warn("launch buffer full, dropping", { signature });
        return;
      }
      this.buffer.set(launch.mint, {
        kind: "create",
        source: "helius",
        mintAddress: launch.mint,
        symbol: launch.symbol.slice(0, 40) || undefined,
        name: launch.name.slice(0, 120) || undefined,
        ...(launch.uri && launch.uri.length <= 500 ? { metadataUri: launch.uri } : {}),
        launchpad: PUMPFUN_LAUNCHPAD,
        ...(looksLikeSolanaAddress(launch.user) ? { creator: launch.user } : {}),
        at: new Date(at),
      });
      this.stats.launches += 1;
      this.lastLaunchAt = at;
    }
  }

  /**
   * Pump.fun's Mayhem flag for a recent launch as its CreateEvent carried it, or undefined when
   * this feed didn't see it (mayhemMode.ts setMayhemRelay, beside PumpPortal's).
   */
  relayedMayhem(mint: string): boolean | undefined {
    return this.mayhemFlags.get(mint);
  }

  /**
   * A recent launch's creation time as its CreateEvent carried it (ms), or undefined when this
   * feed didn't see it. Kept as long as the Mayhem flags; read only for TokenSage's created_at
   * hint (prefetch.ts setLaunchTimeRelay, TOKENSAGE_LAUNCH_FEED_HINT).
   */
  relayedLaunchAt(mint: string): number | undefined {
    return this.launchTimes.get(mint);
  }

  /** Everything buffered since the last drain, oldest first, and empties the buffer. */
  drain(): StreamEvent[] {
    const events = [...this.buffer.values()];
    this.buffer.clear();
    return events;
  }

  /** The launches since the last drain, newest first, left buffered: what EntryWatch checks. */
  pendingLaunches(): string[] {
    return [...this.buffer.keys()].reverse();
  }

  /** One launch since the last drain, left buffered: what the entry fast path records it from. */
  pendingLaunch(mint: string): StreamEvent | undefined {
    return this.buffer.get(mint);
  }

  /**
   * For the scan heartbeat's `launchFeed` block, numbers only: whether the mint authority is
   * followed now, seconds since the last launch (from start until the first), and since the last
   * call the launches read, the transactions delivered and their estimated credits.
   */
  takeStats(now: number = Date.now()): Record<string, number> {
    const out = {
      covered: this.stream.coveredSince(LAUNCH_FEED_KEY, PUMP_FUN_MINT_AUTHORITY, now) !== null ? 1 : 0,
      launchAgeSec: Math.max(0, Math.round((now - (this.lastLaunchAt || this.startedAt || now)) / 1000)),
      launches: this.stats.launches,
      txs: this.stats.txs,
      credits: streamCredits(this.stats.bytes),
    };
    this.stats = { launches: 0, txs: 0, bytes: 0 };
    return out;
  }
}
