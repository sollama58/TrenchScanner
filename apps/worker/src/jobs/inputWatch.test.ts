// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@trenchscanner/core";
import {
  checkInputs,
  findDeadInputs,
  INPUT_WATCH_EVERY_MS,
  inputWatchMeta,
  readInputWatchState,
  type InputWindow,
} from "./inputWatch.js";

/** A window of `rows` rows, each input present on `present` of them and 0 on `zeros`. */
const window = (rows: number, fills: Record<string, [present: number, zeros?: number]>): InputWindow => ({
  rows,
  fills: new Map(
    Object.entries(fills).map(([feature, [present, zeros = 0]]) => [feature, { feature, present, zeros }]),
  ),
});

const FEATURES = ["holderGrowthPct", "jupHolderCount", "nsXSpoofed", "ctxWeekend", "kolTopHolders"];

describe("model input watch (logging review 2026-11-29)", () => {
  it("tells an input that went dead against a week ago, and never one that is always dead", () => {
    const recent = window(1_000, { holderGrowthPct: [40], jupHolderCount: [850], nsXSpoofed: [5] });
    const reference = window(4_000, { holderGrowthPct: [1_200], jupHolderCount: [3_400], nsXSpoofed: [20] });
    const { dead, texts } = findDeadInputs(recent, reference, {}, FEATURES);
    // holderGrowthPct: 4% against 30%. nsXSpoofed is under 1% in both: dead by design, not told.
    expect(dead).toEqual({ holderGrowthPct: 30 });
    expect(texts.holderGrowthPct).toBe(
      "holderGrowthPct went dead: 4% of the last 6 h's rows against 30% a week ago",
    );
  });

  it("tells an input that reads 0 on every row where it usually doesn't, but not the clock's inputs", () => {
    const recent = window(1_000, { kolTopHolders: [800, 800], ctxWeekend: [1_000, 1_000] });
    const reference = window(4_000, { kolTopHolders: [3_200, 2_000], ctxWeekend: [4_000, 4_000] });
    const { dead, texts } = findDeadInputs(recent, reference, {}, FEATURES);
    expect(Object.keys(dead)).toEqual(["kolTopHolders"]);
    expect(texts.kolTopHolders).toContain(
      "reads 0 on every one of the last 6 h's 800 rows, against 63% zeros",
    );
  });

  it("keeps a dead input dead until it recovers, even once the week-old reference is dead too", () => {
    const reference = window(4_000, { holderGrowthPct: [100] });
    const stillDead = findDeadInputs(
      window(1_000, { holderGrowthPct: [50] }),
      reference,
      { holderGrowthPct: 30 },
      FEATURES,
    );
    expect(stillDead.dead).toEqual({ holderGrowthPct: 30 });
    expect(stillDead.texts.holderGrowthPct).toContain("still dead");
    const back = findDeadInputs(
      window(1_000, { holderGrowthPct: [250] }),
      reference,
      { holderGrowthPct: 30 },
      FEATURES,
    );
    expect(back.dead).toEqual({});
  });

  it("judges nothing new on a thin window, and keeps what it had", () => {
    const out = findDeadInputs(
      window(50, {}),
      window(4_000, { jupHolderCount: [3_400] }),
      { holderGrowthPct: 30 },
      FEATURES,
    );
    expect(out.dead).toEqual({ holderGrowthPct: 30 });
    // A thin reference (a database restored a few days ago) judges no new deaths either.
    expect(
      findDeadInputs(window(1_000, {}), window(20, { jupHolderCount: [18] }), {}, FEATURES).dead,
    ).toEqual({});
  });

  it("stores its state without arrays and reads it back", () => {
    const state = {
      checkedAt: "2026-11-29T19:00:00.000Z",
      dead: { holderGrowthPct: 30, jupHolderCount: 84.5 },
    };
    const meta = inputWatchMeta(state);
    expect(meta).toEqual({ checkedAt: state.checkedAt, dead: "holderGrowthPct:30,jupHolderCount:84.5" });
    expect(readInputWatchState(meta)).toEqual(state);
    expect(readInputWatchState(null)).toBeNull();
    expect(readInputWatchState({ dead: 3 })).toEqual({ checkedAt: null, dead: {} });
  });

  it("reads about once an hour, keeping the dead inputs' keys between reads", async () => {
    const now = Date.UTC(2026, 10, 29, 19);
    const read = vi.fn(async (since: Date) =>
      // The recent window starts 6 h back; the reference a week and a day back.
      now - since.getTime() < 24 * 3_600_000
        ? window(1_000, { jupHolderCount: [10] })
        : window(4_000, { jupHolderCount: [3_400] }),
    );
    const first = await checkInputs(null, now, { read });
    expect(read).toHaveBeenCalledTimes(2);
    expect(first.problems.map((p) => p.key)).toEqual(["input:jupHolderCount"]);
    const between = await checkInputs(first.state, now + INPUT_WATCH_EVERY_MS - 60_000, { read });
    expect(read).toHaveBeenCalledTimes(2);
    expect(between.problems.map((p) => p.key)).toEqual(["input:jupHolderCount"]);
    await checkInputs(first.state, now + INPUT_WATCH_EVERY_MS, { read });
    expect(read).toHaveBeenCalledTimes(4);
  });
});

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

describe.skipIf(!dbAvailable)("model input watch against the database", () => {
  const TAG = `inputwatch-${Date.now()}`;
  // Far in the past, so no other test's rows land in either window.
  const NOW = Date.UTC(2001, 0, 15, 12);
  afterAll(async () => {
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
  });

  it("reads each input's fill from the banked rows and tells the one that went dead", async () => {
    const token = await prisma.token.create({ data: { mintAddress: `${TAG}-t`, symbol: "T" } });
    const row = (anchorAt: Date, features: Record<string, number>) => ({
      tokenId: token.id,
      anchorAt,
      anchorPriceUsd: 1,
      anchorMcapUsd: 100_000,
      features,
      sampleKind: "event",
      nextCheckAt: new Date(NOW),
      peak1hPriceUsd: 1,
      low1hPriceUsd: 1,
      lowBefore2xPriceUsd: 1,
      peak24hPriceUsd: 1,
    });
    const hour = 3_600_000;
    await prisma.candidateOutcome.createMany({
      data: [
        // A week and a few hours back: both inputs filled.
        ...Array.from({ length: 250 }, (_, i) =>
          row(new Date(NOW - 7 * 24 * hour - 2 * hour - i * 1_000), {
            jupHolderCount: 100,
            kolTopHolders: 1,
          }),
        ),
        // The last hour: jupHolderCount gone, kolTopHolders still filled.
        ...Array.from({ length: 250 }, (_, i) => row(new Date(NOW - hour - i * 1_000), { kolTopHolders: 2 })),
      ],
    });
    const { state, problems } = await checkInputs(null, NOW);
    expect(problems.map((p) => p.key)).toEqual(["input:jupHolderCount"]);
    expect(problems[0]!.text).toBe(
      "jupHolderCount went dead: 0% of the last 6 h's rows against 100% a week ago",
    );
    expect(state).toEqual({ checkedAt: new Date(NOW).toISOString(), dead: { jupHolderCount: 100 } });
  });
});
