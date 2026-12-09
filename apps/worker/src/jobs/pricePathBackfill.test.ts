// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@trenchscanner/core";
import { runPricePathBackfillJob } from "./pricePathBackfill.js";
import { packPath, unpackPath, type PathSecond } from "./pricePathRecorder.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
if (!dbAvailable && process.env.REQUIRE_TEST_DB === "1")
  throw new Error("REQUIRE_TEST_DB=1 but Postgres is unreachable");

const TAG = `ppbackfill-${Date.now()}`;
// Far from every other suite's alerts, and the job's cursor is set just before them.
const ALERT0 = Date.UTC(2027, 2, 1, 0, 0, 0);
const NOW = new Date(Date.UTC(2027, 2, 5));

/** Climbs from 1 to 3 over ten minutes from the alert, one trade a second by two wallets. */
const priceAt = (sec: number) => 1 + Math.max(0, Math.min(2, (2 * sec) / 600));

async function call(i: number, opts: { tape: boolean; recorded: boolean }) {
  const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${i}`, symbol: `B${i}` } });
  const alertMs = ALERT0 + i * 3_600_000;
  await prisma.curatedAlert.create({
    data: {
      tokenId: token.id,
      source: "test",
      confidence: 50,
      anchorPriceUsd: 1e-6,
      anchorMcapUsd: 10_000,
      createdAt: new Date(alertMs),
    },
  });
  if (opts.tape) {
    await prisma.tokenTradeTape.create({
      data: {
        tokenId: token.id,
        anchorAt: new Date(alertMs),
        reason: "called",
        status: "done",
        windowEnd: new Date(alertMs + 30 * 60_000),
      },
    });
    for (const [w, offset] of [
      ["wa", 0],
      ["wb", 500],
    ] as const) {
      const trades: [number, number, number, number][] = [];
      for (let sec = -120; sec <= 1_800; sec += 2) {
        const p = priceAt(sec) * 1e-8;
        trades.push([alertMs + sec * 1_000 + offset, sec % 4 === 0 ? 1 : -1, 0.5, 0.5 / p]);
      }
      await prisma.tokenWalletActivity.create({
        data: { tokenId: token.id, wallet: `${TAG}-${i}-${w}`, trades },
      });
    }
  }
  if (opts.recorded) {
    const rows: PathSecond[] = [];
    for (let sec = 0; sec <= 2_000; sec += 1)
      rows.push({ sec, price: priceAt(sec - 60) * 1e-8, netSol: 0, changes: 1 });
    const data = packPath(rows);
    await prisma.pricePathRecord.create({
      data: {
        mint: token.mintAddress,
        startAt: new Date(alertMs - 60_000),
        endAt: new Date(alertMs + 1_940_000),
        seconds: rows.length,
        bytes: data.length,
        reason: "aged",
        data,
      },
    });
  }
  return token;
}

describe.skipIf(!dbAvailable)("price path backfill", () => {
  afterAll(async () => {
    await prisma.pricePathRecord.deleteMany({ where: { mint: { startsWith: TAG } } });
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.systemHeartbeat.deleteMany({ where: { job: "price-path-backfill" } });
    await prisma.$disconnect();
  });

  it("rebuilds a path from the tape where none was recorded, and checks one that was", async () => {
    const rebuilt = await call(0, { tape: true, recorded: false });
    await call(1, { tape: true, recorded: true });
    const noTape = await call(2, { tape: false, recorded: false });
    await prisma.systemHeartbeat.upsert({
      where: { job: "price-path-backfill" },
      create: {
        job: "price-path-backfill",
        lastRunAt: NOW,
        meta: { cursor: new Date(ALERT0 - 1).toISOString() },
      },
      update: { meta: { cursor: new Date(ALERT0 - 1).toISOString() } },
    });

    const meta = await runPricePathBackfillJob(NOW);
    expect(meta).toMatchObject({ written: 1, compared: 1, noTape: 1, goalBoth: 1, goalAgree: 1 });
    // Both paths of the same climb: their returns agree closely.
    expect(meta.medianAbsLogDiff300s as number).toBeLessThan(0.05);

    const row = await prisma.pricePathRecord.findFirstOrThrow({ where: { mint: rebuilt.mintAddress } });
    expect(row.reason).toBe("tape");
    expect(row.startAt.getTime()).toBeLessThanOrEqual(ALERT0);
    expect(row.endAt.getTime()).toBeGreaterThanOrEqual(ALERT0 + 30 * 60_000);
    // Aged out on its own clock.
    expect(row.createdAt.getTime()).toBe(row.endAt.getTime());
    const rows = unpackPath(Buffer.from(row.data));
    expect(rows.length).toBeGreaterThan(100);
    expect(await prisma.pricePathRecord.count({ where: { mint: noTape.mintAddress } })).toBe(0);

    // A second run from the same cursor writes nothing twice.
    await prisma.systemHeartbeat.update({
      where: { job: "price-path-backfill" },
      data: { meta: { cursor: new Date(ALERT0 - 1).toISOString() } },
    });
    expect(await runPricePathBackfillJob(NOW)).toMatchObject({ written: 0 });
    expect(await prisma.pricePathRecord.count({ where: { mint: rebuilt.mintAddress } })).toBe(1);
  });

  it("stops at the recorder's own window", async () => {
    await prisma.systemHeartbeat.update({
      where: { job: "price-path-backfill" },
      data: { meta: { cursor: new Date(NOW.getTime() - 3_600_000).toISOString() } },
    });
    expect(await runPricePathBackfillJob(NOW)).toMatchObject({ done: true, written: 0 });
  });
});
