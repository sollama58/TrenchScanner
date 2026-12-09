/**
 * Runs one of the stack's training jobs (the exit lab or the entry timer's fit) on a worker thread -
 * see runStackJobOffThread. Started only by that function, with the job's name as workerData. The
 * thread has its own database client (core's prisma, loaded fresh in this isolate) and disconnects
 * it before it answers.
 */
import { parentPort, workerData } from "node:worker_threads";
import { loadEnv, prisma, setWinTargetRule } from "@trenchscanner/core";
import { runEntryTimerTrainingJob } from "../jobs/entryTimerTrainingJob.js";
import { runFdsaExitLabJob } from "../jobs/fdsaExitLabJob.js";
import type { StackJob } from "./runStackJob.js";

const { job } = workerData as { job: StackJob };
// Labels read the win target the main thread set from the same env (curation/winTarget.ts).
setWinTargetRule(loadEnv().WIN_TARGET_RULE);

const run = job === "fdsa-exit-lab" ? () => runFdsaExitLabJob() : () => runEntryTimerTrainingJob();
void run()
  .then(
    (meta) => ({ ok: true as const, meta }),
    (err: unknown) => ({
      ok: false as const,
      error: err instanceof Error ? (err.stack ?? err.message) : String(err),
    }),
  )
  .then(async (msg) => {
    await prisma.$disconnect().catch(() => {});
    parentPort?.postMessage(msg);
  });
