import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createLogger,
  HELIUS_CREDITS_OUT_ROW,
  heldJobLocks,
  prisma,
  readAiBudget,
  readProcessHeartbeats,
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
 * Everything at a glance, in one call: the processes' memory, the jobs (stale, hung, failing),
 * failures in the last hour, spend, freshness and queues, with the reads to go deeper. Built for
 * a cloud session's first look; each section has its own route for the detail.
 */
export async function buildDiagnostics(env: Env, now = Date.now()) {
  const hourAgo = new Date(now - HOUR_MS);
  const [processes, heartbeats, heldLocks, freshness, spend, queues, apiErrors, aiErrors, champion] =
    await Promise.all([
      readProcessHeartbeats(now),
      prisma.systemHeartbeat.findMany({ where: { job: { not: HELIUS_CREDITS_OUT_ROW } } }),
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
    ]);
  const jobs = heartbeats.map((h) => summarizeHeartbeat(h, now, { fullError: true, heldLocks }));
  const live = processes.filter((p) => !p.stale);
  const problems: string[] = [];
  for (const j of jobs) {
    if (j.hung) problems.push(`job ${j.job} is hung`);
    else if (j.stale) problems.push(`job ${j.job} is stale`);
    else if (j.failing) problems.push(`job ${j.job} is failing`);
  }
  for (const s of freshness.stale) problems.push(`data ${s} is stale`);
  if (live.length === 0) problems.push("no process has written a heartbeat in the last 3 minutes");
  if (spend.anthropic.today.stopped) problems.push("AI daily budget is spent");
  return {
    at: new Date(now),
    ok: problems.length === 0,
    problems,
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
      hung: jobs.filter((j) => j.hung).map((j) => j.job),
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
    },
    spend: {
      heliusCreditsLast24h: spend.helius.creditsLast24h,
      heliusProjected30d: spend.helius.projected30d,
      anthropicTodayUsd: spend.anthropic.today.spentUsd,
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
      aiReviewer: "/stats/ops/ai",
      access: "/stats/ops/access",
    },
  };
}
