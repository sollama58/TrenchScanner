import {
  prisma,
  adminWalletSet,
  createLogger,
  escapeHtml,
  HEARTBEAT_JOB_ROLE,
  heldJobLocks,
  heliusCreditsOut,
  publishHeliusShedLevel,
  JOB_LOCKED_JOBS,
  lockLostDuringRun,
  recentJobRuns,
  Prisma,
  runningSinceFrom,
  syncDataOutages,
  TELEGRAM_MAX_FAILURES,
  TelegramApi,
  type Env,
  type HeartbeatJob,
} from "@trenchscanner/core";
import {
  JobFailure,
  PartialJobFailure,
  SHUTDOWN_INTERRUPTED_ERROR,
  STOPPED_ERROR,
  type JobRunMeta,
} from "../scheduler.js";
import { exitForRestart } from "../processExit.js";
import { findRunHistoryProblems, RUN_HISTORY_PER_JOB } from "./runHistoryWatch.js";
import {
  checkInputs,
  inputWatchMeta,
  readInputWatchState,
  type InputWatchDeps,
  type InputWatchState,
} from "./inputWatch.js";
import {
  checkHeliusBurn,
  checkHeliusPlan,
  readBurnState,
  readPlanState,
  type HeliusBurnState,
  type HeliusPlanState,
} from "./heliusBudget.js";

const logger = createLogger("pipeline-watch");

/**
 * Watches the path from a new launch to a user's alert and says when a stage stops producing.
 *
 * On 2026-10-08 TokenSage reads stopped for an hour (one request that never returned held the
 * sender) and nothing said so: every job's heartbeat stayed green, because each job kept running.
 * A heartbeat says a job ran, not that anything came out of it. This job counts what each stage
 * produced recently, straight from the tables it writes, and flags a stage that produced nothing
 * in its window although it did in the day before (so a stage that is switched off, or never
 * used, never raises an alarm). It also flags the alert-path jobs whose own heartbeat has gone
 * quiet or whose run has not returned.
 *
 * A flagged stage makes the run fail with a message naming it, so it shows as this job's error
 * on /health/worker and on the admin panel, and the admin wallets' private Telegram chats get one
 * message when it starts and one when it clears.
 *
 * The trainer's jobs are watched from here too: the trainer has no Telegram token to say anything
 * itself, and a trainer that stopped quietly freezes the models and lets the nightly sweeps lapse
 * (the disk-full incidents). Those only notify the admins - restarting the scanner would not
 * help them, and visitors' alerts are not delayed by them.
 *
 * The database's size is watched the same way (DB_DISK_ALERT_MB): a full disk stops every write
 * at once and leaves no room to reclaim space in place, so the warning has to come while there is
 * still room to act - raise the disk, or run the cleanup early. The size goes on the heartbeat
 * (databaseMb), so /health/worker shows it between warnings.
 *
 * So are Helius's credits (findCreditProblems): when Helius answers "max usage reached" the
 * scanner stands its Helius calls down, and the admins hear once when that starts and once when it
 * clears; the heartbeat carries heliusCreditsOutUntil meanwhile. The flows that outage empties
 * (the screen fails closed without Helius) are put down to it, not to a stall: no restart, and a
 * banner that names the cause instead (creditsOutFlows).
 *
 * And so is Pro trading (trading robustness audit 2026-10-19, #6): the trade canary's failed runs
 * in a row (findCanaryProblems - tradeCanaryJob.ts builds a trade every 15 minutes, never signing)
 * and the share of recent Pro trades that failed or expired (findTradeOutcomeProblems). Both only
 * notify: a restart mends neither Jupiter nor the chain, and alerts still flow meanwhile.
 *
 * And, before they run out rather than after (full audit 2026-10-27, T3): Helius spend against the
 * usual day with no plan size needed (heliusBudget.ts checkHeliusBurn), alerts Telegram dropped
 * unsent for being too old (findAgedOutProblems), the scan cycle's time to its decisions and the
 * fast path's and early decisions' own (findScanLatencyProblems), and training's run time against its deadline and the hours since a
 * run last completed (findTrainingRunProblems, findTrainerProblems). All notify only.
 *
 * And a flow that still runs at a fifth of its usual output (findLowFlowProblems, program audit
 * 2026-11-28): notify only. TokenSage's reads stopping is TokenSage's, never a scanner stall.
 */

export interface FlowCheck {
  key: string;
  label: string;
  windowMinutes: number;
  /** Produced in the window. */
  recent: number;
  /** Produced in the day before the window; 0 means the stage isn't in use, so it isn't judged. */
  baseline: number;
  /**
   * Produced in the same window a day earlier, for the low-flow notice (findLowFlowProblems).
   * Undefined when not read: the flow is then judged at zero only.
   */
  dayAgo?: number;
  /**
   * TokenSage only: reads it answered as failed in the window, which `recent` leaves out. A
   * quiet flow with failures in it is TokenSage failing, not the scanner stalling.
   */
  failed?: number;
}

export interface JobCheck {
  job: HeartbeatJob;
  lastRunAt: Date | null;
  /**
   * When a run last succeeded, and the last error: a failed run still advances lastRunAt, so a job
   * failing every run looked like a healthy one here. Undefined when not read (not judged).
   */
  lastSuccessAt?: Date | null;
  lastError?: string | null;
  /** The cadence the job reported (scheduler meta.intervalMs). */
  intervalMs: number | null;
  runningSince: Date | null;
}

/** The flows judged, and each one's window: a few times the gap a healthy day ever shows. */
export const FLOW_WINDOWS_MINUTES = {
  /** New tokens (Token.firstSeenAt): pump.fun launches several a minute, day and night. */
  discovery: 15,
  /** Decision rows (CandidateOutcome "event"): the moments every model decides on. */
  decisions: 30,
  /** TokenSage reads stored (TokenNarrative.checkedAt), failed answers left out. */
  tokensage: 15,
  /** Model alerts (CuratedAlert). Quieter than the rest, so the longest window. */
  modelAlerts: 90,
} as const;

const FLOW_LABELS: Record<keyof typeof FLOW_WINDOWS_MINUTES, string> = {
  discovery: "New tokens discovered",
  decisions: "Decision moments for the models",
  tokensage: "TokenSage reads stored",
  modelAlerts: "Model alerts",
};

/** The jobs on the alert path; a quiet heartbeat on any of them stops alerts. */
export const WATCHED_JOBS: HeartbeatJob[] = ["scan", "fast-match", "candidate-watch", "telegram-dispatch"];
/**
 * The scanner's jobs off the alert path that users still wait on: burn-scan credits a burn whose
 * owner closed the tab (a hung run left them locked out until a deploy), live-price moves the
 * Live feed's market caps. Watched like the alert path's jobs, but only notified: no banner and no
 * restart, since alerts are not delayed by them.
 */
export const SIDE_JOBS: HeartbeatJob[] = ["burn-scan", "live-price"];
/** A job is quiet after this many of its own intervals without a run, and never sooner than the floor. */
const JOB_QUIET_INTERVALS = 5;
const JOB_QUIET_FLOOR_MS = 10 * 60_000;
/** A run going longer than this has not returned. */
const JOB_HUNG_MS = 15 * 60_000;

export interface Problem {
  key: string;
  text: string;
  /** A trainer job's problem: notified, but not a stall of the alert path (no banner, no restart). */
  trainer?: boolean;
  /** The database's size: notified and failed like a trainer problem; nothing restarts for it. */
  capacity?: boolean;
  /**
   * A scanner job that runs but fails every run, or a side job (SIDE_JOBS) in trouble: notified
   * and failed like a trainer problem, with no banner and no restart - a restart does not mend an
   * upstream that is refusing every call, and the alerts themselves still flow.
   */
  side?: boolean;
  /** Pro trading's (the canary, trade outcomes): notified and failed like `side`, under its own heading. */
  trading?: boolean;
  /** A model input gone dead (inputWatch.ts): notified and failed like `side`, under its own heading. */
  inputs?: boolean;
  /** A quiet flow a Helius credits outage explains (creditsOutFlows): `side`, plus its own banner. */
  creditsOut?: boolean;
}

/** The jobs the trainer process runs (see HEARTBEAT_JOB_ROLE), all watched from here. */
export const TRAINER_JOBS: HeartbeatJob[] = (Object.keys(HEARTBEAT_JOB_ROLE) as HeartbeatJob[]).filter(
  (job) => HEARTBEAT_JOB_ROLE[job] === "trainer",
);

export interface TrainerJobCheck {
  job: HeartbeatJob;
  lastRunAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
  /** The cadence an interval job reported (scheduler meta.intervalMs). */
  intervalMs: number | null;
  /** A daily job's slot (scheduler meta.dailyAtHourUtc). */
  dailyAtHourUtc: number | null;
  /**
   * When a run that was lost with its process started: a lock-guarded job (JOB_LOCKED_JOBS)
   * still stamped running with its lock free (heldJobLocks). Nothing else records such a run.
   */
  lostRunSince?: Date | null;
  /** The last run's durationMs (scheduler meta), and the run in flight's start. */
  durationMs?: number | null;
  runningSince?: Date | null;
  /**
   * What the last run's meta says went wrong beyond lastError (2026-11-29, logging review): the
   * cleanup's failedStages ("candles: <error>"), training's alarms and heldBack, and
   * champion-refresh's seat shareAlarms. They were on the admin panel only, so a training run
   * that named an input gone dead, or a cleanup stage's cause, reached nobody until someone looked.
   */
  failedStages?: string | null;
  alarms?: string | null;
  heldBack?: string | null;
  shareAlarms?: string | null;
}

const HOUR_MS = 3_600_000;
/**
 * A daily job (cleanup, outcome-tracking) is overdue a day and three hours after its last run: the
 * slot's own run takes up to half an hour, and a boot's catch-up or a failed run's retries only
 * ever move the next run earlier.
 */
const TRAINER_DAILY_OVERDUE_MS = 27 * HOUR_MS;
/**
 * An interval job is overdue after two of its intervals plus this: room for one missed slot and
 * a long run, so a deploy never reads as a stopped trainer.
 */
const TRAINER_INTERVAL_SLACK_MS = 2 * HOUR_MS;
/** Errors that say a person or a deploy cut the run, not that the job is failing. */
const BENIGN_TRAINER_ERRORS = [SHUTDOWN_INTERRUPTED_ERROR, STOPPED_ERROR];
const TRAINER_ERROR_LENGTH = 200;
/** A trainer interval job this frequent is reported failing only after FREQUENT_TRAINER_FAILING_MS. */
const FREQUENT_TRAINER_JOB_MS = 5 * 60_000;
const FREQUENT_TRAINER_FAILING_MS = 30 * 60_000;

/**
 * How long a trainer job may go without a run before it is called overdue, from the cadence its
 * own heartbeat reports. A row with neither (a run its deadline cut writes no cadence) gets the
 * daily figure: past every interval the trainer runs on by default, so the guess errs late.
 */
export function trainerOverdueAfterMs(j: Pick<TrainerJobCheck, "intervalMs" | "dailyAtHourUtc">): number {
  if (j.dailyAtHourUtc !== null || j.intervalMs === null || j.intervalMs <= 0)
    return TRAINER_DAILY_OVERDUE_MS;
  return 2 * j.intervalMs + TRAINER_INTERVAL_SLACK_MS;
}

/**
 * Pure: the trainer jobs that are overdue or whose last run failed. A skipped run (the AI judge
 * with no API key, "reviewer off") is a run, so a job that is off on purpose never alarms. A failed
 * run's key is the job's for an interval job, so a run of failures is one notice and its recovery
 * another; for a daily job it carries the run's day, so each night's failure (a cleanup stage that
 * failed while the rest ran, kept as lastError - PartialJobFailure) is told once, and only once.
 */
export function findTrainerProblems(jobs: TrainerJobCheck[], now: number): Problem[] {
  const out: Problem[] = [];
  for (const j of jobs) {
    if (j.lastRunAt === null) continue;
    const since = now - j.lastRunAt.getTime();
    if (since > trainerOverdueAfterMs(j)) {
      out.push({
        key: `job:${j.job}`,
        text: `Trainer job ${j.job}: no run for ${formatAge(since)}`,
        trainer: true,
      });
    }
    if (j.lostRunSince) {
      // Keyed by the run, so each lost run is told once.
      out.push({
        key: `lost:${j.job}@${j.lostRunSince.toISOString()}`,
        text: `Trainer job ${j.job}: the run started ${j.lostRunSince.toISOString().slice(11, 16)} UTC was lost with its process (out of memory or killed) - it runs again at its next slot`,
        trainer: true,
      });
    }
    const error = j.lastError;
    // Runs cut by a deploy or the deadline are benign one at a time, but a job whose every run is
    // cut never completes: curator-training's runs grow toward their deadline (audit 2026-10-27,
    // DB-2), and a cut run is redone and can be cut again, freezing the models. Told once the
    // job has gone as long without a completed run as it may go without any run.
    if (
      error !== null &&
      BENIGN_TRAINER_ERRORS.some((e) => error.startsWith(e)) &&
      j.lastSuccessAt !== null &&
      now - j.lastSuccessAt.getTime() > trainerOverdueAfterMs(j)
    ) {
      out.push({
        key: `completed:${j.job}`,
        text: `Trainer job ${j.job}: no run has completed for ${formatAge(now - j.lastSuccessAt.getTime())} - each one was cut (${(error.split("\n")[0] ?? "").slice(0, 80)})`,
        trainer: true,
      });
    }
    if (error === null || BENIGN_TRAINER_ERRORS.some((e) => error.startsWith(e))) continue;
    // A job that runs every few minutes (candle-peaks, label-regrade) is told about once its runs
    // have failed for a while, not on each failed run: one Pump.fun 429 was a notice and its
    // "flowing again" a minute later.
    if (
      j.dailyAtHourUtc === null &&
      j.intervalMs !== null &&
      j.intervalMs <= FREQUENT_TRAINER_JOB_MS &&
      j.lastSuccessAt !== null &&
      now - j.lastSuccessAt.getTime() <= FREQUENT_TRAINER_FAILING_MS
    ) {
      continue;
    }
    // A PartialJobFailure is recorded as a success, so its lastSuccessAt is the run's own time.
    const partial = j.lastSuccessAt !== null && j.lastSuccessAt.getTime() >= j.lastRunAt.getTime();
    const day = j.dailyAtHourUtc !== null ? `@${j.lastRunAt.toISOString().slice(0, 10)}` : "";
    const firstLine = (error.split("\n")[0] ?? "").slice(0, TRAINER_ERROR_LENGTH);
    // A partial failure's lastError only names its stages; the cause rides in meta.failedStages.
    const cause = partial && j.failedStages ? ` (${firstLineOf(j.failedStages, TRAINER_ERROR_LENGTH)})` : "";
    out.push({
      key: `failed:${j.job}${day}`,
      text: `Trainer job ${j.job}: ${partial ? "last run partly failed" : "last run failed"}: ${firstLine}${cause}`,
      trainer: true,
    });
  }
  return out;
}

/**
 * A free-text field on one line, clipped to `max` characters. Collapsed rather than cut at the
 * first newline: Prisma's messages start with one ("candles: \nInvalid `prisma.$queryRaw()`
 * invocation: ... statement timeout"), so the first line was "candles:" and the cause was lost.
 */
export function firstLineOf(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Longest alarm text told in one notice line; the admin panel has the whole of it. */
export const MODEL_ALARM_TEXT_LENGTH = 400;

/**
 * Pure: what the model jobs' own checks raised on their last run (2026-11-29, logging review).
 * Training's alarms (runGuard.ts: an exam that fell against the model it replaces, a learner
 * input gone dead, a false-zero era) and a run its guard held back, and champion-refresh's seat
 * live-share alarms, were written to the heartbeat meta and shown on the admin panel only - the
 * daily check-in was the first to see any of them. A training run's are keyed by the run, so
 * each run's are told once (about twice a day at most); the share alarms are one key, told when
 * they go up and when they clear.
 */
export function findModelAlarmProblems(jobs: readonly TrainerJobCheck[]): Problem[] {
  const out: Problem[] = [];
  for (const j of jobs) {
    if (j.lastRunAt === null) continue;
    const run = j.lastRunAt.toISOString();
    const at = `${run.slice(5, 10)} ${run.slice(11, 16)} UTC`;
    if (j.job === "curator-training") {
      if (j.heldBack) {
        out.push({
          key: `held:${j.job}@${run}`,
          text: `Training run of ${at} was held back by its guard - the running models stay: ${firstLineOf(j.heldBack, TRAINER_ERROR_LENGTH)}`,
          trainer: true,
        });
      }
      if (j.alarms) {
        out.push({
          key: `alarms:${j.job}@${run}`,
          text: `Training run of ${at} raised alarms: ${firstLineOf(j.alarms, MODEL_ALARM_TEXT_LENGTH)}`,
          trainer: true,
        });
      }
    }
    if (j.job === "champion-refresh" && j.shareAlarms) {
      out.push({
        key: `share-alarms:${j.job}`,
        text: `Seat live-share alarms: ${firstLineOf(j.shareAlarms, MODEL_ALARM_TEXT_LENGTH)}`,
        trainer: true,
      });
    }
  }
  return out;
}

/** "50 min", or "27 h" once it is past two hours. */
function formatAge(ms: number): string {
  return ms < 2 * HOUR_MS ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / HOUR_MS)} h`;
}

/**
 * The keys that cleared, less a failed daily run's that a newer day's failure of the same job took
 * over: that one is not "flowing again", the new notice says what it is now.
 */
export function clearedKeys(before: Set<string>, now: Set<string>): string[] {
  const base = (key: string) => key.split("@")[0];
  const current = new Set([...now].map(base));
  return [...before].filter((k) => !now.has(k) && !(k.includes("@") && current.has(base(k))));
}

/**
 * Telegram delivery is behind when a linked chat's cursor (TelegramChat.sentThrough, which the
 * dispatcher moves to "now" on every pass, sent or not) is this old. Well under the dispatcher's
 * MAX_ALERT_AGE_MS (15 minutes), past which a chat's older alerts are skipped: at 15 minutes this
 * fired only once alerts were already being dropped, and a stalled chat that still got a digest
 * every 10-40 minutes never showed a cursor that old at all (audit 2026-10-27, WB-12).
 */
export const TELEGRAM_LAG_MS = 5 * 60_000;

/** What a TokenSage flow at zero with no failed answers says; creditsOutFlows takes it back off. */
const TOKENSAGE_QUIET_NOTE = "; TokenSage is not answering - look at TokenSage";

/**
 * Pure: which flows and jobs are stalled. `oldestChatCursor`: the furthest-behind enabled chat;
 * `cursorHeld`: whether Telegram is holding that chat (a 429's retry_after, TelegramChat.holdUntil).
 * A held chat's lag is notified but is not a stall: restarting the scanner can't lift Telegram's
 * hold, and a restart used to forget it and resend straight into it (check-in 2026-10-29).
 */
export function findProblems(
  flows: FlowCheck[],
  jobs: JobCheck[],
  now: number,
  oldestChatCursor: Date | null = null,
  cursorHeld = false,
): Problem[] {
  const out: Problem[] = [];
  if (oldestChatCursor !== null && now - oldestChatCursor.getTime() > TELEGRAM_LAG_MS) {
    const mins = Math.round((now - oldestChatCursor.getTime()) / 60_000);
    const text = `Telegram alerts: a linked chat is ${mins} min behind`;
    out.push(
      cursorHeld
        ? { key: "telegram", text: `${text} (Telegram's rate limit on it)`, side: true }
        : { key: "telegram", text },
    );
  }
  for (const f of flows) {
    if (f.recent === 0 && f.baseline > 0) {
      const text = `${f.label}: none in the last ${f.windowMinutes} min (${f.baseline} in the day before)`;
      // TokenSage's reads are another service's work: a restart of the scanner mends nothing
      // there, so notify only, and say where to look. Until 2026-11-28 only a flow full of failed
      // answers was put down to TokenSage; with TokenSage simply down (no answers at all) the
      // flow started the stall clock, the visitors' banner said part of the scanner had stalled,
      // and the scanner restarted once at ten minutes, emptying its in-memory books for nothing
      // (program audit 2026-11-28, FD-4). A scanner that has stopped asking shows on the
      // discovery and decision flows, which still restart it.
      if (f.key === "tokensage") {
        out.push({
          key: f.key,
          text:
            (f.failed ?? 0) > 0
              ? `${text}; TokenSage answered ${f.failed} as failed - look at TokenSage`
              : `${text}${TOKENSAGE_QUIET_NOTE}`,
          side: true,
        });
        continue;
      }
      out.push({ key: f.key, text });
    }
  }
  for (const j of jobs) {
    if (j.lastRunAt === null) continue;
    if (j.runningSince !== null && now - j.runningSince.getTime() > JOB_HUNG_MS) {
      const mins = Math.round((now - j.runningSince.getTime()) / 60_000);
      out.push({ key: `job:${j.job}`, text: `Job ${j.job}: a run has not returned for ${mins} min` });
      continue;
    }
    const quietAfter = Math.max(JOB_QUIET_FLOOR_MS, (j.intervalMs ?? 0) * JOB_QUIET_INTERVALS);
    const since = now - j.lastRunAt.getTime();
    if (since > quietAfter) {
      out.push({
        key: `job:${j.job}`,
        text: `Job ${j.job}: no run for ${Math.round(since / 60_000)} min`,
      });
      continue;
    }
    const failing = failingProblem(j, now, quietAfter);
    if (failing) out.push(failing);
  }
  return out;
}

/** The key and text for a job that runs but has not succeeded for `afterMs`, or null. */
/**
 * A flow below this share of both its references is running low: the same window a day earlier,
 * and the day's average for a window that long.
 */
export const LOW_FLOW_SHARE = 0.2;
/** Neither reference is judged under this many: a quiet stage's fifth is a handful. */
export const LOW_FLOW_MIN_EXPECTED = 25;

/**
 * Flows that are still running but at a fraction of their usual output (program audit 2026-11-28,
 * FD-4). Every flow alarmed only at exactly zero, so TokenSage storing a tenth of its usual reads
 * (the 2026-11-09 kind of outage, before it reached zero) or discovery losing one of its sources
 * raised nothing. Notify only: something upstream is giving less, and a restart is not the mend.
 *
 * Two references, both of which the flow has to be under, so one odd window a day ago or a quiet
 * hour of the day does not raise it alone. A flow at zero is findProblems's.
 */
export function findLowFlowProblems(flows: FlowCheck[]): Problem[] {
  const out: Problem[] = [];
  for (const f of flows) {
    if (f.recent === 0 || f.dayAgo === undefined) continue;
    const average = (f.baseline * f.windowMinutes) / (24 * 60);
    if (f.dayAgo < LOW_FLOW_MIN_EXPECTED || average < LOW_FLOW_MIN_EXPECTED) continue;
    if (f.recent >= f.dayAgo * LOW_FLOW_SHARE || f.recent >= average * LOW_FLOW_SHARE) continue;
    out.push({
      key: `${f.key}:low`,
      text:
        `${f.label}: ${f.recent} in the last ${f.windowMinutes} min, against ${f.dayAgo} in the same ` +
        `${f.windowMinutes} min a day ago and about ${Math.round(average)} on the day's average`,
      side: true,
    });
  }
  return out;
}

function failingProblem(j: JobCheck, now: number, afterMs: number): Problem | null {
  // Not read (undefined), or a success within the window.
  if (j.lastSuccessAt === undefined || j.lastRunAt === null) return null;
  if (j.lastSuccessAt !== null && now - j.lastSuccessAt.getTime() <= afterMs) return null;
  const forText =
    j.lastSuccessAt === null
      ? "every run has failed"
      : `every run failed for ${formatAge(now - j.lastSuccessAt.getTime())}`;
  const error = (j.lastError?.split("\n")[0] ?? "").slice(0, TRAINER_ERROR_LENGTH);
  return {
    key: `failing:${j.job}`,
    text: `Job ${j.job}: ${forText}${error ? `: ${error}` : ""}`,
    side: true,
  };
}

/**
 * Pure: the side jobs (SIDE_JOBS) that hang, have stopped, or fail every run - all notify-only
 * (`side`), keyed apart from the alert path's so they never start the restart clock.
 */
export function findSideJobProblems(jobs: JobCheck[], now: number): Problem[] {
  const out: Problem[] = [];
  for (const j of jobs) {
    if (j.lastRunAt === null) continue;
    const quietAfter = Math.max(JOB_QUIET_FLOOR_MS, (j.intervalMs ?? 0) * JOB_QUIET_INTERVALS);
    if (j.runningSince !== null && now - j.runningSince.getTime() > Math.max(JOB_HUNG_MS, quietAfter)) {
      out.push({
        key: `side:${j.job}`,
        text: `Job ${j.job}: a run has not returned for ${formatAge(now - j.runningSince.getTime())}`,
        side: true,
      });
      continue;
    }
    const since = now - j.lastRunAt.getTime();
    if (since > quietAfter) {
      out.push({ key: `side:${j.job}`, text: `Job ${j.job}: no run for ${formatAge(since)}`, side: true });
      continue;
    }
    const failing = failingProblem(j, now, quietAfter);
    if (failing) out.push(failing);
  }
  return out;
}

/**
 * The database against DB_DISK_ALERT_MB. One problem under a fixed key, so the admins hear once
 * when the line is crossed and once when the size is back under it, and the strict health check
 * fails in between (an external monitor's cue).
 */
export function findCapacityProblems(databaseBytes: number | null, alertMb: number): Problem[] {
  if (databaseBytes === null || !(alertMb > 0)) return [];
  const mb = databaseBytes / 1_048_576;
  if (mb < alertMb) return [];
  const gb = (n: number) => (n / 1024).toFixed(1);
  return [
    {
      key: "disk",
      text:
        `Database: ${gb(mb)} GB, past the ${gb(alertMb)} GB warning line (DB_DISK_ALERT_MB) - ` +
        "raise the Postgres disk on Render or free space before writes stop " +
        "(README: when the database disk is nearly full)",
      capacity: true,
    },
  ];
}

/**
 * Helius's credits used up, as this process heard it (apiUsage.ts stands its Helius calls down
 * meanwhile): wallet, linked, sniper and holder figures go unknown and the burn scan fails until
 * the plan is topped up. Notified like a failing side job; a restart would not mend it.
 */
export function findCreditProblems(out: { since: Date; until: Date } | null): Problem[] {
  if (!out) return [];
  return [
    {
      key: "helius-credits",
      text:
        `Helius credits used up since ${out.since.toISOString().slice(11, 16)} UTC ("max usage reached") - ` +
        "Helius calls stand down 15 minutes at a time until the plan is topped up or autoscaling is on",
      side: true,
    },
  ];
}

/** After this long with no launch from PumpPortal's stream, while launches are found elsewhere, it is down. */
export const PUMPPORTAL_QUIET_MS = 5 * 60_000;

/**
 * PumpPortal's stream gone quiet (program audit 2026-11-28, FD-5). It reconnects by itself (90 s
 * idle, back-off to 5 minutes) and until now only logged: discovery carries on from Jupiter's
 * poller and Pump.fun's list, so no flow reads zero, while every new launch arrives without the
 * stream's first-seconds inputs and its Mayhem flag (MAYHEM_FROM_PUMPPORTAL). `block` is the scan
 * heartbeat's `pumpPortal` (PumpPortalStream.health) and `discovered` the coins first seen in the
 * discovery flow's window: with none found anywhere, a quiet stream is a quiet market or another
 * notice's. Trades are not judged: on a key without funds PumpPortal sends none (tradesRefused),
 * which is how production runs. Notify-only.
 */
export function findPumpPortalProblems(block: Record<string, unknown> | null, discovered: number): Problem[] {
  const age = block?.launchAgeSec;
  if (typeof age !== "number" || !(age * 1000 >= PUMPPORTAL_QUIET_MS) || discovered <= 0) return [];
  // How the connections have ended since boot, so the notice says whether PumpPortal is closing
  // us (and with what code) or sending nothing on an open socket (2026-12-05).
  const n = (k: string) => (typeof block?.[k] === "number" ? (block[k] as number) : null);
  const closes = n("serverCloses");
  const idle = n("idleDrops");
  const code = n("lastCloseCode");
  const why =
    closes !== null && idle !== null
      ? `; since boot ${closes} closed by the server${code ? ` (last code ${code})` : ""}, ${idle} dropped as silent`
      : "";
  return [
    {
      key: "pumpportal",
      text:
        `PumpPortal stream: no launch for ${formatAge(age * 1000)} ` +
        `(${block?.connected === 1 ? "connected" : "disconnected"}${why}) while ${discovered} coins were found ` +
        "elsewhere - new launches are missing the stream's first-seconds inputs and its Mayhem flag",
      side: true,
    },
  ];
}

/** One reading of SOL's dollar price: the one the worker prices with, and an independent one. */
export interface SolPriceReading {
  at: number;
  /** DexScreener's wrapped-SOL price, what the worker uses; null when the read failed. */
  ours: number | null;
  /** Coinbase's newest SOL-USD minute close; null when the read failed. */
  other: number | null;
}

/** How often the two prices are read: one cached DexScreener lookup and one keyless Coinbase call. */
export const SOL_PRICE_CHECK_EVERY_MS = 5 * 60_000;
/** The two prices this far apart, two readings running, is a wrong price. They usually agree within 0.5%. */
export const SOL_PRICE_MAX_DIFF = 0.03;
/** Our price the same to the last digit for this long while the other moved is a frozen price. */
export const SOL_PRICE_FROZEN_MS = 10 * 60_000;
/** The other source has to have moved this much for "frozen" to mean anything. */
const SOL_PRICE_MOVED = 0.001;
/** Readings kept: enough to span SOL_PRICE_FROZEN_MS with one to spare. */
const SOL_PRICE_READINGS_KEPT = 4;

type BothPrices = { at: number; ours: number; other: number };

/**
 * SOL's dollar price wrong or frozen (program audit 2026-11-28, FD-6). The worker had one source
 * for it, DexScreener's wrapped-SOL price, tested only for being above zero, and it prices every
 * bonding-curve coin in dollars: the 5k to 1M band, the candles and the labels' curve scale. A
 * constant error cancels in a 2x label, which is a ratio; a step inside a window or a price that
 * stops while SOL moves does not. `readings` are oldest first. Notify-only: nothing restarts for it.
 */
export function findSolPriceProblems(readings: readonly SolPriceReading[]): Problem[] {
  const read = (r: SolPriceReading | undefined): BothPrices | null =>
    r && r.ours !== null && r.other !== null ? { at: r.at, ours: r.ours, other: r.other } : null;
  const last = read(readings[readings.length - 1]);
  if (!last) return [];
  const problems: Problem[] = [];
  const apart = (r: BothPrices) => Math.abs(r.ours / r.other - 1) > SOL_PRICE_MAX_DIFF;
  // The newest two readings, both read and both apart: one bad print says nothing.
  const previous = read(readings[readings.length - 2]);
  if (previous && apart(previous) && apart(last)) {
    problems.push({
      key: "sol-price",
      text:
        `SOL price: the worker's (DexScreener) is $${last.ours.toFixed(2)} and Coinbase's $${last.other.toFixed(2)}, ` +
        `${Math.round(Math.abs(last.ours / last.other - 1) * 100)}% apart for two readings - ` +
        "curve coins' dollar market caps and the band are off by that much",
      side: true,
    });
  }
  // Frozen: every reading back to SOL_PRICE_FROZEN_MS ago carries the same price of ours.
  let first = last;
  for (let i = readings.length - 2; i >= 0; i -= 1) {
    const r = read(readings[i]);
    if (!r || r.ours !== last.ours) break;
    first = r;
  }
  if (last.at - first.at >= SOL_PRICE_FROZEN_MS && Math.abs(last.other / first.other - 1) > SOL_PRICE_MOVED) {
    problems.push({
      key: "sol-price-frozen",
      text:
        `SOL price: the worker's (DexScreener) has stood at $${last.ours.toFixed(2)} for ` +
        `${formatAge(last.at - first.at)} while Coinbase's moved from $${first.other.toFixed(2)} to ` +
        `$${last.other.toFixed(2)} - curve coins are being priced on a stale SOL price`,
      side: true,
    });
  }
  return problems;
}

/** The process clock and the database's this far apart is a notice. */
export const CLOCK_SKEW_ALERT_MS = 5_000;

/**
 * This process's clock against the database's (FD-6). Windows, ages and "the last 15 minutes" are
 * all cut with the process clock against rows the database stamped; nothing compared the two.
 * `skewMs` is ours minus the database's.
 */
export function findClockProblems(skewMs: number | null): Problem[] {
  if (skewMs === null || Math.abs(skewMs) < CLOCK_SKEW_ALERT_MS) return [];
  return [
    {
      key: "clock",
      text:
        `Clock: the scanner's is ${Math.round(Math.abs(skewMs) / 1000)} s ${skewMs > 0 ? "ahead of" : "behind"} ` +
        "the database's - windows and ages are cut that far off",
      side: true,
    },
  ];
}

/** Helius's requests and failed requests over one stretch of ApiUsage, every process together. */
export interface ProviderErrorWindow {
  requests: number;
  errors: number;
}

/** Each half of the last hour is judged on its own: both over the line is "two checks running". */
export const HELIUS_ERROR_WINDOW_MS = 30 * 60_000;
/** Fewer requests than this in a half hour is too few to call a rate (the scanner alone makes thousands). */
export const HELIUS_ERROR_MIN_REQUESTS = 500;
/** The failed share that notifies. The usual day is under 0.1% (40 in 200,267 on 2026-11-27). */
export const HELIUS_ERROR_SHARE = 0.05;

/**
 * Helius failing a share of its calls (program audit 2026-11-28, FD-7). Slow answers were watched
 * (the three latency medians) and credits running out were; a Helius answering fast but refusing 5
 * to 10% of calls was on no rule. A batch retries once, so few readings are lost outright, but a
 * failed wallet read holds a curated decision for a cycle, and nothing said decisions were waiting
 * on failed reads. `windows` are the last two half hours, the older first; both must be over the
 * line, so one bad minute says nothing. Notify-only: a restart does not mend Helius.
 */
export function findHeliusErrorProblems(windows: readonly ProviderErrorWindow[]): Problem[] {
  if (windows.length < 2) return [];
  const over = (w: ProviderErrorWindow) =>
    w.requests >= HELIUS_ERROR_MIN_REQUESTS && w.errors / w.requests >= HELIUS_ERROR_SHARE;
  if (!windows.every(over)) return [];
  const last = windows[windows.length - 1]!;
  return [
    {
      key: "helius-errors",
      text:
        `Helius failed ${Math.round((last.errors / last.requests) * 100)}% of requests in the last 30 minutes ` +
        `(${last.errors.toLocaleString("en-US")} of ${last.requests.toLocaleString("en-US")}) and was over ` +
        `${Math.round(HELIUS_ERROR_SHARE * 100)}% in the 30 before - wallet and holder reads are failing, so ` +
        "decisions wait on them; look at Helius's status",
      side: true,
    },
  ];
}

/**
 * How long after a Helius stand-down a quiet flow is still put down to it, at the least: a flow is
 * judged over its own window (FLOW_WINDOWS_MINUTES), so one whose window reaches back into the
 * outage is the outage's for that long.
 */
export const CREDITS_OUT_FLOW_GRACE_MS = 15 * 60_000;
const CREDITS_OUT_FLOW_NOTE = " - Helius credits exhausted";

/**
 * Pure: the quiet flows a Helius credits outage explains, made notify-only (`side`). While credits
 * are out the screen fails closed on every new coin, so decisions and model alerts read zero; that
 * counted as a stall, and the watcher put up "part of the scanner has stalled" and restarted the
 * scanner, which mends nothing (audit 2026-10-22, H4). `outAt(t)` says whether credits were out at
 * any time after `t` (heliusCreditsOut(t) !== null).
 */
export function creditsOutFlows(problems: Problem[], outAt: (t: number) => boolean, now: number): Problem[] {
  const windows = FLOW_WINDOWS_MINUTES as Record<string, number>;
  return problems.map((p) => {
    const window = windows[p.key];
    // A TokenSage flow at zero with nothing answered is the outage's too: with the screen failing
    // closed the scanner asks TokenSage for nothing, so "look at TokenSage" would point the wrong way.
    const quietTokenSage = p.side === true && p.text.endsWith(TOKENSAGE_QUIET_NOTE);
    if (window === undefined || (p.side && !quietTokenSage)) return p;
    if (!outAt(now - Math.max(CREDITS_OUT_FLOW_GRACE_MS, window * 60_000))) return p;
    const text = quietTokenSage ? p.text.slice(0, -TOKENSAGE_QUIET_NOTE.length) : p.text;
    return { ...p, text: `${text}${CREDITS_OUT_FLOW_NOTE}`, side: true, creditsOut: true };
  });
}

/** What the trade canary's own heartbeat says (tradeCanaryJob.ts). */
export interface CanaryCheck {
  lastRunAt: Date | null;
  /** Failed runs in a row, as the canary counted them (its meta.consecutiveFailures). */
  consecutiveFailures: number;
  lastError: string | null;
}

/** The canary is told about after this many failed runs in a row: one slow answer is not a page. */
export const CANARY_ALERT_AFTER_FAILURES = 2;
/**
 * The canary is quiet after this long without a run: three of its intervals, and never under the
 * 25 minutes that were five of its old 5-minute intervals. Scaled to TRADE_CANARY_INTERVAL_MINUTES
 * (user ask 2026-10-23: API audit bundle): a fixed 25 minutes would call a healthy 15-minute
 * canary that is one run late "no run".
 */
export function canaryQuietMs(intervalMinutes: number): number {
  return Math.max(25 * 60_000, 3 * intervalMinutes * 60_000);
}

/**
 * Pure: the trade canary failing run after run, or no longer running. One key for both, so the
 * admins hear once when it starts and once when it clears. A canary that never ran (switched off,
 * or not deployed here) is not judged.
 */
export function findCanaryProblems(c: CanaryCheck | null, now: number, intervalMinutes: number): Problem[] {
  if (!c || c.lastRunAt === null) return [];
  const since = now - c.lastRunAt.getTime();
  if (since > canaryQuietMs(intervalMinutes)) {
    return [
      {
        key: "trade-canary",
        text: `Pro trade canary: no run for ${formatAge(since)}`,
        side: true,
        trading: true,
      },
    ];
  }
  if (c.consecutiveFailures < CANARY_ALERT_AFTER_FAILURES) return [];
  const error = (c.lastError?.split("\n")[0] ?? "").replace(/^trade canary: /, "").slice(0, 300);
  return [
    {
      key: "trade-canary",
      text: `Pro trade canary: ${c.consecutiveFailures} runs failed in a row${error ? `: ${error}` : ""}`,
      side: true,
      trading: true,
    },
  ];
}

/** The window the Pro trades' outcomes are judged over, and the fewest trades worth judging. */
export const TRADE_OUTCOME_WINDOW_MINUTES = 30;
export const TRADE_OUTCOME_MIN_TRADES = 5;
/** More than this share of the window's trades failed or expired is a problem. */
export const TRADE_OUTCOME_MAX_BAD_SHARE = 0.3;

/** The Pro trades sent in the window (PlatformTrade.sentAt), and how many failed or expired. */
export interface TradeOutcomeCheck {
  total: number;
  failed: number;
  expired: number;
}

/**
 * Pure: too many of the window's Pro trades failed or expired. Trades still in flight count in
 * the total, so a burst of sends errs quiet, never loud.
 */
export function findTradeOutcomeProblems(t: TradeOutcomeCheck): Problem[] {
  if (t.total < TRADE_OUTCOME_MIN_TRADES) return [];
  const bad = t.failed + t.expired;
  if (bad / t.total <= TRADE_OUTCOME_MAX_BAD_SHARE) return [];
  return [
    {
      key: "trade-outcomes",
      text:
        `Pro trades: ${bad} of ${t.total} in the last ${TRADE_OUTCOME_WINDOW_MINUTES} min failed or expired ` +
        `(${t.failed} failed, ${t.expired} expired)`,
      side: true,
      trading: true,
    },
  ];
}

/**
 * Alerts the Telegram dispatcher skipped because they were past MAX_ALERT_AGE_MS when their chat
 * came up (audit 2026-10-27, WB-12): until then nothing counted them, so a stalled chat lost
 * alerts unseen. The dispatcher's heartbeat carries `agedOutSinceBoot`; this keeps what it last
 * saw, and an episode open while new ones keep coming.
 */
export type AgedOutState = {
  /** agedOutSinceBoot as last read; a lower reading is a fresh process. */
  seen: number;
  /** The episode in progress: when it began, how many so far, and the last rise. */
  since: string | null;
  count: number;
  lastAt: string | null;
};

/** An episode ends after this long with none dropped: one notice for a stall, not one a minute. */
export const AGED_OUT_QUIET_MS = 30 * 60_000;

/** Pure: the state after reading `sinceBoot` (null: the heartbeat doesn't carry it), and its problem. */
export function findAgedOutProblems(
  prev: AgedOutState | null,
  sinceBoot: number | null,
  now: number,
): { state: AgedOutState | null; problems: Problem[] } {
  if (sinceBoot === null) return { state: prev, problems: [] };
  // The first reading is a baseline: what came before it is not known to be new.
  const added = prev === null ? 0 : sinceBoot < prev.seen ? sinceBoot : sinceBoot - prev.seen;
  const prevLast = prev?.lastAt ? Date.parse(prev.lastAt) : null;
  const episode =
    prev !== null && prev.since !== null && prevLast !== null && now - prevLast <= AGED_OUT_QUIET_MS
      ? prev
      : null;
  let state: AgedOutState;
  if (added > 0) {
    state = {
      seen: sinceBoot,
      since: episode?.since ?? new Date(now).toISOString(),
      count: (episode?.count ?? 0) + added,
      lastAt: new Date(now).toISOString(),
    };
  } else if (episode) {
    state = { ...episode, seen: sinceBoot };
  } else {
    state = { seen: sinceBoot, since: null, count: 0, lastAt: prev?.lastAt ?? null };
  }
  const { since, count } = state;
  if (since === null) return { state, problems: [] };
  return {
    state,
    problems: [
      {
        key: "telegram-aged-out",
        text: `Telegram alerts: ${count} dropped unsent since ${since.slice(11, 16)} UTC (over 15 min old when their chat came up)`,
        side: true,
      },
    ],
  };
}

/**
 * Linked chats the dispatcher switched off after a day of failed sends with nothing getting
 * through (TELEGRAM_MAX_FAILURES, dispatch.ts). Their owner hears nothing more and nothing else
 * said so, so one notice while any are off; it clears once each is switched back on (which resets
 * its failures) or unlinked. Read from the table, not the dispatcher's per-pass `disabled`, which
 * a once-a-minute watcher would mostly miss.
 */
export function findDisabledChatProblems(disabledChats: number): Problem[] {
  if (disabledChats <= 0) return [];
  return [
    {
      key: "telegram-disabled",
      text:
        `Telegram alerts: ${disabledChats} linked chat${disabledChats === 1 ? "" : "s"} switched off after a day ` +
        "of failed sends - the owner gets nothing until it is switched back on",
      side: true,
    },
  ];
}

/**
 * FDSA, the AI desk (fdsa/review.ts), reviews every curated alert while its desk row says running
 * and the scanner has it on (FDSA_ENABLED and an Anthropic key). On 2026-11-02 a render.yaml merge
 * re-applied `FDSA_ENABLED: "false"` over the dashboard's value and the desk went dark at 16:40 UTC
 * for the rest of the day with nothing saying so: FdsaReview is not a watched flow, and the desk's
 * `running` stayed true while nothing ran (full audit 2026-11-02, DB-4). Two notices, side-job
 * class (notify only; a restart would change nothing):
 *  - the desk is set to run but the scanner's heartbeat says FDSA is off (the env or the key);
 *  - the desk is set to run and the scanner does not say it is off, yet no review has been stored
 *    for FDSA_QUIET_MS while at least FDSA_QUIET_MIN_ALERTS curated alerts arrived (the budget cap,
 *    reviews held after errors, or a dead queue). With few alerts the quiet is the market's.
 *  - FDSA_DECIDE_FAIL_MIN or more of the decides stored in the last FDSA_DECIDE_FAIL_WINDOW_MS
 *    failed and they are at least half of them; the same for revisions. From 2026-11-05 01:08 UTC
 *    every decide failed on the Anthropic usage limit for three days (137 shortlisted coins went
 *    undecided) and neither notice above fired: the model-score screen kept storing a review every
 *    cycle and a failed decide is stored too, so the desk was never "quiet" (model system audit
 *    2026-11-07). The first rule asked for five decides with every one failed: at about 30 decides
 *    a day that is some four hours to the first notice, an outage that lets one call in ten through
 *    (a rate limit) never said anything, and failed revisions were not read at all (program audit
 *    2026-11-28, AI-6). One notice while the failures last; it clears once fewer than half of the
 *    window's calls failed.
 */
export const FDSA_QUIET_MS = 30 * 60_000;
export const FDSA_QUIET_MIN_ALERTS = 10;
export const FDSA_DECIDE_FAIL_WINDOW_MS = 6 * 3_600_000;
export const FDSA_DECIDE_FAIL_MIN = 3;

export interface FdsaCheck {
  /** FdsaDesk.running; null with no desk row (the desk was never set up: nothing to watch). */
  deskRunning: boolean | null;
  /** The scanner heartbeat's fdsa.enabled; null when the heartbeat carries none. */
  scannerEnabled: boolean | null;
  /** The newest FdsaReview's createdAt, or null when there is none. */
  lastReviewAt: Date | null;
  /** Curated alerts created in the last FDSA_QUIET_MS. */
  alertsInWindow: number;
  /** Decide reviews stored in the last FDSA_DECIDE_FAIL_WINDOW_MS, and how many of them carry an error. */
  decidesInWindow: number;
  decidesFailedInWindow: number;
  /** The newest failed decide's error, or null. Provider text: shown shortened, never acted on. */
  lastDecideError: string | null;
  /** The same three for revisions of an open position's plan. Absent reads as none. */
  revisesInWindow?: number;
  revisesFailedInWindow?: number;
  lastReviseError?: string | null;
}

/** Enough failed calls, and at least half of the window's: an outage, not the API's bad minute. */
function callsFailing(total: number, failed: number): boolean {
  return failed >= FDSA_DECIDE_FAIL_MIN && failed * 2 >= total;
}

/** Pure: see the note above. */
export function findFdsaProblems(c: FdsaCheck | null, now: number): Problem[] {
  if (!c || c.deskRunning !== true) return [];
  if (c.scannerEnabled === false) {
    return [
      {
        key: "fdsa-off",
        text:
          "FDSA: the desk is set to run but the scanner has it off (FDSA_ENABLED or the Anthropic key) - " +
          "no alert is reviewed or traded",
        side: true,
      },
    ];
  }
  const hours = Math.round(FDSA_DECIDE_FAIL_WINDOW_MS / 3_600_000);
  const why = (error: string | null | undefined) =>
    error === null || error === undefined ? "" : ` (last error: ${shortError(error)})`;
  const failing: Problem[] = [];
  if (callsFailing(c.decidesInWindow, c.decidesFailedInWindow)) {
    failing.push({
      key: "fdsa-decide-failing",
      text:
        `FDSA: ${c.decidesFailedInWindow} of ${c.decidesInWindow} decides in the last ${hours} h failed${why(c.lastDecideError)} - ` +
        "a failed decide leaves its shortlisted coin undecided and untraded; the Anthropic usage limit or key is the usual cause",
      side: true,
    });
  }
  const revises = c.revisesInWindow ?? 0;
  const revisesFailed = c.revisesFailedInWindow ?? 0;
  if (callsFailing(revises, revisesFailed)) {
    failing.push({
      key: "fdsa-revise-failing",
      text:
        `FDSA: ${revisesFailed} of ${revises} plan revisions in the last ${hours} h failed${why(c.lastReviseError)} - ` +
        "open positions keep the plan they were opened with",
      side: true,
    });
  }
  if (failing.length > 0) return failing;
  const quietMs = c.lastReviewAt === null ? Number.POSITIVE_INFINITY : now - c.lastReviewAt.getTime();
  if (quietMs < FDSA_QUIET_MS || c.alertsInWindow < FDSA_QUIET_MIN_ALERTS) return [];
  const since =
    c.lastReviewAt === null
      ? "never"
      : `${formatAge(quietMs)} (last ${c.lastReviewAt.toISOString().slice(11, 16)} UTC)`;
  return [
    {
      key: "fdsa-quiet",
      text:
        `FDSA: no review stored for ${since} while ${c.alertsInWindow} curated alerts arrived in the last ` +
        `${Math.round(FDSA_QUIET_MS / 60_000)} min - the daily budget cap, reviews held after errors, or a dead queue`,
      side: true,
    },
  ];
}

/** A provider error on one line, cut to 90 characters: it names the failure and nothing more. */
function shortError(error: string): string {
  const flat = error.replace(/\s+/g, " ").trim();
  return flat.length > 90 ? `${flat.slice(0, 90)}…` : flat;
}

/**
 * The scan cycle's time from its start to the contenders' decisions (audit 2026-10-27, DS-11): the
 * cycle went from about 6 s to a 28 s median between 2026-10-14 and 2026-10-27 with nothing saying
 * so, since every flow kept producing. The median of the last SCAN_LATENCY_SAMPLES completed cycles
 * past SCAN_LATENCY_ALERT_MS is told about, and clears once back under SCAN_LATENCY_CLEAR_MS, so a
 * median sitting on the line doesn't notify every few minutes. 35 s / 30 s at first, above
 * 2026-10-27's median (27.6 s, p75 34.9 s). Lowered on 2026-10-28 once the viewed-coin lookup
 * (#1137) and the pre-bond lookups (#1150) left the decision path: over 36 cycles after #1150 the
 * 10-cycle median ran 21.3-22.3 s (cycle p90 23.9 s), so 27 s still catches a return to 10-27's
 * 27.6 s and 24 s clears above today's median (notes/post-fix-eval-2026-10-28). Lower it again as
 * the cycle gets faster.
 */
export const SCAN_LATENCY_SAMPLES = 10;
export const SCAN_LATENCY_ALERT_MS = 27_000;
export const SCAN_LATENCY_CLEAR_MS = 24_000;

/**
 * The decisions made apart from the cycle's barrier, which the alarm above never saw: 79% of event
 * rows bank before it (DS-3's early decisions), and the entry fast path decides each crossing coin
 * on its own scan (entryFastPath.ts). Each gets its own window of per-cycle figures off the scan's
 * heartbeat (check-in 2026-10-29, B):
 * - the fast path's median crossing-to-decision time (entryFastPath.crossToDecisionMsMedian), 5.4-
 *   6.6 s a cycle on 2026-10-29 against a 2-3 s design target, one coin at 32 s. 12 s is twice
 *   that day's; 9 s clears above it.
 * - the median early-decided coin's time from the cycle's start (earlyDecisions.msMedian), new on
 *   the heartbeat with this alarm, so its line is set under the barrier's own (22 s on 2026-10-29,
 *   and an early decision is never later than the barrier): 20 s warns, 17 s clears. Tune both
 *   once a few days of figures are on /health/worker.
 * A cycle with no such decision adds no sample, so a quiet hour keeps the window it had.
 */
export const FAST_PATH_LATENCY_ALERT_MS = 12_000;
export const FAST_PATH_LATENCY_CLEAR_MS = 9_000;
export const EARLY_DECISION_LATENCY_ALERT_MS = 20_000;
export const EARLY_DECISION_LATENCY_CLEAR_MS = 17_000;

export type ScanLatencyState = {
  /** The newest cycles' start-to-decided times, oldest first. */
  samples: number[];
  /** The newest cycles' fast-path median crossing-to-decision times, oldest first. */
  fastSamples: number[];
  /** The newest cycles' median start-to-early-decision times, oldest first. */
  earlySamples: number[];
  /** The scan run the newest sample came from (its lastRunAt), so a cycle is counted once. */
  lastRunAt: string | null;
};

/** One completed scan cycle's figures (readScanCycle); each null when the cycle had none. */
export type ScanCycleTimes = {
  runAt: Date;
  /** The cycle's `pumpPortal` block (PumpPortalStream.health), when the stream is on. */
  pumpPortal?: Record<string, unknown> | null;
  /** Start to the contenders decided (decidedMs). */
  ms: number | null;
  /** The fast path's median crossing-to-decision time since the last cycle. */
  fastMs?: number | null;
  /** The median early-decided coin's time from the cycle's start. */
  earlyMs?: number | null;
};

/**
 * A completed cycle's start-to-contenders-decided time from its stage laps (scanJob.ts): every lap
 * up to and including "contenders"; the emission and the rest of the band run after it. Null when
 * the cycle never reached its contenders.
 */
export function decidedMs(stagesMs: unknown): number | null {
  if (typeof stagesMs !== "object" || stagesMs === null || Array.isArray(stagesMs)) return null;
  const laps = stagesMs as Record<string, unknown>;
  if (typeof laps.contenders !== "number") return null;
  let total = 0;
  for (const [stage, ms] of Object.entries(laps)) {
    if (stage !== "curated" && stage !== "candidates" && typeof ms === "number") total += ms;
  }
  return total;
}

function middle(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** `samples` with `ms` added when it is a figure, keeping the newest SCAN_LATENCY_SAMPLES. */
function withSample(samples: number[], ms: number | null | undefined): number[] {
  return typeof ms === "number" && Number.isFinite(ms)
    ? [...samples, ms].slice(-SCAN_LATENCY_SAMPLES)
    : samples;
}

/** The window's median past its line (the clear line while it was flagged), or null. */
function slowMedian(samples: number[], alertMs: number, clearMs: number, wasFlagged: boolean): number | null {
  if (samples.length < SCAN_LATENCY_SAMPLES) return null;
  const p50 = middle(samples);
  return p50 > (wasFlagged ? clearMs : alertMs) ? p50 : null;
}

/**
 * Pure: the samples after one more completed cycle (or none new), and the problems, if any.
 * `flagged` is the problem keys the last run had up.
 */
export function findScanLatencyProblems(
  prev: ScanLatencyState | null,
  cycle: ScanCycleTimes | null,
  flagged: ReadonlySet<string>,
): { state: ScanLatencyState; problems: Problem[] } {
  let state = prev ?? { samples: [], fastSamples: [], earlySamples: [], lastRunAt: null };
  if (cycle !== null && cycle.runAt.toISOString() !== state.lastRunAt) {
    state = {
      samples: withSample(state.samples, cycle.ms),
      fastSamples: withSample(state.fastSamples, cycle.fastMs),
      earlySamples: withSample(state.earlySamples, cycle.earlyMs),
      lastRunAt: cycle.runAt.toISOString(),
    };
  }
  const problems: Problem[] = [];
  const seconds = (ms: number) => (ms / 1000).toFixed(1);
  const cycleP50 = slowMedian(
    state.samples,
    SCAN_LATENCY_ALERT_MS,
    SCAN_LATENCY_CLEAR_MS,
    flagged.has("scan-latency"),
  );
  if (cycleP50 !== null) {
    problems.push({
      key: "scan-latency",
      text:
        `Scan cycle: ${seconds(cycleP50)} s from start to contenders decided at the median of the last ` +
        `${SCAN_LATENCY_SAMPLES} cycles (warns past ${SCAN_LATENCY_ALERT_MS / 1000} s) - see the scan's stagesMs on /health/worker`,
      side: true,
    });
  }
  const fastP50 = slowMedian(
    state.fastSamples,
    FAST_PATH_LATENCY_ALERT_MS,
    FAST_PATH_LATENCY_CLEAR_MS,
    flagged.has("fast-path-latency"),
  );
  if (fastP50 !== null) {
    problems.push({
      key: "fast-path-latency",
      text:
        `Entry fast path: ${seconds(fastP50)} s from a coin crossing to its decision at the median of the last ` +
        `${SCAN_LATENCY_SAMPLES} cycles with one (warns past ${FAST_PATH_LATENCY_ALERT_MS / 1000} s) - see the scan's entryFastPath on /health/worker`,
      side: true,
    });
  }
  const earlyP50 = slowMedian(
    state.earlySamples,
    EARLY_DECISION_LATENCY_ALERT_MS,
    EARLY_DECISION_LATENCY_CLEAR_MS,
    flagged.has("early-decision-latency"),
  );
  if (earlyP50 !== null) {
    problems.push({
      key: "early-decision-latency",
      text:
        `Early decisions: ${seconds(earlyP50)} s from the cycle's start to a coin decided early at the median of the last ` +
        `${SCAN_LATENCY_SAMPLES} cycles with one (warns past ${EARLY_DECISION_LATENCY_ALERT_MS / 1000} s) - see the scan's earlyDecisions on /health/worker`,
      side: true,
    });
  }
  return { state, problems };
}

/**
 * curator-training's deadline (deadlineMinutes in apps/worker/src/index.ts): a run still going then
 * exits the trainer, and the cut run is redone and can be cut again.
 */
export const TRAINING_DEADLINE_MINUTES = 240;
/** A run that takes this share of the deadline is told about while there is still time to act. */
export const TRAINING_DEADLINE_WARN_SHARE = 0.75;

/** The newest completed training run, kept here because a cut run's heartbeat replaces its meta. */
export type TrainingRunState = {
  lastCompletedAt: string | null;
  lastCompletedMs: number | null;
};

/**
 * Pure: training's run time against its deadline (audit 2026-10-27, DB-2: 129 minutes on
 * 2026-10-27 and growing about 530 s a day, so its runs reach the 240-minute deadline around
 * 2026-11-09). One key for both a completed run that took TRAINING_DEADLINE_WARN_SHARE of it and a
 * run in flight that has, so the admins hear once while runs stay long.
 */
export function findTrainingRunProblems(
  prev: TrainingRunState | null,
  check: {
    lastSuccessAt: Date | null;
    lastRunAt: Date | null;
    durationMs: number | null;
    runningSince: Date | null;
  },
  now: number,
): { state: TrainingRunState; problems: Problem[] } {
  let state = prev ?? { lastCompletedAt: null, lastCompletedMs: null };
  const completed =
    check.lastSuccessAt !== null &&
    check.lastRunAt !== null &&
    check.lastSuccessAt.getTime() >= check.lastRunAt.getTime() &&
    check.durationMs !== null &&
    check.runningSince === null;
  if (completed) {
    state = { lastCompletedAt: check.lastSuccessAt!.toISOString(), lastCompletedMs: check.durationMs };
  }
  const deadlineMs = TRAINING_DEADLINE_MINUTES * 60_000;
  const warnMs = deadlineMs * TRAINING_DEADLINE_WARN_SHARE;
  const runningMs = check.runningSince === null ? null : now - check.runningSince.getTime();
  const mins = (ms: number) => Math.round(ms / 60_000);
  const pct = (ms: number) => Math.round((ms / deadlineMs) * 100);
  let text: string | null = null;
  if (runningMs !== null && runningMs >= warnMs) {
    text = `Trainer job curator-training: a run has been going ${mins(runningMs)} min, ${pct(runningMs)}% of its ${TRAINING_DEADLINE_MINUTES}-min deadline`;
  } else if (state.lastCompletedMs !== null && state.lastCompletedMs >= warnMs) {
    text = `Trainer job curator-training: the last completed run took ${mins(state.lastCompletedMs)} min, ${pct(state.lastCompletedMs)}% of its ${TRAINING_DEADLINE_MINUTES}-min deadline - a run past it is cut and redone`;
  }
  return { state, problems: text === null ? [] : [{ key: "slow:curator-training", text, trainer: true }] };
}

/** pg_database_size, in bytes; null when the read fails (the other checks still run). */
async function databaseBytes(): Promise<number | null> {
  try {
    const [row] = await prisma.$queryRaw<{ bytes: bigint }[]>`
      SELECT pg_database_size(current_database()) AS bytes`;
    return row ? Number(row.bytes) : null;
  } catch (err) {
    logger.warn("database size not read", { error: String(err) });
    return null;
  }
}

/** This process's clock minus the database's, in ms, taken at the middle of the read; null when it fails. */
async function readClockSkewMs(): Promise<number | null> {
  try {
    // The real clock, not the run's `now`: it is the clock itself being checked.
    const before = Date.now();
    const [row] = await prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const after = Date.now();
    return row ? (before + after) / 2 - row.now.getTime() : null;
  } catch (err) {
    logger.warn("database clock not read", { error: String(err) });
    return null;
  }
}

/** The SOL price readings of this process, oldest first, and when the last was taken. */
let solReadings: SolPriceReading[] = [];
let solReadAt = 0;

/** Test hook. */
export function resetSolPriceReadings(): void {
  solReadings = [];
  solReadAt = 0;
}

/** Takes a SOL price reading when one is due and returns those held. Never rejects. */
async function solPriceReadings(
  read: PipelineWatchDeps["solPrices"],
  now: number,
): Promise<SolPriceReading[]> {
  if (!read) return [];
  if (now - solReadAt >= SOL_PRICE_CHECK_EVERY_MS || now < solReadAt) {
    solReadAt = now;
    try {
      const { ours, other } = await read();
      solReadings = [...solReadings, { at: now, ours, other }].slice(-SOL_PRICE_READINGS_KEPT);
    } catch (err) {
      logger.warn("SOL prices not read", { error: String(err) });
    }
  }
  return solReadings;
}

/** Helius's requests and errors in the last two half hours, the older first (findHeliusErrorProblems). */
async function readHeliusErrorWindows(now: number): Promise<ProviderErrorWindow[]> {
  const mid = new Date(now - HELIUS_ERROR_WINDOW_MS);
  const rows = await prisma.$queryRaw<{ recent: boolean; requests: bigint | null; errors: bigint | null }[]>`
    SELECT "bucket" >= ${mid} AS recent, SUM("requests") AS requests, SUM("errors") AS errors
    FROM "ApiUsage"
    WHERE "provider" = 'helius' AND "bucket" >= ${new Date(now - 2 * HELIUS_ERROR_WINDOW_MS)} AND "bucket" < ${new Date(now)}
    GROUP BY 1`;
  const of = (recent: boolean) => {
    const row = rows.find((r) => r.recent === recent);
    return { requests: Number(row?.requests ?? 0), errors: Number(row?.errors ?? 0) };
  };
  return [of(false), of(true)];
}

async function countFlows(now: number): Promise<FlowCheck[]> {
  const DAY = 24 * 3_600_000;
  const out: FlowCheck[] = [];
  for (const key of Object.keys(FLOW_WINDOWS_MINUTES) as (keyof typeof FLOW_WINDOWS_MINUTES)[]) {
    const windowMinutes = FLOW_WINDOWS_MINUTES[key];
    const start = new Date(now - windowMinutes * 60_000);
    const dayStart = new Date(start.getTime() - DAY);
    const count = (from: Date, to: Date): Promise<number> => {
      switch (key) {
        case "discovery":
          return prisma.token.count({ where: { firstSeenAt: { gte: from, lt: to } } });
        case "decisions":
          return prisma.candidateOutcome.count({
            where: { sampleKind: "event", anchorAt: { gte: from, lt: to } },
          });
        case "tokensage":
          // Failed answers are stored with checkedAt too. Counted, they kept this flow "flowing"
          // from 2026-11-09 17:30 UTC for 2.5 days while TokenSage failed every read (its HTTP
          // pool wedged) and the ns* inputs fell from ~48% of rows to ~1%.
          return prisma.tokenNarrative.count({
            where: { checkedAt: { gte: from, lt: to }, status: { not: "failed" } },
          });
        case "modelAlerts":
          return prisma.curatedAlert.count({ where: { createdAt: { gte: from, lt: to } } });
      }
    };
    const [recent, baseline, dayAgo, failed] = await Promise.all([
      count(start, new Date(now)),
      count(dayStart, start),
      count(dayStart, new Date(now - DAY)),
      key === "tokensage"
        ? prisma.tokenNarrative.count({
            where: { checkedAt: { gte: start, lt: new Date(now) }, status: "failed" },
          })
        : Promise.resolve(undefined),
    ]);
    out.push({
      key,
      label: FLOW_LABELS[key],
      windowMinutes,
      recent,
      baseline,
      dayAgo,
      ...(failed !== undefined ? { failed } : {}),
    });
  }
  return out;
}

async function readJobs(jobs: HeartbeatJob[]): Promise<JobCheck[]> {
  const rows = await prisma.systemHeartbeat.findMany({ where: { job: { in: jobs } } });
  return jobs.map((job) => {
    const row = rows.find((r) => r.job === job);
    const meta = (row?.meta ?? null) as Record<string, unknown> | null;
    const interval = meta && typeof meta.intervalMs === "number" ? meta.intervalMs : null;
    return {
      job,
      lastRunAt: row?.lastRunAt ?? null,
      lastSuccessAt: row?.lastSuccessAt ?? null,
      lastError: row?.lastError ?? null,
      intervalMs: interval,
      runningSince: runningSinceFrom(row?.meta, row?.lastRunAt),
    };
  });
}

/** How long after its start a lock-guarded run must be lockless to count as lost (see health.ts). */
const LOST_RUN_GRACE_MS = 2 * 60_000;

async function readTrainerJobs(now: number): Promise<TrainerJobCheck[]> {
  const [rows, held] = await Promise.all([
    prisma.systemHeartbeat.findMany({ where: { job: { in: TRAINER_JOBS } } }),
    heldJobLocks(),
  ]);
  return TRAINER_JOBS.map((job) => {
    const row = rows.find((r) => r.job === job);
    const meta = (row?.meta ?? null) as Record<string, unknown> | null;
    const num = (k: string) => (meta && typeof meta[k] === "number" ? (meta[k] as number) : null);
    const str = (k: string) =>
      meta && typeof meta[k] === "string" && meta[k] !== "" ? (meta[k] as string) : null;
    const since = runningSinceFrom(row?.meta, row?.lastRunAt);
    const lost =
      held !== null &&
      since !== null &&
      JOB_LOCKED_JOBS.includes(job) &&
      now - since.getTime() > LOST_RUN_GRACE_MS &&
      !held.has(job) &&
      // Still going after its lock's connection dropped (jobLock.ts): not lost.
      !lockLostDuringRun(row?.meta, since);
    return {
      lostRunSince: lost ? since : null,
      durationMs: num("durationMs"),
      runningSince: since,
      job,
      lastRunAt: row?.lastRunAt ?? null,
      lastSuccessAt: row?.lastSuccessAt ?? null,
      lastError: row?.lastError ?? null,
      intervalMs: num("intervalMs"),
      dailyAtHourUtc: num("dailyAtHourUtc"),
      failedStages: str("failedStages"),
      alarms: str("alarms"),
      heldBack: str("heldBack"),
      shareAlarms: str("shareAlarms"),
    };
  });
}

async function readCanary(): Promise<CanaryCheck | null> {
  const row = await prisma.systemHeartbeat.findUnique({ where: { job: "trade-canary" } });
  if (!row) return null;
  const meta = (row.meta ?? null) as Record<string, unknown> | null;
  const n = meta?.consecutiveFailures;
  return {
    lastRunAt: row.lastRunAt,
    // A failed run that left no count of its own still counts as one.
    consecutiveFailures:
      typeof n === "number" ? n : row.lastSuccessAt && row.lastSuccessAt >= row.lastRunAt ? 0 : 1,
    lastError: row.lastError,
  };
}

async function countTradeOutcomes(now: number): Promise<TradeOutcomeCheck> {
  const rows = await prisma.platformTrade.groupBy({
    by: ["status"],
    where: { sentAt: { gte: new Date(now - TRADE_OUTCOME_WINDOW_MINUTES * 60_000) } },
    _count: { _all: true },
  });
  const of = (status: string) => rows.find((r) => r.status === status)?._count._all ?? 0;
  return { total: rows.reduce((n, r) => n + r._count._all, 0), failed: of("failed"), expired: of("expired") };
}

/**
 * The scan's newest completed cycle's figures: its start-to-decided time (decidedMs), the fast
 * path's crossing-to-decision median and the early decisions' median, or null.
 */
async function readScanCycle(): Promise<ScanCycleTimes | null> {
  const row = await prisma.systemHeartbeat.findUnique({ where: { job: "scan" } });
  // A failed cycle's laps stop where it failed.
  if (!row || !row.lastSuccessAt || row.lastSuccessAt.getTime() < row.lastRunAt.getTime()) return null;
  const meta = row.meta as Record<string, unknown> | null;
  const figure = (key: string, field: string) => {
    const o = meta?.[key];
    const v = typeof o === "object" && o !== null ? (o as Record<string, unknown>)[field] : undefined;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  return {
    runAt: row.lastRunAt,
    ms: decidedMs(meta?.stagesMs),
    fastMs: figure("entryFastPath", "crossToDecisionMsMedian"),
    earlyMs: figure("earlyDecisions", "msMedian"),
    pumpPortal: objectField(meta, "pumpPortal"),
  };
}

/** The Telegram dispatcher's count of alerts it skipped as too old since its process booted, or null. */
async function readAgedOutSinceBoot(): Promise<number | null> {
  const row = await prisma.systemHeartbeat.findUnique({ where: { job: "telegram-dispatch" } });
  const n = (row?.meta as Record<string, unknown> | null)?.agedOutSinceBoot;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** The desk's running flag, the scanner's view of FDSA, the newest review and the alerts since (findFdsaProblems). */
async function readFdsaCheck(now: number): Promise<FdsaCheck | null> {
  const desk = await prisma.fdsaDesk.findUnique({ where: { id: "fdsa" }, select: { running: true } });
  if (!desk) return null;
  const [scan, last, alertsInWindow, decides] = await Promise.all([
    prisma.systemHeartbeat.findUnique({ where: { job: "scan" }, select: { meta: true } }),
    prisma.fdsaReview.findFirst({ orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.curatedAlert.count({ where: { createdAt: { gte: new Date(now - FDSA_QUIET_MS) } } }),
    prisma.fdsaReview.findMany({
      where: {
        stage: { in: ["decide", "revise"] },
        createdAt: { gte: new Date(now - FDSA_DECIDE_FAIL_WINDOW_MS) },
      },
      orderBy: { createdAt: "desc" },
      select: { stage: true, error: true },
    }),
  ]);
  const fdsa = objectField((scan?.meta ?? null) as Record<string, unknown> | null, "fdsa");
  const isFailed = (d: { error: string | null }) => d.error !== null && d.error !== "";
  const decideRows = decides.filter((d) => d.stage === "decide");
  const reviseRows = decides.filter((d) => d.stage === "revise");
  const failed = decideRows.filter(isFailed);
  const failedRevises = reviseRows.filter(isFailed);
  return {
    deskRunning: desk.running,
    scannerEnabled: typeof fdsa?.enabled === "boolean" ? fdsa.enabled : null,
    lastReviewAt: last?.createdAt ?? null,
    alertsInWindow,
    decidesInWindow: decideRows.length,
    decidesFailedInWindow: failed.length,
    lastDecideError: failed[0]?.error ?? null,
    revisesInWindow: reviseRows.length,
    revisesFailedInWindow: failedRevises.length,
    lastReviseError: failedRevises[0]?.error ?? null,
  };
}

/**
 * A hold this long or longer is told at once. Telegram's own short waits (a few seconds) pass
 * unnoticed; one of minutes is the evening stall, and an alert held past MAX_ALERT_AGE_MS (15 min)
 * is dropped unsent, so this is the warning before that, not after (check-in 2026-10-29).
 */
export const TELEGRAM_HOLD_ALERT_MS = 2 * 60_000;

/**
 * Pure: linked chats Telegram is holding (TelegramChat.holdUntil, a 429's retry_after) for
 * TELEGRAM_HOLD_ALERT_MS or more. Notify-only: nothing here restarts.
 */
export function findTelegramHoldProblems(held: { kind: string; holdUntil: Date }[], now: number): Problem[] {
  const long = held.filter((c) => c.holdUntil.getTime() - now >= TELEGRAM_HOLD_ALERT_MS);
  if (long.length === 0) return [];
  const longest = long.reduce((a, b) => (b.holdUntil > a.holdUntil ? b : a));
  const mins = Math.ceil((longest.holdUntil.getTime() - now) / 60_000);
  const who = long.length === 1 ? `a linked ${longest.kind}` : `${long.length} linked chats`;
  return [
    {
      key: "telegram-held",
      text:
        `Telegram alerts: Telegram is holding ${who} for ${mins} more min (rate limit, until ` +
        `${longest.holdUntil.toISOString().slice(11, 16)} UTC); alerts over 15 min old by then are dropped`,
      side: true,
    },
  ];
}

/** Enabled chats with a Telegram hold still running. */
function heldChats(now: number): Promise<{ kind: string; holdUntil: Date }[]> {
  return prisma.telegramChat
    .findMany({
      where: { enabled: true, revokedAt: null, holdUntil: { gt: new Date(now) } },
      select: { kind: true, holdUntil: true },
    })
    .then((rows) => rows.flatMap((r) => (r.holdUntil ? [{ kind: r.kind, holdUntil: r.holdUntil }] : [])));
}

/** Linked chats the dispatcher switched off for failing (see findDisabledChatProblems). */
function countDisabledChats(): Promise<number> {
  return prisma.telegramChat.count({
    where: { enabled: false, revokedAt: null, failures: { gte: TELEGRAM_MAX_FAILURES } },
  });
}

function oldestChatCursor(): Promise<{ sentThrough: Date; holdUntil: Date | null } | null> {
  return prisma.telegramChat.findFirst({
    where: { enabled: true, revokedAt: null },
    orderBy: { sentThrough: "asc" },
    select: { sentThrough: true, holdUntil: true },
  });
}

/** What the last run left on this job's own heartbeat: the stall in progress and the restart state. */
interface WatchState {
  keys: Set<string>;
  /** When the unbroken stall in progress began. */
  stalledSince: number | null;
  /** 0 none, 1 the 5-minute warning is up, 2 the 1-minute warning is up (restart due), -1 restart capped. */
  warned: number;
  lastRestartAt: number | null;
  /** The Helius plan's cycle so far (heliusBudget.ts); null with the alarm off. */
  heliusPlan: HeliusPlanState | null;
  /** Helius spend against the usual day (heliusBudget.ts checkHeliusBurn); null before its first read. */
  heliusBurn: HeliusBurnState | null;
  /** What the alarms below carry from run to run; null before their first read. */
  agedOut: AgedOutState | null;
  scanLatency: ScanLatencyState | null;
  training: TrainingRunState | null;
  inputs: InputWatchState | null;
}

/** A field of the stored meta if it is an object, for the read* helpers to check. */
function objectField(meta: Record<string, unknown> | null, key: string): Record<string, unknown> | null {
  const v = meta?.[key];
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function readAgedOutState(m: Record<string, unknown> | null): AgedOutState | null {
  if (!m || typeof m.seen !== "number") return null;
  return {
    seen: m.seen,
    since: typeof m.since === "string" ? m.since : null,
    count: typeof m.count === "number" ? m.count : 0,
    lastAt: typeof m.lastAt === "string" ? m.lastAt : null,
  };
}

function readScanLatencyState(m: Record<string, unknown> | null): ScanLatencyState | null {
  if (!m || typeof m.samples !== "string") return null;
  // Heartbeat meta holds no arrays: each window is comma-separated milliseconds. The fast-path and
  // early windows are absent on a heartbeat written before they were kept.
  const list = (v: unknown) =>
    typeof v !== "string"
      ? []
      : v
          .split(",")
          .filter(Boolean)
          .map(Number)
          .filter((n) => Number.isFinite(n))
          .slice(-SCAN_LATENCY_SAMPLES);
  return {
    samples: list(m.samples),
    fastSamples: list(m.fastSamples),
    earlySamples: list(m.earlySamples),
    lastRunAt: typeof m.lastRunAt === "string" ? m.lastRunAt : null,
  };
}

function readTrainingRunState(m: Record<string, unknown> | null): TrainingRunState | null {
  if (!m) return null;
  return {
    lastCompletedAt: typeof m.lastCompletedAt === "string" ? m.lastCompletedAt : null,
    lastCompletedMs: typeof m.lastCompletedMs === "number" ? m.lastCompletedMs : null,
  };
}

async function previousState(): Promise<WatchState> {
  const row = await prisma.systemHeartbeat.findUnique({ where: { job: "pipeline-watch" } });
  const meta = (row?.meta ?? null) as Record<string, unknown> | null;
  const str = (k: string) => (meta && typeof meta[k] === "string" ? (meta[k] as string) : "");
  const time = (k: string) => {
    const t = Date.parse(str(k));
    return Number.isNaN(t) ? null : t;
  };
  return {
    keys: new Set(str("stalledKeys").split(",").filter(Boolean)),
    stalledSince: time("stalledSince"),
    warned: meta && typeof meta.warned === "number" ? meta.warned : 0,
    lastRestartAt: time("lastRestartAt"),
    heliusPlan: readPlanState(meta?.heliusPlan),
    heliusBurn: readBurnState(meta?.heliusBurn),
    agedOut: readAgedOutState(objectField(meta, "telegramAgedOut")),
    scanLatency: readScanLatencyState(objectField(meta, "scanLatency")),
    training: readTrainingRunState(objectField(meta, "training")),
    inputs: readInputWatchState(objectField(meta, "inputWatch")),
  };
}

/**
 * The admin wallets' own private Telegram chats (kind "private"): never a group or channel an
 * admin linked, whose other members shouldn't get operator notices (user decision 2026-10-08).
 */
async function adminChats(env: Env): Promise<bigint[]> {
  const admins = [...adminWalletSet(env)];
  if (admins.length === 0) return [];
  const chats = await prisma.telegramChat.findMany({
    where: { enabled: true, revokedAt: null, kind: "private", user: { walletAddress: { in: admins } } },
    select: { chatId: true },
  });
  return chats.map((c) => c.chatId);
}

export function notificationText(started: Problem[], cleared: string[], still: Problem[]): string {
  const lines: string[] = [];
  const stalled = started.filter((p) => !p.trainer && !p.capacity && !p.side);
  const side = started.filter((p) => p.side && !p.trading && !p.inputs);
  const inputs = started.filter((p) => p.inputs);
  const trading = started.filter((p) => p.trading);
  const trainer = started.filter((p) => p.trainer);
  const capacity = started.filter((p) => p.capacity);
  if (stalled.length > 0) {
    lines.push("<b>⚠️ TrenchScanner pipeline stalled</b>");
    for (const p of stalled) lines.push(`• ${escapeHtml(p.text)}`);
  }
  if (side.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("<b>⚠️ TrenchScanner scanner jobs need a look</b>");
    for (const p of side) lines.push(`• ${escapeHtml(p.text)}`);
  }
  if (trading.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("<b>⚠️ TrenchScanner Pro trading needs a look</b>");
    for (const p of trading) lines.push(`• ${escapeHtml(p.text)}`);
  }
  if (inputs.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("<b>⚠️ TrenchScanner model inputs went dead</b>");
    for (const p of inputs) lines.push(`• ${escapeHtml(p.text)}`);
  }
  if (trainer.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("<b>⚠️ TrenchScanner trainer needs a look</b>");
    for (const p of trainer) lines.push(`• ${escapeHtml(p.text)}`);
  }
  if (capacity.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("<b>⚠️ TrenchScanner database is filling up</b>");
    for (const p of capacity) lines.push(`• ${escapeHtml(p.text)}`);
  }
  if (cleared.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(`<b>✅ Flowing again:</b> ${escapeHtml(cleared.join(", "))}`);
  }
  const others = still.filter((p) => !started.some((s) => s.key === p.key));
  if (others.length > 0) {
    lines.push("");
    lines.push(`Still stalled: ${escapeHtml(others.map((p) => p.key).join(", "))}`);
  }
  return lines.join("\n");
}

/**
 * Self-healing (user decision 2026-10-08): a stall that lasts RESTART_AFTER_MS restarts the
 * scanner process, at most once per RESTART_MIN_GAP_MS. Today's stall was in-process state (a
 * request that never returned) that only a restart cleared. Visitors get a banner 5 minutes and
 * 1 minute before; the admins get a DM. A stall a restart doesn't clear (an upstream outage)
 * only notifies until the hour is up.
 */
export const RESTART_AFTER_MS = 10 * 60_000;
export const RESTART_MIN_GAP_MS = 60 * 60_000;
const FIRST_WARNING_AT_MS = RESTART_AFTER_MS - 5 * 60_000;
const LAST_WARNING_AT_MS = RESTART_AFTER_MS - 60_000;
const RESTART_DELAY_MS = 60_000;
/** Who the automatic banners are posted as, so ending them never ends an admin's own. */
export const WATCH_ANNOUNCER = "pipeline-watch";

export type RestartStep = "none" | "warn5" | "warn1" | "capped";

/** Pure: what to do about a stall `stallMs` old, given the warnings already up and the last restart. */
export function restartStep(
  stallMs: number | null,
  warned: number,
  lastRestartAt: number | null,
  now: number,
): RestartStep {
  if (stallMs === null || stallMs < FIRST_WARNING_AT_MS || warned === -1) return "none";
  // The restart is on its way (or the fresh process is still starting up).
  if (warned >= 2 && lastRestartAt !== null && now < lastRestartAt + 2 * 60_000) return "none";
  // Restarted within the hour (or the stall outlived the restart): notify, don't restart again.
  if (lastRestartAt !== null && now - lastRestartAt < RESTART_MIN_GAP_MS) return "capped";
  if (stallMs >= LAST_WARNING_AT_MS) return "warn1";
  return warned >= 1 ? "none" : "warn5";
}

/** The visitors' banner while a Helius credits outage holds alerts back: the cause, not a stall. */
export const CREDITS_OUT_BANNER =
  "Alerts are paused: Helius credits exhausted (our chain-data provider). They resume on their own once the plan is topped up.";

const BANNER: Record<"warn5" | "warn1", string> = {
  warn5:
    "Alerts are delayed: part of the scanner has stalled. If it doesn't recover, it restarts automatically in about 5 minutes, and alerts pause for a minute or two.",
  warn1: "The scanner restarts in about a minute to clear a stall. Alerts pause for a minute or two.",
};

/** Puts the credits-out banner up while `on` (again once one expires), and ends it when not. */
async function creditsOutBanner(on: boolean, now: number): Promise<void> {
  const open = { createdBy: WATCH_ANNOUNCER, message: CREDITS_OUT_BANNER, endedAt: null };
  if (!on) {
    await prisma.announcement.updateMany({ where: open, data: { endedAt: new Date(now) } });
    return;
  }
  const up = await prisma.announcement.findFirst({
    where: { ...open, expiresAt: { gt: new Date(now) } },
    select: { id: true },
  });
  if (!up) await postBanner(CREDITS_OUT_BANNER, now);
}

async function postBanner(message: string, now: number): Promise<void> {
  await prisma.announcement.create({
    data: {
      message,
      severity: "warning",
      expiresAt: new Date(now + 15 * 60_000),
      createdBy: WATCH_ANNOUNCER,
    },
  });
}

async function endBanners(now: number): Promise<void> {
  await prisma.announcement.updateMany({
    where: { createdBy: WATCH_ANNOUNCER, endedAt: null },
    data: { endedAt: new Date(now) },
  });
}

/**
 * Through the worker's graceful shutdown (processExit.ts), so the runs still in flight - the
 * stalled one included, bounded by the shutdown's grace - are settled or marked interrupted
 * rather than cut mid-write.
 */
function restartForStall(): void {
  const timer = setTimeout(() => {
    logger.error("restarting the scanner to clear a pipeline stall");
    exitForRestart({ reason: "pipeline stall" });
  }, RESTART_DELAY_MS);
  // Kept referenced: the restart must happen even if nothing else is scheduled.
  void timer;
}

export interface PipelineWatchDeps {
  telegram?: Pick<TelegramApi, "sendMessage">;
  now?: number;
  /** Ends the process after RESTART_DELAY_MS so the platform starts a fresh one. */
  restart?: () => void;
  /** Test hook: the run itself, in place of watchOnce. */
  watch?: () => Promise<JobRunMeta>;
  /** Test hook: the admins' chats, in place of the database read. */
  adminChats?: () => Promise<bigint[]>;
  /** Test hook: this run's database-down counters, in place of the process's. */
  database?: DatabaseDownWatch;
  /**
   * SOL's dollar price as the worker has it and from an independent source (findSolPriceProblems).
   * Absent, the price is not checked.
   */
  solPrices?: () => Promise<{ ours: number | null; other: number | null }>;
  /** The model input fills' reader (inputWatch.ts); the database by default. */
  inputs?: InputWatchDeps;
}

/**
 * The database unreachable: the one outage this job could not say, because it read the admins'
 * chats from the database it was reporting on and threw before any message (program audit
 * 2026-11-28, FD-3). The chats of the last good read are kept in this process, and after
 * DB_DOWN_RUNS runs in a row that failed on the connection the admins are told straight through
 * Telegram, which needs no database; once more when a run succeeds again.
 *
 * What this cannot cover: a process that boots while the database is down has no chats to tell
 * (and the restart a 10-minute stall brings forgets them), a database that accepts connections and
 * then hangs ends at the run's deadline instead, and a dead scanner says nothing at all. Those are
 * an outside monitor's (the production checklist's /health?db=1 check).
 */
export const DB_DOWN_RUNS = 3;
/** How often a good run re-reads the admins' chats to keep. */
const DB_DOWN_CHATS_REFRESH_MS = 15 * 60_000;

/** Prisma's codes for "could not reach or keep a connection": P1001, P1002, P1008, P1017, P2024. */
const DB_UNREACHABLE_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024"]);
// Only text the database or Prisma's pool writes: "connection refused" alone is also what a failed
// Helius or Telegram call says, and must not read as the database.
const DB_UNREACHABLE_TEXT =
  /Can't reach database server|Server has closed the connection|Timed out fetching a new connection from the connection pool|the database system is (starting up|shutting down|in recovery mode)|too many clients already|remaining connection slots are reserved/i;

/** Whether an error says the database could not be reached, not that a query was wrong. */
export function isDatabaseUnreachable(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientInitializationError) return true;
  if (err instanceof Prisma.PrismaClientKnownRequestError && DB_UNREACHABLE_CODES.has(err.code)) return true;
  // An error that crossed a wrapper carries only its text.
  return DB_UNREACHABLE_TEXT.test(err instanceof Error ? err.message : String(err));
}

/** Pure but for its own counters: what to tell the admins after each run, if anything. */
export class DatabaseDownWatch {
  private chats: bigint[] = [];
  private chatsAt = 0;
  private failures = 0;
  private told = false;

  /** True when a good run should read the admins' chats again. */
  chatsStale(now: number): boolean {
    return now - this.chatsAt >= DB_DOWN_CHATS_REFRESH_MS;
  }

  keepChats(chats: bigint[], now: number): void {
    this.chats = chats;
    this.chatsAt = now;
  }

  /** After a run: `unreachable` when it failed on the database connection. */
  after(unreachable: boolean): { text: string; chats: bigint[] } | null {
    if (!unreachable) {
      const wasTold = this.told;
      this.failures = 0;
      this.told = false;
      return wasTold && this.chats.length > 0
        ? { text: "<b>✅ TrenchScanner:</b> the scanner reaches the database again.", chats: this.chats }
        : null;
    }
    this.failures += 1;
    if (this.failures < DB_DOWN_RUNS || this.told || this.chats.length === 0) return null;
    this.told = true;
    return {
      text:
        "<b>⚠️ TrenchScanner cannot reach its database</b>\n" +
        `• ${this.failures} watch runs in a row failed on the connection - nothing is scored, stored or alerted ` +
        "until it is back; check the database on Render (down, suspended or out of connections)",
      chats: this.chats,
    };
  }
}

const databaseDown = new DatabaseDownWatch();

/** The stall state as stored on the heartbeat row, read back by previousState. */
function stateMeta(state: WatchState): JobRunMeta {
  return {
    stalledKeys: [...state.keys].join(","),
    stalledSince: state.stalledSince === null ? null : new Date(state.stalledSince).toISOString(),
    warned: state.warned,
    lastRestartAt: state.lastRestartAt === null ? null : new Date(state.lastRestartAt).toISOString(),
    ...carriedMeta(state),
  };
}

/** The alarms' carried state as the heartbeat stores it (and /health/worker reads it). */
function carriedMeta(
  state: Pick<WatchState, "heliusPlan" | "heliusBurn" | "agedOut" | "scanLatency" | "training" | "inputs">,
) {
  return {
    heliusPlan: state.heliusPlan,
    heliusBurn: state.heliusBurn,
    telegramAgedOut: state.agedOut,
    // Heartbeat meta holds no arrays: the samples go as comma-separated milliseconds.
    scanLatency:
      state.scanLatency === null
        ? null
        : {
            samples: state.scanLatency.samples.join(","),
            fastSamples: state.scanLatency.fastSamples.join(","),
            earlySamples: state.scanLatency.earlySamples.join(","),
            lastRunAt: state.scanLatency.lastRunAt,
          },
    training: state.training,
    inputWatch: inputWatchMeta(state.inputs),
  };
}

export async function runPipelineWatch(env: Env, deps: PipelineWatchDeps = {}): Promise<JobRunMeta> {
  // The stall state lives only on this job's heartbeat row, and the scheduler replaces that row's
  // meta on any error that is not a JobFailure. So an ordinary error (a pool timeout mid-run) used
  // to wipe it: the next run re-sent every "stalled" notice, restarted the stall clock, and forgot
  // lastRestartAt - letting the next process restart again inside the hourly cap. Any error is
  // rethrown as a JobFailure carrying the newest state known.
  let known: WatchState | null = null;
  const tell = async (notice: { text: string; chats: bigint[] } | null) => {
    if (!notice || !(deps.telegram || env.TELEGRAM_BOT_TOKEN)) return;
    const api = deps.telegram ?? new TelegramApi(env.TELEGRAM_BOT_TOKEN);
    for (const chatId of notice.chats) {
      const res = await api.sendMessage(chatId, notice.text);
      if (!res.ok) logger.warn("database notice not sent", { code: res.code });
    }
  };
  const watch = deps.database ?? databaseDown;
  try {
    const meta = await (
      deps.watch ??
      (() =>
        watchOnce(env, deps, (state) => {
          known = state;
        }))
    )();
    await afterGoodRun(env, deps, watch, tell);
    return meta;
  } catch (err) {
    // A JobFailure is the watch's own verdict (a stall) and a PartialJobFailure its reports with
    // no stall among them; both are raised after its reads all answered.
    if (err instanceof JobFailure || err instanceof PartialJobFailure) {
      await afterGoodRun(env, deps, watch, tell);
      throw err;
    }
    await tell(watch.after(isDatabaseUnreachable(err))).catch(() => {});
    if (known === null) throw err;
    throw new JobFailure(String(err), stateMeta(known));
  }
}

/** A run whose reads answered: keeps the admins' chats for an outage, and says one is over. */
async function afterGoodRun(
  env: Env,
  deps: PipelineWatchDeps,
  watch: DatabaseDownWatch,
  tell: (notice: { text: string; chats: bigint[] } | null) => Promise<void>,
): Promise<void> {
  const now = deps.now ?? Date.now();
  try {
    if (watch.chatsStale(now)) watch.keepChats(await (deps.adminChats ?? (() => adminChats(env)))(), now);
    await tell(watch.after(false));
  } catch (err) {
    logger.warn("database-down watch not updated", { error: String(err) });
  }
}

/** How long past a Helius stand-down's end it still counts as out, for the alert (see watchOnce). */
const CREDITS_OUT_CLEAR_GRACE_MS = 2 * 60_000;

async function watchOnce(
  env: Env,
  deps: PipelineWatchDeps,
  remember: (state: WatchState) => void,
): Promise<JobRunMeta> {
  const now = deps.now ?? Date.now();
  const before = await previousState();
  remember(before);
  // The Helius plan against its cycle (HELIUS_MONTHLY_CREDITS): read about once an hour, notified
  // once per threshold a cycle. A failed read keeps the last state and judges nothing new.
  let heliusPlan = before.heliusPlan;
  let planNotices: string[] = [];
  try {
    ({ state: heliusPlan, notices: planNotices } = await checkHeliusPlan(env, before.heliusPlan, now));
  } catch (err) {
    logger.warn("Helius plan not read", { error: String(err) });
  }
  // The governor's level (core's heliusGovernor.ts), renewed every run so it doesn't lapse, and
  // written once more as 0 when a ceiling is taken away.
  if (heliusPlan?.ceilingCredits || before.heliusPlan?.shedLevel) {
    await publishHeliusShedLevel(heliusPlan?.ceilingCredits ? (heliusPlan.shedLevel ?? 0) : 0, now);
  }
  // Helius spend against the usual day, plan or no plan (DA-2): read about once an hour too.
  let heliusBurn = before.heliusBurn;
  let burnNotices: string[] = [];
  try {
    ({ state: heliusBurn, notices: burnNotices } = await checkHeliusBurn(
      before.heliusBurn,
      now,
      Boolean(env.HELIUS_MONTHLY_CREDITS),
    ));
  } catch (err) {
    logger.warn("Helius spend not read", { error: String(err) });
  }
  // Still out for a short while past the stand-down's end: it lifts at a fixed time and is only set
  // again by the next billed call refused, so a run in that gap read "flowing again" every cycle.
  const creditsOut = heliusCreditsOut(now - CREDITS_OUT_CLEAR_GRACE_MS);
  // The record of Helius data gaps that training, the live scales and the exit lab leave out (core's
  // dataOutages.ts, 2026-11-25): the stand-down as it stands, and the scanner's billed buckets.
  let dataGapOpen: boolean | null = null;
  try {
    dataGapOpen = (await syncDataOutages(`worker-${env.WORKER_ROLE}`, now)).open;
  } catch (err) {
    logger.warn("data outages not recorded", { error: String(err) });
  }
  // Every recorded model input against its fill a week ago, read about once an hour (inputWatch.ts).
  let inputs = { state: before.inputs, problems: [] as Problem[] };
  try {
    const checked = await checkInputs(before.inputs, now, deps.inputs);
    inputs = {
      state: checked.state,
      problems: checked.problems.map((p) => ({ ...p, side: true, inputs: true })),
    };
  } catch (err) {
    logger.warn("model input fills not read", { error: String(err) });
  }
  // The run history (core's jobRuns.ts): failure streaks and counts gone to 0. A failed read
  // judges nothing from it this run.
  let history: Problem[] = [];
  try {
    history = findRunHistoryProblems(await recentJobRuns(RUN_HISTORY_PER_JOB, new Date(now)));
  } catch (err) {
    logger.warn("job run history not read", { error: String(err) });
  }
  const [
    flows,
    jobs,
    sideJobs,
    trainerJobs,
    cursor,
    dbBytes,
    canary,
    trades,
    scanCycle,
    agedOutSinceBoot,
    disabledChats,
    held,
    fdsa,
    heliusErrors,
    clockSkewMs,
    solPrices,
  ] = await Promise.all([
    countFlows(now),
    readJobs(WATCHED_JOBS),
    readJobs(SIDE_JOBS),
    readTrainerJobs(now),
    oldestChatCursor(),
    databaseBytes(),
    // A canary switched off leaves its last row behind; it is not judged then.
    env.TRADE_CANARY_ENABLED ? readCanary() : Promise.resolve(null),
    countTradeOutcomes(now),
    readScanCycle(),
    readAgedOutSinceBoot(),
    countDisabledChats(),
    heldChats(now),
    readFdsaCheck(now),
    readHeliusErrorWindows(now),
    readClockSkewMs(),
    solPriceReadings(deps.solPrices, now),
  ]);
  const agedOut = findAgedOutProblems(before.agedOut, agedOutSinceBoot, now);
  const scanLatency = findScanLatencyProblems(before.scanLatency, scanCycle, before.keys);
  const trainingJob = trainerJobs.find((j) => j.job === "curator-training");
  const training = trainingJob
    ? findTrainingRunProblems(
        before.training,
        {
          lastSuccessAt: trainingJob.lastSuccessAt,
          lastRunAt: trainingJob.lastRunAt,
          durationMs: trainingJob.durationMs ?? null,
          runningSince: trainingJob.runningSince ?? null,
        },
        now,
      )
    : { state: before.training, problems: [] };
  const carried = {
    heliusPlan,
    heliusBurn,
    agedOut: agedOut.state,
    scanLatency: scanLatency.state,
    training: training.state,
    inputs: inputs.state,
  };
  const problems = [
    ...creditsOutFlows(
      findProblems(flows, jobs, now, cursor?.sentThrough ?? null, (cursor?.holdUntil?.getTime() ?? 0) > now),
      (t) => heliusCreditsOut(t) !== null,
      now,
    ),
    // While Helius's credits are out the flows are low for that reason, and the notice above says so.
    ...(creditsOut ? [] : findLowFlowProblems(flows)),
    ...findSideJobProblems(sideJobs, now),
    ...findTrainerProblems(trainerJobs, now),
    ...findModelAlarmProblems(trainerJobs),
    ...findCapacityProblems(dbBytes, env.DB_DISK_ALERT_MB),
    ...findCreditProblems(creditsOut),
    // With credits out every billed call is refused, and the notice above already says why.
    ...(creditsOut ? [] : findHeliusErrorProblems(heliusErrors)),
    ...findSolPriceProblems(solPrices),
    ...findClockProblems(clockSkewMs),
    ...findPumpPortalProblems(
      scanCycle?.pumpPortal ?? null,
      flows.find((f) => f.key === "discovery")?.recent ?? 0,
    ),
    ...findCanaryProblems(canary, now, env.TRADE_CANARY_INTERVAL_MINUTES),
    ...findTradeOutcomeProblems(trades),
    ...agedOut.problems,
    ...findDisabledChatProblems(disabledChats),
    ...findTelegramHoldProblems(held, now),
    ...findFdsaProblems(fdsa, now),
    ...scanLatency.problems,
    ...training.problems,
    ...inputs.problems,
    ...history,
  ];
  // Only the alert path's own problems are a stall: they alone start the clock towards the
  // visitors' banner and the scanner restart, neither of which a trainer job's problem or a
  // filling disk calls for.
  const stalls = problems.filter((p) => !p.trainer && !p.capacity && !p.side);
  const keys = new Set(problems.map((p) => p.key));
  const started = problems.filter((p) => !before.keys.has(p.key));
  const cleared = clearedKeys(before.keys, keys);
  const stalledSince = stalls.length === 0 ? null : (before.stalledSince ?? now);
  let warned = stalls.length === 0 ? 0 : before.warned;
  let lastRestartAt = before.lastRestartAt;

  const notices: string[] = [...planNotices, ...burnNotices];
  if (started.length > 0 || cleared.length > 0) notices.push(notificationText(started, cleared, problems));
  if (stalls.length === 0 && before.stalledSince !== null) await endBanners(now);
  await creditsOutBanner(
    problems.some((p) => p.creditsOut),
    now,
  );

  // From here on a failure keeps this run's warning level and any restart it scheduled. The
  // stalled keys stay the previous run's until the notices go out, so a failed send is retried.
  remember({ keys: before.keys, stalledSince, warned, lastRestartAt, ...carried });
  const step = restartStep(stalledSince === null ? null : now - stalledSince, warned, lastRestartAt, now);
  if (step === "warn5" || step === "warn1") {
    warned = step === "warn5" ? 1 : 2;
    if (step === "warn1") {
      lastRestartAt = now + RESTART_DELAY_MS;
      notices.push("<b>🔄 Restarting the scanner in about a minute</b> to clear the stall.");
      (deps.restart ?? restartForStall)();
    }
    remember({ keys: before.keys, stalledSince, warned, lastRestartAt, ...carried });
    await postBanner(BANNER[step], now);
  } else if (step === "capped") {
    warned = -1;
    remember({ keys: before.keys, stalledSince, warned, lastRestartAt, ...carried });
    notices.push(
      "<b>Not restarting:</b> the scanner already restarted in the last hour, so this stall needs a look.",
    );
  }

  let notified = 0;
  let refused = 0;
  // Notices with nobody to send them to: no bot token, or no admin wallet with a private chat
  // linked (2026-11-29, logging review). Before, such a run said nothing anywhere - notified 0
  // reads the same as "nothing new to tell" - and every notice since went unseen.
  let noRecipient = false;
  if (notices.length > 0 && !(deps.telegram || env.TELEGRAM_BOT_TOKEN)) noRecipient = true;
  if (notices.length > 0 && (deps.telegram || env.TELEGRAM_BOT_TOKEN)) {
    const api = deps.telegram ?? new TelegramApi(env.TELEGRAM_BOT_TOKEN);
    const chats = await adminChats(env);
    if (chats.length === 0) noRecipient = true;
    for (const chatId of chats) {
      const res = await api.sendMessage(chatId, notices.join("\n\n"));
      if (res.ok) notified += 1;
      else {
        refused += 1;
        logger.warn("pipeline notice not sent", { code: res.code });
      }
    }
  }
  // sendMessage never throws: a refusal (a 429, a blocked bot) comes back as `ok: false`. When
  // every admin's send was refused, nobody was told, so the stalled keys stay the previous run's
  // and the next run finds the same problems new and says them again. They were stored as told
  // before (program audit 2026-11-28, DB-1), and the next run had nothing left to say.
  const noticesUndelivered = refused > 0 && notified === 0;
  if (noRecipient) {
    logger.warn("pipeline notices have nobody to go to - no bot token or no admin chat linked", {
      notices: notices.length,
    });
  }

  const meta: JobRunMeta = {
    stalled: problems.length,
    stalls: stalls.length,
    notified,
    noticesUndelivered,
    noticesNoRecipient: noRecipient,
    stalledKeys: [...(noticesUndelivered ? before.keys : keys)].join(","),
    stalledSince: stalledSince === null ? null : new Date(stalledSince).toISOString(),
    warned,
    lastRestartAt: lastRestartAt === null ? null : new Date(lastRestartAt).toISOString(),
    databaseMb: dbBytes === null ? null : Math.round(dbBytes / 1_048_576),
    heliusCreditsOutUntil: creditsOut ? creditsOut.until.toISOString() : null,
    dataGapOpen,
    ...carriedMeta(carried),
    flows: Object.fromEntries(flows.map((f) => [f.key, f.recent])),
    tradeOutcomes: { ...trades },
  };
  const text = problems.map((p) => p.text).join("; ");
  if (stalls.length > 0) {
    logger.error("pipeline stalled", { problems: problems.map((p) => p.text) });
    throw new JobFailure(text, meta);
  }
  // Only a stall fails the run. Until 2026-12-04 any problem did, so a standing report (a trainer
  // alarm, a dead input, a slow fast path) kept the job red for days - last clean run 11-28 - and
  // "failing" no longer said whether alerts were stalled (program review 2026-12-03, TS-TRAIN-1).
  // The reports still reach the admins once each, and stay readable as the row's lastError.
  if (problems.length > 0) {
    logger.warn("pipeline reports", { problems: problems.map((p) => p.text) });
    throw new PartialJobFailure(text, meta);
  }
  return meta;
}
