// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@trenchscanner/core";
import { buildOwnOverhangReport, rankCorrelation } from "./statsOwnOverhang.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `ownoh-${Date.now()}`;
/** Its own stretch of time, so other suites' readings are outside the window. */
const NOW = Date.UTC(2032, 0, 10, 12);
const MIN = 60_000;

describe("rankCorrelation", () => {
  it("compares the order, not the scale", () => {
    expect(
      rankCorrelation([
        [1, 10],
        [2, 200],
        [3, 3000],
      ]),
    ).toBeCloseTo(1);
    expect(
      rankCorrelation([
        [1, 9],
        [2, 5],
        [3, 1],
      ]),
    ).toBeCloseTo(-1);
  });

  it("answers nothing for too few pairs or no spread", () => {
    expect(rankCorrelation([[1, 2]])).toBeNull();
    expect(
      rankCorrelation([
        [1, 2],
        [1, 3],
        [1, 4],
      ]),
    ).toBeNull();
  });
});

describe.skipIf(!dbAvailable)("buildOwnOverhangReport", () => {
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.ownOverhangReading.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.overhangReading.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
  });

  it("reports what a series costs, what it covers and how it sits against CoinGecko", async () => {
    const coins = [
      { name: "a", own: 0.2, cg: 0.5 },
      { name: "b", own: 0.6, cg: 1.5 },
      { name: "c", own: 1.4, cg: 4 },
    ];
    for (const [i, coin] of coins.entries()) {
      const mintAddress = `${TAG}-${coin.name}`;
      const alertAt = new Date(NOW - (60 + i) * MIN);
      await prisma.ownOverhangReading.createMany({
        data: [0, 1, 2, 3, 5, 7].map((minute) => ({
          mintAddress,
          alertAt,
          minute,
          readAt: new Date(alertAt.getTime() + minute * MIN),
          priceSol: 0.00000005,
          liquiditySol: 4,
          holdersRead: 25,
          holdersCosted: 20,
          holdersInProfit: 10,
          heldTokens: 200,
          costedTokens: 150,
          inheritedTokens: 20,
          unknownTokens: 50,
          unsoldSol: 1,
          underwaterSol: 0,
          overhang: coin.own,
          credits: minute === 0 ? 80 : 4,
          wallets: [],
        })),
      });
      await prisma.overhangReading.create({
        data: {
          mintAddress,
          kind: "alert",
          alertAt,
          readAt: alertAt,
          holdersRead: 40,
          tradersRead: 50,
          walletsRead: 60,
          walletsWithBasis: 6,
          walletsInProfit: 3,
          walletsUnderwater: 3,
          unsoldProfitUsd: 100,
          underwaterUsd: 0,
          realizedUsd: 0,
          overhang: coin.cg,
          wallets: [],
        },
      });
    }
    const report = await buildOwnOverhangReport(1, NOW);
    expect(report).toMatchObject({ series: 3, readings: 18 });
    expect(report.cost).toMatchObject({
      medianFirstReading: 80,
      medianLaterReading: 4,
      fullSeries: 3,
      medianFullSeries: 100,
    });
    expect(report.cost.byDay[0]).toMatchObject({ coins: 3, readings: 18, credits: 300 });
    expect(report.cover).toMatchObject({
      medianCostedShare: 0.75,
      medianInheritedShare: 0.1,
      medianUnknownShare: 0.25,
      withRatio: 3,
      medianOverhang: 0.6,
    });
    expect(report.againstCoinGecko).toMatchObject({
      pairs: 3,
      rankCorrelation: 1,
      medianOwn: 0.6,
      medianCoinGecko: 1.5,
      meanHoldersCostedOwn: 20,
      meanWalletsWithBasisCoinGecko: 6,
    });
  });
});
