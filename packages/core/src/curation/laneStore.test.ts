import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../db.js";
import { liveCallRecord, liveCallRecords, liveCatchRates } from "./laneStore.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `lanestore-test-${Date.now()}`;

/**
 * liveCallRecords answers every seat in one grouped query; liveCallRecord is the per-model
 * original. They must agree, including a seat whose lane was born inside the window.
 */
describe.skipIf(!dbAvailable)("liveCallRecords", () => {
  afterAll(async () => {
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
  });

  it("matches the per-model record for every seat", async () => {
    const token = await prisma.token.create({ data: { mintAddress: `${TAG}-mint` } });
    const now = Date.now();
    const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);
    const alert = (model: string, minutesAgo: number, hit2xIn1h: boolean | null, peak = 150) => ({
      tokenId: token.id,
      model: `${TAG}-${model}`,
      source: "test",
      confidence: 0.5,
      anchorPriceUsd: 1,
      anchorMcapUsd: 10_000,
      createdAt: at(minutesAgo),
      hit2xIn1h,
      hit4xIn1h: hit2xIn1h ? peak >= 300 : hit2xIn1h,
      disqualified: hit2xIn1h === null ? null : false,
      peak1hReturnPct: peak,
    });
    await prisma.curatedAlert.createMany({
      data: [
        // On the fill target the first lost (stopped out) and the second won: the reverse of the label.
        // On the exit model the first made +40, the second -25, the third isn't priced yet.
        {
          ...alert("a", 10, true, 400),
          simReturnPct: 191,
          fillWin: false,
          fillReturnPct: -32,
          exitReturnPct: 40,
        },
        {
          ...alert("a", 20, false),
          simReturnPct: -50,
          fillWin: true,
          fillReturnPct: 94,
          exitReturnPct: -25,
        },
        alert("a", 30, null),
        alert("b", 5, true),
        alert("b", 50, true), // before b's lane was born - excluded
        // After the takeover, but called under the retired lane's name by a stale roster - excluded.
        { ...alert("b", 3, false), modelName: `${TAG}-b-old` },
        { ...alert("b", 4, null), modelName: `${TAG}-b-new` },
        alert("a", 60 * 24 * 40, true), // outside the window
      ],
    });
    const since = at(60 * 24 * 30);
    const lanes = [{ slot: `${TAG}-b`, name: `${TAG}-b-new`, bornAt: at(40) }] as unknown as Parameters<
      typeof liveCallRecords
    >[2];
    const models = [`${TAG}-a`, `${TAG}-b`, `${TAG}-none`];
    const batched = await liveCallRecords(models, since, lanes);

    expect(batched.get(`${TAG}-a`)).toEqual(await liveCallRecord(`${TAG}-a`, since));
    expect(batched.get(`${TAG}-none`)).toEqual({
      calls: 0,
      graded: 0,
      wins: 0,
      goals: 0,
      tenX: 0,
      tenXGraded: 0,
      sumLabel: 0,
      simCalls: 0,
      sumSimReturnPct: 0,
      sumRun: 0,
      exit: { priced: 0, sumReturnPct: 0 },
    });
    expect(batched.get(`${TAG}-a`)).toMatchObject({
      calls: 3,
      graded: 2,
      wins: 1,
      goals: 1,
      simCalls: 2,
      sumSimReturnPct: 141,
      exit: { priced: 2, sumReturnPct: 15 },
    });
    // The 5x win runs log2(5) doublings; the 2.5x miss has no recorded drawdown, so it counts 0.
    expect(batched.get(`${TAG}-a`)!.sumRun).toBeCloseTo(Math.log2(5), 6);
    expect(batched.get(`${TAG}-b`)).toEqual({
      calls: 2,
      graded: 1,
      wins: 1,
      goals: 0,
      tenX: 0,
      // Its one graded call is a clean winner with no 10x verdict yet: not in the 10x denominator.
      tenXGraded: 0,
      sumLabel: expect.any(Number),
      simCalls: 0,
      sumSimReturnPct: 0,
      sumRun: expect.any(Number),
      exit: { priced: 0, sumReturnPct: 0 },
    });
    // The fill target's count is read only when asked for, beside the same label record.
    const withFill = await liveCallRecords(models, since, lanes, { fill: true });
    expect(withFill.get(`${TAG}-a`)).toEqual({
      ...batched.get(`${TAG}-a`),
      fill: { graded: 2, wins: 1, sumReturnPct: 62 },
    });
    expect(withFill.get(`${TAG}-b`)!.fill).toEqual({ graded: 0, wins: 0, sumReturnPct: 0 });
    // A window with an end leaves out the calls made after it: a's 10-minute-old win.
    const ended = await liveCallRecords(models, since, lanes, { until: at(15) });
    expect(ended.get(`${TAG}-a`)).toMatchObject({ calls: 2, graded: 1, wins: 0 });
    // A data outage's calls are left out: a stretch around a's 10-minute-old win.
    const skipped = await liveCallRecords(models, since, lanes, {
      skip: [[at(12).getTime(), at(8).getTime()]],
    });
    expect(skipped.get(`${TAG}-a`)).toMatchObject({ calls: 2, graded: 1, wins: 0 });
    expect(skipped.get(`${TAG}-b`)).toEqual(batched.get(`${TAG}-b`));
  });
});

/**
 * liveCatchRates: the runners are clean 2x market moments past the safety screen plus any seat's
 * winning call; a seat catches a token by calling it at a winning moment. Other test files share
 * the database, so only this file's seats' catches are asserted exactly.
 */
describe.skipIf(!dbAvailable)("liveCatchRates", () => {
  const tag = `${TAG}-catch`;
  afterAll(async () => {
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: tag } } });
  });

  it("counts a seat's winning calls on runners, once per token", async () => {
    const now = Date.now();
    const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);
    const [ran, unsafe, callOnly] = await Promise.all(
      ["ran", "unsafe", "call-only"].map((n) =>
        prisma.token.create({ data: { mintAddress: `${tag}-${n}` } }),
      ),
    );
    const row = (tokenId: string, minutesAgo: number, win: boolean, features: object = {}) =>
      prisma.candidateOutcome.create({
        data: {
          tokenId,
          anchorAt: at(minutesAgo),
          anchorPriceUsd: 1,
          anchorMcapUsd: 10_000,
          sampleKind: "event",
          labelRule: 3,
          features,
          nextCheckAt: at(minutesAgo),
          peak1hPriceUsd: win ? 2 : 1,
          low1hPriceUsd: 1,
          lowBefore2xPriceUsd: 1,
          peak24hPriceUsd: win ? 2 : 1,
          finalizedAt: at(minutesAgo - 30),
          hit2xIn1h: win,
          disqualified: false,
        },
      });
    const ranRow = await row(ran!.id, 60, true);
    await row(unsafe!.id, 60, true, { top10HolderPct: 99 });
    const alert = (
      model: string,
      tokenId: string,
      minutesAgo: number,
      hit2xIn1h: boolean,
      outcome?: string,
    ) => ({
      tokenId,
      model: `${tag}-${model}`,
      source: "test",
      confidence: 0.5,
      anchorPriceUsd: 1,
      anchorMcapUsd: 10_000,
      createdAt: at(minutesAgo),
      hit2xIn1h,
      disqualified: false,
      candidateOutcomeId: outcome ?? null,
    });
    await prisma.curatedAlert.createMany({
      data: [
        alert("a", ran!.id, 60, true, ranRow.id),
        alert("a", ran!.id, 50, true), // the same runner twice: caught once
        alert("a", callOnly!.id, 40, true), // a runner no market moment graded
        alert("a", unsafe!.id, 40, false),
        alert("b", ran!.id, 30, false),
      ],
    });
    const models = [`${tag}-a`, `${tag}-b`];
    const { byModel, field } = await liveCatchRates(models, at(120), []);
    expect(byModel.get(`${tag}-a`)!.caught).toBe(2);
    expect(byModel.get(`${tag}-b`)!.caught).toBe(0);
    expect(byModel.get(`${tag}-a`)!.runners).toBe(byModel.get(`${tag}-b`)!.runners);
    expect(field.runners).toBeGreaterThanOrEqual(2);
    expect(field.caught).toBe(2);
  });
});
