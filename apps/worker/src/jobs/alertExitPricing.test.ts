// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FDSA_DEFAULT_EXIT_PLAN, prisma } from "@trenchscanner/core";
import { examWindowSec, runAlertExitPricingJob, servedAt } from "./alertExitPricing.js";
import { packPath, type PathSecond } from "./pricePathRecorder.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
if (!dbAvailable && process.env.REQUIRE_TEST_DB === "1")
  throw new Error("REQUIRE_TEST_DB=1 but Postgres is unreachable");

const TAG = `exit-price-${Date.now()}`;
// Far from every other suite's rows, so the job's window holds only these calls.
const NOW = Date.UTC(2027, 6, 1, 0, 0, 0);
const HOUR = 3_600_000;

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

describe.skipIf(!dbAvailable)("alert exit pricing", () => {
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    await prisma.exitModel.deleteMany({});
    await prisma.exitModel.create({
      data: {
        trainTrades: 0,
        testTrades: 0,
        plan: FDSA_DEFAULT_EXIT_PLAN as never,
        exam: {},
        trainedAt: new Date(NOW - 24 * HOUR),
      },
    });
    ids.priced = await call("priced", 3 * HOUR, true);
    ids.later = await call("later", 2 * HOUR, true);
    ids.beforeModel = await call("before", 48 * HOUR, true);
    ids.waiting = await call("waiting", 1 * HOUR, false);
    ids.noPath = await call("nopath", 7 * HOUR, false);
    ids.young = await call("young", 10 * 60_000, true);
  });
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.pricePathRecord.deleteMany({ where: { mint: { startsWith: TAG } } });
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.exitModel.deleteMany({});
  });

  const row = (id: string) =>
    prisma.curatedAlert.findUniqueOrThrow({
      where: { id },
      select: { exitPricedAt: true, exitReturnPct: true },
    });

  it("prices every call bought at its own alert, on the exit model serving then", async () => {
    const meta = await runAlertExitPricingJob({ now: () => NOW });
    expect(meta).toMatchObject({ priced: 2, noModel: 1, noPath: 1, waiting: 1 });

    // Bought at its alert, sold on the exit model after a double, 1% paid each way.
    const priced = await row(ids.priced!);
    expect(priced.exitReturnPct).toBeGreaterThan(0);
    expect(priced.exitPricedAt?.getTime()).toBe(NOW);
    // A later alert on its own tape is bought at its own moment, whatever any entry model would say.
    expect((await row(ids.later!)).exitReturnPct).toBe(priced.exitReturnPct);
    // Before any exit model: decided, never priced.
    expect(await row(ids.beforeModel!)).toMatchObject({ exitReturnPct: null });
    expect((await row(ids.beforeModel!)).exitPricedAt).not.toBeNull();
    // No path yet, an hour on: tried again next run. Seven hours on: given up.
    expect((await row(ids.waiting!)).exitPricedAt).toBeNull();
    expect(await row(ids.noPath!)).toMatchObject({ exitReturnPct: null });
    expect((await row(ids.noPath!)).exitPricedAt).not.toBeNull();
    // Too young for its half hour to be replayed.
    expect((await row(ids.young!)).exitPricedAt).toBeNull();
  });

  it("leaves a priced call alone on the next run", async () => {
    const meta = await runAlertExitPricingJob({ now: () => NOW });
    expect(meta).toMatchObject({ priced: 0, waiting: 1 });
  });
});

describe("examWindowSec", () => {
  it("reads the window a model was fitted on, the half hour before models saved one", () => {
    expect(examWindowSec({ windowSec: 10_800 })).toBe(10_800);
    expect(examWindowSec({})).toBe(1_800);
    expect(examWindowSec(null)).toBe(1_800);
    expect(examWindowSec({ windowSec: "x" })).toBe(1_800);
  });
});
