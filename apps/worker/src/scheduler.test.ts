import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const heartbeats: { job: string; success: boolean; meta?: unknown }[] = [];
const starts: string[] = [];

vi.mock("@trenchscanner/core", () => ({
  createLogger: () => ({ info() {}, warn() {}, error() {} }),
  recordHeartbeat: async (job: string, result: { success: boolean; meta?: unknown }) => {
    heartbeats.push({ job, ...result });
  },
  recordRunStart: async (job: string) => {
    starts.push(job);
  },
  lastHeartbeatAt: async () => null,
  lastSuccessfulRunAt: async () => null,
  withApiFeature: (_feature: string, fn: () => unknown) => fn(),
  JOB_LOCKED_JOBS: ["ai-judge", "cleanup", "outcome-tracking"],
}));

const { scheduleInterval, scheduleDailyAt, JobLockLost, JobSkipped, PartialJobFailure } =
  await import("./scheduler.js");
const { registerShutdown } = await import("./processExit.js");
const { scanScheduleOptions } = await import("./scanSchedule.js");
const { EntryWatch } = await import("./entryWatch.js");

/** A job whose every run takes `ms` of (fake) time. */
function jobTaking(ms: number, runs: number[]) {
  return async () => {
    runs.push(Date.now());
    await new Promise((resolve) => setTimeout(resolve, ms));
  };
}

describe("scheduleInterval", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    heartbeats.length = 0;
    starts.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the configured cadence when runs finish inside the interval", async () => {
    const runs: number[] = [];
    const job = scheduleInterval("scan", jobTaking(10_000, runs), 1);
    await vi.advanceTimersByTimeAsync(185_000);
    job.stop();
    expect(runs).toEqual([0, 60_000, 120_000, 180_000]);
  });

  it("starts the next run as soon as an overrunning one finishes, not a whole interval later", async () => {
    // A 70s cycle on a 60s timer: the old skip-a-tick setInterval ran it at 0, 120, 240...
    const runs: number[] = [];
    const job = scheduleInterval("scan", jobTaking(70_000, runs), 1);
    await vi.advanceTimersByTimeAsync(215_000);
    job.stop();
    // (Fake timers fire a 0ms timeout 1ms later, hence the tolerance.)
    expect(runs).toHaveLength(4);
    runs.slice(1).forEach((at, i) => expect(at - runs[i]!).toBeLessThan(70_010));
  });

  it("runs early on request, then keeps the cadence from that run", async () => {
    const runs: number[] = [];
    let requested = false;
    const job = scheduleInterval("curator-training", jobTaking(10_000, runs), 10, {
      runEarly: {
        everyMs: 30_000,
        due: async () => {
          const due = requested;
          requested = false;
          return due;
        },
      },
    });
    await vi.advanceTimersByTimeAsync(100_000);
    requested = true;
    await vi.advanceTimersByTimeAsync(800_000);
    job.stop();
    // The first run at 0, the requested one at the next check after 100s, then 10 minutes on.
    expect(runs).toEqual([0, 120_000, 720_000]);
  });

  it("an early run before a delayed first run doesn't start a second cadence", async () => {
    const runs: number[] = [];
    let requested = true;
    const job = scheduleInterval("curator-training", jobTaking(1_000, runs), 10, {
      firstRunDelayMs: () => new Promise((resolve) => setTimeout(() => resolve(300_000), 60_000)),
      runEarly: {
        everyMs: 30_000,
        due: async () => {
          const due = requested;
          requested = false;
          return due;
        },
      },
    });
    await vi.advanceTimersByTimeAsync(1_300_000);
    job.stop();
    expect(runs).toEqual([30_000, 630_000, 1_230_000]);
  });

  it("never starts the scan early: a launch crossing into the band gets a fast scan, not a cycle", async () => {
    // The band wake (#874) started the cycle at once on every crossing, and the scan ran ~3.6
    // times a minute on per-cycle Helius budgets (user decision 2026-10-22 retired it).
    const options = scanScheduleOptions(() => ({}));
    expect(options?.runEarly).toBeUndefined();
    const runs: number[] = [];
    const job = scheduleInterval("scan", jobTaking(10_000, runs), 1, options);
    const curve = new Map([
      ["near", 6.9],
      ["a", 20],
      ["b", 30],
      ["c", 40],
    ]);
    const entered: number[] = [];
    const watch = new EntryWatch(
      { getLaunches: async () => [] },
      7_000,
      () => [],
      (mint) => curve.get(mint) ?? null,
      () => entered.push(Date.now()),
    );
    watch.note(
      ["near", "a", "b", "c"].map((m) => ({ mintAddress: m, marketCapUsd: curve.get(m)! * 1_000 })),
      0,
    );
    watch.start();
    await vi.advanceTimersByTimeAsync(20_000);
    curve.set("near", 7.2);
    await vi.advanceTimersByTimeAsync(110_000);
    watch.stop();
    job.stop();
    expect(entered).toHaveLength(1);
    expect(runs).toEqual([0, 60_000, 120_000]);
  });

  it("never overlaps runs", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const job = scheduleInterval(
      "fast-match",
      async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 40_000));
        inFlight -= 1;
      },
      0.25,
    );
    await vi.advanceTimersByTimeAsync(200_000);
    job.stop();
    expect(maxInFlight).toBe(1);
  });

  it("keeps the job's failure meta on a run that throws", async () => {
    const job = scheduleInterval(
      "scan",
      async () => {
        throw new Error("db blip");
      },
      1,
      { failureMeta: () => ({ lastScreenPassAt: 123 }) },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    job.stop();
    expect(heartbeats[0]).toMatchObject({ success: false, meta: { lastScreenPassAt: 123 } });
  });

  it("stamps the run start and stores the job's own meta with the duration", async () => {
    const job = scheduleInterval(
      "scan",
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return { stagesMs: { discovery: 5_000 } };
      },
      1,
    );
    await vi.advanceTimersByTimeAsync(6_000);
    job.stop();
    expect(starts).toEqual(["scan"]);
    // intervalMs is the job's effective cadence, which /health/worker reads its stale threshold from.
    expect(heartbeats).toEqual([
      {
        job: "scan",
        success: true,
        meta: { stagesMs: { discovery: 5_000 }, durationMs: 5_000, intervalMs: 60_000 },
      },
    ]);
  });

  it("keeps running after a failed run, and records the failure", async () => {
    let calls = 0;
    const job = scheduleInterval(
      "scan",
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("boom");
      },
      1,
    );
    await vi.advanceTimersByTimeAsync(61_000);
    job.stop();
    expect(calls).toBe(2);
    expect(heartbeats[0]).toMatchObject({ job: "scan", success: false, error: "Error: boom" });
    expect(heartbeats[1]).toMatchObject({ job: "scan", success: true });
  });

  it("calls onDeadline for a run that never returns, and not for one that does", async () => {
    const hits: [string, number][] = [];
    const onDeadline = (job: string, ms: number) => void hits.push([job, ms]);
    const hung = scheduleInterval("scan", () => new Promise(() => {}), 1, {
      deadlineMinutes: 20,
      onDeadline,
    });
    const fine = scheduleInterval("fast-match", jobTaking(10_000, []), 0.25, {
      deadlineMinutes: 1,
      onDeadline,
    });
    await vi.advanceTimersByTimeAsync(25 * 60_000);
    hung.stop();
    fine.stop();
    expect(hits).toEqual([["scan", 20 * 60_000]]);
  });

  it("gives up a run past its deadline with abandonOnDeadline, and runs the next one", async () => {
    const hits: string[] = [];
    const runs: number[] = [];
    let call = 0;
    const job = scheduleInterval(
      "asdf-price",
      () => {
        runs.push(Date.now());
        call += 1;
        // The first run hangs; the rest return at once.
        return call === 1 ? new Promise<void>(() => {}) : Promise.resolve();
      },
      0.25,
      { deadlineMinutes: 1, abandonOnDeadline: true, onDeadline: (j) => void hits.push(j) },
    );
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    job.stop();
    // No restart: the hung run was recorded as failed and the cadence went on.
    expect(hits).toEqual([]);
    expect(runs.length).toBeGreaterThanOrEqual(3);
    expect(heartbeats[0]).toMatchObject({ job: "asdf-price", success: false });
    expect(String((heartbeats[0] as { error?: string }).error)).toMatch(
      /^run passed its deadline after 60s; run abandoned/,
    );
    expect(heartbeats.slice(1).every((h) => h.success)).toBe(true);
  });

  it("restarts after all once too many abandoned runs have not settled", async () => {
    const hits: string[] = [];
    const job = scheduleInterval("asdf-price", () => new Promise<void>(() => {}), 0.25, {
      deadlineMinutes: 1,
      abandonOnDeadline: true,
      onDeadline: (j) => void hits.push(j),
    });
    // Three runs given up (a minute each), then the fourth's deadline restarts.
    await vi.advanceTimersByTimeAsync(4 * 60_000 + 30_000);
    job.stop();
    expect(hits).toEqual(["asdf-price"]);
    expect(heartbeats.filter((h) => !h.success)).toHaveLength(3);
  });

  it("restarts when an abandoned run keeps the lock and every later run is skipped", async () => {
    const hits: string[] = [];
    let call = 0;
    // pro-holders' shape: the hung first run holds the lock, so every later one is skipped and
    // never reaches a deadline of its own.
    const job = scheduleInterval(
      "pro-holders",
      () => {
        call += 1;
        if (call === 1) return new Promise<void>(() => {});
        return Promise.reject(new JobSkipped("another process holds the pro-holders lock"));
      },
      0.25,
      { deadlineMinutes: 1, abandonOnDeadline: true, onDeadline: (j) => void hits.push(j) },
    );
    await vi.advanceTimersByTimeAsync(60_000 + 3 * 15_000 + 5_000);
    job.stop();
    expect(hits).toEqual(["pro-holders"]);
  });

  it("leaves the run-start stamp of a lock-guarded job to its lock", async () => {
    const job = scheduleInterval("ai-judge", async () => {}, 10);
    await vi.advanceTimersByTimeAsync(1_000);
    job.stop();
    // jobLock.ts stamps it once the lock is taken, so a skipped run never stamps over the real one.
    expect(starts).toEqual([]);
    expect(heartbeats).toHaveLength(1);
  });

  it("does not count a blocked event loop against the deadline", async () => {
    const hits: string[] = [];
    let release!: () => void;
    const job = scheduleInterval("fast-match", () => new Promise<void>((r) => (release = r)), 0.25, {
      deadlineMinutes: 10,
      onDeadline: (j) => void hits.push(j),
    });
    await vi.advanceTimersByTimeAsync(60_000);
    // Twelve minutes pass with no timer able to fire, as during a long synchronous retrain.
    vi.setSystemTime(Date.now() + 12 * 60_000);
    await vi.advanceTimersByTimeAsync(15_000);
    release();
    await vi.advanceTimersByTimeAsync(1_000);
    job.stop();
    expect(hits).toEqual([]);
  });

  it("holds the first run for firstRunDelayMs, then keeps its cadence", async () => {
    const runs: number[] = [];
    const job = scheduleInterval("curator-training", jobTaking(1_000, runs), 10, {
      firstRunDelayMs: async () => 300_000,
    });
    await vi.advanceTimersByTimeAsync(1_000_000);
    job.stop();
    expect(runs).toEqual([300_000, 900_000]);
  });

  it("stops scheduling once stopped", async () => {
    const runs: number[] = [];
    const job = scheduleInterval("scan", jobTaking(1_000, runs), 1);
    await vi.advanceTimersByTimeAsync(2_000);
    job.stop();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(runs).toEqual([0]);
  });

  it("settle() waits for the run in flight and reports one that outlives the grace", async () => {
    const runs: number[] = [];
    const job = scheduleInterval("scan", jobTaking(10_000, runs), 1);
    await vi.advanceTimersByTimeAsync(1_000);
    job.stop();
    const quick = job.settle(2_000);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await quick).toBe("interrupted");
    const patient = job.settle(20_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await patient).toBe("finished");
    // Stopped: nothing was scheduled behind the run that finished.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(runs).toEqual([0]);
    expect(await job.settle(1_000)).toBe("idle");
  });

  it("ends a run past its deadline through the worker's shutdown, keeping the deadline on its row", async () => {
    const calls: [number, unknown][] = [];
    registerShutdown(async (code, request) => void calls.push([code, request]));
    try {
      const job = scheduleInterval("scan", () => new Promise(() => {}), 1, { deadlineMinutes: 1 });
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      job.stop();
      expect(heartbeats.at(-1)).toMatchObject({ job: "scan", success: false });
      expect(calls).toEqual([[1, { reason: "scan run passed its deadline", keepHeartbeatOf: "scan" }]]);
    } finally {
      registerShutdown(undefined);
    }
  });

  it("stops a run in flight on request through the worker's shutdown, saying so on its row", async () => {
    const calls: [number, unknown][] = [];
    registerShutdown(async (code, request) => void calls.push([code, request]));
    let asked = false;
    try {
      const job = scheduleInterval("curator-training", () => new Promise(() => {}), 360, {
        deadlineMinutes: 90,
        stopWhileRunning: { everyMs: 60_000, due: async () => asked },
      });
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(calls).toEqual([]);
      asked = true;
      await vi.advanceTimersByTimeAsync(61_000);
      job.stop();
      expect(heartbeats.at(-1)).toMatchObject({ job: "curator-training", success: false });
      expect((heartbeats.at(-1) as { error?: string }).error).toMatch(
        /^run stopped from the admin panel after 3\d\ds/,
      );
      expect(calls).toEqual([
        [1, { reason: "curator-training run stopped on request", keepHeartbeatOf: "curator-training" }],
      ]);
    } finally {
      registerShutdown(undefined);
    }
  });

  it("never checks for a stop while no run is in flight", async () => {
    let checks = 0;
    const job = scheduleInterval("curator-training", jobTaking(55_000, []), 60, {
      stopWhileRunning: {
        everyMs: 10_000,
        due: async () => {
          checks++;
          return false;
        },
      },
    });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    job.stop();
    // Five checks during the 55-second run, none in the idle minutes after it.
    expect(checks).toBe(5);
  });

  it("writes nothing for a run skipped because another process holds the job", async () => {
    const runs: number[] = [];
    const job = scheduleInterval(
      "ai-judge",
      async () => {
        runs.push(Date.now());
        throw new JobSkipped("another process holds the ai-judge lock");
      },
      10,
    );
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    job.stop();
    expect(runs).toEqual([0, 600_000]);
    expect(heartbeats).toEqual([]);
  });

  it("tries a run skipped for a held lock again after retryWhenHeldMs, then keeps the interval", async () => {
    const runs: number[] = [];
    const job = scheduleInterval(
      "curator-training",
      async () => {
        runs.push(Date.now());
        // The first try meets the lock of the worker a deploy is replacing; the next one runs.
        if (runs.length === 1) throw new JobSkipped("another process holds the curator-training lock");
      },
      12 * 60,
      { retryWhenHeldMs: 15 * 60_000 },
    );
    await vi.advanceTimersByTimeAsync(13 * 3_600_000);
    job.stop();
    expect(runs).toEqual([0, 15 * 60_000, 15 * 60_000 + 12 * 3_600_000]);
  });

  it("writes nothing when a run stops because it lost its lock", async () => {
    const runs: number[] = [];
    const job = scheduleInterval(
      "ai-judge",
      async () => {
        runs.push(Date.now());
        throw new JobLockLost("ai-judge");
      },
      10,
    );
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    job.stop();
    expect(runs).toEqual([0, 600_000]);
    expect(heartbeats).toEqual([]);
  });

  it("records a partly failed run as a success that keeps its error", async () => {
    const job = scheduleInterval(
      "ai-judge",
      async () => {
        throw new PartialJobFailure("1 stage failed: a", { failedStages: "a: timeout" });
      },
      10,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    job.stop();
    expect(heartbeats).toEqual([
      {
        job: "ai-judge",
        success: true,
        error: "1 stage failed: a",
        meta: { failedStages: "a: timeout", durationMs: 0, intervalMs: 600_000 },
      },
    ]);
  });

  it("holds the first run for a whole interval when the delay can't be read", async () => {
    const runs: number[] = [];
    const job = scheduleInterval("curator-training", jobTaking(0, runs), 60, {
      firstRunDelayMs: async () => {
        throw new Error("db down");
      },
    });
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    job.stop();
    expect(runs).toEqual([60 * 60_000]);
  });
});

describe("scheduleDailyAt", () => {
  const HOUR = 3_600_000;
  // 2026-10-03 10:00 UTC
  const T0 = Date.UTC(2026, 9, 3, 10, 0, 0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    heartbeats.length = 0;
    starts.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("restarts on a daily run past its deadline, and not on one that returns", async () => {
    const hits: [string, number][] = [];
    const hung = scheduleDailyAt("outcome-tracking", () => new Promise(() => {}), 11, {
      deadlineMinutes: 120,
      onDeadline: (job, ms) => void hits.push([job, ms]),
    });
    const fine = scheduleDailyAt("kol-wallets", async () => {}, 11, {
      deadlineMinutes: 1,
      onDeadline: (job, ms) => void hits.push([job, ms]),
    });
    await vi.advanceTimersByTimeAsync(4 * HOUR);
    hung.stop();
    fine.stop();
    expect(hits).toEqual([["outcome-tracking", 120 * 60_000]]);
  });

  it("waits for its hour when the last run is recent", async () => {
    const runs: number[] = [];
    const job = scheduleDailyAt("cleanup", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => new Date(T0 - 6 * HOUR),
    });
    await vi.advanceTimersByTimeAsync(17 * HOUR + 1_000);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    job.stop();
    expect(runs).toEqual([Date.UTC(2026, 9, 4, 4, 0, 0)]);
  });

  it("re-runs a slot whose run was cut short, even when the previous success is under a day old", async () => {
    const runs: number[] = [];
    // Boot at 04:25 after a deploy killed the 04:00 run; yesterday's success is 24h5m old.
    vi.setSystemTime(Date.UTC(2026, 9, 4, 4, 25, 0));
    const job = scheduleDailyAt("cleanup", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => new Date(Date.UTC(2026, 9, 3, 4, 20, 0)),
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runs).toEqual([Date.UTC(2026, 9, 4, 4, 25, 0)]);
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    job.stop();
    expect(runs).toEqual([Date.UTC(2026, 9, 4, 4, 25, 0), Date.UTC(2026, 9, 5, 4, 0, 0)]);
  });

  it("does not re-run a slot whose run already finished after it", async () => {
    const runs: number[] = [];
    // Boot at 05:00; today's 04:00 run finished at 04:33.
    vi.setSystemTime(Date.UTC(2026, 9, 4, 5, 0, 0));
    const job = scheduleDailyAt("cleanup", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => new Date(Date.UTC(2026, 9, 4, 4, 33, 0)),
    });
    await vi.advanceTimersByTimeAsync(22 * HOUR);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    job.stop();
    expect(runs).toEqual([Date.UTC(2026, 9, 5, 4, 0, 0)]);
  });

  it("runs straight away when overdue, then settles onto its hour", async () => {
    const runs: number[] = [];
    const job = scheduleDailyAt("cleanup", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => new Date(T0 - 13 * 24 * HOUR),
    });
    await vi.advanceTimersByTimeAsync(19 * HOUR);
    job.stop();
    expect(runs).toEqual([T0, Date.UTC(2026, 9, 4, 4, 0, 0)]);
  });

  it("catches up a job that has never run", async () => {
    const runs: number[] = [];
    const job = scheduleDailyAt("cleanup", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => null,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    job.stop();
    expect(runs).toEqual([T0]);
  });

  it("keeps the ordinary schedule when the last run can't be read", async () => {
    const runs: number[] = [];
    const job = scheduleDailyAt("cleanup", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => {
        throw new Error("db down");
      },
    });
    await vi.advanceTimersByTimeAsync(1_000);
    job.stop();
    expect(runs).toEqual([]);
  });

  it("still takes its slot when the last run can't be read just before it", async () => {
    const runs: number[] = [];
    // Boot at 03:50, ten minutes before the slot; the read fails, then answers "ran yesterday".
    vi.setSystemTime(Date.UTC(2026, 9, 4, 3, 50, 0));
    let reads = 0;
    const job = scheduleDailyAt("cleanup", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => {
        reads += 1;
        if (reads === 1) throw new Error("db down");
        return new Date(Date.UTC(2026, 9, 3, 4, 30, 0));
      },
    });
    await vi.advanceTimersByTimeAsync(HOUR);
    job.stop();
    expect(runs).toEqual([Date.UTC(2026, 9, 4, 4, 0, 0)]);
  });

  it("asks again when the last run can't be read, and catches up once it can", async () => {
    const runs: number[] = [];
    let reads = 0;
    const job = scheduleDailyAt("cleanup", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => {
        reads += 1;
        if (reads === 1) throw new Error("db down");
        return null;
      },
    });
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    job.stop();
    expect(runs).toEqual([T0 + 30 * 60_000]);
  });

  it("retries a failed run after half an hour, up to three times, then waits for its hour", async () => {
    const runs: number[] = [];
    const job = scheduleDailyAt(
      "outcome-tracking",
      async () => {
        runs.push(Date.now());
        throw new Error("Can't reach database server");
      },
      5,
      { catchUpAfterHours: 26, lastRunAt: async () => null },
    );
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    job.stop();
    const MIN = 60_000;
    expect(runs).toEqual([T0, T0 + 30 * MIN, T0 + 60 * MIN, T0 + 90 * MIN]);
  });

  it("does not retry a run whose only failures are its stages, and keeps their error on the row", async () => {
    const runs: number[] = [];
    const job = scheduleDailyAt(
      "cleanup",
      async () => {
        runs.push(Date.now());
        throw new PartialJobFailure("cleanup: 1 stage(s) failed: nonces", {
          deletedTokens: 3,
          failedStages: "nonces: timeout",
        });
      },
      4,
      { catchUpAfterHours: 26, lastRunAt: async () => null },
    );
    await vi.advanceTimersByTimeAsync(17 * HOUR);
    job.stop();
    expect(runs).toEqual([T0]);
    expect(heartbeats).toEqual([
      {
        job: "cleanup",
        success: true,
        error: "cleanup: 1 stage(s) failed: nonces",
        meta: { deletedTokens: 3, failedStages: "nonces: timeout", durationMs: 0, dailyAtHourUtc: 4 },
      },
    ]);
  });

  it("after a run skipped for another process's, asks again and runs only if that run didn't finish", async () => {
    // The other process (a deploy's old worker) is mid-run at boot, then dies with the deploy.
    for (const otherFinished of [true, false]) {
      heartbeats.length = 0;
      vi.setSystemTime(Date.UTC(2026, 9, 4, 4, 10, 0));
      const slotDone = Date.UTC(2026, 9, 4, 4, 30, 0);
      let lastSuccess = new Date(Date.UTC(2026, 9, 3, 4, 30, 0));
      const runs: number[] = [];
      const job = scheduleDailyAt(
        "cleanup",
        async () => {
          runs.push(Date.now());
          if (runs.length === 1) {
            if (otherFinished) lastSuccess = new Date(slotDone);
            throw new JobSkipped("another process holds the cleanup lock");
          }
        },
        4,
        { catchUpAfterHours: 26, lastRunAt: async () => lastSuccess },
      );
      await vi.advanceTimersByTimeAsync(HOUR);
      job.stop();
      const boot = Date.UTC(2026, 9, 4, 4, 10, 0);
      expect(runs).toEqual(otherFinished ? [boot] : [boot, boot + 30 * 60_000]);
      // The skipped run wrote nothing over the other process's row.
      expect(heartbeats).toHaveLength(otherFinished ? 0 : 1);
    }
  });

  it("goes back to its daily slot once a retry succeeds", async () => {
    const runs: number[] = [];
    const job = scheduleDailyAt(
      "outcome-tracking",
      async () => {
        runs.push(Date.now());
        if (runs.length === 1) throw new Error("blip");
      },
      5,
      { catchUpAfterHours: 26, lastRunAt: async () => null },
    );
    await vi.advanceTimersByTimeAsync(20 * HOUR);
    job.stop();
    expect(runs).toEqual([T0, T0 + 30 * 60_000, Date.UTC(2026, 9, 4, 5, 0, 0)]);
  });

  it("runs early on request, then keeps its daily slot", async () => {
    const runs: number[] = [];
    let requested = false;
    const job = scheduleDailyAt("kol-wallets", async () => void runs.push(Date.now()), 4, {
      catchUpAfterHours: 26,
      lastRunAt: async () => new Date(T0 - 6 * HOUR),
      runEarly: {
        everyMs: 30_000,
        due: async () => {
          const due = requested;
          requested = false;
          return due;
        },
      },
    });
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(runs).toEqual([]);
    requested = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(runs).toEqual([T0 + HOUR + 30_000]);
    // The 04:00 slot still comes, once - the early run left one timer, not two.
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    job.stop();
    expect(runs).toEqual([T0 + HOUR + 30_000, Date.UTC(2026, 9, 4, 4, 0, 0)]);
  });

  it("never starts an early run while a run is in flight", async () => {
    const runs: number[] = [];
    const due = vi.fn(async () => true);
    const job = scheduleDailyAt(
      "kol-wallets",
      async () => {
        runs.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, HOUR));
      },
      4,
      { catchUpAfterHours: 26, lastRunAt: async () => null, runEarly: { everyMs: 30_000, due } },
    );
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    job.stop();
    expect(runs).toEqual([T0]);
    expect(due).not.toHaveBeenCalled();
  });

  it("never stacks a run that overruns its day - the next one takes the following slot", async () => {
    const runs: number[] = [];
    const job = scheduleDailyAt(
      "outcome-tracking",
      async () => {
        runs.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, 30 * HOUR));
      },
      5,
    );
    // First slot 2026-10-04 05:00, runs until 10-05 11:00; next slot is 10-06 05:00.
    await vi.advanceTimersByTimeAsync(3 * 24 * HOUR);
    job.stop();
    expect(runs).toEqual([Date.UTC(2026, 9, 4, 5, 0, 0), Date.UTC(2026, 9, 6, 5, 0, 0)]);
    expect(heartbeats[0]).toMatchObject({
      job: "outcome-tracking",
      success: true,
      meta: { durationMs: 30 * HOUR, dailyAtHourUtc: 5 },
    });
  });
});
