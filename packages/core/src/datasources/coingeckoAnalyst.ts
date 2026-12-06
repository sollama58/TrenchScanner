import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { fetchJson, HttpError } from "./httpClient.js";
import { RateGate } from "./rateGate.js";

const logger = createLogger("coingecko-analyst");

/**
 * The CoinGecko Analyst key's meter (COINGECKO_ANALYST_API_KEY, a hackathon key that expires
 * 2026-12-31, user ask 2026-12-06), shared by what reads Analyst-only endpoints with it: the chart's
 * one-second candles (coingeckoSeconds.ts) and Overhang's top traders and holders
 * (coingeckoOverhang.ts). The key is kept apart from the paid plan's COINGECKO_API_KEY: each
 * reader's calls are counted under its own provider (apiUsage.ts), so they never spend the paid
 * plan's day (coingeckoBudget.ts), and each has a day's cap of its own here.
 */

const BASE_URL = "https://pro-api.coingecko.com/api/v3/onchain";
const DAY_MS = 86_400_000;
const dayOf = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
/** How often today's spend is read back from ApiUsage (every process's flush lands within a minute). */
const SYNC_EVERY_MS = 5 * 60_000;
/**
 * How long a refused key (401/403) rests the client: an expired key (after 2026-12-31) or a plan
 * without the endpoint answers that to every call, and each costs a round trip.
 */
const REFUSED_PAUSE_MS = 30 * 60_000;

export interface CoinGeckoAnalystOptions {
  apiKey: string;
  /** Calls a minute from this process. */
  perMinute: number;
  /** This reader's credits a UTC day, across every process that reads with the key. */
  dailyCredits: number;
  /** ApiUsage's provider the reader's calls are counted under (apiUsage.ts). */
  provider: string;
  /** What rests when the cap is reached or the key refused, for the log line. */
  what: string;
  /**
   * Count only this process's spend (ApiUsage.process) against the cap: two services reading under
   * one provider then each keep a day's cap of their own, and neither can spend the other's.
   */
  process?: string;
  baseUrl?: string;
  now?: () => number;
  /** Today's credits every process spent, as ApiUsage last counted them (tests replace it). */
  readSpent?: (dayStart: Date) => Promise<number>;
}

async function spentToday(provider: string, process: string | undefined, dayStart: Date): Promise<number> {
  const rows = await prisma.$queryRaw<{ credits: bigint | number | null }[]>(Prisma.sql`
    SELECT SUM("credits") AS credits FROM "ApiUsage"
    WHERE "bucket" >= ${dayStart} AND "provider" = ${provider}
      ${process === undefined ? Prisma.empty : Prisma.sql`AND "process" = ${process}`}`);
  return Number(rows[0]?.credits ?? 0);
}

export class CoinGeckoAnalystClient {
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

  constructor(private readonly options: CoinGeckoAnalystOptions) {
    this.baseUrl = options.baseUrl ?? BASE_URL;
    this.now = options.now ?? Date.now;
    this.readSpent =
      options.readSpent ?? ((dayStart) => spentToday(options.provider, options.process, dayStart));
    this.headers = { accept: "application/json", "x-cg-pro-api-key": options.apiKey };
    this.gate = new RateGate({
      name: options.provider,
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
      logger.warn(`CoinGecko Analyst daily cap reached; ${this.options.what} stop until the UTC day turns`, {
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
   * One GET of `path` (under the on-chain API's base, with its query). Null when CoinGecko doesn't
   * know what was asked for (404), or the client is resting (cap reached, key refused). Throws
   * RateGateDeadlineError when no slot opens within `waitMs`, and an HttpError on any other failure.
   */
  protected async get(path: string, waitMs: number, timeoutMs = 5_000): Promise<unknown> {
    if (!this.available()) return null;
    await this.gate.acquire(this.now() + waitMs);
    this.local += 1;
    try {
      return await fetchJson<unknown>(`${this.baseUrl}${path}`, {
        timeoutMs,
        retries: 0,
        headers: this.headers,
        gate: { acquire: async () => {}, throttled: (ms: number) => this.gate.throttled(ms) },
      });
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
        this.refusedUntil = this.now() + REFUSED_PAUSE_MS;
        logger.warn(`CoinGecko Analyst key refused; ${this.options.what} rest`, {
          status: err.status,
          pauseMs: REFUSED_PAUSE_MS,
        });
        return null;
      }
      throw err;
    }
  }
}
