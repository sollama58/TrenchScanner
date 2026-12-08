// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@trenchscanner/core";
import { bandBacktest, bandByCurve, buildOverhangBacktest, curveAt } from "./statsOverhangBacktest.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `ohbt-${Date.now()}`;
/** Its own stretch of time, so other suites' tapes are outside the window. */
const NOW = Date.UTC(2031, 0, 10);
const HOUR = 3_600_000;

describe("curveAt", () => {
  it("prices the curve from the tokens out of it, and its real SOL", () => {
    const start = curveAt(1)!;
    expect(start.priceSol).toBeCloseTo(30 / 1_073_000_000, 12);
    expect(start.liquiditySol).toBeCloseTo(0, 6);
    const later = curveAt(200_000_000)!;
    expect(later.liquiditySol).toBeCloseTo((30 * 1_073_000_000) / 873_000_000 - 30, 9);
    expect(later.priceSol).toBeGreaterThan(start.priceSol);
  });

  it("answers nothing off the curve", () => {
    expect(curveAt(0)).toBeNull();
    expect(curveAt(793_100_000)).toBeNull();
    expect(curveAt(Number.NaN)).toBeNull();
  });
});

describe("bandBacktest", () => {
  it("counts wins and stops by fixed band and by quarter, leaving unread calls out", () => {
    const coin = (overhang: number | null, won: boolean) => ({ overhang, won, stopped: !won });
    const { fixed, quarters } = bandBacktest([
      coin(0.1, true),
      coin(0.2, true),
      coin(0.5, false),
      coin(2, false),
      coin(null, true),
    ]);
    expect(fixed.map((b) => [b.from, b.to, b.calls, b.wins, b.stops])).toEqual([
      [0, 0.25, 2, 2, 0],
      [0.25, 1, 1, 0, 1],
      [1, 3, 1, 0, 1],
      [3, null, 0, 0, 0],
    ]);
    expect(fixed[0]!.winPct).toBe(100);
    expect(fixed[3]!.winPct).toBeNull();
    expect(quarters.map((b) => b.calls)).toEqual([1, 1, 1, 1]);
    expect(quarters[3]).toMatchObject({ from: 2, to: null, stopPct: 100 });
  });
});

describe("bandByCurve", () => {
  it("splits each third of the curve at its own median overhang", () => {
    const coin = (sold: number, overhang: number, won: boolean) => ({ sold, overhang, won, stopped: !won });
    const thirds = bandByCurve([
      coin(10, 0.1, true),
      coin(20, 0.9, false),
      coin(300, 0.2, false),
      coin(310, 0.8, false),
      coin(600, 0.5, true),
      coin(610, 1.5, true),
      { sold: 50, overhang: null, won: true, stopped: false },
    ]);
    expect(thirds.map((t) => [t.soldFrom, t.soldTo])).toEqual([
      [10, 20],
      [300, 310],
      [600, 610],
    ]);
    expect(thirds[0]!.lighter).toMatchObject({ calls: 1, winPct: 100 });
    expect(thirds[0]!.heavier).toMatchObject({ calls: 1, winPct: 0, stopPct: 100, from: 0.9 });
    expect(thirds[2]!.heavier).toMatchObject({ winPct: 100 });
  });

  it("answers nothing for too few calls", () => {
    expect(bandByCurve([{ sold: 1, overhang: 1, won: true, stopped: false }])).toEqual([]);
  });
});

describe.skipIf(!dbAvailable)("buildOverhangBacktest", () => {
  afterAll(async () => {
    if (dbAvailable) await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
  });

  async function seed(
    name: string,
    opts: { won: boolean; reason?: string; holders: [held: number, bought: number, solIn: number][] },
  ) {
    const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${name}`, symbol: name } });
    const anchorAt = new Date(NOW - HOUR);
    const outcome = await prisma.candidateOutcome.create({
      data: {
        tokenId: token.id,
        anchorAt,
        anchorPriceUsd: 1,
        anchorMcapUsd: 10_000,
        features: {},
        nextCheckAt: anchorAt,
        peak1hPriceUsd: 1,
        low1hPriceUsd: 1,
        lowBefore2xPriceUsd: 1,
        peak24hPriceUsd: 1,
        finalizedAt: new Date(NOW - HOUR / 2),
        hit2xIn15m: opts.won,
        stoppedAt: opts.won ? null : new Date(NOW - HOUR / 2),
        disqualified: false,
      },
    });
    await prisma.tokenTradeTape.create({
      data: {
        tokenId: token.id,
        outcomeId: outcome.id,
        anchorAt,
        reason: opts.reason ?? "called",
        status: "done",
        windowEnd: new Date(NOW),
      },
    });
    await prisma.tokenWalletActivity.createMany({
      data: opts.holders.map(([heldAtAnchor, tokensBought, solIn], i) => ({
        tokenId: token.id,
        wallet: `${TAG}-${name}-${i}`,
        heldAtAnchor,
        tokensBought,
        solIn,
      })),
    });
  }

  it("reads each called coin's unsold profit over the curve's SOL, strictly and loosely", async () => {
    // 200M out of the curve: one holder in profit, one under water, one who got its bag by transfer.
    await seed("light", {
      won: true,
      holders: [
        [100_000_000, 100_000_000, 3],
        [50_000_000, 50_000_000, 3],
        [50_000_000, 0, 0],
      ],
    });
    // The profitable holder bought more later (holds less than it bought): loose only.
    await seed("late", {
      won: false,
      holders: [
        [100_000_000, 150_000_000, 3],
        [100_000_000, 0, 0],
      ],
    });
    // Not a call, and a coin past the curve: neither is read.
    await seed("sample", { won: true, reason: "sample", holders: [[100_000_000, 100_000_000, 3]] });
    await seed("bonded", { won: true, holders: [[900_000_000, 900_000_000, 80]] });

    const report = await buildOverhangBacktest(1, NOW);
    expect(report).toMatchObject({ calls: 2, wins: 1, stops: 1, winPct: 50, medianTransferredShare: 0.5 });

    const curve = curveAt(200_000_000)!;
    const profit = 100_000_000 * (curve.priceSol - 3 / 100_000_000);
    const expected = (profit * (200 / 150)) / curve.liquiditySol;
    expect(report.strict.read).toBe(1);
    expect(report.loose.read).toBe(2);
    const lightBand = report.strict.fixed.find((b) => b.calls === 1)!;
    expect(expected).toBeGreaterThanOrEqual(lightBand.from);
    expect(expected).toBeLessThan(lightBand.to!);
    expect(lightBand).toMatchObject({ wins: 1, stops: 0, winPct: 100 });
  });
});
