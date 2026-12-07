/**
 * Free public Solana RPC, used only by New Pairs discovery for the reads that cost nothing there
 * (getSignaturesForAddress, getTransaction). Never a Helius URL: a paid key here would spend
 * credits nothing counts.
 *
 * Public endpoints throttle and truncate history differently (measured 2026-11-11 on HolDEX:
 * publicnode answers getTransaction quickly but keeps about a day and a half of history;
 * api.mainnet-beta 429s getTransaction after roughly 60 calls). A call that is throttled, refused
 * or times out moves to the next endpoint, and the throttled one rests. A JSON-RPC error body is an
 * answer, not a dead endpoint, and is thrown to the caller with `rpcCode`.
 */

import { fetchJson, HttpError } from "../datasources/httpClient.js";

const DEFAULT_URLS = ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"];
const ALLOWED_METHODS = new Set(["getSignaturesForAddress", "getTransaction"]);
const REST_AFTER_THROTTLE_MS = 60_000;
const REST_AFTER_ERROR_MS = 20_000;

export class RpcAnswerError extends Error {
  constructor(
    message: string,
    public readonly rpcCode: number | undefined,
  ) {
    super(message);
  }
}

/** NEWPAIRS_RPC_URLS: https only, never Helius, no duplicates. */
export function parseFreeRpcUrls(value: string | undefined): string[] {
  const urls: string[] = [];
  for (const raw of String(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" || /helius/i.test(raw)) continue;
    if (!urls.includes(u.toString())) urls.push(u.toString());
  }
  return urls;
}

export type FreeRpcCall = (method: string, params: unknown[]) => Promise<unknown>;

export function createFreeRpc({
  urls = [],
  now = Date.now,
  post = (url: string, body: unknown) =>
    fetchJson<{ result?: unknown; error?: { code?: number; message?: string } }>(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      timeoutMs: 15_000,
      retries: 0,
    }),
}: {
  urls?: string[];
  now?: () => number;
  post?: (
    url: string,
    body: unknown,
  ) => Promise<{ result?: unknown; error?: { code?: number; message?: string } }>;
} = {}): FreeRpcCall {
  const endpoints = (urls.length ? urls : DEFAULT_URLS).map((url) => ({ url, restUntil: 0 }));
  let id = 0;
  return async (method, params) => {
    if (!ALLOWED_METHODS.has(method)) throw new Error(`free RPC does not serve ${method}`);
    const t = now();
    const order = [...endpoints].sort((a, b) => Number(a.restUntil > t) - Number(b.restUntil > t));
    let last: unknown = null;
    for (const ep of order) {
      try {
        const body = await post(ep.url, { jsonrpc: "2.0", id: ++id, method, params });
        if (body?.error)
          throw new RpcAnswerError(`${method}: ${body.error.message ?? "rpc error"}`, body.error.code);
        return body?.result ?? null;
      } catch (error) {
        if (error instanceof RpcAnswerError) throw error;
        last = error;
        ep.restUntil =
          now() +
          (error instanceof HttpError && error.status === 429 ? REST_AFTER_THROTTLE_MS : REST_AFTER_ERROR_MS);
      }
    }
    throw last instanceof Error ? last : new Error(`${method}: every free RPC endpoint failed`);
  };
}
