import { COINGECKO_OVERHANG_PROVIDER } from "../apiUsage.js";
import { CoinGeckoAnalystClient, type CoinGeckoAnalystOptions } from "./coingeckoAnalyst.js";

/**
 * Overhang's reads (wallets/overhang.ts): a coin's top holders with their profit detail and its
 * top traders, both Analyst-plan endpoints, marked beta, and the coin's own token data for the
 * liquidity the reading is set against. Read with the Analyst key on its own
 * meter and day's cap (coingeckoAnalyst.ts): the calls are counted under
 * COINGECKO_OVERHANG_PROVIDER, capped by COINGECKO_OVERHANG_DAILY_CREDITS, one credit each.
 */

/** CoinGecko's most holders a call on Solana (50 elsewhere). */
const MAX_HOLDERS = 40;
/** CoinGecko's most traders a call. */
const MAX_TRADERS = 50;

export type CoinGeckoOverhangOptions = Omit<CoinGeckoAnalystOptions, "provider" | "what">;

export class CoinGeckoOverhangClient extends CoinGeckoAnalystClient {
  constructor(options: CoinGeckoOverhangOptions) {
    super({ ...options, provider: COINGECKO_OVERHANG_PROVIDER, what: "Overhang readings" });
  }

  /**
   * `mint`'s largest holders with what each paid and has made (wallets/overhang.ts
   * parseTopHolders reads it). Null when CoinGecko doesn't know the coin, or the client is resting.
   */
  async topHolders(mint: string, waitMs = 5_000): Promise<unknown> {
    return this.get(
      `/networks/solana/tokens/${encodeURIComponent(mint)}/top_holders` +
        `?holders=${MAX_HOLDERS}&include_pnl_details=true`,
      waitMs,
      10_000,
    );
  }

  /**
   * `mint`'s price, market cap and the USD in its pools (parseTokenMarket reads it). A coin on
   * Pump.fun's curve has no liquidity in our scan snapshots, and a coin we never scanned has no
   * snapshot at all (first live test 2026-12-06: every reading came back without a ratio). Null
   * as topHolders.
   */
  async tokenMarket(mint: string, waitMs = 5_000): Promise<unknown> {
    return this.get(`/networks/solana/tokens/${encodeURIComponent(mint)}`, waitMs, 10_000);
  }

  /**
   * `mint`'s traders with the most realized profit (parseTopTraders reads it): who has already
   * taken money out, and what they still hold. Null as topHolders.
   */
  async topTraders(mint: string, waitMs = 5_000): Promise<unknown> {
    return this.get(
      `/networks/solana/tokens/${encodeURIComponent(mint)}/top_traders` +
        `?traders=${MAX_TRADERS}&sort=realized_pnl_usd_desc&include_address_label=true`,
      waitMs,
      10_000,
    );
  }
}
