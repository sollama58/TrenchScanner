// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  BOOSTED_MODEL_KIND,
  CURRENT_FEATURE_TRANSFORM,
  ENTRY_TIMER_FEATURE_NAMES,
  ENTRY_TIMER_MIN_COINS,
  ENTRY_TIMER_WINDOW_SEC,
  prisma,
  type EntryTimerParams,
} from "@trenchscanner/core";
import { resetEntryTimer, runEntryTimerPass, type EntryTimerTape } from "./entryTimerJob.js";
import { runEntryTimerTrainingJob } from "./entryTimerTrainingJob.js";
import { foldSeconds, packPath } from "./pricePathRecorder.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `entry-timer-test-${Date.now()}`;
// Far from every other suite's rows, so the job's windows hold only these calls.
const NOW = Date.UTC(2027, 4, 1, 0, 0, 0);

/** A model that scores every checkpoint 0.5 (no trees), with the given cutoff. */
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

/** A curve that changes every second from `fromMs`, at `price(sec from fromMs)`. */
function ticks(fromMs: number, toMs: number, price: (sec: number) => number) {
  const out: { at: number; price: number; realQuote: number }[] = [];
  for (let t = fromMs, q = 1e9; t <= toMs; t += 1_000, q += 1e8)
    out.push({ at: t, price: price((t - fromMs) / 1_000), realQuote: q });
  return out;
}

/** A fake tape: each mint's ticks, as of `clock.now` (later ticks not yet seen). */
function fakeTape(
  byMint: Map<string, { at: number; price: number; realQuote: number }[]>,
  clock: { now: number },
): EntryTimerTape {
  return {
    ticksAfter: (mint, after) => {
      const all = byMint.get(mint);
      if (!all) return null;
      const seen = all.filter((k) => k.at <= clock.now);
      const prior = [...seen].reverse().find((k) => k.at <= after) ?? null;
      return {
        coveredFrom: seen[0]?.at ?? after,
        confirmedAt: clock.now,
        streamFrom: seen[0]?.at ?? null,
        quoteIsSol: true,
        quoteMint: null,
        prior,
        ticks: seen.filter((k) => k.at > after),
      };
    },
  };
}

async function alertOn(name: string, alertMs: number) {
  const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${name}`, symbol: name } });
  await prisma.curatedAlert.create({
    data: {
      tokenId: token.id,
      source: "test",
      confidence: 0.5,
      anchorPriceUsd: 1,
      anchorMcapUsd: 20_000,
      createdAt: new Date(alertMs),
    },
  });
  return token;
}

async function useModel(threshold: number, trainedAt: number) {
  await prisma.entryTimerModel.create({
    data: {
      coins: 0,
      rows: 0,
      threshold,
      params: flatModel(threshold) as never,
      exam: {},
      trainedAt: new Date(trainedAt),
    },
  });
  resetEntryTimer();
}

describe.skipIf(!dbAvailable)("entry timer shadow watch", () => {
  beforeEach(async () => {
    await prisma.entryTimerModel.deleteMany({});
    resetEntryTimer();
  });
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
    await prisma.entryTimerModel.deleteMany({});
    await prisma.pricePathRecord.deleteMany({ where: { mint: { startsWith: TAG } } });
  });

  it("watches nothing without a model", async () => {
    await alertOn("nomodel", NOW - 10_000);
    const meta = await runEntryTimerPass(fakeTape(new Map(), { now: NOW }), NOW);
    expect(meta).toMatchObject({ started: 0, modelId: null });
  });

  it("buys at the first checkpoint over the cutoff, then grades it beside the buy at the alert", async () => {
    const t0 = NOW + 3_600_000;
    await useModel(0.4, t0);
    const token = await alertOn("buy", t0);
    const clock = { now: t0 + 1_500 };
    // Flat at 1 until two minutes, then 2.5: the buy at the alert wins.
    const tape = fakeTape(
      new Map([[token.mintAddress, ticks(t0 - 120_000, t0 + 2_000_000, (s) => (s < 240 ? 1 : 2.5))]]),
      clock,
    );

    // The first checkpoint is the alert itself (no delay since 2026-12-09): scored on the first pass.
    expect(await runEntryTimerPass(tape, clock.now)).toMatchObject({ started: 1, scored: 1, bought: 1 });
    let call = await prisma.entryTimerCall.findUniqueOrThrow({ where: { tokenId: token.id } });
    expect(call).toMatchObject({ status: "buy", buySec: 0 });
    expect(call.buyPrice).toBeCloseTo(1.01);
    expect(call.scores).toEqual([{ sec: 0, score: 0.5, lateMs: 1_500 }]);

    clock.now = t0 + (ENTRY_TIMER_WINDOW_SEC + 5) * 1_000;
    expect(await runEntryTimerPass(tape, clock.now)).toMatchObject({ graded: 1 });
    call = await prisma.entryTimerCall.findUniqueOrThrow({ where: { tokenId: token.id } });
    expect(call).toMatchObject({ won: true, exit: "win", baseWon: true });
    expect(call.gradedAt).not.toBeNull();
  });

  it("grades the stack's layers on the call's tape with the newest exit model", async () => {
    const t0 = NOW + 30 * 3_600_000;
    await useModel(0.4, t0);
    // Newer than any other suite's, so the grade uses this one: sell everything at 1.5x.
    const exitModel = await prisma.exitModel.create({
      data: {
        trainedAt: new Date(t0),
        trainTrades: 0,
        testTrades: 0,
        plan: {
          stopMultiple: 0.5,
          lockIns: [],
          trail: [],
          partials: [{ atMultiple: 1.5, sellFraction: 1 }],
          maxHoldMinutes: 30,
          stall: null,
        },
        exam: {},
      },
    });
    try {
      const token = await alertOn("stack", t0);
      const clock = { now: t0 + 5_000 };
      // Flat at 1 to four minutes, then a climb to 3x over the next ten.
      const price = (s: number) => (s < 360 ? 1 : Math.min(3, 1 + (2 * (s - 360)) / 600));
      const tape = fakeTape(
        new Map([[token.mintAddress, ticks(t0 - 120_000, t0 + 2_000_000, price)]]),
        clock,
      );
      await runEntryTimerPass(tape, clock.now);
      clock.now = t0 + 17_500;
      await runEntryTimerPass(tape, clock.now);
      clock.now = t0 + (ENTRY_TIMER_WINDOW_SEC + 5) * 1_000;
      expect(await runEntryTimerPass(tape, clock.now)).toMatchObject({ graded: 1 });
      const call = await prisma.entryTimerCall.findUniqueOrThrow({ where: { tokenId: token.id } });
      expect(call.exitModelId).toBe(exitModel.id);
      const stack = call.stack as Record<string, { returnPct: number; hit: boolean; reason: string } | null>;
      // The exit model sold everything at 1.5x; the ladder rode on to 3x.
      expect(stack.exit).toMatchObject({ hit: true, reason: "partial" });
      expect(stack.baseline!.hit).toBe(true);
      expect(stack.baseline!.returnPct).toBeGreaterThan(stack.exit!.returnPct);
      // Bought at the alert by the timer too: its layers match the baseline's.
      expect(stack.stack).toEqual(stack.exit);
      expect(stack.entry).toEqual(stack.baseline);
    } finally {
      await prisma.exitModel.delete({ where: { id: exitModel.id } });
    }
  });

  it("skips a call none of whose checkpoints clears the cutoff, and still grades it at the alert", async () => {
    const t0 = NOW + 2 * 3_600_000;
    await useModel(0.6, t0);
    const token = await alertOn("skip", t0);
    const clock = { now: t0 + 1_000 };
    const tape = fakeTape(
      new Map([[token.mintAddress, ticks(t0 - 120_000, t0 + 2_000_000, () => 1)]]),
      clock,
    );
    await runEntryTimerPass(tape, clock.now);
    clock.now = t0 + 400_000;
    expect(await runEntryTimerPass(tape, clock.now)).toMatchObject({ skipped: 1 });
    let call = await prisma.entryTimerCall.findUniqueOrThrow({ where: { tokenId: token.id } });
    expect(call.status).toBe("skip");
    expect((call.scores as unknown[]).length).toBe(10);

    clock.now = t0 + (ENTRY_TIMER_WINDOW_SEC + 3) * 1_000;
    await runEntryTimerPass(tape, clock.now);
    call = await prisma.entryTimerCall.findUniqueOrThrow({ where: { tokenId: token.id } });
    expect(call).toMatchObject({ won: null, baseWon: false, exit: null });
    expect(call.baseReturnPct).toBeLessThan(0);
  });

  it("marks a call with no tape, and one watched past its checkpoints lost", async () => {
    const t0 = NOW + 3 * 3_600_000;
    await useModel(0.4, t0);
    const quiet = await alertOn("notape", t0);
    const clock = { now: t0 + 2_000 };
    const tape = fakeTape(new Map(), clock);
    await runEntryTimerPass(tape, clock.now);
    clock.now = t0 + 50_000;
    expect(await runEntryTimerPass(tape, clock.now)).toMatchObject({ noTape: 1 });
    expect((await prisma.entryTimerCall.findUniqueOrThrow({ where: { tokenId: quiet.id } })).status).toBe(
      "no_tape",
    );

    const late = await alertOn("lost", t0 + 60_000);
    clock.now = t0 + 61_000;
    await runEntryTimerPass(tape, clock.now);
    clock.now = t0 + 60_000 + 500_000;
    expect(await runEntryTimerPass(tape, clock.now)).toMatchObject({ lost: 1 });
    expect((await prisma.entryTimerCall.findUniqueOrThrow({ where: { tokenId: late.id } })).status).toBe(
      "lost",
    );
  });

  it("does not watch a coin alerted again", async () => {
    const t0 = NOW + 4 * 3_600_000;
    await useModel(0.4, t0);
    const token = await alertOn("again", t0 - 3_600_000);
    await prisma.curatedAlert.create({
      data: {
        tokenId: token.id,
        source: "test",
        confidence: 0.5,
        anchorPriceUsd: 1,
        anchorMcapUsd: 1,
        createdAt: new Date(t0),
      },
    });
    expect(await runEntryTimerPass(fakeTape(new Map(), { now: t0 + 1_000 }), t0 + 1_000)).toMatchObject({
      started: 0,
    });
  });
});

describe.skipIf(!dbAvailable)("entry timer training job", () => {
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: `${TAG}-fit` } } });
    await prisma.pricePathRecord.deleteMany({ where: { mint: { startsWith: `${TAG}-fit` } } });
    await prisma.entryTimerModel.deleteMany({});
  });

  it("fits on the called coins' recorded paths and stores the model with its exam", async () => {
    const now = NOW + 30 * 86_400_000;
    const n = ENTRY_TIMER_MIN_COINS + 20;
    for (let i = 0; i < n; i++) {
      const alertMs = now - 20 * 86_400_000 + i * 3_000_000;
      const token = await alertOn(`fit${i}`, alertMs);
      const surge = i % 3 === 0;
      const path = ticks(alertMs - 120_000, alertMs + 1_900_000, (s) =>
        surge ? (s < 500 ? 1 + s / 2000 : 3) : 1 - s / 6000,
      ).map((k, j) => ({ ...k, realQuote: 1e9 + (surge ? j * 3e8 : -j * 1e7) }));
      const { startAt, rows } = foldSeconds(path, true);
      await prisma.pricePathRecord.create({
        data: {
          mint: token.mintAddress,
          startAt: new Date(startAt),
          endAt: new Date(startAt + rows[rows.length - 1]!.sec * 1_000),
          seconds: rows.length,
          bytes: 0,
          reason: "aged",
          data: packPath(rows),
        },
      });
    }
    const meta = await runEntryTimerTrainingJob({ now: () => now });
    expect(meta.coins).toBe(n);
    expect(typeof meta.modelId).toBe("string");
    const model = await prisma.entryTimerModel.findUniqueOrThrow({ where: { id: meta.modelId as string } });
    expect(model.coins).toBe(n);
    expect((model.exam as { buys: number }).buys).toBeGreaterThan(0);
    expect(meta.examBuyHit as number).toBeGreaterThan(meta.examBaseHit as number);
  }, 120_000);
});
