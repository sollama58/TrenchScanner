import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../db.js";
import { HORIZON_MS, judgeSnapshot, recordBaseOutcomes, type SnapshotInput } from "./outcomes.js";
import { pruneNewPairs } from "./prune.js";
import { DAY, HOUR } from "./score.js";
import type { BaseResult } from "./base.js";

const NOW = Date.UTC(2026, 11, 11, 12);
const snap = { at: NOW - DAY, baseLow: 1, baseHigh: 1.4, maxPrice: 1.2, minPrice: 1.1 };

describe("judgeSnapshot", () => {
  it("wins at 2x the base's middle and loses under half its low", () => {
    expect(judgeSnapshot(snap, 2.4, NOW)).toMatchObject({ outcome: "win", maxPrice: 2.4, maxMove: 2 });
    expect(judgeSnapshot(snap, 0.5, NOW)).toMatchObject({ outcome: "loss", minPrice: 0.5 });
    expect(judgeSnapshot(snap, 1.3, NOW)).toMatchObject({ outcome: "open", maxPrice: 1.3, minPrice: 1.1 });
  });

  it("expires after 7 days, and keeps its range when there is no price", () => {
    expect(judgeSnapshot(snap, 1.3, snap.at + HORIZON_MS).outcome).toBe("expired");
    expect(judgeSnapshot(snap, null, NOW)).toMatchObject({ outcome: "open", maxPrice: 1.2, minPrice: 1.1 });
  });
});

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const mint = (tag: string) => `NPout${tag}`.padEnd(44, "1");
const KEPT = mint("Kept");
const OLD = mint("Old");
const ALL = [KEPT, OLD];

const base: BaseResult = {
  score: 60,
  stage: "coiled",
  startAt: NOW - 4 * DAY,
  hours: 96,
  lo: 1,
  hi: 1.4,
  width: 0.4,
  contraction: 0.5,
  holderGrowth: 0.8,
  position: 0.5,
  move: 1,
  health: 0.8,
  terms: { length: 0.75 },
};
const input = (m: string, price: number, over: Partial<SnapshotInput> = {}): SnapshotInput => ({
  mint: m,
  ageMs: 16 * DAY,
  base,
  score: 50,
  features: { hours: 16 * 24, holders: 900 },
  price,
  mcap: 100_000,
  liquidity: 20_000,
  holders: 900,
  ...over,
});

const cleanup = async () => {
  await prisma.newPairBaseSnapshot.deleteMany({ where: { mint: { in: ALL } } });
  await prisma.newPairToken.deleteMany({ where: { mint: { in: ALL } } });
  await prisma.newPairArchive.deleteMany({ where: { mint: { in: ALL } } });
};

describe.skipIf(!dbAvailable)("base outcomes on the database", () => {
  beforeAll(async () => {
    await cleanup();
    for (const m of ALL) {
      const t = await prisma.newPairToken.create({
        data: {
          mint: m,
          detector: "pumpfun",
          graduatedSource: "onchain:pumpfun",
          graduatedAt: new Date(NOW - 16 * DAY),
          status: "active",
          score: 50,
        },
      });
      await prisma.newPairPoint.createMany({
        data: Array.from({ length: 10 }, (_, i) => ({
          tokenId: t.id,
          at: new Date(NOW - 16 * DAY + i * HOUR),
          priceUsd: 1 + i / 10,
          holderCount: 100 + i,
        })),
      });
    }
  });
  afterAll(async () => {
    if (dbAvailable) await cleanup();
  });

  it("snapshots a token in a base at most every 6 hours, then resolves it on a later price", async () => {
    expect((await recordBaseOutcomes([input(KEPT, 1.2)], NOW)).snapshots).toBe(1);
    expect((await recordBaseOutcomes([input(KEPT, 1.25)], NOW + HOUR)).snapshots).toBe(0);
    // Breaking out is not a prediction-time snapshot
    expect(
      (await recordBaseOutcomes([input(OLD, 1.2, { base: { ...base, stage: "breaking" } })], NOW)).snapshots,
    ).toBe(0);
    const open = await prisma.newPairBaseSnapshot.findFirstOrThrow({ where: { mint: KEPT } });
    expect(open).toMatchObject({
      outcome: "open",
      stage: "coiled",
      baseLow: 1,
      baseHigh: 1.4,
      maxPrice: 1.25,
    });

    const done = await recordBaseOutcomes([input(KEPT, 2.5)], NOW + 2 * HOUR);
    expect(done).toMatchObject({ resolved: 1, wins: 1 });
    const won = await prisma.newPairBaseSnapshot.findFirstOrThrow({ where: { mint: KEPT } });
    expect(won).toMatchObject({ outcome: "win", maxMove: 2.083 });
  });

  it("keeps a token past 14 days while a base waits on its outcome, and archives its series", async () => {
    await recordBaseOutcomes([input(OLD, 1.2)], NOW - 7 * HOUR);
    await prisma.newPairBaseSnapshot.updateMany({ where: { mint: KEPT }, data: { outcome: "open" } });
    // KEPT's snapshot is open again and OLD has one: both stay
    await pruneNewPairs({ now: NOW });
    expect(await prisma.newPairToken.count({ where: { mint: { in: ALL } } })).toBe(2);

    // Once the outcome is in, the token leaves, with its series in the archive
    await prisma.newPairBaseSnapshot.updateMany({ where: { mint: KEPT }, data: { outcome: "win" } });
    await pruneNewPairs({ now: NOW });
    expect(await prisma.newPairToken.count({ where: { mint: KEPT } })).toBe(0);
    const archived = await prisma.newPairArchive.findUniqueOrThrow({ where: { mint: KEPT } });
    const series = archived.series as { t: number[]; p: number[]; h: number[] };
    // Ten hourly points, one per 3-hour bucket: hours 0-2, 3-5, 6-8 and 9
    expect(series.t).toEqual([2, 5, 8, 9]);
    expect(series.p).toEqual([1.2, 1.5, 1.8, 1.9]);
    expect(series.h).toEqual([102, 105, 108, 109]);

    // Seven days on, OLD's snapshot expires and the token goes on the next prune
    await pruneNewPairs({ now: NOW + HORIZON_MS });
    expect((await prisma.newPairBaseSnapshot.findFirstOrThrow({ where: { mint: OLD } })).outcome).toBe(
      "expired",
    );
    await pruneNewPairs({ now: NOW + HORIZON_MS });
    expect(await prisma.newPairToken.count({ where: { mint: OLD } })).toBe(0);
  });
});
