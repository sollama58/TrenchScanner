import { COINGECKO_SECONDS_PROVIDER } from "../apiUsage.js";
import { CoinGeckoAnalystClient, type CoinGeckoAnalystOptions } from "./coingeckoAnalyst.js";

/**
 * One-second candles from CoinGecko's on-chain OHLCV (`/ohlcv/second`, a Pro-API timeframe the
 * Analyst plan serves) for the chart's finest timeframes (apps/api routes/candles.ts). Read with
 * the Analyst key on its own meter and day's cap (coingeckoAnalyst.ts): its calls are counted under
 * COINGECKO_SECONDS_PROVIDER, capped by COINGECKO_ANALYST_DAILY_CREDITS.
 */

/** The page's seconds at most: ~16 minutes of a busy coin. */
const PAGE_LIMIT = 1_000;

export type CoinGeckoSecondsOptions = Omit<CoinGeckoAnalystOptions, "provider" | "what">;

export class CoinGeckoSecondsClient extends CoinGeckoAnalystClient {
  constructor(options: CoinGeckoSecondsOptions) {
    super({ ...options, provider: COINGECKO_SECONDS_PROVIDER, what: "1-second candles" });
  }

  /**
   * `pool`'s newest page of one-second candles, `token` priced in USD ([t, o, h, l, c, v] rows, as
   * core's parseGeckoOhlcv reads them). Null when CoinGecko doesn't know the pool, or the client is
   * resting (cap reached, key refused). Throws RateGateDeadlineError when no slot opens within
   * `waitMs`, and an HttpError on any other failure.
   */
  async poolSecondCandles(pool: string, token: string, waitMs = 2_000): Promise<unknown> {
    return this.get(
      `/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/second?aggregate=1` +
        `&limit=${PAGE_LIMIT}&currency=usd&token=${encodeURIComponent(token)}`,
      waitMs,
    );
  }
}
