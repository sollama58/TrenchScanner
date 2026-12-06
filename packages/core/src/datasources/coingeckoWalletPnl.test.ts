import { describe, expect, it } from "vitest";
import { parseWalletPnl } from "./coingeckoWalletPnl.js";

const M1 = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const M2 = "9PHm2cYU8DhwBrbRsqqAjhW9uXVrNR1RaLsvo9oGVeaq";

describe("parseWalletPnl", () => {
  it("reads the Solana totals and coins, each coin once", () => {
    const pnl = parseWalletPnl({
      data: {
        attributes: {
          total_realized_pnl_usd: "999",
          total_unrealized_pnl_usd: "-1",
          total_tokens: 99,
          networks: [
            { network: "eth", realized_pnl_usd: "5", unrealized_pnl_usd: "0", tokens: 3 },
            { network: "solana", realized_pnl_usd: "1234.5", unrealized_pnl_usd: "-20", tokens: 412 },
          ],
          token_stats: [
            {
              network: "solana",
              address: M1,
              name: "Coin\u0007",
              symbol: "CN",
              realized_pnl_usd: "800.25",
              unrealized_pnl_usd: null,
              total_buy_count: 3,
              total_sell_count: 4,
              total_buy_usd: "100",
              total_sell_usd: "900.25",
            },
            { network: "eth", address: "0xabc", realized_pnl_usd: "5" },
            { network: "solana", address: M1, realized_pnl_usd: "1" },
            { network: "solana", address: M2, realized_pnl_usd: "-3" },
          ],
        },
      },
    });
    expect(pnl).toMatchObject({ realizedPnlUsd: 1234.5, unrealizedPnlUsd: -20, tokens: 412 });
    expect(pnl!.coins.map((c) => [c.mint, c.realizedPnlUsd])).toEqual([
      [M1, 800.25],
      [M2, -3],
    ]);
    expect(pnl!.coins[0]).toMatchObject({ name: "Coin", symbol: "CN", buyCount: 3, sellUsd: 900.25 });
  });

  it("falls back to the answer's totals without a network list, and refuses other shapes", () => {
    expect(
      parseWalletPnl({ data: { attributes: { total_realized_pnl_usd: "7", total_tokens: "2" } } }),
    ).toEqual({ realizedPnlUsd: 7, unrealizedPnlUsd: null, tokens: 2, coins: [] });
    expect(parseWalletPnl(null)).toBeNull();
    expect(parseWalletPnl({ data: {} })).toBeNull();
  });
});
