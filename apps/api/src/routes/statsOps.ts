import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from "fastify";
import { z } from "zod";
import { prisma, readProcessHeartbeats, redactUrl, type Env } from "@trenchscanner/core";
import type { RouteTimings } from "../routeTimings.js";
import type { OnDemandLiveRefresher } from "../liveRefresh.js";
import type { ReportCaches } from "./curated.js";
import { statsAuth } from "./statsAccess.js";
import { registerAdminOpsRoutes } from "./adminOps.js";
import { registerAdminInsightRoutes } from "./adminInsights.js";
import { registerAdminModelRoutes } from "./adminModels.js";
import { registerAdminUsageRoutes } from "./adminUsage.js";
import { registerAdminEnvRoutes } from "./adminEnv.js";
import { registerAdminJobRunRoutes } from "./adminJobRuns.js";
import { registerAdminRetrainRoutes } from "./adminRetrain.js";
import { registerFdsaRoutes } from "./fdsa.js";
import { SIDE_SUMMARY_MAX, sideWalletKolReport, sideWalletSummary } from "../sideWalletDiagnostics.js";
import {
  accessReport,
  buildDiagnostics,
  buildDailyPerformance,
  buildFitInputs,
  buildFreshnessReport,
  buildPricePaths,
  PERFORMANCE_DAILY_MAX_DAYS,
  PRICE_PATHS_MAX_MINTS,
  buildQueueReport,
  buildSpendReport,
  OPS_TOKEN_LIMIT_PER_MIN,
  TokenRateLimit,
} from "./statsDiagnostics.js";

/**
 * /stats/ops: the Admin tab's operational reads for scripts and cloud sessions (user ask
 * 2026-11-02: "make sure our API can provide this Claude with as much info as we need for complete
 * debugging ... secure and read-only"). A cloud session reaches the API over HTTPS with
 * STATS_API_TOKEN but has no admin wallet to sign in with, so the worker's full errors, the AI
 * reviewer, FDSA, the models, outside API usage and the trainer were only on the dashboard.
 *
 * It re-registers the admin read plugins in this scope instead of copying them, so the two views
 * never drift, and holds them to three rules:
 * - the STATS_API_TOKEN bearer, absent (404) without a long enough token, as the rest of /stats;
 * - GET/HEAD only, and only the paths in OPS_READS: the plugins also register their writes (the
 *   AI switch, FDSA pause/reset, Run now, Retrain now), and those answer 404 here whatever the
 *   token - their handlers are swapped out at registration, so a regression in the request guard
 *   still could not reach one. Reads that carry users' wallets (accounts, filters) are left out;
 * - every answer is scrubbed of credentials (scrubSecrets) before it leaves, since full error
 *   text can quote a URL with a key in it.
 */

/** The reads served here, relative to /stats/ops. Anything else under the prefix is a 404. */
export const OPS_READS: readonly string[] = [
  // Ours (below): the endpoint list, recent errors everywhere, and the trainer's runs.
  "/",
  // statsDiagnostics.ts (2026-12-03): the one-call summary and its sections.
  "/diagnostics",
  "/processes",
  "/freshness",
  "/spend",
  "/queues",
  "/access",
  "/errors",
  "/trainer",
  "/trainer/inputs",
  "/performance/daily",
  "/price-paths",
  "/job-runs",
  // sideWalletDiagnostics.ts (2026-12-08): the Side Wallet Checker's lists, near misses and labels.
  "/side-wallets",
  "/side-wallets/:kol",
  // routes/adminOps.ts
  "/overview",
  "/worker",
  "/hit-rates",
  "/db",
  "/storage",
  "/api",
  "/charts-health",
  "/ai",
  "/alerts",
  // routes/adminInsights.ts (not /filters: every filter with its owner's wallet)
  "/tokensage",
  "/tokensage/recent",
  "/tokensage/:mint",
  "/screen",
  "/screen/rejections",
  "/training",
  "/lookups",
  // routes/adminModels.ts, adminModelsDesk.ts and adminFeedSim.ts
  "/models/explain",
  "/models/:seat/calls",
  "/models/performance",
  "/models/ranking",
  "/models/calls/:id",
  "/models/desk",
  "/models/exit",
  "/feed-sim",
  // routes/adminUsage.ts
  "/api-usage",
  "/api-usage/tokensage",
  "/api-usage/helius",
  "/api-usage/trade-tape",
  // routes/adminEnv.ts: which vars are set, never their values
  "/env",
  // routes/adminJobRuns.ts and adminRetrain.ts: the queued requests, not the buttons
  "/jobs/run-now",
  "/curator/retrain",
  // routes/fdsa.ts
  "/fdsa",
  "/fdsa/positions",
  "/fdsa/record",
  "/fdsa/reviews",
  "/fdsa/lab",
  "/fdsa/replay",
];

const OPS_PREFIX = "/stats/ops";
const READ_METHODS = new Set(["GET", "HEAD"]);
const HOUR_MS = 3_600_000;

/** A route's path relative to the ops prefix, without a trailing slash ("/" for the root). */
function opsPath(url: string): string {
  const rel = url.startsWith(OPS_PREFIX) ? url.slice(OPS_PREFIX.length) : url;
  const trimmed = rel.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

const ALLOWED = new Set(OPS_READS);

/** Whether a registered route is one of the reads served here. */
export function isOpsRead(method: string | string[], url: string): boolean {
  const methods = Array.isArray(method) ? method : [method];
  return methods.every((m) => READ_METHODS.has(m.toUpperCase())) && ALLOWED.has(opsPath(url));
}

/** URL params a credential travels in (core's httpClient redactUrl uses the same list). */
const SECRET_PARAM = /[?&](?:api[-_]?key|key|token|secret|access_token|auth)=/i;
/** Hosts that carry the key in the path (Helius, QuickNode, Alchemy RPC URLs). */
const KEYED_HOST = /(?:helius|quiknode|quicknode|alchemy|ankr|triton|syndica|rpcpool)/i;

/** A value after a name or a scheme: the characters a key, token or password is made of. */
const SECRET_VALUE = "[A-Za-z0-9._~+/=-]{12,}";
/** The separator between a name and its value, in plain text or in JSON (escaped quotes). */
const NAME_SEP = `\\\\?["']?\\s*[:=]\\s*\\\\?["']?`;

/**
 * Removes anything shaped like a credential from a serialized answer: a URL with userinfo, a key
 * param or a keyed RPC host goes through core's redactUrl; Telegram bot tokens (in a URL path or
 * bare), Anthropic/OpenAI-style keys, AWS access key ids, Bearer and Basic values, and long
 * hex/base64 secrets after "key"/"secret"/"password"/"token" (or any upper-case env-style name
 * ending in one, such as STATS_API_TOKEN or WEB_PUSH_PRIVATE_KEY) are replaced outright. Plain
 * URLs (a token's image, a website) are left as they are, so the data stays useful. Defence in
 * depth: no ops answer is known to carry one (audit 2026-11-02, AP-12, 7 of 16 shapes got through
 * before the bot-token, Basic, env-name and AWS rules).
 */
export function scrubSecrets(text: string): string {
  return (
    text
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>\\]+/gi, (url) => {
        const hasUserinfo = /^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+@/i.test(url);
        if (!hasUserinfo && !SECRET_PARAM.test(url) && !KEYED_HOST.test(url)) return url;
        const redacted = redactUrl(url);
        // redactUrl leaves a string it can't parse alone; drop the whole thing then.
        return redacted === url ? "<redacted-url>" : redacted;
      })
      // A Telegram bot token: the bot id, a colon and the secret, whether in a Bot API URL or bare.
      .replace(/(?<![0-9])\d{6,12}:[A-Za-z0-9_-]{30,}/g, "<redacted-bot-token>")
      .replace(/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, "<redacted-key>")
      .replace(/\bAKIA[0-9A-Z]{16}\b/g, "<redacted-key>")
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, "$1 <redacted>")
      .replace(
        new RegExp(`\\b((?:api[-_]?key|secret|password|passwd|token)${NAME_SEP})${SECRET_VALUE}`, "gi"),
        "$1<redacted>",
      )
      .replace(
        new RegExp(
          `\\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|SECRET|TOKEN|PASSWORD)${NAME_SEP})${SECRET_VALUE}`,
          "g",
        ),
        "$1<redacted>",
      )
  );
}

/** The fields an admin's sign-in wallet is recorded in: who last changed a desk, who asked for a run. */
const ACTOR_FIELDS = "updatedBy|requestedBy|createdBy|changedBy|resolvedBy";
const ACTOR_WALLET = new RegExp(
  `"(${ACTOR_FIELDS})":"([1-9A-HJ-NP-Za-km-z]{4})[1-9A-HJ-NP-Za-km-z]{24,36}([1-9A-HJ-NP-Za-km-z]{4})"`,
  "g",
);

/**
 * Shortens an admin's wallet in a serialized answer to its first and last four characters. The
 * reads that list users' wallets are left out of /stats/ops, but the desk's `updatedBy` and the
 * queued requests' `requestedBy` still carried an admin's whole sign-in wallet to every holder of
 * the token (live audit 2026-12-04: fdsa, curator/retrain, jobs/run-now). Who acted stays
 * recognisable to the owner; the address is not handed on. Coin mints are untouched.
 */
export function maskActorWallets(text: string): string {
  return text.replace(ACTOR_WALLET, '"$1":"$2…$3"');
}

const accessSchema = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });

const dailySchema = z.object({
  days: z.coerce.number().int().min(1).max(PERFORMANCE_DAILY_MAX_DAYS).default(14),
});

/** A comma list of mint addresses (base58), at most PRICE_PATHS_MAX_MINTS. */
const pricePathsSchema = z.object({
  mints: z
    .string()
    .transform((v) => [
      ...new Set(
        v
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean),
      ),
    ])
    .pipe(
      z
        .array(z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/))
        .min(1)
        .max(PRICE_PATHS_MAX_MINTS),
    ),
});

const hoursSchema = z.object({ hours: z.coerce.number().int().min(1).max(168).default(24) });

/** One line per distinct error, most frequent first, so a flood of one failure reads as one row. */
async function groupedErrors(
  table: "AiReview" | "FdsaReview",
  since: Date,
): Promise<{ stage: string | null; error: string; count: number; lastAt: Date }[]> {
  const rows =
    table === "AiReview"
      ? await prisma.$queryRaw<{ stage: string | null; error: string; count: bigint; lastAt: Date }[]>`
          SELECT NULL::text AS stage, left("error", 200) AS error, count(*) AS count, max("createdAt") AS "lastAt"
          FROM "AiReview" WHERE "createdAt" > ${since} AND "error" IS NOT NULL
          GROUP BY 1, 2 ORDER BY count(*) DESC LIMIT 25`
      : await prisma.$queryRaw<{ stage: string | null; error: string; count: bigint; lastAt: Date }[]>`
          SELECT "stage", left("error", 200) AS error, count(*) AS count, max("createdAt") AS "lastAt"
          FROM "FdsaReview" WHERE "createdAt" > ${since} AND "error" IS NOT NULL
          GROUP BY 1, 2 ORDER BY count(*) DESC LIMIT 25`;
  return rows.map((r) => ({ ...r, count: Number(r.count) }));
}

/** Everything that recorded a failure in the window, across the worker, the AIs and outside APIs. */
export async function buildErrorsReport(hours: number) {
  const since = new Date(Date.now() - hours * HOUR_MS);
  const [
    heartbeats,
    aiTotals,
    aiErrors,
    fdsaTotals,
    fdsaErrors,
    desk,
    apiErrors,
    pendingRetrain,
    pendingRuns,
  ] = await Promise.all([
    prisma.systemHeartbeat.findMany({
      where: { lastError: { not: null } },
      select: { job: true, lastRunAt: true, lastSuccessAt: true, lastError: true },
      orderBy: { lastRunAt: "desc" },
    }),
    prisma.$queryRaw<{ total: bigint; errored: bigint }[]>`
        SELECT count(*) AS total, count(*) FILTER (WHERE "error" IS NOT NULL) AS errored
        FROM "AiReview" WHERE "createdAt" > ${since}`,
    groupedErrors("AiReview", since),
    prisma.$queryRaw<{ stage: string; total: bigint; errored: bigint; refused: bigint }[]>`
        SELECT "stage", count(*) AS total, count(*) FILTER (WHERE "error" IS NOT NULL) AS errored,
               count(*) FILTER (WHERE "refused") AS refused
        FROM "FdsaReview" WHERE "createdAt" > ${since} GROUP BY 1 ORDER BY 1`,
    groupedErrors("FdsaReview", since),
    prisma.fdsaDesk.findMany({ select: { id: true, lastError: true, lastRunAt: true, pausedReason: true } }),
    prisma.$queryRaw<
      {
        process: string;
        provider: string;
        endpoint: string;
        calls: bigint;
        errors: bigint;
        rateLimited: bigint;
      }[]
    >`
        SELECT "process", "provider", "endpoint", sum("calls") AS calls, sum("errors") AS errors,
               sum("rateLimited") AS "rateLimited"
        FROM "ApiUsage" WHERE "bucket" > ${since}
        GROUP BY 1, 2, 3 HAVING sum("errors") > 0 OR sum("rateLimited") > 0
        ORDER BY sum("errors") + sum("rateLimited") DESC LIMIT 50`,
    prisma.curatorRetrainRequest.count({ where: { startedAt: null } }),
    prisma.jobRunRequest.groupBy({ by: ["job"], where: { startedAt: null }, _count: { _all: true } }),
  ]);
  const ai = aiTotals[0];
  return {
    window: { hours, since },
    heartbeats: heartbeats.map((h) => ({
      ...h,
      // An error stamped before the last success is history, not a live failure.
      current: h.lastSuccessAt === null || h.lastSuccessAt < h.lastRunAt,
    })),
    aiReviewer: {
      reviews: Number(ai?.total ?? 0),
      errored: Number(ai?.errored ?? 0),
      errors: aiErrors,
    },
    fdsa: {
      byStage: fdsaTotals.map((r) => ({
        stage: r.stage,
        total: Number(r.total),
        errored: Number(r.errored),
        refused: Number(r.refused),
      })),
      errors: fdsaErrors,
      desks: desk,
    },
    outsideApis: apiErrors.map((r) => ({
      process: r.process,
      provider: r.provider,
      endpoint: r.endpoint,
      calls: Number(r.calls),
      errors: Number(r.errors),
      rateLimited: Number(r.rateLimited),
    })),
    pending: {
      retrainRequests: pendingRetrain,
      jobRunRequests: pendingRuns.map((r) => ({ job: r.job, count: r._count._all })),
    },
  };
}

/**
 * The trainer's recent model fits, the requests it picked up, and the deployed lineup. Without
 * `metrics` the fits leave out evalMetrics, which is most of the answer (1.2 MB for 30 fits,
 * audit 2026-11-02).
 */
export async function buildTrainerReport(limit: number, metrics = true) {
  const [models, statusCounts, retrains, runs] = await Promise.all([
    prisma.curatorModel.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        createdAt: true,
        contestant: true,
        kind: true,
        status: true,
        trainingRows: true,
        trainingFrom: true,
        trainingTo: true,
        evalMetrics: metrics,
        activatedAt: true,
        retiredAt: true,
      },
    }),
    prisma.$queryRaw<{ status: string; contestant: string | null; count: bigint; newest: Date }[]>`
      SELECT "status", "contestant", count(*) AS count, max("createdAt") AS newest
      FROM "CuratorModel" WHERE "createdAt" > now() - interval '7 days'
      GROUP BY 1, 2 ORDER BY 2 NULLS FIRST, 1`,
    prisma.curatorRetrainRequest.findMany({
      orderBy: { requestedAt: "desc" },
      take: 20,
      select: { id: true, requestedAt: true, startedAt: true },
    }),
    prisma.jobRunRequest.findMany({
      orderBy: { requestedAt: "desc" },
      take: 30,
      select: { id: true, job: true, requestedAt: true, startedAt: true },
    }),
  ]);
  return {
    models,
    last7d: statusCounts.map((r) => ({ ...r, count: Number(r.count) })),
    retrainRequests: retrains,
    jobRunRequests: runs,
  };
}

const sideSummarySchema = z.object({
  limit: z.coerce.number().int().min(1).max(SIDE_SUMMARY_MAX).default(60),
});
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const jobRunsSchema = z.object({
  job: z
    .string()
    .regex(/^[a-z0-9-]{1,40}$/)
    .optional(),
  days: z.coerce.number().int().min(1).max(60).default(7),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/**
 * The worker jobs' run history (core's jobRuns.ts; logging review 2026-11-29): each finished run
 * of a job that runs every ten minutes or less often, newest first - whether it failed, its first
 * error line, its counts and stage times. What the heartbeat's latest-run-only row can't say.
 */
export async function buildJobRunsReport(q: z.infer<typeof jobRunsSchema>) {
  const since = new Date(Date.now() - q.days * 86_400_000);
  const runs = await prisma.jobRun.findMany({
    where: { finishedAt: { gte: since }, ...(q.job ? { job: q.job } : {}) },
    orderBy: { finishedAt: "desc" },
    take: q.limit,
    select: {
      job: true,
      startedAt: true,
      finishedAt: true,
      durationMs: true,
      success: true,
      error: true,
      counts: true,
    },
  });
  return { since, runs };
}

const trainerSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  metrics: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

export async function registerStatsOpsRoutes(
  app: FastifyInstance,
  opts: {
    env: Env;
    timings?: RouteTimings;
    liveRefresher?: OnDemandLiveRefresher;
    reports: ReportCaches;
  },
) {
  // The operator's token only: a partner's (statsAccess.ts) is refused here like a wrong one.
  const auth = statsAuth(opts.env);
  const enabled = auth.operatorEnabled;
  // Per token, across every address (statsDiagnostics.ts); the per-address limit applies as well.
  const tokenLimit = new TokenRateLimit(OPS_TOKEN_LIMIT_PER_MIN);

  // Registration-time half of the read-only rule: a route that isn't an allowed read never gets
  // its own handler or hooks here, only a 404.
  app.addHook("onRoute", (route: RouteOptions) => {
    if (!isOpsRead(route.method, route.url)) {
      route.handler = async (_request: FastifyRequest, reply: FastifyReply) =>
        reply.code(404).send({ error: "not_found" });
      route.preHandler = undefined;
      route.preValidation = undefined;
      route.schema = undefined;
    }
  });

  // Request-time half: the token, then the method and path again.
  app.addHook("onRequest", async (request, reply) => {
    if (!enabled) return reply.code(404).send({ error: "not_found" });
    if (auth.identify(request.headers.authorization)?.kind !== "operator") {
      return reply.code(401).send({ error: "unauthorized" });
    }
    request.statsCaller = { kind: "operator" };
    if (!isOpsRead(request.method, request.routeOptions.url ?? request.url.split("?")[0] ?? "")) {
      return reply.code(404).send({ error: "not_found" });
    }
    const wait = tokenLimit.take();
    if (wait !== null) {
      reply.header("retry-after", String(wait));
      return reply.code(429).send({ error: "rate_limited", retryAfterSeconds: wait });
    }
    reply.header("cache-control", "no-store");
  });

  app.addHook("onSend", async (_request, _reply, payload) =>
    typeof payload === "string" ? maskActorWallets(scrubSecrets(payload)) : payload,
  );

  /** What is here: every read, so a session can find the one it needs. */
  app.get("/", async () => ({
    note: "Read-only operational reports (the dashboard Admin tab's reads). Bearer STATS_API_TOKEN. Start at /stats/ops/diagnostics.",
    reads: OPS_READS.filter((p) => p !== "/").map((p) => `${OPS_PREFIX}${p}`),
    alsoUnderStats: [
      "/stats/hit-rates",
      "/stats/db",
      "/stats/storage",
      "/stats/routes",
      "/stats/caches",
      "/stats/live",
      "/stats/models",
      "/stats/features",
      "/stats/screen-funnel",
      "/stats/export",
      "/stats/candles",
    ],
  }));

  /** Everything at a glance: processes, jobs, failures, spend, freshness, queues. */
  app.get("/diagnostics", async () => buildDiagnostics(opts.env));
  /** Each process's memory and event-loop stalls (core's processHeartbeat.ts), stale rows included. */
  app.get("/processes", async () => ({ processes: await readProcessHeartbeats() }));
  app.get("/freshness", async () => buildFreshnessReport());
  app.get("/spend", async () => buildSpendReport(opts.env));
  app.get("/queues", async () => buildQueueReport());
  /** Day by day: decisions, called and not called, the edge between them, by path. */
  app.get("/performance/daily", async (request, reply) => {
    const parsed = dailySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    return buildDailyPerformance(parsed.data.days);
  });
  /** Stored second-by-second price paths for a few coins, unpacked: ?mints=a,b,c. */
  app.get("/price-paths", async (request, reply) => {
    const parsed = pricePathsSchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    return buildPricePaths(parsed.data.mints);
  });
  /** The inputs the newest training run held out of its fits, and how many seats held each. */
  app.get("/trainer/inputs", async () => buildFitInputs());
  /** Who called /stats on this API instance, newest first (the caller kind and a hashed address). */
  app.get("/access", async (request, reply) => {
    const parsed = accessSchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    return accessReport(parsed.data.limit);
  });

  app.get("/errors", async (request, reply) => {
    const parsed = hoursSchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    return buildErrorsReport(parsed.data.hours);
  });

  app.get("/job-runs", async (request, reply) => {
    const parsed = jobRunsSchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    return buildJobRunsReport(parsed.data);
  });

  app.get("/trainer", async (request, reply) => {
    const parsed = trainerSchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    return buildTrainerReport(parsed.data.limit, parsed.data.metrics);
  });

  /** Every KOL's side-wallet list sizes and label counts, busiest first. */
  app.get("/side-wallets", async (request, reply) => {
    const parsed = sideSummarySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    }
    return sideWalletSummary(parsed.data.limit);
  });
  /** One KOL's group, coins, co-buyers below the list cutoffs, labels and removals. */
  app.get("/side-wallets/:kol", async (request, reply) => {
    const kol = (request.params as { kol?: string }).kol ?? "";
    if (!SOLANA_ADDRESS.test(kol)) return reply.code(400).send({ error: "not a valid address" });
    return sideWalletKolReport(kol);
  });

  await registerAdminOpsRoutes(app, {
    env: opts.env,
    timings: opts.timings,
    liveRefresher: opts.liveRefresher,
  });
  await registerAdminInsightRoutes(app);
  await registerAdminModelRoutes(app, { env: opts.env, reports: opts.reports });
  await registerAdminUsageRoutes(app, { env: opts.env });
  await registerAdminEnvRoutes(app, { env: opts.env });
  await registerAdminJobRunRoutes(app);
  await registerAdminRetrainRoutes(app);
  await app.register(async (fdsa) => registerFdsaRoutes(fdsa, { env: opts.env }), { prefix: "/fdsa" });
}
