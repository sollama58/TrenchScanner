import { describe, expect, it } from "vitest";
import { parseCgTopTraders, CG_TOP_TRADERS_MAX } from "./coingeckoTopTraders.js";

const A = "9PHm2cYU8DhwBrbRsqqAjhW9uXVrNR1RaLsvo9oGVeaq";
const B = "EmDewJpfQaxWqxthX1FUyBCCPNGt8Ac5ek4M4pnGTgxC";

describe("parseCgTopTraders", () => {
  it("reads CoinGecko's decimal strings into numbers, in its order", () => {
    const traders = parseCgTopTraders({
      data: {
        attributes: {
          traders: [
            {
              address: A,
              name: null,
              label: "Raydium\u0000 Authority",
              type: null,
              realized_pnl_usd: "31244842.94313992596882866680186718799091028666087696697895",
              unrealized_pnl_usd: null,
              token_balance: null,
              average_buy_price_usd: "0.1077",
              average_sell_price_usd: "0.1857",
              total_buy_count: 52433,
              total_sell_count: 110413,
              total_buy_token_amount: "270927018.63336",
              total_sell_token_amount: "325324285.088228",
              total_buy_usd: "29190226.82",
              total_sell_usd: "60435069.77",
            },
            { address: B, realized_pnl_usd: "-12.5", total_buy_usd: "nope" },
          ],
        },
      },
    });
    expect(traders).toHaveLength(2);
    expect(traders[0]).toMatchObject({
      wallet: A,
      rank: 1,
      realizedPnlUsd: 31244842.943139926,
      unrealizedPnlUsd: null,
      buyCount: 52433,
      sellTokens: 325324285.088228,
      buyUsd: 29190226.82,
      label: "Raydium Authority",
      name: null,
    });
    expect(traders[1]).toMatchObject({ wallet: B, rank: 2, realizedPnlUsd: -12.5, buyUsd: null });
  });

  it("drops entries without a Solana address and repeats, and caps the list", () => {
    const b58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const many = Array.from({ length: 60 }, (_, i) => ({
      address: `${A.slice(0, 42)}${b58[i % 58]}${b58[Math.floor(i / 58)]}`,
    }));
    expect(parseCgTopTraders({ data: { attributes: { traders: many } } })).toHaveLength(CG_TOP_TRADERS_MAX);
    const traders = parseCgTopTraders({
      data: {
        attributes: { traders: [{ address: "0xabc" }, { address: A }, { address: A }, null, { address: B }] },
      },
    });
    expect(traders.map((t) => [t.wallet, t.rank])).toEqual([
      [A, 1],
      [B, 2],
    ]);
  });

  it("reads an answer of another shape as no traders", () => {
    expect(parseCgTopTraders(null)).toEqual([]);
    expect(parseCgTopTraders({ data: { attributes: {} } })).toEqual([]);
    expect(parseCgTopTraders({ error: "x" })).toEqual([]);
  });
});
