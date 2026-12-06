import { describe, expect, it } from "vitest";
import {
  bandLabel,
  bandRate,
  hackathonHash,
  hackathonMint,
  meterPosition,
  overhangDetail,
  overhangLevel,
  overhangScore,
  overhangSentence,
  times,
  type OverhangMarket,
  type OverhangSummary,
} from "./overhangView";

const summary = (over: Partial<OverhangSummary> = {}): OverhangSummary => ({
  walletsRead: 60,
  walletsWithBasis: 40,
  walletsInProfit: 30,
  walletsUnderwater: 10,
  unsoldProfitUsd: 41_000,
  underwaterUsd: 3_200,
  realizedUsd: 12_500,
  top5Share: 0.62,
  overhang: 2.3,
  overhangToMcap: 0.4,
  underwaterShare: 0.25,
  ...over,
});
const market = (over: Partial<OverhangMarket> = {}): OverhangMarket => ({
  priceUsd: 0.0001,
  liquidityUsd: 18_000,
  marketCapUsd: 100_000,
  from: "scan",
  ...over,
});

describe("overhangSentence", () => {
  it("sets the unsold profit against the liquidity", () => {
    expect(overhangSentence(summary(), market())).toBe(
      "The largest wallets hold $41.0K of profit they have not sold, 2.3x the $18.0K of liquidity there to pay for it.",
    );
  });
  it("falls back to the market cap when the liquidity is unknown", () => {
    expect(overhangSentence(summary({ overhang: null }), market({ liquidityUsd: null }))).toBe(
      "The largest wallets hold $41.0K of profit they have not sold, 40% of the coin's market cap.",
    );
  });
  it("says so when nobody is in profit, or nothing can be measured", () => {
    expect(overhangSentence(summary({ unsoldProfitUsd: 0, walletsInProfit: 0 }), market())).toMatch(
      /^None of the 40 largest wallets/,
    );
    expect(overhangSentence(summary({ walletsWithBasis: 0 }), market())).toMatch(/no cost basis/);
  });
});

describe("overhangDetail", () => {
  it("names the concentration, the profit taken and the wallets under water", () => {
    expect(overhangDetail(summary())).toBe(
      "62% of it sits in five wallets; $12.5K of profit has already been taken out; 10 of 40 wallets are under water by $3.20K in all.",
    );
    expect(overhangDetail(summary({ top5Share: null, realizedUsd: 0, walletsUnderwater: 0 }))).toBe("");
  });
});

describe("the meter", () => {
  it("bands a reading at the study's cuts", () => {
    expect([0, 0.2, 0.25, 0.99, 1, 2.9, 3, 50].map((s) => overhangLevel(s)?.name)).toEqual([
      "Light",
      "Light",
      "Moderate",
      "Moderate",
      "Heavy",
      "Heavy",
      "Extreme",
      "Extreme",
    ]);
    expect(overhangLevel(null)).toBeNull();
  });
  it("reads the market-cap ratio on the liquidity scale when there is no liquidity", () => {
    expect(overhangScore(summary())).toBe(2.3);
    expect(overhangScore(summary({ overhang: null, overhangToMcap: 0.2 }))).toBeCloseTo(1);
    expect(overhangScore(summary({ overhang: null, overhangToMcap: null }))).toBeNull();
  });
  it("places a score between 0 and 1, full at the top of the scale", () => {
    expect(meterPosition(null)).toBe(0);
    expect(meterPosition(0)).toBe(0);
    expect(meterPosition(1.5)).toBeCloseTo(0.5);
    expect(meterPosition(600)).toBe(1);
  });
  it("writes a ratio at a readable precision", () => {
    expect([0.123, 2.34, 12.6, null].map(times)).toEqual(["0.12x", "2.3x", "13x", "–"]);
  });
});

describe("the study's bands", () => {
  it("names each band and withholds a rate under 20 graded calls", () => {
    expect(bandLabel({ from: 0, to: 0.25 })).toBe("under 0.25x");
    expect(bandLabel({ from: 1, to: 3 })).toBe("1x to 3x");
    expect(bandLabel({ from: 3, to: null })).toBe("3x and over");
    expect(bandRate({ from: 0, to: 1, graded: 19, wins: 9 })).toBeNull();
    expect(bandRate({ from: 0, to: 1, graded: 40, wins: 10 })).toBe(25);
  });
});

describe("the page's link", () => {
  it("carries a mint and ignores anything that is not one", () => {
    const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
    expect(hackathonMint(hackathonHash(mint))).toBe(mint);
    expect(hackathonMint("#hackathon")).toBeNull();
    expect(hackathonMint("#hackathon?mint=<script>")).toBeNull();
    expect(hackathonHash(null)).toBe("#hackathon");
  });
});
