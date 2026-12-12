import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createLogger,
  HELIUS_CREDITS_OUT_ROW,
  HELIUS_GOVERNOR_ROW,
  heldJobLocks,
  prisma,
  readAiBudget,
  readProcessHeartbeats,
  unpackPath,
  type Env,
} from "@trenchscanner/core";
import { summarizeHeartbeat } from "./health.js";
import { clientIp } from "../clientIp.js";

const logger = createLogger("stats-access");

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// ---------------------------------------------------------------------------------------------
// Access log
// ---------------------------------------------------------------------------------------------

/** One answered /stats request. The address is a short hash: enough to tell callers apart. */
export interface StatsAccessEntry {
  at: string;
  caller: string;
  method: string;
  route: string;
  status: number;
  ms: number;
  ipHash: string;
}

/** How many recent /stats requests each API instance keeps in memory for /stats/ops/access. */
export const ACCESS_LOG_SIZE = 500;
const accessLog: StatsAccessEntry[] = [];

function ipHash(ip: string): string {
  return createHash("sha256").update(`stats-access:${ip}`).digest("hex").slice(0, 12);
}

/**
 * Logs every answered /stats request (diagnostics API, 2026-12-03: the token is a shared
 * credential, so who used it, when and for what must be readable afterwards): one "stats access"
 * line in the service log, and the newest ACCESS_LOG_SIZE kept for GET /stats/ops/access. The
 * route pattern is logged, never the query string (an export's window, a mint) or a header.
 */
export function recordStatsAccess(request: FastifyRequest, reply: FastifyReply): void {
  const caller = request.statsCaller;
  const entry: StatsAccessEntry = {
    at: new Date().toISOString(),
    caller: caller ? (caller.kind === "partner" ? `partner:${caller.name}` : "operator") : "none",
    method: request.method,
    route: request.routeOptions.url ?? "(unmatched)",
    status: reply.statusCode,
    ms: Math.round(reply.elapsedTime),
    ipHash: ipHash(clientIp(request)),
  };
  accessLog.push(entry);
  if (accessLog.length > ACCESS_LOG_SIZE) accessLog.splice(0, accessLog.length - ACCESS_LOG_SIZE);
  logger.info("stats access", { ...entry });
}

/** The access log, newest first, with counts by caller, route and status for the last hour. */
export function accessReport(limit: number, now = Date.now()) {
  const hourAgo = now - HOUR_MS;
  const lastHour = accessLog.filter((e) => Date.parse(e.at) >= hourAgo);
  const count = (key: (e: StatsAccessEntry) => string) => {
    const out: Record<string, number> = {};
    for (const e of lastHour) out[key(e)] = (out[key(e)] ?? 0) + 1;
    return out;
  };
  return {
    note: "This API instance's memory since its last restart. Every line is also in the service log as 'stats access'.",
    kept: accessLog.length,
    lastHour: {
      total: lastHour.length,
      byCaller: count((e) => e.caller),
      byStatus: count((e) => String(e.status)),
      byRoute: count((e) => `${e.method} ${e.route}`),
    },
    recent: accessLog.slice(-limit).reverse(),
  };
}

/** Test hook. */
export function clearStatsAccessLog(): void {
  accessLog.length = 0;
}

// ---------------------------------------------------------------------------------------------
// Token rate limit
// ---------------------------------------------------------------------------------------------

/**
 * Requests the operator token may make to /stats/ops per minute, across every address it calls
 * from. The global per-address limit (server.ts, 300/min) still applies; this one caps the token
 * itself, so a leaked token or a runaway loop in a session can't hammer the database through the
 * heavy reads from many addresses at once.
 */
export const OPS_TOKEN_LIMIT_PER_MIN = 240;

export class TokenRateLimit {
  private hits: number[] = [];
  constructor(
    private readonly max: number,
    private readonly windowMs = 60_000,
  ) {}
  /** Takes one request; the seconds to wait when the window is full, else null. */
  take(now = Date.now()): number | null {
    const from = now - this.windowMs;
    while (this.hits.length > 0 && this.hits[0]! <= from) this.hits.shift();
    if (this.hits.length >= this.max) {
      return Math.max(1, Math.ceil((this.hits[0]! + this.windowMs - now) / 1000));
    }
    this.hits.push(now);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

const ago = (at: Date | null | undefined, now: number) =>
  at ? Math.round((now - at.getTime()) / 60_000) : null;

/**
 * How recent each source of data is (newest row, and minutes since): discovery, alerts, grading,
 * TokenSage narratives, the AI reviewer, model fits, outside-API metering, the job history and
 * the processes. Every read is a max over an indexed column. `staleAfterMinutes` is the gap past
 * which the row counts as stale in a normal day; null where quiet periods are normal.
 */
export async function buildFreshnessReport(now = Date.now()) {
  type Max = { at: Date | null }[];
  const [token, alert, match, anchored, finalized, narrative, review, model, usage, jobRun, proc] =
    await Promise.all([
      prisma.$queryRaw<Max>`SELECT max("firstSeenAt") AS at FROM "Token"`,
      prisma.$queryRaw<Max>`SELECT max("createdAt") AS at FROM "CuratedAlert"`,
      prisma.$queryRaw<Max>`SELECT max("matchedAt") AS at FROM "Match"`,
      prisma.$queryRaw<Max>`SELECT max("anchorAt") AS at FROM "CandidateOutcome"`,
      prisma.$queryRaw<Max>`SELECT max("finalizedAt") AS at FROM "CandidateOutcome"`,
      prisma.$queryRaw<Max>`SELECT max("checkedAt") AS at FROM "TokenNarrative"`,
      prisma.$queryRaw<Max>`SELECT max("createdAt") AS at FROM "AiReview"`,
      prisma.$queryRaw<Max>`SELECT max("createdAt") AS at FROM "CuratorModel"`,
      prisma.$queryRaw<Max>`SELECT max("bucket") AS at FROM "ApiUsage"`,
      prisma.$queryRaw<Max>`SELECT max("finishedAt") AS at FROM "JobRun"`,
      prisma.$queryRaw<Max>`SELECT max("updatedAt") AS at FROM "ProcessHeartbeat"`,
    ]);
  const row = (rows: Max, staleAfterMinutes: number | null) => {
    const at = rows[0]?.at ?? null;
    const minutesAgo = ago(at, now);
    return {
      newestAt: at,
      minutesAgo,
      staleAfterMinutes,
      stale: staleAfterMinutes !== null && (minutesAgo === null || minutesAgo > staleAfterMinutes),
    };
  };
  const sources = {
    tokensDiscovered: row(token, 15),
    curatedAlerts: row(alert, 120),
    filterMatches: row(match, null),
    outcomesAnchored: row(anchored, 30),
    outcomesGraded: row(finalized, 60),
    tokenSageNarratives: row(narrative, 60),
    aiReviews: row(review, null),
    modelFits: row(model, 36 * 60),
    apiUsageMetered: row(usage, 30),
    jobRunHistory: row(jobRun, 30),
    processHeartbeats: row(proc, 5),
  };
  return {
    stale: Object.entries(sources)
      .filter(([, s]) => s.stale)
      .map(([name]) => name),
    sources,
  };
}

/**
 * Outside spend: metered calls and credits per provider (last hour, day and week), Helius credits
 * with a 30-day projection, and the AI's daily spend per ledger for the last week against its
 * cap. Totals only: no request, URL or key.
 */
export async function buildSpendReport(env: Env, now = Date.now()) {
  const hourAgo = new Date(now - HOUR_MS);
  const dayAgo = new Date(now - DAY_MS);
  const weekAgo = new Date(now - 7 * DAY_MS);
  const weekDay = new Date(now - 7 * DAY_MS).toISOString().slice(0, 10);
  const [providers, aiDays, aiBudget] = await Promise.all([
    prisma.$queryRaw<
      {
        provider: string;
        calls1h: bigint;
        credits1h: bigint;
        calls24h: bigint;
        credits24h: bigint;
        errors24h: bigint;
        rateLimited24h: bigint;
        calls7d: bigint;
        credits7d: bigint;
      }[]
    >`
      SELECT "provider",
             sum("calls") FILTER (WHERE "bucket" >= ${hourAgo}) AS "calls1h",
             sum("credits") FILTER (WHERE "bucket" >= ${hourAgo}) AS "credits1h",
             sum("calls") FILTER (WHERE "bucket" >= ${dayAgo}) AS "calls24h",
             sum("credits") FILTER (WHERE "bucket" >= ${dayAgo}) AS "credits24h",
             sum("errors") FILTER (WHERE "bucket" >= ${dayAgo}) AS "errors24h",
             sum("rateLimited") FILTER (WHERE "bucket" >= ${dayAgo}) AS "rateLimited24h",
             sum("calls") AS "calls7d",
             sum("credits") AS "credits7d"
      FROM "ApiUsage" WHERE "bucket" >= ${weekAgo}
      GROUP BY 1 ORDER BY sum("credits") DESC, sum("calls") DESC LIMIT 25`,
    prisma.$queryRaw<
      { day: string; ledger: string; costUsd: number; calls: bigint; refused: bigint; capUsd: number }[]
    >`
      SELECT "day", "ledger", sum("costUsd")::float8 AS "costUsd", sum("calls") AS calls,
             sum("refused") AS refused, max("capUsd")::float8 AS "capUsd"
      FROM "AiSpend" WHERE "day" >= ${weekDay}
      GROUP BY 1, 2 ORDER BY 1 DESC, 2`,
    readAiBudget(env, new Date(now)),
  ]);
  const n = (v: bigint | null) => Number(v ?? 0);
  const byProvider = providers.map((p) => ({
    provider: p.provider,
    lastHour: { calls: n(p.calls1h), credits: n(p.credits1h) },
    last24h: {
      calls: n(p.calls24h),
      credits: n(p.credits24h),
      errors: n(p.errors24h),
      rateLimited: n(p.rateLimited24h),
    },
    last7d: { calls: n(p.calls7d), credits: n(p.credits7d) },
  }));
  const helius = byProvider.find((p) => p.provider === "helius");
  const aiByDay = aiDays.map((d) => ({
    day: d.day,
    ledger: d.ledger,
    costUsd: Math.round(d.costUsd * 10_000) / 10_000,
    capUsd: d.capUsd,
    calls: n(d.calls),
    refused: n(d.refused),
  }));
  const aiWeekUsd = aiByDay.reduce((s, d) => s + d.costUsd, 0);
  return {
    countingSince: weekAgo,
    helius: {
      creditsLastHour: helius?.lastHour.credits ?? 0,
      creditsLast24h: helius?.last24h.credits ?? 0,
      creditsLast7d: helius?.last7d.credits ?? 0,
      // The week's pace over 30 days (the plan's billing period).
      projected30d: Math.round(((helius?.last7d.credits ?? 0) / 7) * 30),
    },
    anthropic: {
      today: aiBudget,
      last7dUsd: Math.round(aiWeekUsd * 100) / 100,
      byDay: aiByDay,
    },
    byProvider,
    deeper: [
      "/stats/ops/api-usage?window=24h",
      "/stats/ops/api-usage/helius",
      "/stats/ops/api-usage/tokensage",
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Daily performance and the inputs held out of fits (in-depth evaluation, 2026-12-10)
// ---------------------------------------------------------------------------------------------

export const PERFORMANCE_DAILY_MAX_DAYS = 60;

interface DailyCell {
  rows: number;
  wins: number;
  /** Wins as a share of rows, in percent; null with no rows. */
  ratePct: number | null;
  /** The fixed exit plan's average return on these rows, in percent; null where none carries one. */
  avgSimReturnPct: number | null;
}

interface DailyAccumulator {
  rows: number;
  wins: number;
  simSum: number;
  simRows: number;
}

const emptyAccumulator = (): DailyAccumulator => ({ rows: 0, wins: 0, simSum: 0, simRows: 0 });

function dailyCell(a: DailyAccumulator): DailyCell {
  return {
    rows: a.rows,
    wins: a.wins,
    ratePct: a.rows > 0 ? Math.round((1000 * a.wins) / a.rows) / 10 : null,
    avgSimReturnPct: a.simRows > 0 ? Math.round((10 * a.simSum) / a.simRows) / 10 : null,
  };
}

/** Called rows' win rate over every decision's, the day's edge; null without both. */
export function dailyLift(called: DailyCell, all: DailyCell): number | null {
  if (called.ratePct === null || all.ratePct === null || all.ratePct === 0) return null;
  return Math.round((100 * called.ratePct) / all.ratePct) / 100;
}

/**
 * Day by day, how the decision rows did: every decision, the ones a seat called and the ones none
 * did, with the edge between them, split by path (in-depth evaluation 2026-12-10: answering "did
 * the hit rate or the models' edge move, and on which path" took an 80 MB export and a script each
 * time). Decision rows are every sample kind but the hourly and match samples; a win is the label
 * the models train on (2x within 15 minutes before the stop). Finalized, not disqualified.
 */
export async function buildDailyPerformance(days: number, now = Date.now()) {
  const since = new Date(now - days * DAY_MS);
  const rows = await prisma.$queryRaw<
    {
      day: Date;
      kind: string;
      called: boolean;
      rows: number;
      wins: number;
      sim_sum: number | null;
      sim_rows: number;
    }[]
  >`
    SELECT date_trunc('day', "anchorAt") AS day, "sampleKind" AS kind,
           (jsonb_typeof("seatCalls") = 'array' AND jsonb_array_length("seatCalls") > 0) AS called,
           count(*)::int AS rows,
           count(*) FILTER (WHERE "hit2xIn15m")::int AS wins,
           sum("simReturnPct")::float8 AS sim_sum,
           count("simReturnPct")::int AS sim_rows
    FROM "CandidateOutcome"
    WHERE "anchorAt" >= ${since}
      AND "finalizedAt" IS NOT NULL
      AND "disqualified" IS NOT TRUE
      AND "sampleKind" NOT IN ('hourly', 'match')
    GROUP BY 1, 2, 3
    ORDER BY 1, 2, 3`;
  type Split = { all: DailyAccumulator; called: DailyAccumulator; uncalled: DailyAccumulator };
  const emptySplit = (): Split => ({
    all: emptyAccumulator(),
    called: emptyAccumulator(),
    uncalled: emptyAccumulator(),
  });
  const byDay = new Map<string, { total: Split; paths: Map<string, Split> }>();
  for (const r of rows) {
    const day = r.day.toISOString().slice(0, 10);
    const entry = byDay.get(day) ?? { total: emptySplit(), paths: new Map<string, Split>() };
    byDay.set(day, entry);
    const path = entry.paths.get(r.kind) ?? emptySplit();
    entry.paths.set(r.kind, path);
    for (const split of [entry.total, path]) {
      for (const cell of [split.all, r.called ? split.called : split.uncalled]) {
        cell.rows += r.rows;
        cell.wins += r.wins;
        cell.simSum += r.sim_sum ?? 0;
        cell.simRows += r.sim_rows;
      }
    }
  }
  const shape = (s: Split) => {
    const all = dailyCell(s.all);
    const called = dailyCell(s.called);
    return { all, called, uncalled: dailyCell(s.uncalled), lift: dailyLift(called, all) };
  };
  return {
    window: { days, since: since.toISOString(), until: new Date(now).toISOString() },
    rule: "Decision rows (not hourly or match samples), finalized, not disqualified. A win is 2x within 15 minutes before the stop. Lift is the called rows' rate over every decision's. The newest day is still filling.",
    days: [...byDay.entries()].map(([day, e]) => ({
      day,
      ...shape(e.total),
      byPath: Object.fromEntries([...e.paths.entries()].map(([kind, s]) => [kind, shape(s)])),
    })),
  };
}

/** How many of the newest stored fits are read for the held inputs: one run stores every seat. */
const FIT_INPUTS_MODELS = 80;
/** Fits stored within this long of the newest one belong to the same training run. */
const SAME_RUN_MS = 30 * 60_000;

interface StoredHeldFeature {
  feature: string;
  referencePct: number;
  recentPct: number;
}

function storedHeldFeatures(evalMetrics: unknown): StoredHeldFeature[] | null {
  if (typeof evalMetrics !== "object" || evalMetrics === null) return null;
  const held = (evalMetrics as { heldFeatures?: unknown }).heldFeatures;
  if (!Array.isArray(held)) return null;
  return held.filter(
    (h): h is StoredHeldFeature =>
      typeof h === "object" &&
      h !== null &&
      typeof (h as StoredHeldFeature).feature === "string" &&
      typeof (h as StoredHeldFeature).referencePct === "number" &&
      typeof (h as StoredHeldFeature).recentPct === "number",
  );
}

/**
 * The inputs the newest training run held out of its fits (core's curation/featureOnset.ts), and
 * how many seats held each (in-depth evaluation 2026-12-10: whether a new input had joined the
 * fits could only be guessed from each seat's twelve heaviest inputs). An input is held while its
 * coverage on the older rows is too far from its coverage on the newest ones: `waiting` ones are
 * new and filling in, `fading` ones are going dead. Inputs under 2% on both spans are left out:
 * they are not wired, not waiting.
 */
export async function buildFitInputs() {
  const models = await prisma.curatorModel.findMany({
    orderBy: { createdAt: "desc" },
    take: FIT_INPUTS_MODELS,
    select: { contestant: true, createdAt: true, evalMetrics: true },
  });
  const newest = models[0]?.createdAt ?? null;
  const run = newest ? models.filter((m) => newest.getTime() - m.createdAt.getTime() <= SAME_RUN_MS) : [];
  const guarded = run.flatMap((m) => {
    const held = storedHeldFeatures(m.evalMetrics);
    return held ? [{ contestant: m.contestant, held }] : [];
  });
  const byFeature = new Map<string, { referencePct: number; recentPct: number; seats: number }>();
  for (const seat of guarded) {
    for (const h of seat.held) {
      if (Math.max(h.referencePct, h.recentPct) < 2) continue;
      const row = byFeature.get(h.feature) ?? {
        referencePct: h.referencePct,
        recentPct: h.recentPct,
        seats: 0,
      };
      row.seats += 1;
      byFeature.set(h.feature, row);
    }
  }
  return {
    fitAt: newest,
    fitsInRun: run.length,
    fitsWithGuard: guarded.length,
    held: [...byFeature.entries()]
      .map(([feature, h]) => ({
        feature,
        state: h.recentPct >= h.referencePct ? ("waiting" as const) : ("fading" as const),
        referencePct: h.referencePct,
        recentPct: h.recentPct,
        seats: h.seats,
      }))
      .sort((a, b) => b.recentPct - a.recentPct),
  };
}

export const PRICE_PATHS_MAX_MINTS = 25;

/**
 * The stored second-by-second price paths of up to PRICE_PATHS_MAX_MINTS coins, unpacked (FDSA
 * desk replay 2026-12-10: the exports carry scan snapshots a minute or more apart, too coarse to
 * replay a buy 15 seconds late or a stop hit inside a minute). Each row is
 * [second from the path's start, price in USD, net SOL into the curve, price changes]; a second
 * with no change has no row. A coin can have several paths (the curve tape's, then its "followed"
 * and "pool" segments, or one rebuilt from the trade tape): they are returned oldest first, each
 * whole, for the caller to stitch. A path that does not unpack is returned with `rows: null`.
 */
export async function buildPricePaths(mints: readonly string[]) {
  const records = await prisma.pricePathRecord.findMany({
    where: { mint: { in: [...mints] } },
    orderBy: [{ mint: "asc" }, { startAt: "asc" }],
    select: { mint: true, startAt: true, endAt: true, reason: true, data: true },
  });
  return {
    columns: ["sec", "priceUsd", "netSol", "changes"],
    paths: records.map((r) => {
      let rows: [number, number, number, number][] | null;
      try {
        rows = unpackPath(Buffer.from(r.data)).map((x) => [x.sec, x.price, x.netSol, x.changes]);
      } catch {
        rows = null;
      }
      return { mint: r.mint, startAt: r.startAt, endAt: r.endAt, reason: r.reason, rows };
    }),
  };
}

/** The work waiting: queued manual runs and retrains, and the backlogs the jobs report. */
export async function buildQueueReport() {
  const [retrains, runs, heartbeats] = await Promise.all([
    prisma.curatorRetrainRequest.findMany({
      where: { startedAt: null },
      orderBy: { requestedAt: "asc" },
      select: { requestedAt: true },
    }),
    prisma.jobRunRequest.groupBy({
      by: ["job"],
      where: { startedAt: null },
      _count: { _all: true },
      _min: { requestedAt: true },
    }),
    prisma.systemHeartbeat.findMany({
      where: { job: { in: ["candidate-watch", "candle-peaks", "scan"] } },
      select: { job: true, meta: true },
    }),
  ]);
  const metaOf = (job: string) =>
    (heartbeats.find((h) => h.job === job)?.meta ?? null) as Record<string, unknown> | null;
  const num = (m: Record<string, unknown> | null, k: string) =>
    typeof m?.[k] === "number" ? (m[k] as number) : null;
  const watch = metaOf("candidate-watch");
  const peaks = metaOf("candle-peaks");
  return {
    retrainRequests: { pending: retrains.length, oldestAt: retrains[0]?.requestedAt ?? null },
    jobRunRequests: runs.map((r) => ({ job: r.job, pending: r._count._all, oldestAt: r._min.requestedAt })),
    backlogs: {
      candidateWatch: { due: num(watch, "due"), atCap: num(watch, "atCap") },
      candlePeaks: {
        due: num(peaks, "due"),
        backlog: num(peaks, "backlog"),
        oldestDueMinutes: num(peaks, "oldestDueMinutes"),
      },
    },
  };
}

/**
 * One job's line in the summary's `problems`, or null for a healthy job. A run that was lost with
 * its process (a deploy or a kill: its lock is free) is named as that. /health reports it as hung
 * so that a strict probe still fails on it, but it calls for nothing: the job runs again at its
 * next slot. On 2026-12-03 four deploys in twelve minutes took a wallet-cohorts run with them and
 * the first read of this summary sent a session after a hang that was not one.
 */
export function jobProblem(j: {
  job: string;
  hung: boolean;
  orphaned: boolean;
  stale: boolean;
  failing: boolean;
}): string | null {
  if (j.orphaned) return `job ${j.job} lost its last run with its process (it runs again at its next slot)`;
  if (j.hung) return `job ${j.job} is hung`;
  if (j.stale) return `job ${j.job} is stale`;
  if (j.failing) return `job ${j.job} is failing`;
  return null;
}

/** The window FDSA's decides and revisions are judged over, and the fewest failures that count. */
export const FDSA_FAIL_WINDOW_MS = 6 * HOUR_MS;
export const FDSA_FAIL_MIN = 3;

/**
 * FDSA's line in `problems`: FDSA_FAIL_MIN or more of a stage's calls in the window failed, and
 * they are at least half of them - pipeline-watch's own rule for its Telegram notice
 * (findFdsaProblems in the worker). From 2026-12-01 02:41 to 12-03 17:03 UTC every decide failed
 * on an invalid Anthropic key (52 shortlisted coins undecided), and this summary read `ok` on
 * everything AI: it counted the reviewer's errors only, and the reviewer is switched off.
 */
export function fdsaProblem(
  stage: string,
  total: number,
  failed: number,
  lastError: string | null,
): string | null {
  if (failed < FDSA_FAIL_MIN || failed * 2 < total) return null;
  const hours = Math.round(FDSA_FAIL_WINDOW_MS / HOUR_MS);
  const flat = (lastError ?? "").replace(/\s+/g, " ").trim().slice(0, 90);
  return `FDSA ${stage} is failing: ${failed} of ${total} calls in the last ${hours} h${flat ? ` (${flat})` : ""}`;
}

/** The fewest calls in the hour before an endpoint's failure share is judged, and the share that counts. */
export const ENDPOINT_FAIL_MIN_CALLS = 30;
export const ENDPOINT_FAIL_SHARE = 0.5;

/**
 * An outside endpoint's line in `warnings`: at least half of ENDPOINT_FAIL_MIN_CALLS or more calls
 * in the last hour failed. The summary listed errors per provider only, so an endpoint that failed
 * every call hid inside a provider that mostly worked: on 2026-12-04 Pump.fun's coin details failed
 * 632 of 633 calls, GeckoTerminal's minute candles 53% and Jupiter's keyless price 58%, and the
 * summary named none of them (live audit 2026-12-04). Pump.fun removed four routes on 2026-11-16
 * and both programs kept calling them for twelve days for the same reason.
 */
export function endpointWarning(e: {
  provider: string;
  endpoint: string;
  calls: number;
  errors: number;
  rateLimited: number;
}): string | null {
  if (e.calls < ENDPOINT_FAIL_MIN_CALLS || e.errors < e.calls * ENDPOINT_FAIL_SHARE) return null;
  const refused = e.rateLimited > 0 ? `, ${e.rateLimited} refused for rate` : "";
  return `${e.provider} ${e.endpoint} failed ${e.errors} of ${e.calls} calls in the last hour${refused}`;
}

/** The decides the trade line ranks against, as the worker's fdsa/review.ts (TRADE_LINE_MIN_SAMPLE, a week). */
export const FDSA_TRADE_LINE_MIN_DECIDES = 20;
export const FDSA_TRADE_LINE_WINDOW_MS = 7 * DAY_MS;
export const FDSA_IDLE_AFTER_MS = 2 * DAY_MS;

/**
 * FDSA's lines in `warnings`: a desk that is switched on and running but cannot trade, or has not.
 * Its trade line is ranked on the last day's usable decides, or the newest 20 of the last week on
 * a thin day, and falls back to the fixed FDSA_TRADE_MIN_P2X bar (50%) under 20 in the week;
 * Opus's odds run 9-36%, so under that bar nothing trades. From 2026-12-01 02:41 UTC a bad key
 * failed every decide for 2.5 days and the desk, then ranking on the day alone, did not trade for
 * three days with every other reading green (live audit 2026-12-04).
 */
export function fdsaIdleWarnings(d: {
  running: boolean;
  tradeTopPct: number;
  usableDecides7d: number;
  lastOpenedAt: Date | null;
  now: number;
}): string[] {
  if (!d.running) return [];
  const out: string[] = [];
  if (d.tradeTopPct > 0 && d.usableDecides7d < FDSA_TRADE_LINE_MIN_DECIDES) {
    out.push(
      `FDSA's trade line is not ranked: ${d.usableDecides7d} usable decides in the last 7 days, ` +
        `under the ${FDSA_TRADE_LINE_MIN_DECIDES} it ranks on, so it trades only above the fixed bar`,
    );
  }
  if (d.lastOpenedAt !== null && d.now - d.lastOpenedAt.getTime() > FDSA_IDLE_AFTER_MS) {
    const days = Math.floor((d.now - d.lastOpenedAt.getTime()) / DAY_MS);
    out.push(`FDSA is running and has not opened a position for ${days} days`);
  }
  return out;
}

/**
 * Everything at a glance, in one call: the processes' memory, the jobs (stale, hung, failing),
 * failures in the last hour, spend, freshness and queues, with the reads to go deeper. Built for
 * a cloud session's first look; each section has its own route for the detail.
 */
export async function buildDiagnostics(env: Env, now = Date.now()) {
  const hourAgo = new Date(now - HOUR_MS);
  const [
    processes,
    heartbeats,
    heldLocks,
    freshness,
    spend,
    queues,
    apiErrors,
    aiErrors,
    champion,
    fdsaCalls,
    endpointErrors,
    fdsaDesk,
    fdsaUsableDecides,
    fdsaLastPosition,
  ] = await Promise.all([
    readProcessHeartbeats(now),
    prisma.systemHeartbeat.findMany({
      where: { job: { notIn: [HELIUS_CREDITS_OUT_ROW, HELIUS_GOVERNOR_ROW] } },
    }),
    heldJobLocks(),
    buildFreshnessReport(now),
    buildSpendReport(env, now),
    buildQueueReport(),
    prisma.$queryRaw<{ provider: string; errors: bigint; rateLimited: bigint }[]>`
        SELECT "provider", sum("errors") AS errors, sum("rateLimited") AS "rateLimited"
        FROM "ApiUsage" WHERE "bucket" >= ${hourAgo}
        GROUP BY 1 HAVING sum("errors") > 0 OR sum("rateLimited") > 0
        ORDER BY sum("errors") + sum("rateLimited") DESC LIMIT 15`,
    prisma.aiReview.count({ where: { createdAt: { gte: hourAgo }, error: { not: null } } }),
    prisma.curatorChampion.findFirst({
      orderBy: { chosenAt: "desc" },
      select: { name: true, chosenAt: true },
    }),
    // The desk's AI calls (the screen is the scanner's own model and cannot fail this way).
    prisma.fdsaReview.findMany({
      where: {
        stage: { in: ["decide", "revise"] },
        createdAt: { gte: new Date(now - FDSA_FAIL_WINDOW_MS) },
      },
      orderBy: { createdAt: "desc" },
      select: { stage: true, error: true, createdAt: true },
    }),
    // Per endpoint, for `warnings`: the per-provider sums above hide one dead endpoint.
    prisma.$queryRaw<
      { provider: string; endpoint: string; calls: bigint; errors: bigint; rateLimited: bigint }[]
    >`
        SELECT "provider", "endpoint", sum("requests") AS calls, sum("errors") AS errors,
               sum("rateLimited") AS "rateLimited"
        FROM "ApiUsage" WHERE "bucket" >= ${hourAgo}
        GROUP BY 1, 2 HAVING sum("errors") > 0
        ORDER BY sum("errors") DESC LIMIT 50`,
    prisma.fdsaDesk.findFirst({ select: { running: true } }),
    prisma.fdsaReview.count({
      where: {
        stage: "decide",
        createdAt: { gt: new Date(now - FDSA_TRADE_LINE_WINDOW_MS) },
        probability2x: { not: null },
        error: null,
      },
    }),
    prisma.fdsaPosition.findFirst({ orderBy: { openedAt: "desc" }, select: { openedAt: true } }),
  ]);
  const jobs = heartbeats.map((h) => summarizeHeartbeat(h, now, { fullError: true, heldLocks }));
  const live = processes.filter((p) => !p.stale);
  const problems: string[] = [];
  for (const j of jobs) {
    const problem = jobProblem(j);
    if (problem !== null) problems.push(problem);
  }
  for (const s of freshness.stale) problems.push(`data ${s} is stale`);
  if (live.length === 0) problems.push("no process has written a heartbeat in the last 3 minutes");
  if (spend.anthropic.today.stopped) problems.push("AI daily budget is spent");
  const fdsaFailed = (d: { error: string | null }) => d.error !== null && d.error !== "";
  const fdsa = (["decide", "revise"] as const).map((stage) => {
    const calls = fdsaCalls.filter((c) => c.stage === stage);
    const failed = calls.filter(fdsaFailed);
    return { stage, calls: calls.length, failed: failed.length, lastError: failed[0]?.error ?? null };
  });
  for (const f of fdsa) {
    const problem = fdsaProblem(f.stage, f.calls, f.failed, f.lastError);
    if (problem !== null) problems.push(problem);
  }
  // Not in `problems`, so `ok` keeps meaning "nothing is down": these are degraded, not broken,
  // and some stay true for days (a provider that blocks a route). A reader still sees each one.
  const warnings: string[] = [];
  for (const e of endpointErrors) {
    const warning = endpointWarning({
      provider: e.provider,
      endpoint: e.endpoint,
      calls: Number(e.calls),
      errors: Number(e.errors),
      rateLimited: Number(e.rateLimited),
    });
    if (warning !== null) warnings.push(warning);
  }
  // The desk row's own switch: FDSA_ENABLED is set on the scanner only, so the api cannot read it.
  warnings.push(
    ...fdsaIdleWarnings({
      running: fdsaDesk?.running ?? false,
      tradeTopPct: env.FDSA_TRADE_TOP_PCT,
      usableDecides7d: fdsaUsableDecides,
      lastOpenedAt: fdsaLastPosition?.openedAt ?? null,
      now,
    }),
  );
  // Today's AI spend per ledger: the reviewer's cap and FDSA's are separate (AiSpend.ledger).
  const today = new Date(now).toISOString().slice(0, 10);
  const aiToday = spend.anthropic.byDay.filter((d) => d.day === today);
  return {
    at: new Date(now),
    ok: problems.length === 0,
    problems,
    warnings,
    processes: live.map((p) => ({
      process: p.process,
      role: p.role,
      uptimeMinutes: p.uptimeMinutes,
      rssMb: p.rssMb,
      peakRssMb: p.peakRssMb,
      heapUsedMb: p.heapUsedMb,
      loopStalls: p.loopStalls,
      worstStallMs: p.worstStallMs,
    })),
    worker: {
      jobs: jobs.length,
      stale: jobs.filter((j) => j.stale).map((j) => j.job),
      // Past its limit and still holding its lock. A run lost with its process is under lostRuns.
      hung: jobs.filter((j) => j.hung && !j.orphaned).map((j) => j.job),
      lostRuns: jobs.filter((j) => j.orphaned).map((j) => j.job),
      failing: jobs.filter((j) => j.failing).map((j) => j.job),
      erroredLastRun: jobs
        .filter((j) => j.lastError !== null)
        .map((j) => ({ job: j.job, error: j.lastError })),
    },
    failuresLastHour: {
      outsideApis: apiErrors.map((r) => ({
        provider: r.provider,
        errors: Number(r.errors),
        rateLimited: Number(r.rateLimited),
      })),
      aiReviewErrors: aiErrors,
      fdsaErrors: fdsaCalls.filter((c) => c.createdAt >= hourAgo && fdsaFailed(c)).length,
    },
    // FDSA's decides and plan revisions over FDSA_FAIL_WINDOW_MS, with the newest error.
    fdsa: fdsa.map((f) => ({ ...f, windowHours: Math.round(FDSA_FAIL_WINDOW_MS / HOUR_MS) })),
    spend: {
      heliusCreditsLast24h: spend.helius.creditsLast24h,
      heliusProjected30d: spend.helius.projected30d,
      // Every ledger together. It was the reviewer's ledger alone, which read 0 on a day FDSA spent.
      anthropicTodayUsd: Math.round(aiToday.reduce((sum, d) => sum + d.costUsd, 0) * 10_000) / 10_000,
      anthropicTodayByLedger: aiToday.map((d) => ({
        ledger: d.ledger,
        costUsd: d.costUsd,
        capUsd: d.capUsd,
      })),
      // The reviewer's cap; each ledger's own cap is in anthropicTodayByLedger.
      anthropicCapUsd: spend.anthropic.today.capUsd,
      anthropicLast7dUsd: spend.anthropic.last7dUsd,
    },
    freshness: freshness.sources,
    queues,
    models: { defaultModel: champion },
    deeper: {
      processes: "/stats/ops/processes",
      jobs: "/stats/ops/worker",
      jobHistory: "/stats/ops/job-runs?job=<name>&days=7",
      errors: "/stats/ops/errors?hours=24",
      spend: "/stats/ops/spend",
      apiUsage: "/stats/ops/api-usage?window=24h",
      freshness: "/stats/ops/freshness",
      queues: "/stats/ops/queues",
      modelPerformance: "/stats/ops/models/performance",
      modelBoard: "/stats/models",
      hitRates: "/stats/hit-rates?days=7",
      trainer: "/stats/ops/trainer?metrics=false",
      fitInputs: "/stats/ops/trainer/inputs",
      performanceDaily: "/stats/ops/performance/daily?days=14",
      aiReviewer: "/stats/ops/ai",
      access: "/stats/ops/access",
    },
  };
}
