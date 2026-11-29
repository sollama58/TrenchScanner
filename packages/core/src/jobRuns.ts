import { Prisma, prisma } from "./db.js";
import { createLogger } from "./logger.js";
import type { HeartbeatJob, HeartbeatResult } from "./heartbeat.js";

const logger = createLogger("job-runs");

/**
 * The run history (JobRun; logging review 2026-11-29, owner decision). The heartbeat row keeps a
 * job's latest run only, so "the candle stage failed two nights running", "cleanup has deleted no
 * candle chunks all week" or "training takes longer every day" could be seen only by someone
 * looking at the time. Each finished run of a job on a cadence of JOB_RUN_MIN_INTERVAL_MS or
 * longer (and every daily job) is kept JOB_RUN_RETENTION_DAYS: a few hundred rows a day. The scan,
 * live prices and the other jobs that run every few seconds or minutes are left out - thousands of
 * rows a day for nothing pipeline-watch doesn't already watch live.
 */
export const JOB_RUN_RETENTION_DAYS = 60;
export const JOB_RUN_MIN_INTERVAL_MS = 10 * 60_000;
const JOB_RUN_ERROR_LENGTH = 500;
/** Meta fields that describe the schedule, not the run (as /health/worker leaves them out). */
const SCHEDULE_KEYS = new Set(["intervalMs", "dailyAtHourUtc", "durationMs"]);

/** Whether a run with this meta is kept: a daily job, or an interval job no more often than the floor. */
export function keepsRunHistory(meta: unknown): boolean {
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) return false;
  const m = meta as Record<string, unknown>;
  if (typeof m.dailyAtHourUtc === "number") return true;
  return typeof m.intervalMs === "number" && m.intervalMs >= JOB_RUN_MIN_INTERVAL_MS;
}

/** The run's top-level numbers and flags, and its stage times: what can be compared run to run. */
export function runCounts(meta: unknown): Record<string, number | boolean | Record<string, number>> | null {
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) return null;
  const out: Record<string, number | boolean | Record<string, number>> = {};
  for (const [key, value] of Object.entries(meta as Record<string, unknown>)) {
    if (SCHEDULE_KEYS.has(key)) continue;
    if ((typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean") out[key] = value;
  }
  const stages = (meta as Record<string, unknown>).stagesMs;
  if (typeof stages === "object" && stages !== null && !Array.isArray(stages)) {
    const times = Object.fromEntries(
      Object.entries(stages as Record<string, unknown>).filter(
        (e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]),
      ),
    );
    if (Object.keys(times).length > 0) out.stagesMs = times;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Adds a finished run to the history. Never throws: the history is a record, and a failed write
 * must not turn a good run into a failed heartbeat.
 */
export async function recordJobRun(
  job: HeartbeatJob,
  result: HeartbeatResult,
  finishedAt: Date,
): Promise<void> {
  if (!keepsRunHistory(result.meta)) return;
  const meta = result.meta as Record<string, unknown>;
  const durationMs =
    typeof meta.durationMs === "number" && Number.isFinite(meta.durationMs)
      ? Math.round(meta.durationMs)
      : null;
  const counts = runCounts(meta);
  const error = result.error ?? (result.success ? null : "unknown error");
  try {
    await prisma.jobRun.create({
      data: {
        job,
        startedAt: new Date(finishedAt.getTime() - (durationMs ?? 0)),
        finishedAt,
        durationMs,
        success: result.success,
        // On one line, not cut at the first newline: a Prisma error's message starts with one.
        error: error === null ? null : error.replace(/\s+/g, " ").trim().slice(0, JOB_RUN_ERROR_LENGTH),
        counts: counts === null ? Prisma.DbNull : (counts as Prisma.InputJsonObject),
      },
    });
  } catch (err) {
    logger.warn("job run not added to the history", { job, error: String(err) });
  }
}

/** One run as the watch reads it back, newest first. */
export interface JobRunRow {
  job: string;
  finishedAt: Date;
  success: boolean;
  error: string | null;
  counts: Record<string, unknown> | null;
}

/** Each kept job's newest `perJob` runs, newest first. */
export async function recentJobRuns(
  perJob: number,
  now: Date = new Date(),
): Promise<Map<string, JobRunRow[]>> {
  const since = new Date(now.getTime() - JOB_RUN_RETENTION_DAYS * 86_400_000);
  const rows = await prisma.$queryRaw<JobRunRow[]>`
    SELECT job, "finishedAt", success, error, counts FROM (
      SELECT job, "finishedAt", success, error, counts,
             row_number() OVER (PARTITION BY job ORDER BY "finishedAt" DESC) AS n
      FROM "JobRun"
      WHERE "finishedAt" > ${since}
    ) r
    WHERE n <= ${perJob}
    ORDER BY job, "finishedAt" DESC`;
  const out = new Map<string, JobRunRow[]>();
  for (const r of rows) {
    const list = out.get(r.job) ?? [];
    list.push(r);
    out.set(r.job, list);
  }
  return out;
}
