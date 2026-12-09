/**
 * Runs one of the stack's jobs (the exit lab, the entry timer's fit, the calls' stack pricing) on a worker thread -
 * see runStackJobOffThread. Started only by that function, with the job's name as workerData. The
 * thread has its own database client (core's prisma, loaded fresh in this isolate) and disconnects
 * it before it answers.
 */
import { parentPort, workerData } from "node:worker_threads";
import { loadEnv, prisma, setWinTargetRule } from "@trenchscanner/core";
import { STACK_JOBS, type StackJob } from "./runStackJob.js";

const { job } = workerData as { job: StackJob };
// Labels read the win target the main thread set from the same env (curation/winTarget.ts).
setWinTargetRule(loadEnv().WIN_TARGET_RULE);

const run = STACK_JOBS[job];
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
