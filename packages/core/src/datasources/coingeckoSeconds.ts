import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { COINGECKO_SECONDS_PROVIDER } from "../apiUsage.js";
import { createLogger } from "../logger.js";
import { fetchJson, HttpError } from "./httpClient.js";
import { RateGate } from "./rateGate.js";

const logger = createLogger("coingecko-seconds");

/**
 * One-second candles from CoinGecko's on-chain OHLCV (`/ohlcv/second`, a Pro-API timeframe the
 * Analyst plan serves) for the chart's finest timeframes (apps/api routes/candles.ts). Its own key,
 * COINGECKO_ANALYST_API_KEY, a hackathon Analyst key that expires 2026-12-31 (user ask 2026-12-06),
 * kept apart from the paid plan's COINGECKO_API_KEY: its calls are counted under their own provider
 * (apiUsage.ts, COINGECKO_SECONDS_PROVIDER) so they never spend the paid plan's day
 * (coingeckoBudget.ts), and it has a day's cap of its own here.
 */

const BASE_URL = "https://pro-api.coingecko.com/api/v3/onchain";
/** The page's seconds at most: ~16 minutes of a busy coin. */
const PAGE_LIMIT = 1_000;
const DAY_MS = 86_400_000;
const dayOf = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
/** How often today's spend is read back from ApiUsage (every process's flush lands within a minute). */
const SYNC_EVERY_MS = 5 * 60_000;
/**
 * How long a refused key (401/403) rests the client: an expired key (after 2026-12-31) or a plan
 * without the second timeframe answers that to every call, and each costs a round trip on a
 * chart's poll.
 */
const REFUSED_PAUSE_MS = 30 * 60_000;

export interface CoinGeckoSecondsOptions {
  apiKey: string;
  /** Calls a minute from this process (COINGECKO_ANALYST_REQUESTS_PER_MINUTE). */
  perMinute: number;
  /** Credits a UTC day across every process with the key (COINGECKO_ANALYST_DAILY_CREDITS). */
  dailyCredits: number;
  baseUrl?: string;
  now?: () => number;
  /** Today's credits every process spent, as ApiUsage last counted them (tests replace it). */
  readSpent?: (dayStart: Date) => Promise<number>;
}

/** Today's credits every process spent on the Analyst key, as ApiUsage last counted them. */
export async function analystSpentToday(dayStart: Date): Promise<number> {
  const rows = await prisma.$queryRaw<{ credits: bigint | number | null }[]>(Prisma.sql`
    SELECT SUM("credits") AS credits FROM "ApiUsage"
    WHERE "bucket" >= ${dayStart} AND "provider" = ${COINGECKO_SECONDS_PROVIDER}`);
  return Number(rows[0]?.credits ?? 0);
}

export class CoinGeckoSecondsClient {
  private readonly gate: RateGate;
  private readonly headers: Record<string, string>;
  private readonly baseUrl: string;
  private readonly now: () => number;
  private readonly readSpent: (dayStart: Date) => Promise<number>;
  private day = 0;
  /** What ApiUsage said every process had spent today, at the last read. */
  private synced = 0;
  /** This process's calls since that read. */
  private local = 0;
  private syncedAt = 0;
  private syncing: Promise<void> | null = null;
  private refusedUntil = 0;
  private loggedCap = false;

  constructor(private readonly options: CoinGeckoSecondsOptions) {
    this.baseUrl = options.baseUrl ?? BASE_URL;
    this.now = options.now ?? Date.now;
    this.readSpent = options.readSpent ?? analystSpentToday;
    this.headers = { accept: "application/json", "x-cg-pro-api-key": options.apiKey };
    this.gate = new RateGate({
      name: "coingecko-seconds",
      perMinute: options.perMinute,
      burst: Math.max(1, Math.min(10, Math.floor(options.perMinute / 10))),
      now: this.now,
    });
    this.sync();
  }

  /** Today's credits as last counted: every process's at the last read plus this one's since. */
  spent(): number {
    this.roll();
    return this.synced + this.local;
  }

  /** Whether a call may go out now: the key not refused lately and the day's cap not reached. */
  available(): boolean {
    if (this.now() < this.refusedUntil) return false;
    if (this.now() - this.syncedAt >= SYNC_EVERY_MS) this.sync();
    if (this.spent() < this.options.dailyCredits) return true;
    if (!this.loggedCap) {
      this.loggedCap = true;
      logger.warn("CoinGecko Analyst daily cap reached; 1-second candles stop until the UTC day turns", {
        spent: this.spent(),
        cap: this.options.dailyCredits,
      });
    }
    return false;
  }

  private roll(): void {
    const day = dayOf(this.now());
    if (day === this.day) return;
    this.day = day;
    this.synced = 0;
    this.local = 0;
    this.loggedCap = false;
  }

  /** Re-reads today's spend; the calls counted locally since are dropped, as the read holds them. */
  private sync(): void {
    if (this.syncing) return;
    this.syncedAt = this.now();
    const day = dayOf(this.syncedAt);
    const localAtStart = this.local;
    this.syncing = this.readSpent(new Date(day))
      .then((spent) => {
        this.roll();
        if (this.day !== day) return;
        this.synced = spent;
        // Calls made while the read ran may not be in it yet.
        this.local = Math.max(0, this.local - localAtStart);
      })
      .catch((err: unknown) => logger.warn("CoinGecko Analyst spend not read", { error: String(err) }))
      .finally(() => {
        this.syncing = null;
      });
  }

  /**
   * `pool`'s newest page of one-second candles, `token` priced in USD ([t, o, h, l, c, v] rows, as
   * core's parseGeckoOhlcv reads them). Null when CoinGecko doesn't know the pool, or the client is
   * resting (cap reached, key refused). Throws RateGateDeadlineError when no slot opens within
   * `waitMs`, and an HttpError on any other failure.
   */
  async poolSecondCandles(pool: string, token: string, waitMs = 2_000): Promise<unknown> {
    if (!this.available()) return null;
    await this.gate.acquire(this.now() + waitMs);
    this.local += 1;
    try {
      return await fetchJson<unknown>(
        `${this.baseUrl}/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/second?aggregate=1` +
          `&limit=${PAGE_LIMIT}&currency=usd&token=${encodeURIComponent(token)}`,
        {
          timeoutMs: 5_000,
          retries: 0,
          headers: this.headers,
          gate: { acquire: async () => {}, throttled: (ms: number) => this.gate.throttled(ms) },
        },
      );
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
        this.refusedUntil = this.now() + REFUSED_PAUSE_MS;
        logger.warn("CoinGecko Analyst key refused; 1-second candles rest", {
          status: err.status,
          pauseMs: REFUSED_PAUSE_MS,
        });
        return null;
      }
      throw err;
    }
  }
}
