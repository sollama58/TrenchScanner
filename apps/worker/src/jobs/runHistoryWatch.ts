import { HEARTBEAT_JOB_ROLE, type HeartbeatJob, type JobRunRow } from "@trenchscanner/core";

/**
 * What only the run history (core's jobRuns.ts; logging review 2026-11-29) can tell: a job that
 * failed run after run, and a count a job reports that fell to 0 where it never is. The candle
 * cleanup stage failed two nights running and cleanup deleted no candle chunks while it did; each
 * night was told on its own, and nothing said it was the same thing again.
 */

/** Runs read back per job: room for a zero streak and the runs before it. */
export const RUN_HISTORY_PER_JOB = 30;
/** A failure streak this long is told as one. */
export const REPEAT_FAILURE_RUNS = 2;
/** A count is judged on this many runs before its zeros, every one of them at least ZERO_MIN_USUAL. */
export const ZERO_BASELINE_RUNS = 5;
export const ZERO_MIN_USUAL = 5;
/** Counts whose 0 is good news (no failures, nothing skipped), or that are times, not work done. */
const ZERO_IS_GOOD =
  /fail|error|skip|held|retr|throttl|refus|timeout|stale|lost|pending|missing|dropped|paused|wait|cut|ms$/i;

export interface RunHistoryProblem {
  key: string;
  text: string;
  trainer?: boolean;
  side?: boolean;
}

function flags(job: string): Pick<RunHistoryProblem, "trainer" | "side"> {
  return HEARTBEAT_JOB_ROLE[job as HeartbeatJob] === "trainer" ? { trainer: true } : { side: true };
}

const firstLine = (s: string) => (s.split("\n")[0] ?? "").slice(0, 200);
const hhmm = (d: Date) => `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 16)} UTC`;

/** Pure: the history's problems, given each job's newest runs, newest first. */
export function findRunHistoryProblems(runs: ReadonlyMap<string, readonly JobRunRow[]>): RunHistoryProblem[] {
  const out: RunHistoryProblem[] = [];
  for (const [job, list] of runs) {
    // A failed run, or a success that kept an error (a cleanup stage that failed).
    let streak = 0;
    while (streak < list.length && list[streak]!.error !== null) streak += 1;
    if (streak >= REPEAT_FAILURE_RUNS) {
      const oldest = list[streak - 1]!;
      out.push({
        // One key for the streak: told when it reaches two runs, cleared by a clean run.
        key: `repeat:${job}`,
        text: `Job ${job}: ${streak === list.length ? `all ${streak} recorded runs` : `${streak} runs in a row`} had errors, since ${hhmm(oldest.finishedAt)}: ${firstLine(list[0]!.error ?? "")}`,
        ...flags(job),
      });
    }
    const newest = list[0];
    if (!newest?.counts) continue;
    for (const [key, value] of Object.entries(newest.counts)) {
      if (typeof value !== "number" || value !== 0 || ZERO_IS_GOOD.test(key)) continue;
      let zeros = 0;
      while (zeros < list.length && list[zeros]!.counts?.[key] === 0) zeros += 1;
      const before = list.slice(zeros, zeros + ZERO_BASELINE_RUNS).map((r) => r.counts?.[key]);
      if (before.length < ZERO_BASELINE_RUNS) continue;
      if (!before.every((v) => typeof v === "number" && v >= ZERO_MIN_USUAL)) continue;
      const usual = [...(before as number[])].sort((a, b) => a - b)[Math.floor(ZERO_BASELINE_RUNS / 2)]!;
      out.push({
        key: `zero:${job}:${key}`,
        text: `Job ${job}: ${key} was 0 on ${zeros === 1 ? "its last run" : `its last ${zeros} runs`}, against ${usual.toLocaleString("en-US")} at the median of the ${ZERO_BASELINE_RUNS} before`,
        ...flags(job),
      });
    }
  }
  return out;
}
