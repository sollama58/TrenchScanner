// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@trenchscanner/core";
import {
  checkInputs,
  fillChangedSince,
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

  // 2026-12-13: curveRet3mPct (hourly rows) died at 24.7% in the Helius outage of 12-12, a high
  // reference day, and its usual 12-14% never reached 70% of that.
  it("lets an input that died from a high reference day back once it is at its usual fill", () => {
    const back = findDeadInputs(
      window(1_000, { holderGrowthPct: [130] }),
      window(4_000, { holderGrowthPct: [480] }),
      { holderGrowthPct: 24.7 },
      FEATURES,
    );
    // 13% now against a 12% reference that is itself healthy (over 40% of 24.7%).
    expect(back.dead).toEqual({});
    // Still short of a healthy reference: still dead.
    const short = findDeadInputs(
      window(1_000, { holderGrowthPct: [60] }),
      window(4_000, { holderGrowthPct: [480] }),
      { holderGrowthPct: 24.7 },
      FEATURES,
    );
    expect(short.dead).toEqual({ holderGrowthPct: 24.7 });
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
    const byKind = { checkedAt: state.checkedAt, dead: { "holderGrowthPct@hourly": 72.5 } };
    expect(inputWatchMeta(byKind)).toEqual({
      checkedAt: state.checkedAt,
      dead: "holderGrowthPct@hourly:72.5",
    });
    expect(readInputWatchState(inputWatchMeta(byKind))).toEqual(byKind);
    expect(readInputWatchState(meta)).toEqual(state);
    expect(readInputWatchState(null)).toBeNull();
    expect(readInputWatchState({ dead: 3 })).toEqual({ checkedAt: null, dead: {} });
  });

  // 2026-12-23: the owner's 12-18 cap on the contender transfer reads (#1548) took
  // transferredSupplyPct from 29.5% of decision rows to 12-19%, read as dead against the uncapped week.
  it("leaves an input whose fill the owner moved unjudged until a week has run under the new fill", async () => {
    const now = Date.UTC(2026, 11, 24, 3);
    const read = async (since: Date) =>
      now - since.getTime() < 24 * 3_600_000
        ? { decision: window(400, { transferredSupplyPct: [48], jupHolderCount: [380] }) }
        : { decision: window(1_000, { transferredSupplyPct: [295], jupHolderCount: [950] }) };
    const stuck = { checkedAt: "2026-12-24T01:00:00.000Z", dead: { "transferredSupplyPct@decision": 29.5 } };
    const r = await checkInputs(stuck, now, { read });
    expect(r.problems).toEqual([]);
    expect(r.state.dead).toEqual({});
    // Judged again once the reference window starts after the change.
    const later = Date.UTC(2026, 11, 27, 3);
    const readLater = async (since: Date) =>
      later - since.getTime() < 24 * 3_600_000
        ? { decision: window(400, { transferredSupplyPct: [4] }) }
        : { decision: window(1_000, { transferredSupplyPct: [300] }) };
    expect((await checkInputs(null, later, { read: readLater })).problems.map((p) => p.key)).toEqual([
      "input:transferredSupplyPct@decision",
    ]);
    expect(fillChangedSince(Date.UTC(2026, 11, 17))).toEqual(
      new Set(["transferredSupplyPct", "transferWalletCount"]),
    );
    expect(fillChangedSince(Date.UTC(2026, 11, 19)).size).toBe(0);
  });

  it("reads about once an hour, keeping the dead inputs' keys between reads", async () => {
    const now = Date.UTC(2026, 10, 29, 19);
    const read = vi.fn(async (since: Date) =>
      // The recent window starts 6 h back; the reference a week and a day back.
      now - since.getTime() < 24 * 3_600_000
        ? { hourly: window(1_000, { jupHolderCount: [10] }) }
        : { hourly: window(4_000, { jupHolderCount: [3_400] }) },
    );
    const first = await checkInputs(null, now, { read });
    expect(read).toHaveBeenCalledTimes(2);
    expect(first.problems.map((p) => p.key)).toEqual(["input:jupHolderCount@hourly"]);
    expect(first.problems[0]!.text).toBe(
      "jupHolderCount went dead: 1% of the last 6 h's rows against 85% a week ago (hourly rows)",
    );
    const between = await checkInputs(first.state, now + INPUT_WATCH_EVERY_MS - 60_000, { read });
    expect(read).toHaveBeenCalledTimes(2);
    expect(between.problems.map((p) => p.key)).toEqual(["input:jupHolderCount@hourly"]);
    expect(between.problems[0]!.text).toBe("jupHolderCount went dead on hourly rows (from 85% of them)");
    await checkInputs(first.state, now + INPUT_WATCH_EVERY_MS, { read });
    expect(read).toHaveBeenCalledTimes(4);
  });

  // 2026-11-29 to 12-03: holderGrowthPct sits on about 65% of hourly rows and 10% of decision
  // rows. Read as one population it was told dead in the RugCheck gap against a week-old window
  // that held hourly rows only (the Helius outage, 78.9%), and its usual 35-42% of all rows could
  // never reach the 55% it then needed to recover.
  it("judges each kind of row apart, so a change in the mix of rows neither kills nor keeps an input dead", async () => {
    const now = Date.UTC(2026, 11, 3, 19);
    const isRecent = (since: Date) => now - since.getTime() < 24 * 3_600_000;
    // A week ago only hourly rows were banked; now decision and match rows are back beside them.
    const mixShift = async (since: Date) =>
      isRecent(since)
        ? {
            hourly: window(750, { holderGrowthPct: [465] }),
            decision: window(260, { holderGrowthPct: [26] }),
            match: window(500, { holderGrowthPct: [35] }),
          }
        : { hourly: window(4_000, { holderGrowthPct: [3_156] }) };
    // All rows together: 35% against 78.9%, which reads as dead. Kind by kind: 62% against 78.9%.
    expect((await checkInputs(null, now, { read: mixShift })).problems).toEqual([]);

    // The notice the old measure left standing is dropped, and nothing replaces it.
    const stuck = { checkedAt: "2026-12-03T17:00:00.000Z", dead: { holderGrowthPct: 78.9 } };
    const cleared = await checkInputs(stuck, now, { read: mixShift });
    expect(cleared.state.dead).toEqual({});
    expect(cleared.problems).toEqual([]);

    // A real break in one kind of row is still told, and stays told for that kind alone.
    const broken = async (since: Date) =>
      isRecent(since)
        ? {
            hourly: window(750, { holderGrowthPct: [30] }),
            decision: window(260, { holderGrowthPct: [26] }),
          }
        : {
            hourly: window(4_000, { holderGrowthPct: [2_600] }),
            decision: window(1_100, { holderGrowthPct: [110] }),
          };
    const told = await checkInputs(null, now, { read: broken });
    expect(told.state.dead).toEqual({ "holderGrowthPct@hourly": 65 });
    expect(told.problems.map((p) => p.key)).toEqual(["input:holderGrowthPct@hourly"]);
    const later = await checkInputs(told.state, now + INPUT_WATCH_EVERY_MS, { read: mixShift });
    expect(later.state.dead).toEqual({});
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
    // "event" rows are decision rows; the hourly and match kinds have no rows here and judge nothing.
    expect(problems.map((p) => p.key)).toEqual(["input:jupHolderCount@decision"]);
    expect(problems[0]!.text).toBe(
      "jupHolderCount went dead: 0% of the last 6 h's rows against 100% a week ago (decision rows)",
    );
    expect(state).toEqual({
      checkedAt: new Date(NOW).toISOString(),
      dead: { "jupHolderCount@decision": 100 },
    });
  });
});
