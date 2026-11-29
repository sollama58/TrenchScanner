import { describe, expect, it } from "vitest";
import { prisma } from "./db.js";
import { recordHeartbeat } from "./heartbeat.js";
import { keepsRunHistory, recentJobRuns, runCounts } from "./jobRuns.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

describe("job run history: what is kept (logging review 2026-11-29)", () => {
  it("keeps daily jobs and jobs on a ten-minute cadence or longer, not the frequent ones", () => {
    expect(keepsRunHistory({ dailyAtHourUtc: 4 })).toBe(true);
    expect(keepsRunHistory({ intervalMs: 10 * 60_000 })).toBe(true);
    expect(keepsRunHistory({ intervalMs: 30_000 })).toBe(false);
    // A run its deadline cut writes no cadence: not kept (its heartbeat still says so).
    expect(keepsRunHistory({ durationMs: 5 })).toBe(false);
    expect(keepsRunHistory(null)).toBe(false);
  });

  it("keeps the run's numbers, flags and stage times, and not its schedule or text", () => {
    expect(
      runCounts({
        intervalMs: 3_600_000,
        durationMs: 12,
        deletedTokens: 44_710,
        fullSnapshotWalk: true,
        failedStages: "candles: timeout",
        stagesMs: { candles: 176_582, bad: "x" },
        nested: { a: 1 },
      }),
    ).toEqual({ deletedTokens: 44_710, fullSnapshotWalk: true, stagesMs: { candles: 176_582 } });
    expect(runCounts({ intervalMs: 1 })).toBeNull();
  });
});

describe.skipIf(!dbAvailable)("job run history against the database", () => {
  it("adds a row per finished run beside the heartbeat, and reads them back newest first", async () => {
    const started = new Date();
    await recordHeartbeat("cleanup", {
      success: true,
      error: "cleanup: 1 stage(s) failed: candles\nstack",
      meta: { dailyAtHourUtc: 4, durationMs: 60_000, deletedTokens: 3, failedStages: "candles: timeout" },
    });
    await recordHeartbeat("cleanup", {
      success: false,
      error: "PrismaClientKnownRequestError: \nInvalid `prisma.$queryRaw()` invocation:\n\nRaw query failed.",
      meta: { dailyAtHourUtc: 4, durationMs: 1_000 },
    });
    // A frequent job's run: the heartbeat only.
    const before = await prisma.jobRun.count({ where: { job: "scan" } });
    await recordHeartbeat("scan", { success: true, meta: { intervalMs: 30_000, durationMs: 9 } });
    expect(await prisma.jobRun.count({ where: { job: "scan" } })).toBe(before);

    const runs = (await recentJobRuns(2)).get("cleanup") ?? [];
    expect(runs.map((r) => [r.success, r.error, r.counts])).toEqual([
      [
        false,
        "PrismaClientKnownRequestError: Invalid `prisma.$queryRaw()` invocation: Raw query failed.",
        null,
      ],
      [true, "cleanup: 1 stage(s) failed: candles stack", { deletedTokens: 3 }],
    ]);
    const mine = await prisma.jobRun.findMany({ where: { job: "cleanup", finishedAt: { gte: started } } });
    expect(mine).toHaveLength(2);
    // The start is the end less the run's duration.
    const partial = mine.find((r) => r.success)!;
    expect(partial.finishedAt.getTime() - partial.startedAt.getTime()).toBe(60_000);
    await prisma.jobRun.deleteMany({ where: { id: { in: mine.map((r) => r.id) } } });
  });
});
