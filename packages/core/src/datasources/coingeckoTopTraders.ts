import { fetchJson, HttpError } from "./httpClient.js";
import type { RateGate } from "./rateGate.js";

/**
 * CoinGecko's top traders of a token (`/onchain/networks/solana/tokens/{mint}/top_traders`, an
 * Analyst-plan read, beta): up to 50 wallets ranked by realized profit on the coin, with what each
 * bought and sold. Read by the winner book's harvest (wallets/winnerBookHarvest.ts) on the Analyst
 * key, one call a coin. Every field is provider text: parsed to numbers or bounded strings here,
 * never trusted as it comes.
 */

const BASE_URL = "https://pro-api.coingecko.com/api/v3/onchain";
/** The endpoint's own ceiling. */
export const CG_TOP_TRADERS_MAX = 50;
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TEXT_MAX = 80;

export interface TopTrader {
  wallet: string;
  /** 1 = the largest realized profit, in CoinGecko's order. */
  rank: number;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  tokenBalance: number | null;
  avgBuyPriceUsd: number | null;
  avgSellPriceUsd: number | null;
  buyCount: number | null;
  sellCount: number | null;
  buyTokens: number | null;
  sellTokens: number | null;
  buyUsd: number | null;
  sellUsd: number | null;
  label: string | null;
  name: string | null;
  addressType: string | null;
}

/** A finite number from CoinGecko's decimal strings or numbers; null otherwise. */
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
 * The traders in a top-traders answer, in its order, each wallet once. Entries without a Solana
 * address are dropped; an answer of another shape reads as no traders.
 */
export function parseCgTopTraders(body: unknown): TopTrader[] {
  const traders = (body as { data?: { attributes?: { traders?: unknown } } } | null)?.data?.attributes
    ?.traders;
  if (!Array.isArray(traders)) return [];
  const out: TopTrader[] = [];
  const seen = new Set<string>();
  for (const raw of traders) {
    if (!raw || typeof raw !== "object") continue;
    const t = raw as Record<string, unknown>;
    const wallet = typeof t.address === "string" ? t.address.trim() : "";
    if (!ADDRESS_RE.test(wallet) || seen.has(wallet)) continue;
    seen.add(wallet);
    out.push({
      wallet,
      rank: out.length + 1,
      realizedPnlUsd: num(t.realized_pnl_usd),
      unrealizedPnlUsd: num(t.unrealized_pnl_usd),
      tokenBalance: num(t.token_balance),
      avgBuyPriceUsd: num(t.average_buy_price_usd),
      avgSellPriceUsd: num(t.average_sell_price_usd),
      buyCount: int(t.total_buy_count),
      sellCount: int(t.total_sell_count),
      buyTokens: num(t.total_buy_token_amount),
      sellTokens: num(t.total_sell_token_amount),
      buyUsd: num(t.total_buy_usd),
      sellUsd: num(t.total_sell_usd),
      label: text(t.label),
      name: text(t.name),
      addressType: text(t.type),
    });
    if (out.length >= CG_TOP_TRADERS_MAX) break;
  }
  return out;
}

export type TopTradersResult =
  | { kind: "ok"; traders: TopTrader[] }
  /** CoinGecko doesn't know the coin (404). */
  | { kind: "missing" }
  /** The key was refused (401/403): expired, or a plan without the read. */
  | { kind: "refused"; status: number };

/**
 * One coin's top traders by realized profit. Waits on `gate` for its slot; throws an HttpError on
 * a failure other than the two answered above (a 429 is told to the gate first).
 */
export async function fetchTopTraders(
  mint: string,
  opts: { apiKey: string; gate: RateGate; baseUrl?: string; timeoutMs?: number },
): Promise<TopTradersResult> {
  if (!ADDRESS_RE.test(mint)) return { kind: "missing" };
  await opts.gate.acquire();
  try {
    const body = await fetchJson<unknown>(
      `${opts.baseUrl ?? BASE_URL}/networks/solana/tokens/${encodeURIComponent(mint)}/top_traders` +
        `?traders=${CG_TOP_TRADERS_MAX}&sort=realized_pnl_usd_desc&include_address_label=true`,
      {
        timeoutMs: opts.timeoutMs ?? 15_000,
        // A read the provider most likely served and billed already: not sent twice.
        retries: 0,
        retryOnTimeout: false,
        headers: { accept: "application/json", "x-cg-pro-api-key": opts.apiKey },
        gate: { acquire: async () => {}, throttled: (ms: number) => opts.gate.throttled(ms) },
      },
    );
    return { kind: "ok", traders: parseCgTopTraders(body) };
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return { kind: "missing" };
    if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
      return { kind: "refused", status: err.status };
    }
    throw err;
  }
}
