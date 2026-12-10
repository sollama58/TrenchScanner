// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it } from "vitest";
import { FDSA_DEFAULT_EXIT_PLAN, prisma } from "@trenchscanner/core";
import { buildExitModelReport, exitRunView } from "./adminExitModel.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
if (!dbAvailable && process.env.REQUIRE_TEST_DB === "1")
  throw new Error("REQUIRE_TEST_DB=1 but Postgres is unreachable");

const summary = (meanReturnPct: number) => ({ trades: 50, meanReturnPct });
const exam = {
  plansTried: 972,
  tuned: { name: "tuned", test: summary(4) },
  baselines: [
    { name: "fdsa-default", test: summary(1) },
    { name: "ladder", test: summary(-9) },
  ],
  learned: { cut: 0.7, trees: 12, rows: 900, sellShare: 0.3, test: summary(5) },
  stack: { coins: 50, entryModel: true, learnedTrader: true, layers: [{ name: "baseline", trades: 50 }] },
  rolling: {
    days: [
      {
        day: "2026-12-07",
        trainTrades: 90,
        plan: FDSA_DEFAULT_EXIT_PLAN,
        trades: 10,
        meanReturnPct: 3,
        ladderMeanPct: -2,
      },
    ],
    pooled: { trades: 10, meanReturnPct: 3, ladderMeanPct: -2, planChanges: 0 },
  },
  seats: {
    seats: [{ seat: "catcher", name: "Catcher", calls: 40, layers: [{ name: "baseline", trades: 40 }] }],
  },
};

describe("exit model runs", () => {
  it("reads a run's tuned rule, trader and the plans it is compared on", () => {
    const v = exitRunView({
      id: "x",
      trainedAt: new Date("2026-12-08T00:00:00Z"),
      trainTrades: 100,
      testTrades: 50,
      testFrom: null,
      plan: FDSA_DEFAULT_EXIT_PLAN,
      learnerCut: 0.7,
      exam,
    });
    expect(v.plansTried).toBe(972);
    expect(v.learner).toEqual({ cut: 0.7, fullCut: 0.7, net: "tuned", trees: 12, rows: 900, sellShare: 0.3 });
    expect(v.test.tuned).toEqual(summary(4));
    expect(v.test.learned).toEqual(summary(5));
    expect(v.test.ladder).toEqual(summary(-9));
    expect(v.test.fdsaDefault).toEqual(summary(1));
    expect(v.stack).toEqual(exam.stack);
    expect(v.rolling).toEqual(exam.rolling);
    expect(v.seats).toEqual(exam.seats.seats);
    const bare = exitRunView({ ...v, learnerCut: null, exam: { tuned: null, learned: null } });
    expect(bare.learner).toBeNull();
    expect(bare.test).toEqual({ tuned: null, learned: null, ladder: null, fdsaDefault: null });
    expect(bare.stack).toBeNull();
    expect(bare.rolling).toBeNull();
    expect(bare.seats).toBeNull();
  });

  describe.skipIf(!dbAvailable)("from the database", () => {
    const ids: string[] = [];
    afterAll(async () => {
      await prisma.exitModel.deleteMany({ where: { id: { in: ids } } });
      await prisma.$disconnect();
    });

    it("lists saved runs newest first, without the trader's trees", async () => {
      for (const [i, at] of ["2026-12-07T00:00:00Z", "2026-12-08T00:00:00Z"].entries()) {
        const row = await prisma.exitModel.create({
          data: {
            trainedAt: new Date(at),
            trainTrades: 100 + i,
            testTrades: 50,
            plan: FDSA_DEFAULT_EXIT_PLAN,
            learnerCut: 0.7,
            learner: { trees: [{ secret: "trees" }] },
            exam,
          },
        });
        ids.push(row.id);
      }
      const { runs } = await buildExitModelReport();
      const ours = runs.filter((r) => ids.includes(r.id));
      expect(ours.map((r) => r.trainTrades)).toEqual([101, 100]);
      expect(JSON.stringify(ours)).not.toContain("secret");
    });
  });
});
