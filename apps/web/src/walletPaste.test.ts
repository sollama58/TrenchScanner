import { describe, expect, it } from "vitest";
import { walletFromPaste } from "./walletPaste";

const W = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const V = "9wFFyRfZBsuAha4YcuxcXLKwMxJR43S7fPfQLusDBzvT";

describe("walletFromPaste", () => {
  it("takes the one address out of a messy paste or an explorer link", () => {
    expect(walletFromPaste(W)).toEqual({ wallet: W });
    expect(walletFromPaste(`  \n${W}\t `)).toEqual({ wallet: W });
    expect(walletFromPaste(`\u200B${W}\uFEFF`)).toEqual({ wallet: W });
    expect(walletFromPaste(`https://solscan.io/account/${W}?cluster=mainnet`)).toEqual({ wallet: W });
    expect(walletFromPaste(`${W} ${W}`)).toEqual({ wallet: W });
  });

  it("refuses nothing, junk, two addresses and anything like a private key", () => {
    expect(walletFromPaste("   ")).toHaveProperty("problem");
    expect(walletFromPaste("GPs…pump")).toHaveProperty("problem");
    expect(walletFromPaste(`${W} ${V}`)).toHaveProperty("problem");
    expect(walletFromPaste(W.slice(0, 40))).toHaveProperty("problem");
    // An 88-character secret key, and one as the CLI's byte array.
    const key = `${W}${V}`;
    expect(walletFromPaste(key)).toEqual({ problem: expect.stringMatching(/private key/) });
    const bytes = `[${Array.from({ length: 64 }, (_, i) => i * 3).join(",")}]`;
    expect(walletFromPaste(bytes)).toEqual({ problem: expect.stringMatching(/private key/) });
    expect(walletFromPaste("x".repeat(600))).toHaveProperty("problem");
  });
});
