// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BOOSTED_MODEL_KIND,
  CURRENT_FEATURE_TRANSFORM,
  ENTRY_TIMER_FEATURE_NAMES,
  FDSA_DEFAULT_EXIT_PLAN,
  prisma,
  type EntryTimerParams,
} from "@trenchscanner/core";
import { runAlertStackPricingJob, servedAt } from "./alertStackPricing.js";
import { packPath, type PathSecond } from "./pricePathRecorder.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
if (!dbAvailable && process.env.REQUIRE_TEST_DB === "1")
  throw new Error("REQUIRE_TEST_DB=1 but Postgres is unreachable");

const TAG = `stack-price-${Date.now()}`;
// Far from every other suite's rows, so the job's window holds only these calls.
const NOW = Date.UTC(2027, 6, 1, 0, 0, 0);
const HOUR = 3_600_000;

/** A model that scores every checkpoint 0.5 (no trees): a cutoff under it buys at the alert, over it never. */
function flatModel(threshold: number): EntryTimerParams {
  return {
    model: {
      kind: BOOSTED_MODEL_KIND,
      featureNames: [...ENTRY_TIMER_FEATURE_NAMES],
      transform: CURRENT_FEATURE_TRANSFORM,
      baseScore: 0,
      trees: [],
    },
    threshold,
  };
}

/** Doubles over two minutes, then fades to 1.2x by half an hour. */
function doubleThenFade(): PathSecond[] {
  const rows: PathSecond[] = [];
  for (let sec = 0; sec <= 2_000; sec += 5) {
    const rel = sec <= 120 ? 1 + sec / 120 : Math.max(1.2, 2 - ((sec - 120) / 1_700) * 0.8);
    rows.push({ sec, price: 1e-6 * rel, netSol: 0.1, changes: 1 });
  }
  return rows;
}

async function call(name: string, ageMs: number, withPath: boolean) {
  const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${name}`, symbol: name } });
  const alertAt = new Date(NOW - ageMs);
  const alert = await prisma.curatedAlert.create({
    data: {
      tokenId: token.id,
      source: "test",
      confidence: 50,
      anchorPriceUsd: 1e-6,
      anchorMcapUsd: 20_000,
      createdAt: alertAt,
    },
  });
  if (withPath) {
    // The path starts a minute before the alert, so the entry model sees the run-up.
    const startAt = new Date(alertAt.getTime() - 60_000);
    const data = packPath(doubleThenFade());
    await prisma.pricePathRecord.create({
      data: {
        mint: token.mintAddress,
        startAt,
        endAt: new Date(startAt.getTime() + 2_000_000),
        seconds: 401,
        bytes: data.length,
        reason: "aged",
        data,
      },
    });
  }
  return alert.id;
}

describe("servedAt", () => {
  const models = [
    { trainedAt: new Date(1_000) },
    { trainedAt: new Date(2_000) },
    { trainedAt: new Date(3_000) },
  ];
  it("is the newest model trained at or before the call, and none before the first", () => {
    expect(servedAt(models, new Date(2_500))).toBe(models[1]);
    expect(servedAt(models, new Date(3_000))).toBe(models[2]);
    expect(servedAt(models, new Date(999))).toBeNull();
    expect(servedAt([], new Date(5_000))).toBeNull();
  });
});

describe.skipIf(!dbAvailable)("alert stack pricing", () => {
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    await prisma.entryTimerModel.deleteMany({});
    await prisma.exitModel.deleteMany({});
    // A buying timer from a day back, then a skipping one from 2.5 hours back.
    for (const [threshold, at] of [
      [0.1, NOW - 24 * HOUR],
      [0.99, NOW - 2.5 * HOUR],
    ] as const)
      await prisma.entryTimerModel.create({
        data: {
          coins: 0,
          rows: 0,
          threshold,
          params: flatModel(threshold) as never,
          exam: {},
          trainedAt: new Date(at),
        },
      });
    await prisma.exitModel.create({
      data: {
        trainTrades: 0,
        testTrades: 0,
        plan: FDSA_DEFAULT_EXIT_PLAN as never,
        exam: {},
        trainedAt: new Date(NOW - 24 * HOUR),
      },
    });
    ids.bought = await call("bought", 3 * HOUR, true);
    ids.skipped = await call("skipped", 2 * HOUR, true);
    ids.beforeModels = await call("before", 48 * HOUR, true);
    ids.waiting = await call("waiting", 1 * HOUR, false);
    ids.noPath = await call("nopath", 7 * HOUR, false);
    ids.young = await call("young", 10 * 60_000, true);
  });
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.pricePathRecord.deleteMany({ where: { mint: { startsWith: TAG } } });
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.entryTimerModel.deleteMany({});
    await prisma.exitModel.deleteMany({});
  });

  const row = (id: string) =>
    prisma.curatedAlert.findUniqueOrThrow({
      where: { id },
      select: { stackPricedAt: true, stackBought: true, stackBuySec: true, stackReturnPct: true },
    });

  it("prices each call on the models serving at its alert, out of sample", async () => {
    const meta = await runAlertStackPricingJob({ now: () => NOW });
    expect(meta).toMatchObject({ priced: 2, bought: 1, skipped: 1, noModel: 1, noPath: 1, waiting: 1 });

    // Alerted under the buying timer: bought at the alert, sold on the exit model, 1% paid each way.
    const bought = await row(ids.bought!);
    expect(bought).toMatchObject({ stackBought: true, stackBuySec: 0 });
    expect(bought.stackReturnPct).toBeGreaterThan(0);
    expect(bought.stackPricedAt?.getTime()).toBe(NOW);
    // Alerted after the skipping timer was trained: no trade.
    expect(await row(ids.skipped!)).toMatchObject({
      stackBought: false,
      stackBuySec: null,
      stackReturnPct: null,
    });
    // Before any model: decided, never priced.
    expect(await row(ids.beforeModels!)).toMatchObject({ stackBought: null, stackReturnPct: null });
    expect((await row(ids.beforeModels!)).stackPricedAt).not.toBeNull();
    // No path yet, an hour on: tried again next run. Seven hours on: given up.
    expect((await row(ids.waiting!)).stackPricedAt).toBeNull();
    expect(await row(ids.noPath!)).toMatchObject({ stackBought: null });
    expect((await row(ids.noPath!)).stackPricedAt).not.toBeNull();
    // Too young for its half hour to be replayed.
    expect((await row(ids.young!)).stackPricedAt).toBeNull();
  });

  it("leaves a priced call alone on the next run", async () => {
    const meta = await runAlertStackPricingJob({ now: () => NOW });
    expect(meta).toMatchObject({ priced: 0, waiting: 1 });
  });
});
