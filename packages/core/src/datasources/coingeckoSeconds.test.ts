import { afterEach, describe, expect, it, vi } from "vitest";
import { CoinGeckoSecondsClient } from "./coingeckoSeconds.js";
import { RateGateDeadlineError } from "./rateGate.js";

const page = { data: { attributes: { ohlcv_list: [[1_765_000_000, 1, 2, 0.5, 1.5, 10]] } } };

function client(over: Partial<ConstructorParameters<typeof CoinGeckoSecondsClient>[0]> = {}) {
  return new CoinGeckoSecondsClient({
    apiKey: "k",
    perMinute: 600,
    dailyCredits: 100,
    readSpent: () => Promise.resolve(0),
    ...over,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("CoinGeckoSecondsClient", () => {
  it("reads a pool's newest one-second page with its own key", async () => {
    const fetch = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response(JSON.stringify(page))),
    );
    vi.stubGlobal("fetch", fetch);
    const c = client();
    await expect(c.poolSecondCandles("POOL", "MINT")).resolves.toEqual(page);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(
      "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/POOL/ohlcv/second" +
        "?aggregate=1&limit=1000&currency=usd&token=MINT",
    );
    expect((init!.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe("k");
    expect(c.spent()).toBe(1);
  });

  it("answers null for a pool CoinGecko doesn't know", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("{}", { status: 404 })));
    await expect(client().poolSecondCandles("POOL", "MINT")).resolves.toBeNull();
  });

  it("stops at the day's cap, counting what every process spent today", async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response(JSON.stringify(page))));
    vi.stubGlobal("fetch", fetch);
    const c = client({ dailyCredits: 5, readSpent: () => Promise.resolve(4) });
    await new Promise((r) => setTimeout(r, 0));
    expect(c.spent()).toBe(4);
    await expect(c.poolSecondCandles("POOL", "MINT")).resolves.toEqual(page);
    await expect(c.poolSecondCandles("POOL", "MINT")).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("starts the cap over when the UTC day turns", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(page))));
    let now = Date.UTC(2026, 11, 6, 23, 59);
    const c = client({ dailyCredits: 1, now: () => now });
    await c.poolSecondCandles("POOL", "MINT");
    await expect(c.poolSecondCandles("POOL", "MINT")).resolves.toBeNull();
    now = Date.UTC(2026, 11, 7, 0, 1);
    await expect(c.poolSecondCandles("POOL", "MINT")).resolves.toEqual(page);
  });

  it("rests a refused key (expired, or a plan without seconds) rather than asking every poll", async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response("{}", { status: 401 })));
    vi.stubGlobal("fetch", fetch);
    const c = client();
    await expect(c.poolSecondCandles("POOL", "MINT")).resolves.toBeNull();
    await expect(c.poolSecondCandles("POOL", "MINT")).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("gives up when its rate gate has no slot in time", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(page))));
    const c = client({ perMinute: 1 });
    await c.poolSecondCandles("POOL", "MINT");
    await expect(c.poolSecondCandles("POOL", "MINT", 100)).rejects.toBeInstanceOf(RateGateDeadlineError);
  });
});
