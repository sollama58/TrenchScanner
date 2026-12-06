import { fetchJson, HttpError } from "./httpClient.js";
import type { RateGate } from "./rateGate.js";

/**
 * CoinGecko's profit of one wallet (`/onchain/wallets/{address}/pnl?networks=solana`, an
 * Analyst-plan read): its realized and unrealized profit in USD on every Solana coin it traded,
 * with the per-coin figures behind them, the largest realized profit first. Read by the winner
 * book's harvest (wallets/winnerBookHarvest.ts) for the book's top wallets, one call a wallet (user
 * decision 2026-12-06, "Lifetime PnL of top wallets"). Provider text: parsed and bounded here.
 */

const BASE_URL = "https://pro-api.coingecko.com/api/v3/onchain";
/** The endpoint's largest page. */
export const WALLET_PNL_PER_PAGE = 300;
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TEXT_MAX = 80;

export interface WalletPnlCoin {
  mint: string;
  symbol: string | null;
  name: string | null;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  avgBuyPriceUsd: number | null;
  avgSellPriceUsd: number | null;
  buyCount: number | null;
  sellCount: number | null;
  buyTokens: number | null;
  sellTokens: number | null;
  buyUsd: number | null;
  sellUsd: number | null;
}

export interface WalletPnl {
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  /** Solana coins it traded, all of them (the coins listed are at most a page). */
  tokens: number | null;
  coins: WalletPnlCoin[];
}

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function int(v: unknown): number | null {
  const n = num(v);
  return n === null ? null : Math.round(n);
}

function text(v: unknown): string | null {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return t ? t.slice(0, TEXT_MAX) : null;
}

/**
 * A wallet-PnL answer's Solana figures: the Solana network's totals when it lists networks (else
 * the answer's totals), and its Solana coins, each once. Null for an answer of another shape.
 */
export function parseWalletPnl(body: unknown): WalletPnl | null {
  const a = (body as { data?: { attributes?: Record<string, unknown> } } | null)?.data?.attributes;
  if (!a || typeof a !== "object") return null;
  const networks = Array.isArray(a.networks) ? (a.networks as Record<string, unknown>[]) : [];
  const sol = networks.find((n) => n && typeof n === "object" && n.network === "solana");
  const coins: WalletPnlCoin[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(a.token_stats) ? a.token_stats : []) {
    if (!raw || typeof raw !== "object") continue;
    const t = raw as Record<string, unknown>;
    if (t.network !== undefined && t.network !== "solana") continue;
    const mint = typeof t.address === "string" ? t.address.trim() : "";
    if (!ADDRESS_RE.test(mint) || seen.has(mint)) continue;
    seen.add(mint);
    coins.push({
      mint,
      symbol: text(t.symbol),
      name: text(t.name),
      realizedPnlUsd: num(t.realized_pnl_usd),
      unrealizedPnlUsd: num(t.unrealized_pnl_usd),
      avgBuyPriceUsd: num(t.average_buy_price_usd),
      avgSellPriceUsd: num(t.average_sell_price_usd),
      buyCount: int(t.total_buy_count),
      sellCount: int(t.total_sell_count),
      buyTokens: num(t.total_buy_token_amount),
      sellTokens: num(t.total_sell_token_amount),
      buyUsd: num(t.total_buy_usd),
      sellUsd: num(t.total_sell_usd),
    });
    if (coins.length >= WALLET_PNL_PER_PAGE) break;
  }
  return {
    realizedPnlUsd: num(sol ? sol.realized_pnl_usd : a.total_realized_pnl_usd),
    unrealizedPnlUsd: num(sol ? sol.unrealized_pnl_usd : a.total_unrealized_pnl_usd),
    tokens: int(sol ? sol.tokens : a.total_tokens),
    coins,
  };
}

export type WalletPnlResult =
  | { kind: "ok"; pnl: WalletPnl }
  /** CoinGecko has no record of the wallet (404), or answered in another shape. */
  | { kind: "missing" }
  | { kind: "refused"; status: number };

/** One wallet's Solana profit, its first page of coins. Throws an HttpError on other failures. */
export async function fetchWalletPnl(
  wallet: string,
  opts: { apiKey: string; gate: RateGate; baseUrl?: string; timeoutMs?: number },
): Promise<WalletPnlResult> {
  if (!ADDRESS_RE.test(wallet)) return { kind: "missing" };
  await opts.gate.acquire();
  try {
    const body = await fetchJson<unknown>(
      `${opts.baseUrl ?? BASE_URL}/wallets/${encodeURIComponent(wallet)}/pnl` +
        `?networks=solana&sort=realized_pnl_usd_desc&per_page=${WALLET_PNL_PER_PAGE}`,
      {
        timeoutMs: opts.timeoutMs ?? 20_000,
        retries: 0,
        retryOnTimeout: false,
        headers: { accept: "application/json", "x-cg-pro-api-key": opts.apiKey },
        gate: { acquire: async () => {}, throttled: (ms: number) => opts.gate.throttled(ms) },
      },
    );
    const pnl = parseWalletPnl(body);
    return pnl ? { kind: "ok", pnl } : { kind: "missing" };
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return { kind: "missing" };
    if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
      return { kind: "refused", status: err.status };
    }
    throw err;
  }
}
