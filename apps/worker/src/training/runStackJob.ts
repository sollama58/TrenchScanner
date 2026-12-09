import { Worker } from "node:worker_threads";
import { createLogger } from "@trenchscanner/core";
import { runEntryTimerTrainingJob } from "../jobs/entryTimerTrainingJob.js";
import { runFdsaExitLabJob } from "../jobs/fdsaExitLabJob.js";
import { runAlertStackPricingJob } from "../jobs/alertStackPricing.js";
import type { JobRunMeta } from "../scheduler.js";

const logger = createLogger("stack-training");

/** The entry and exit models' training jobs, each run on a thread of its own. */
export type StackJob = "fdsa-exit-lab" | "entry-timer-training" | "alert-stack-pricing";

/** Each stack job's run, as the thread (stackJobThread.ts) and the inline path call it. */
export const STACK_JOBS: Record<StackJob, () => Promise<JobRunMeta>> = {
  "fdsa-exit-lab": () => runFdsaExitLabJob(),
  "entry-timer-training": () => runEntryTimerTrainingJob(),
  "alert-stack-pricing": () => runAlertStackPricingJob(),
};

type ThreadMessage = { ok: true; meta: JobRunMeta } | { ok: false; error: string };

/**
 * Heap ceiling for a stack job's thread: a run that outgrows it fails on its own, not the trainer
 * (2 GB on Render's standard plan, shared with the main thread and a curator contest's thread).
 */
const THREAD_MAX_HEAP_MB = 1024;

/**
 * A stack training job (the exit lab, fdsaExitLabJob.ts, or the entry timer's fit,
 * entryTimerTrainingJob.ts), on its own thread (user decision 2026-12-09, "Own thread on the
 * trainer"). With 90 days of coins each is minutes of replays and boosting; on the main thread they
 * shared the event loop with the seats' training and every other trainer job, which ran only in the
 * gaps they yielded. On a thread the OS schedules them alongside. The main thread keeps the
 * schedule, the heartbeat, the job lock and "Run now"; the thread reads and writes the database
 * itself and sends back the run's meta.
 *
 * Runs inline under the TypeScript sources (tests, `tsx`), where there is no compiled thread module
 * to start.
 */
export async function runStackJobOffThread(job: StackJob): Promise<JobRunMeta> {
  if (import.meta.url.endsWith(".ts")) {
    return STACK_JOBS[job]();
  }
  const threadUrl = new URL("./stackJobThread.js", import.meta.url);
  return new Promise<JobRunMeta>((resolve, reject) => {
    const worker = new Worker(threadUrl, {
      workerData: { job },
      resourceLimits: { maxOldGenerationSizeMb: THREAD_MAX_HEAP_MB },
    });
    let settled = false;
    worker.once("message", (msg: ThreadMessage) => {
      if (settled) return;
      settled = true;
      if (msg.ok) resolve(msg.meta);
      else reject(new Error(`${job} failed on its thread: ${msg.error}`));
      void worker.terminate();
    });
    worker.once("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    worker.once("exit", (code) => {
      if (settled) return;
      settled = true;
      logger.error("stack training thread exited without a result", { job, code });
      reject(new Error(`${job} thread exited with code ${code}`));
    });
  });
}
