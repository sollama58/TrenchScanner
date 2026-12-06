import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyApiRequest } from "../apiUsage.js";
import { CoinGeckoOverhangClient } from "./coingeckoOverhang.js";

function client(over: Partial<ConstructorParameters<typeof CoinGeckoOverhangClient>[0]> = {}) {
  return new CoinGeckoOverhangClient({
    apiKey: "k",
    perMinute: 600,
    dailyCredits: 100,
    readSpent: () => Promise.resolve(0),
    ...over,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("CoinGeckoOverhangClient", () => {
  it("reads top holders with profit detail and top traders by realized profit, with the Analyst key", async () => {
    const fetch = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(new Response('{"data":{}}')));
    vi.stubGlobal("fetch", fetch);
    const c = client();
    await c.topHolders("MINT");
    await c.topTraders("MINT");
    const base = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/MINT";
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${base}/top_holders?holders=40&include_pnl_details=true`,
      `${base}/top_traders?traders=50&sort=realized_pnl_usd_desc&include_address_label=true`,
    ]);
    expect((fetch.mock.calls[0]![1]!.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe("k");
    expect(c.spent()).toBe(2);
  });

  it("counts its calls under its own provider, apart from the candles and the paid plan", () => {
    const base = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/MINT";
    for (const path of ["top_holders?holders=40", "top_traders?traders=50"]) {
      expect(classifyApiRequest(`${base}/${path}`, "GET", undefined)[0]).toMatchObject({
        provider: "coingecko-overhang",
        credits: 1,
      });
    }
    expect(classifyApiRequest(`${base}/info`, "GET", undefined)[0]!.provider).toBe("coingecko");
  });

  it("answers null for a coin CoinGecko doesn't know, and rests at its own day's cap", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("{}", { status: 404 })));
    await expect(client().topTraders("MINT")).resolves.toBeNull();
    const fetch = vi.fn(() => Promise.resolve(new Response('{"data":{}}')));
    vi.stubGlobal("fetch", fetch);
    const c = client({ dailyCredits: 1 });
    await c.topHolders("MINT");
    expect(c.available()).toBe(false);
    await expect(c.topTraders("MINT")).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
