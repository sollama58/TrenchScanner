import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../db.js";
import {
  BACKFILL_ID,
  createBackfill,
  parseHourBars,
  replayBases,
  seriesFromBars,
  type Bar,
} from "./backfill.js";
import { DAY, HOUR } from "./score.js";

const T0 = Date.UTC(2026, 10, 1);

/** Hourly bars: a launch spike, then a range from hour 24, then (optionally) a run from `runAt`. */
function bars(hours: number, runAt?: number): Bar[] {
  return Array.from({ length: hours }, (_, i) => {
    let c: number;
    if (i < 6) c = 1 + i;
    else if (i < 24) c = 6 - (4.8 * (i - 6)) / 18;
    else if (runAt == null || i < runAt) c = 1.2 * (1 + 0.12 * Math.sin(i / 3));
    else c = 1.2 * (1 + (i - runAt) * 0.25);
    return { t: T0 + i * HOUR, o: c, h: c * 1.02, l: c * 0.98, c, vol: i < 24 ? 5000 : 800 };
  });
}

describe("parseHourBars", () => {
  it("reads GeckoTerminal's newest-first list into bars, oldest first, and drops bad rows", () => {
    const body = {
      data: {
        attributes: {
          ohlcv_list: [
            [T0 / 1000 + 3600, 2, 3, 1.5, 2.5, 100],
            [T0 / 1000, 1, 2, 0.5, 2, 50],
            [T0 / 1000 + 7200, 0, 1, 1, 1, 1],
            "nope",
          ],
        },
      },
    };
    expect(parseHourBars(body)).toEqual([
      { t: T0, o: 1, h: 2, l: 0.5, c: 2, vol: 50 },
      { t: T0 + HOUR, o: 2, h: 3, l: 1.5, c: 2.5, vol: 100 },
    ]);
    expect(parseHourBars(null)).toEqual([]);
  });
});

describe("replayBases", () => {
  it("snapshots a range every 6 hours and labels a run off it a win", () => {
    const snaps = replayBases(bars(24 * 20, 24 * 8));
    expect(snaps.length).toBeGreaterThan(5);
    expect(snaps.every((s) => s.at % (6 * HOUR) === T0 % (6 * HOUR))).toBe(true);
    expect(snaps[0]!.ageHours).toBeGreaterThanOrEqual(30);
    const before = snaps.filter((s) => s.at < T0 + 24 * 8 * HOUR);
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((s) => s.outcome === "win")).toBe(true);
    expect(before[0]!.base.terms.accumulation).toBeUndefined();
  });

  it("expires a range that goes nowhere, and leaves out a snapshot whose week runs past the bars", () => {
    const flat = bars(24 * 12);
    const snaps = replayBases(flat);
    expect(snaps.length).toBeGreaterThan(0);
    expect(snaps.every((s) => s.outcome === "expired")).toBe(true);
    expect(snaps.every((s) => s.at + 7 * DAY <= flat[flat.length - 1]!.t)).toBe(true);
  });

  it("keeps every third hour in the archive's series", () => {
    const s = seriesFromBars(bars(10));
    expect(s.t).toEqual([0, 3, 6, 9]);
    expect(s.h).toEqual([null, null, null, null]);
  });
});

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const mint = (tag: string) => `NPbf${tag}`.padEnd(44, "1");
const GRAD = mint("Grad");
const CURVE = mint("Curve");
const NOW = Date.UTC(2026, 11, 11);

describe.skipIf(!dbAvailable)("the backfill on the database", () => {
  const cleanup = async () => {
    await prisma.newPairBaseSnapshot.deleteMany({ where: { mint: { in: [GRAD, CURVE] } } });
    await prisma.newPairArchive.deleteMany({ where: { mint: { in: [GRAD, CURVE] } } });
    await prisma.token.deleteMany({ where: { mintAddress: { in: [GRAD, CURVE] } } });
    await prisma.newPairDetector.deleteMany({ where: { id: BACKFILL_ID } });
  };
  beforeAll(async () => {
    await cleanup();
    for (const [m, graduated] of [
      [GRAD, true],
      [CURVE, false],
    ] as const) {
      const t = await prisma.token.create({
        data: {
          mintAddress: m,
          symbol: m.slice(0, 6),
          pairAddress: `pool-${m}`,
          firstSeenAt: new Date(NOW - 30 * DAY),
        },
      });
      await prisma.tokenSnapshot.create({
        data: { tokenId: t.id, priceUsd: 0.001, marketCapUsd: 1000, graduated },
      });
    }
  });
  afterAll(async () => {
    if (dbAvailable) await cleanup();
  });

  it("fetches only graduated coins, stores their snapshots and series, and moves its cursor", async () => {
    const asked: string[] = [];
    const body = {
      data: {
        attributes: {
          ohlcv_list: bars(24 * 20, 24 * 8).map((b) => [b.t / 1000, b.o, b.h, b.l, b.c, b.vol]),
        },
      },
    };
    const backfill = createBackfill({
      hourCandles: async (pool) => {
        asked.push(pool);
        return body;
      },
      now: () => NOW,
    });
    const r = await backfill.run({ maxTokens: 5 });
    expect(asked).toEqual([`pool-${GRAD}`]);
    expect(r.stored).toBe(1);
    expect(r.snapshots).toBeGreaterThan(5);
    const snaps = await prisma.newPairBaseSnapshot.findMany({ where: { mint: GRAD } });
    expect(snaps.every((s) => s.source === "backfill" && s.outcome !== "open")).toBe(true);
    const archived = await prisma.newPairArchive.findUniqueOrThrow({ where: { mint: GRAD } });
    expect(archived.detector).toBe(BACKFILL_ID);
    expect(archived.graduatedAt.getTime()).toBe(T0);
    expect((archived.series as { t: number[] }).t.slice(0, 3)).toEqual([0, 3, 6]);

    // Its cursor is past both coins, so the next run asks for nothing again
    asked.length = 0;
    await backfill.run({ maxTokens: 5 });
    expect(asked).toEqual([]);
  });
});
