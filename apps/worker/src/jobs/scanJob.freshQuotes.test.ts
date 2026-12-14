// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { describe, expect, it } from "vitest";
import { HttpError } from "@trenchscanner/core";
import { FRESH_QUOTE_BUDGET_MS, readFreshQuotes } from "./scanJob.js";

// Jupiter rate-limiting us, failing or slow must never cost a decision: the cycle goes on without
// a quote, and the row anchors on DexScreener's price (decisionAnchor, rule 3).
describe("readFreshQuotes", () => {
  it("gives no quotes, without throwing, when Jupiter fails or isn't configured", async () => {
    const failing = {
      getFreshQuotes: async () => {
        throw new HttpError(429, "https://api.jup.ag/tokens/v2/search", "rate limited");
      },
    };
    expect((await readFreshQuotes(failing, ["a"])).size).toBe(0);
    expect((await readFreshQuotes(undefined, ["a"])).size).toBe(0);
    expect((await readFreshQuotes({}, ["a"])).size).toBe(0);
  });

  it("asks within the cycle's budget", async () => {
    let asked: number | undefined;
    await readFreshQuotes(
      {
        getFreshQuotes: async (_mints, opts) => {
          asked = opts?.deadlineMs;
          return new Map();
        },
      },
      ["a"],
    );
    expect(asked).toBe(FRESH_QUOTE_BUDGET_MS);
  });

  it("prices a quote far off its coin's curve at the curve, and leaves the rest as Jupiter gave them", async () => {
    const q = (priceUsd: number) => ({
      priceUsd,
      marketCapUsd: priceUsd * 1e9,
      fetchedAt: new Date(0),
      holderCount: 10,
    });
    const jupiter = {
      getFreshQuotes: async () =>
        new Map([
          ["off", q(2e-5)],
          ["near", q(1.1e-5)],
          ["none", q(5e-5)],
        ]),
    };
    // SOL at $100: a curve price of 1e-4 lamports per raw token is $1e-5 a token.
    const curvePrice = (mint: string) => (mint === "none" ? null : 1e-4);
    const moved: number[] = [];
    const quoteWatch = { note: async () => null, noteCurveAnchored: (n: number) => void moved.push(n) };
    const out = await readFreshQuotes(jupiter, ["off", "near", "none"], {
      solUsd: async () => 100,
      quoteWatch,
      curvePrice,
    });
    expect(out.get("off")).toMatchObject({ priceUsd: expect.closeTo(1e-5, 12), jupiterPriceUsd: 2e-5 });
    expect(out.get("near")).toEqual(q(1.1e-5));
    expect(out.get("none")?.priceUsd).toBe(5e-5);
    expect(moved).toEqual([1]);
    // Without SOL's price nothing moves.
    const kept = await readFreshQuotes(jupiter, ["off"], {
      solUsd: async () => null,
      quoteWatch,
      curvePrice,
    });
    expect(kept.get("off")?.priceUsd).toBe(2e-5);
    const failed = await readFreshQuotes(jupiter, ["off"], {
      solUsd: () => Promise.reject(new Error("down")),
      quoteWatch,
      curvePrice,
    });
    expect(failed.get("off")?.priceUsd).toBe(2e-5);
  });
});
