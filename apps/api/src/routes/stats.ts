import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  A_GRADE_MODEL,
  A_GRADE_RULE,
  A_GRADE_SAMPLE_KIND,
  KOL_MAINS,
  prisma,
  Prisma,
  createLogger,
  dataOutagesBetween,
  describeExitPlan,
  HEURISTIC_CURATOR_SOURCE,
  describeWinTarget,
  winTargetRule,
  wonSql,
  type WinTargetRule,
  GOAL_WINDOW_MINUTES,
  CANDIDATE_EXTENDED_WATCH_HOURS,
  REPORTED_LABEL_RULE,
  walletSafetyCutsSql,
  firstCallOnRowSql,
  notRetiredModelSql,
  judgeLiftFromCounts,
  readAiReviewerSwitch,
  readWorkerConfig,
  type AiReviewerState,
  type Env,
  type MarketRow,
  LAUNCHER_TEXT_GUARD_MODEL,
} from "@trenchscanner/core";
import type { RouteTimings } from "../routeTimings.js";
import { cacheReport, SharedCache } from "../sharedCache.js";
import { buildOverhangBacktest } from "./statsOverhangBacktest.js";
import { buildOwnOverhangReport } from "./statsOwnOverhang.js";
import { marketCounts } from "../marketRows.js";
import type { OnDemandLiveRefresher } from "../liveRefresh.js";
import { exportQuerySchema, exportWindow, startExport } from "./statsExport.js";
import { buildScreenFunnel, SCREEN_FUNNEL_MAX_HOURS } from "../screenFunnel.js";
import { candleDiagnosis, recentCandleCoins, recentCandleSources } from "./candles.js";
import { bearerMatches, PARTNER_EXPORT_DATASETS, statsGuard, STATS_TOKEN_MIN_LENGTH } from "./statsAccess.js";

const logger = createLogger("stats");

const DAY_MS = 86_400_000;

// Re-exported: the other /stats plugins and their tests import them from here.
export { bearerMatches, STATS_TOKEN_MIN_LENGTH };

/** Below this many graded calls a rate is reported but not held against the targets. */
export const MIN_GRADED_FOR_VERDICT = 30;

/** Tight: this is a script's endpoint, and every call runs a dozen aggregates. */
const STATS_RATE_LIMIT = { max: 30, timeWindow: "1 minute" };

/**
 * Longest window one report may cover, whichever way the caller spells it (days, or since/until).
 * 90 since 2026-10-16: past CANDIDATE_OUTCOME_RETENTION_DAYS and MATCH_ARCHIVE_RETENTION_DAYS the
 * nightly cleanup keeps only the calls that ran, so a window reaching further back would count a
 * hit rate near 100% (env.ts, "winners only").
 */
export const MAX_WINDOW_DAYS = 90;

/** The window a since/until/days query asks for, in days, resolved the way the routes resolve it. */
export function windowDays(q: { days: number; since?: Date; until?: Date }, now = new Date()): number {
  const until = q.until ?? now;
  const since = q.since ?? new Date(until.getTime() - q.days * DAY_MS);
  return (until.getTime() - since.getTime()) / DAY_MS;
}

/** Where a since/until/days query's window starts, resolved the way windowDays resolves it. */
function windowStart(q: { days: number; since?: Date; until?: Date }, now = new Date()): Date {
  return q.since ?? new Date((q.until ?? now).getTime() - q.days * DAY_MS);
}

const querySchema = z
  .object({
    days: z.coerce.number().int().min(1).max(MAX_WINDOW_DAYS).default(30),
    since: z.coerce.date().optional(),
    until: z.coerce.date().optional(),
  })
  .refine((q) => !q.since || !q.until || q.since < q.until, { message: "since must be before until" })
  // `since` alone used to open the whole table: the cap on `days` only bound the default window.
  .refine((q) => windowDays(q) <= MAX_WINDOW_DAYS, {
    message: `window must be at most ${MAX_WINDOW_DAYS} days`,
  })
  // The cap on length alone let a short window sit wholly past the horizon (since=150d ago,
  // until=120d ago), where only the winners are left. A day's slack for a client's clock.
  .refine((q) => windowStart(q).getTime() >= Date.now() - (MAX_WINDOW_DAYS + 1) * DAY_MS, {
    message: `window must start within the last ${MAX_WINDOW_DAYS} days`,
  });

/** One group of graded calls - the shape every section of the report is built from. */
/**
 * AiReview rows created in [since, until), one per token: its first review with a verdict, else
 * its first row. A token re-reviewed after its veto cooled down still has one outcome, so the
 * reviewer's record counts it once.
 */
function aiReviewsOnePerToken(since: Date, until: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT DISTINCT ON ("tokenId") *
    FROM "AiReview"
    WHERE "createdAt" >= ${since} AND "createdAt" < ${until} AND "model" <> ${LAUNCHER_TEXT_GUARD_MODEL}
    ORDER BY "tokenId", ("decision" IS NULL), "createdAt"`;
}

export interface GradedCounts {
  /** Calls made in the window. */
  calls: number;
  /** Calls whose verdict is in (the rest are still inside their window, or lost their anchor). */
  graded: number;
  /** Doubled within 15 minutes from the alert price without first falling through the 50% stop. */
  won2x: number;
  /** Reached 4x within 30 minutes from the alert price, stop respected. */
  won4x: number;
  /**
   * Reached 10x within an hour from the alert price, stop respected - the third tier. Absent where
   * the source doesn't read it. A clean winner's tier settles up to an hour after the alert, so
   * a call still inside its hour counts as not yet.
   */
  won10x?: number;
  /**
   * Graded calls whose 10x tier is settled: every loss, plus the clean winners whose hour has
   * closed (or that already hit 10x or the stop). The 10x rate's denominator, so a winner still
   * inside its hour - or a legacy one the tier was never tracked for - doesn't read as a miss.
   */
  tenXGraded?: number;
  /** Doubled only after first falling through the stop - counted as losses. */
  doubledAfterStop: number;
  /**
   * Late runners: graded calls that missed the 2x inside the win window, never fell through the
   * stop inside the label window, and still reached 2x on the 24h watch. Counted as losses like
   * any miss; reported beside the rate so the calls that ran anyway aren't lost. Absent where the
   * source doesn't read it.
   */
  ranLater?: number;
  /**
   * Graded calls with a simulated return under the fixed exit plan (curation/profitSim.ts), and
   * the sum of those returns in percent of a stake. Absent where the source has no such number.
   */
  simCalls?: number;
  sumSimReturnPct?: number;
  /**
   * Of simCalls, the calls still riding their trailing share, priced at their latest reading
   * (CandidateOutcome.openReturnPct), where the source counts them in (the learning curve).
   */
  simOpen?: number;
  /**
   * Calls with no verdict that never will get one, so they are not "pending" either. Filter
   * alerts: a Match with no grading anchor (every match before grading shipped on 2026-10-03, or
   * one whose anchor write failed) has nothing for the watcher to close. Curated alerts: the row
   * closed with no price inside the win window (a worker outage, or a mint with no price), so the
   * watcher retired it ungraded.
   */
  ungradable?: number;
}

export interface GradedRates extends GradedCounts {
  pending: number;
  hitRate2xPct: number | null;
  hitRate4xPct: number | null;
  /** won10x over the calls whose 10x tier is settled (tenXGraded); null where the source doesn't read it or nothing is graded. */
  hitRate10xPct: number | null;
  /** ranLater over the graded calls; null where the source doesn't read it or nothing is graded. */
  ranLaterPct: number | null;
  /** Average simulated return per graded call under the exit plan, in percent; null with none. */
  avgSimReturnPct: number | null;
  /** Total simulated return, in percent of one stake (one stake per call); null with none. */
  totalSimReturnPct: number | null;
  /**
   * Held against CURATED_TARGET_WIN_RATE_PCT / CURATED_TARGET_GOAL_RATE_PCT. "insufficient-data"
   * below MIN_GRADED_FOR_VERDICT graded calls - a 3-for-4 start says nothing yet.
   */
  verdict: "meets-targets" | "below-targets" | "insufficient-data";
}

export interface Targets {
  hitRate2xPct: number;
  hitRate4xPct: number;
}

function pct(n: number, d: number): number | null {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}

/** Turns raw counts into the rates and target verdict the report shows. */
export function withRates(
  c: GradedCounts,
  targets: Targets,
  minGraded = MIN_GRADED_FOR_VERDICT,
): GradedRates {
  const hitRate2xPct = pct(c.won2x, c.graded);
  const hitRate4xPct = pct(c.won4x, c.graded);
  let verdict: GradedRates["verdict"] = "insufficient-data";
  if (c.graded >= minGraded) {
    verdict =
      (hitRate2xPct ?? 0) >= targets.hitRate2xPct && (hitRate4xPct ?? 0) >= targets.hitRate4xPct
        ? "meets-targets"
        : "below-targets";
  }
  const simCalls = c.simCalls ?? 0;
  const simSum = c.sumSimReturnPct ?? 0;
  return {
    ...c,
    pending: c.calls - c.graded - (c.ungradable ?? 0),
    hitRate2xPct,
    hitRate4xPct,
    hitRate10xPct: c.won10x !== undefined ? pct(c.won10x, c.tenXGraded ?? c.graded) : null,
    ranLaterPct: c.ranLater !== undefined ? pct(c.ranLater, c.graded) : null,
    avgSimReturnPct: simCalls > 0 ? Math.round((simSum / simCalls) * 10) / 10 : null,
    totalSimReturnPct: simCalls > 0 ? Math.round(simSum * 10) / 10 : null,
    verdict,
  };
}

/** Sums groups into one - for the totals line above a breakdown. */
export function sumCounts(rows: GradedCounts[]): GradedCounts {
  return rows.reduce<GradedCounts>(
    (acc, r) => ({
      calls: acc.calls + r.calls,
      graded: acc.graded + r.graded,
      won2x: acc.won2x + r.won2x,
      won4x: acc.won4x + r.won4x,
      doubledAfterStop: acc.doubledAfterStop + r.doubledAfterStop,
      ...(acc.won10x !== undefined || r.won10x !== undefined
        ? {
            won10x: (acc.won10x ?? 0) + (r.won10x ?? 0),
            tenXGraded: (acc.tenXGraded ?? acc.graded) + (r.tenXGraded ?? r.graded),
          }
        : {}),
      ...(acc.ungradable !== undefined || r.ungradable !== undefined
        ? { ungradable: (acc.ungradable ?? 0) + (r.ungradable ?? 0) }
        : {}),
      ...(acc.ranLater !== undefined || r.ranLater !== undefined
        ? { ranLater: (acc.ranLater ?? 0) + (r.ranLater ?? 0) }
        : {}),
      ...(acc.simCalls !== undefined || r.simCalls !== undefined
        ? {
            simCalls: (acc.simCalls ?? 0) + (r.simCalls ?? 0),
            sumSimReturnPct: (acc.sumSimReturnPct ?? 0) + (r.sumSimReturnPct ?? 0),
          }
        : {}),
    }),
    { calls: 0, graded: 0, won2x: 0, won4x: 0, doubledAfterStop: 0 },
  );
}

/** Postgres returns count(*) as bigint; every column of a counts row comes back through here. */
type RawCounts = {
  calls: bigint;
  graded: bigint;
  won2x: bigint;
  won4x: bigint;
  /** Only on the queries that read the 10x tier. */
  won10x?: bigint;
  ten_x_graded?: bigint;
  doubled_after_stop: bigint;
  /** Only on the queries that read a simulated return. */
  sim_calls?: bigint;
  sim_sum?: number | null;
  /** Only on the queries whose calls can close with no verdict. */
  ungradable?: bigint;
  /** Only on the curated queries, which watch every call for 24h (see RAN_LATER). */
  ran_later?: bigint;
};

function toCounts(r: RawCounts): GradedCounts {
  return {
    calls: Number(r.calls),
    graded: Number(r.graded),
    won2x: Number(r.won2x),
    won4x: Number(r.won4x),
    doubledAfterStop: Number(r.doubled_after_stop),
    ...(r.won10x !== undefined
      ? {
          won10x: Number(r.won10x),
          tenXGraded: Number(r.ten_x_graded ?? r.graded),
        }
      : {}),
    ...(r.sim_calls !== undefined
      ? { simCalls: Number(r.sim_calls), sumSimReturnPct: Number(r.sim_sum ?? 0) }
      : {}),
    ...(r.ungradable !== undefined ? { ungradable: Number(r.ungradable) } : {}),
    ...(r.ran_later !== undefined ? { ranLater: Number(r.ran_later) } : {}),
  };
}

/**
 * A curated call counted as a late runner (GradedCounts.ranLater), over the CuratedAlert `a` /
 * CandidateOutcome `co` join: graded, missed the 2x, stayed above the stop through the label
 * window, and its 24h run peak still reached 2x. The same "survived" test as RUN_DOUBLINGS
 * (curation/laneStore.ts). Curated alerts are on the 24h watch from the start, so their run peak
 * is known; a call still inside its day counts once its peak so far gets there.
 */
const RAN_LATER = Prisma.sql`
  count(*) FILTER (WHERE COALESCE(a."hit2xIn1h", co."hit2xIn1h") IS FALSE
                     AND COALESCE(a."maxDrawdown1hPct",
                                  (co."low1hPriceUsd" / NULLIF(co."anchorPriceUsd", 0) - 1) * 100, -100) > -50
                     AND COALESCE(a."peak24hReturnPct", co."peak24hReturnPct",
                                  (co."peak24hPriceUsd" / NULLIF(co."anchorPriceUsd", 0) - 1) * 100, 0) >= 100)`;

/**
 * The baseline a model's pick has to beat: every "event" moment anchored since `since` that passes
 * the wallet safety cuts and was graded under a reported label rule - the same market as the week
 * chart's Market line (learningCurve.ts) and the leaderboard's lift (liveMarketLift in
 * curation/laneStore.ts), so the three never disagree about what "the market" did. Cycle moments
 * only: the fast path's "entry" rows (29% of decision rows at 21% against 16% on 2026-11-02, audit
 * GF-8) are not in it, and the pages say so (user decision: label the baseline "cycle moments"). The hit-rate
 * report's samples.byKind stays the raw count of every banked row. The leaderboard carries it so
 * the Models vs baseline chart can switch windows without the full insights report.
 */
export async function baselineRates(
  since: Date,
  targets: Targets,
  /** The window's end; open (up to now) unless given, as the leaderboard reads it. */
  until?: Date,
  /** The market's rows over the window when the caller holds them (marketRows.ts); read here otherwise. */
  rows?: readonly MarketRow[] | null,
  /**
   * The rule the 2x count follows: the reported one (WIN_TARGET_RULE), unless the caller sets it
   * beside figures on the classic label (the leaderboard's scores).
   */
  rule: WinTargetRule = winTargetRule(),
): Promise<GradedRates> {
  if (rows) {
    // The baseline never carried a simulated return; leave it off so the answer stays the same shape.
    const { sim_calls: _calls, sim_sum: _sum, sim_open: _open, ...counts } = marketCounts(rows, rule);
    return withRates(toCounts(counts), targets);
  }
  const [row] = await prisma.$queryRaw<RawCounts[]>`
    SELECT count(*) AS calls,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL) AS graded,
           count(*) FILTER (WHERE ${wonSql(["co."], rule)}) AS won2x,
           count(*) FILTER (WHERE co."hit4xIn1h") AS won4x,
           count(*) FILTER (WHERE co."hit10xIn1h") AS won10x,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL
                              AND (co."hit10xIn1h" IS NOT NULL OR NOT (co."hit2xIn1h" AND NOT COALESCE(co."disqualified", false)))) AS ten_x_graded,
           count(*) FILTER (WHERE co."disqualified") AS doubled_after_stop
    FROM "CandidateOutcome" co
    WHERE co."sampleKind" = 'event' AND co."anchorAt" >= ${since}
      ${until ? Prisma.sql`AND co."anchorAt" < ${until}` : Prisma.empty}
      AND co."labelRule" >= ${REPORTED_LABEL_RULE}
      AND ${walletSafetyCutsSql(Prisma.raw('co."features"'))}`;
  return withRates(
    row
      ? toCounts(row)
      : { calls: 0, graded: 0, won2x: 0, won4x: 0, doubledAfterStop: 0, won10x: 0, tenXGraded: 0 },
    targets,
  );
}

/**
 * The read-only hit-rate report: how production alerts grade under the current rules - a win is
 * 2x within 15 minutes (goal 4x within 30) of the alert price, and a 50% drop before the double is a loss
 * (see curation/labels.ts). Every figure comes from the same CandidateOutcome labels the feed's
 * own stats use; nothing here grades anything itself.
 *
 * Not behind a session: it exists for scripts and cloud sessions that can reach the API over
 * HTTPS but not the database. Guarded by STATS_API_TOKEN instead, and absent (404) without one.
 * A partner's token (STATS_PARTNER_TOKENS, statsAccess.ts) reaches the hit rates (trimmed), the
 * alerts and paths exports and the candles' bars here; every other route answers it 404.
 */
export async function registerStatsRoutes(
  app: FastifyInstance,
  opts: { env: Env; timings?: RouteTimings; liveRefresher?: OnDemandLiveRefresher },
) {
  const token = opts.env.STATS_API_TOKEN;
  if (token && token.length < STATS_TOKEN_MIN_LENGTH) {
    logger.warn(`STATS_API_TOKEN is shorter than ${STATS_TOKEN_MIN_LENGTH} characters - /stats is disabled`);
  }

  const targets: Targets = {
    hitRate2xPct: opts.env.CURATED_TARGET_WIN_RATE_PCT,
    hitRate4xPct: opts.env.CURATED_TARGET_GOAL_RATE_PCT,
  };

  // The operator's routes, and the few a partner may read too (statsAccess.ts PARTNER_READS).
  const guard = statsGuard(opts.env, { partner: false });
  const partnerGuard = statsGuard(opts.env, { partner: true });

  app.get(
    "/hit-rates",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: partnerGuard },
    async (request, reply) => {
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) {
        reply.code(400).send({ error: "invalid_query", details: parsed.error.flatten() });
        return;
      }
      const until = parsed.data.until ?? new Date();
      const since = parsed.data.since ?? new Date(until.getTime() - parsed.data.days * DAY_MS);
      reply.header("cache-control", "no-store");
      const report = await buildHitRateReport(since, until, targets, opts.env);
      return request.statsCaller?.kind === "partner" ? partnerHitRateView(report) : report;
    },
  );
  /**
   * What the database is busy with right now, and how big the hot tables are - the half of the
   * worker's performance that /health/worker's stage timings can't explain on their own (a stage
   * that is slow because its query is slow, or because the database is saturated by something
   * else), plus any INVALID index and the statements that took the most time (pg_stat_statements).
   * Same token guard as the report above. Statement text is Prisma's parameterized SQL or Postgres's
   * normalized form, so it carries placeholders, never bound values.
   */
  app.get("/db", { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: guard }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return buildDbReport();
  });

  /**
   * Overhang backtested on the trade tape's called coins (statsOverhangBacktest.ts): did the
   * holders' unsold profit over the curve's SOL at the call say how the call ended. A join over
   * every holder row of the window's coins, so one fill serves ten minutes of readers.
   */
  const overhangBacktestQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });
  const overhangBacktestCache = new Map<
    number,
    SharedCache<Awaited<ReturnType<typeof buildOverhangBacktest>>>
  >();
  app.get(
    "/overhang-backtest",
    { config: { rateLimit: { max: 6, timeWindow: "1 minute" } }, preHandler: guard },
    async (request, reply) => {
      const q = overhangBacktestQuery.safeParse(request.query);
      if (!q.success) return reply.code(400).send({ error: "days must be 1 to 90" });
      reply.header("cache-control", "no-store");
      const { days } = q.data;
      let cache = overhangBacktestCache.get(days);
      if (!cache) overhangBacktestCache.set(days, (cache = new SharedCache(10 * 60_000)));
      return cache.get(() => buildOverhangBacktest(days));
    },
  );

  /**
   * The on-chain Overhang readings' cost in Helius credits, their cover, and how they sit against
   * CoinGecko's (statsOwnOverhang.ts).
   */
  const ownOverhangQuery = z.object({ days: z.coerce.number().int().min(1).max(30).default(7) });
  app.get(
    "/own-overhang",
    { config: { rateLimit: { max: 6, timeWindow: "1 minute" } }, preHandler: guard },
    async (request, reply) => {
      const q = ownOverhangQuery.safeParse(request.query);
      if (!q.success) return reply.code(400).send({ error: "days must be 1 to 30" });
      reply.header("cache-control", "no-store");
      return buildOwnOverhangReport(q.data.days);
    },
  );

  /**
   * Each KOL main wallet in core's KOL_MAINS and the roster entries the worker sorted as its Known
   * Sides (KolWallet.mainWallet): how to check a new KOL_MAINS entry matched the wallets it should.
   */
  app.get(
    "/kol-known-sides",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: guard },
    async (_request, reply) => {
      reply.header("cache-control", "no-store");
      const mains = KOL_MAINS.map((m) => m.wallet);
      const rows = await prisma.kolWallet.findMany({
        where: { OR: [{ wallet: { in: mains } }, { mainWallet: { in: mains } }] },
        select: { wallet: true, name: true, twitter: true, mainWallet: true, source: true },
        orderBy: { wallet: "asc" },
      });
      return {
        mains: mains.map((wallet) => ({
          wallet,
          row: rows.find((r) => r.wallet === wallet) ?? null,
          knownSides: rows.filter((r) => r.mainWallet === wallet),
        })),
      };
    },
  );

  /**
   * Where the database's disk goes and how fast each table fills: every table's heap, TOAST and
   * index size with rows inserted/deleted since the stats reset, a week of daily row counts for
   * the tables that grow with launches, and a 1% sample of TokenSnapshot split by how old each row
   * is and whether its token ever mattered (a training row, a filter alert, a curated call). This
   * is what retention is tuned from - see apps/worker/src/jobs/cleanupJob.ts.
   */
  // A full Token scan plus a snapshot sample: one fill serves every reader for a while, so a
  // script polling it can't keep the database busy with it.
  const storageCache = new SharedCache<Awaited<ReturnType<typeof buildStorageReport>>>(5 * 60_000);
  app.get(
    "/storage",
    { config: { rateLimit: { max: 6, timeWindow: "1 minute" } }, preHandler: guard },
    async (_request, reply) => {
      reply.header("cache-control", "no-store");
      return storageCache.get(buildStorageReport);
    },
  );

  /**
   * The admin safety-screen panel's funnel, per mint: every token discovered in the last `hours`
   * with whether it was ever priced, scanned in the band, and passed - see screenFunnel.ts.
   */
  const funnelQuery = z.object({
    hours: z.coerce.number().int().min(1).max(SCREEN_FUNNEL_MAX_HOURS).default(1),
    /** Each token's snapshot minutes too (see ScreenFunnelRow.snapshotMinutes). */
    minutes: z.enum(["true", "false"]).default("false"),
  });
  app.get(
    "/screen-funnel",
    { config: { rateLimit: { max: 6, timeWindow: "1 minute" } }, preHandler: guard },
    async (request, reply) => {
      const parsed = funnelQuery.safeParse(request.query);
      if (!parsed.success) {
        reply.code(400).send({ error: "invalid_query", details: parsed.error.flatten() });
        return;
      }
      reply.header("cache-control", "no-store");
      return buildScreenFunnel(parsed.data.hours, {
        minutes: parsed.data.minutes === "true",
        band: { min: opts.env.MCAP_FILTER_MIN, max: opts.env.MCAP_FILTER_MAX },
      });
    },
  );

  /**
   * How long each API route has been taking to answer on this instance: count, p50/p95/p99, max
   * and the 5xx share, slowest p95 first - see routeTimings.ts. The dashboard's routes all need a
   * subscriber session, so this is how a script sees their real speed.
   */
  app.get(
    "/routes",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: guard },
    async (_request, reply) => {
      reply.header("cache-control", "no-store");
      return {
        since: opts.timings?.since ?? null,
        uptimeSeconds: Math.round(process.uptime()),
        routes: opts.timings?.summary() ?? [],
      };
    },
  );

  /**
   * The shared report caches (sharedCache.ts cacheReport): each one's TTL, how old its answer is,
   * how long its fills take, and how often a reader waited on one. Per process, since its start.
   */
  app.get(
    "/caches",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: guard },
    async (_request, reply) => {
      reply.header("cache-control", "no-store");
      return { uptimeSeconds: Math.round(process.uptime()), caches: cacheReport() };
    },
  );

  /**
   * Row-level data for offline research: training rows (with features, labels and the stored
   * price aggregates), their snapshot price paths, curated alerts, shadow picks, AI reviews, the
   * Top Models pick history and what Telegram sent, for a date range, as gzipped JSONL or CSV. Read-only and streamed a page at a time, so a
   * 60-day pull never sits in memory. See statsExport.ts for the datasets and their columns.
   */
  app.get(
    "/export",
    { config: { rateLimit: { max: 12, timeWindow: "1 minute" } }, compress: false, preHandler: partnerGuard },
    async (request, reply) => {
      const parsed = exportQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        reply.code(400).send({ error: "invalid_query", details: parsed.error.flatten() });
        return;
      }
      const q = parsed.data;
      const partner = request.statsCaller?.kind === "partner";
      // A partner's datasets only, and never the last free export slot, so an outside pull can't
      // keep the operator's own exports waiting.
      if (partner && !PARTNER_EXPORT_DATASETS.includes(q.dataset)) {
        reply.code(404).send({ error: "not_found" });
        return;
      }
      const { since, until } = exportWindow(q);
      // A partner's paths are the calls' paths, not the banked training sample (statsExport.ts calledOnly).
      const stream = startExport(
        partner ? { ...q, calledOnly: true } : q,
        since,
        until,
        partner ? { maxInFlight: 1 } : {},
      );
      if (!stream) {
        reply.code(429).send({ error: "export_busy" });
        return;
      }
      const day = (d: Date) => d.toISOString().slice(0, 10);
      reply
        .header("cache-control", "no-store")
        .header("content-type", "application/gzip")
        .header(
          "content-disposition",
          `attachment; filename="trenchscanner-${q.dataset}-${day(since)}-${day(until)}.${q.format}.gz"`,
        );
      return reply.send(stream);
    },
  );

  /**
   * How fresh the market caps on open pages really are: the age of every live reading for tokens
   * a page fetched in the last two minutes, and what this instance's live refresher has spent
   * keeping them that way (see liveRefresh.ts and routes/live.ts).
   */
  app.get(
    "/live",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: guard },
    async (_request, reply) => {
      reply.header("cache-control", "no-store");
      return buildLiveFreshnessReport(opts.liveRefresher);
    },
  );
  /**
   * The token chart's candles as a subscriber's chart gets them, with what they were built from and
   * any stretch drawn flat over a source's bars (routes/candles.ts candleDiagnosis), so a cloud
   * session can check the charts without a subscriber's sign-in. No mint: the coins charts asked
   * the candle store about lately.
   */
  app.get(
    "/candles",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: guard },
    async (_request, reply) => {
      reply.header("cache-control", "no-store");
      return recentCandleCoins();
    },
  );
  app.get(
    "/candles/sources",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: guard },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      return recentCandleSources(Number((request.query as { minutes?: string }).minutes ?? 60));
    },
  );
  app.get(
    "/candles/:mint",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: partnerGuard },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const out = await candleDiagnosis((request.params as { mint: string }).mint, request.query);
      if ("error" in out) {
        reply.code(400);
        return out;
      }
      // A partner gets the chart's bars and the paging cursor, not how the store built them.
      if (request.statsCaller?.kind === "partner") {
        return { mint: out.mint, tf: out.tf, bars: out.answer, next: out.next };
      }
      return out;
    },
  );
}

/** The /stats/live report; the admin panel's API section shows the same figures. */
export async function buildLiveFreshnessReport(liveRefresher?: OnDemandLiveRefresher) {
  const [ages] = await prisma.$queryRaw<
    { viewed: bigint; withReading: bigint; p50: number | null; p95: number | null; max: number | null }[]
  >`
    SELECT count(*) AS viewed,
           count("liveDataAt") AS "withReading",
           percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM now() - "liveDataAt")) AS p50,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM now() - "liveDataAt")) AS p95,
           max(extract(epoch FROM now() - "liveDataAt"))::float8 AS max
    FROM "Token"
    WHERE "lastViewedAt" > now() - interval '2 minutes'`;
  const round = (v: number | null | undefined) =>
    v === null || v === undefined ? null : Math.round(v * 10) / 10;
  return {
    viewedLast2Min: Number(ages?.viewed ?? 0),
    withLiveReading: Number(ages?.withReading ?? 0),
    readingAgeSeconds: { p50: round(ages?.p50), p95: round(ages?.p95), max: round(ages?.max) },
    refresher: liveRefresher?.stats() ?? null,
  };
}

interface WinnerRunRow {
  population: string;
  winners: bigint;
  finished: bigint;
  median_multiple: number | null;
  best_multiple: number | null;
  reached_4x: bigint;
  reached_10x: bigint;
  median_minutes: number | null;
}

/** One population's winner runs, as the report shows them. */
export function toWinnerRuns(r: WinnerRunRow) {
  const finished = Number(r.finished);
  const round1 = (v: number | null) => (v === null ? null : Math.round(Number(v) * 10) / 10);
  const share = (n: bigint) => (finished > 0 ? Math.round((Number(n) / finished) * 1000) / 10 : null);
  return {
    population: r.population,
    /** Clean winners in the window. */
    winners: Number(r.winners),
    /** Of those, how many have finished their run watch (the rest are still being watched). */
    finished,
    /** The median winner's run peak, as a multiple of the alert price. */
    medianPeakMultiple: round1(r.median_multiple),
    bestPeakMultiple: round1(r.best_multiple),
    /** Share of finished winners whose run went on to 4x / 10x at some point in the 24h watch. */
    reached4xPct: share(r.reached_4x),
    reached10xPct: share(r.reached_10x),
    /** Median minutes from the alert to the run peak. */
    medianMinutesToPeak: round1(r.median_minutes),
  };
}

/** AI_REVIEW_MODE as the Admin switch lets it run (core's curation/aiSwitch.ts). */
export function effectiveAiReviewMode(
  state: AiReviewerState,
  mode: Env["AI_REVIEW_MODE"],
): Env["AI_REVIEW_MODE"] {
  if (state === "off") return "off";
  if (state === "admins" && mode === "gate") return "shadow";
  return mode;
}

/**
 * How the reviewer runs, from the scanner's heartbeat (core's config/workerConfig.ts): the reviewer
 * runs on the worker, and the documented setup keeps ANTHROPIC_API_KEY off this API service, so the
 * API's own env said "off" for a judge that was running. The API's env is the fallback only when
 * the heartbeat carries no config (an older worker, or no scan yet), as Admin › AI does.
 */
export function aiReviewerRunMode(
  state: AiReviewerState,
  worker: ReturnType<typeof readWorkerConfig>,
  env: Pick<Env, "AI_REVIEW_MODE" | "ANTHROPIC_API_KEY">,
): {
  mode: Env["AI_REVIEW_MODE"];
  configuredMode: Env["AI_REVIEW_MODE"];
  keySet: boolean;
  reportedBy: "worker" | "api";
} {
  const workerMode = worker?.settings.aiReviewMode;
  const configuredMode =
    workerMode === "off" || workerMode === "shadow" || workerMode === "gate"
      ? workerMode
      : env.AI_REVIEW_MODE;
  const workerKey = worker?.credentials.anthropicApiKey;
  const keySet = workerKey ?? env.ANTHROPIC_API_KEY.length > 0;
  return {
    mode: keySet ? effectiveAiReviewMode(state, configuredMode) : "off",
    configuredMode,
    keySet,
    reportedBy: workerKey === undefined ? "api" : "worker",
  };
}

/**
 * The hit-rate report as a partner sees it: the rules, the targets and how the models' calls
 * graded. Left out: other users' filters (names and ids, byFilter), the AI reviewer's setup
 * (mode, whether a key is set, its playbooks), shadow emissions and the banking samples.
 */
export function partnerHitRateView(report: Awaited<ReturnType<typeof buildHitRateReport>>) {
  return {
    window: report.window,
    rules: report.rules,
    targets: report.targets,
    minGradedForVerdict: report.minGradedForVerdict,
    curatedAlerts: report.curatedAlerts,
    curatorConfidenceBands: report.curatorConfidenceBands,
    winnerRuns: report.winnerRuns,
  };
}

/** Exported for the route test; the route above is the only caller in production. */
export async function buildHitRateReport(
  since: Date,
  until: Date,
  targets: Targets,
  env: Env,
  // The Model tab never shows per-filter rows, and the Match aggregate is the report's heaviest
  // read, so it asks for the report without them.
  opts: { includeFilterMatches?: boolean } = {},
) {
  // A curated alert carries outcome copies once its window closes; until the copy lands (or after
  // its training row is pruned) the linked row is the other source. Either way the same label.
  const curatedCountCols = Prisma.sql`
           count(*) AS calls,
           count(*) FILTER (WHERE COALESCE(a."hit2xIn1h", co."hit2xIn1h") IS NOT NULL) AS graded,
           count(*) FILTER (WHERE ${wonSql(["a.", "co."])}) AS won2x,
           count(*) FILTER (WHERE COALESCE(a."hit4xIn1h", co."hit4xIn1h")) AS won4x,
           count(*) FILTER (WHERE COALESCE(a."hit10xIn1h", co."hit10xIn1h")) AS won10x,
           count(*) FILTER (WHERE COALESCE(a."hit2xIn1h", co."hit2xIn1h") IS NOT NULL
                              AND (COALESCE(a."hit10xIn1h", co."hit10xIn1h") IS NOT NULL OR NOT (COALESCE(a."hit2xIn1h", co."hit2xIn1h") AND NOT COALESCE(a."disqualified", co."disqualified", false)))) AS ten_x_graded,
           count(*) FILTER (WHERE COALESCE(a."disqualified", co."disqualified")) AS doubled_after_stop,
           count(COALESCE(a."simReturnPct", co."simReturnPct"))
             FILTER (WHERE COALESCE(a."hit2xIn1h", co."hit2xIn1h") IS NOT NULL) AS sim_calls,
           sum(COALESCE(a."simReturnPct", co."simReturnPct"))
             FILTER (WHERE COALESCE(a."hit2xIn1h", co."hit2xIn1h") IS NOT NULL)::float8 AS sim_sum,
           count(*) FILTER (WHERE COALESCE(a."hit2xIn1h", co."hit2xIn1h") IS NULL
                              AND (a."outcomeFinalizedAt" IS NOT NULL
                                   OR (co."finalized24hAt" IS NOT NULL AND co."finalizedAt" IS NULL))) AS ungradable,
           ${RAN_LATER} AS ran_later`;
  const curatedFrom = Prisma.sql`
    FROM "CuratedAlert" a
    LEFT JOIN "CandidateOutcome" co ON co."id" = a."candidateOutcomeId"
    WHERE a."createdAt" >= ${since} AND a."createdAt" < ${until} AND ${notRetiredModelSql()}`;

  // By curator (a."source": the heuristic, or one CuratorModel version, each of which calls a
  // token once at most).
  const curatedRows = prisma.$queryRaw<(RawCounts & { source: string })[]>`
    SELECT a."source" AS source, ${curatedCountCols}
    ${curatedFrom}
    GROUP BY a."source"
    ORDER BY calls DESC`;

  // Every curator's calls together, each token once: several models calling one token share its
  // grading row, and counting it once per model would read high (firstCallOnRowSql).
  const curatedTotalRows = prisma.$queryRaw<RawCounts[]>`
    SELECT ${curatedCountCols}
    ${curatedFrom}
      AND ${firstCallOnRowSql()}`;

  // The same calls by contestant ledger (CuratedAlert.model) - the curator contest's live records.
  const modelRows = prisma.$queryRaw<(RawCounts & { model: string })[]>`
    SELECT COALESCE(a."model", 'unassigned') AS model, ${curatedCountCols}
    ${curatedFrom}
    GROUP BY 1
    ORDER BY calls DESC`;

  // The same calls by conviction tier (CuratedAlert.tier): the high-conviction tier is the
  // precision-curve top the feed is operated by, so its own rate is the one to watch. Each tier
  // counts a token once, however many models called it at that tier.
  const tierRows = prisma.$queryRaw<(RawCounts & { tier: string })[]>`
    SELECT COALESCE(a."tier", 'untiered') AS tier, ${curatedCountCols}
    ${curatedFrom}
      AND ${firstCallOnRowSql({ sameColumn: "tier" })}
    GROUP BY 1
    ORDER BY 1`;

  // The A-grade tier in shadow (core curation/aGrade.ts): Top Slice's calls on fast-path rows,
  // each decision row once. Graded here a week before it can replace the high-conviction tier.
  const aGradeRows = prisma.$queryRaw<RawCounts[]>`
    SELECT ${curatedCountCols}
    ${curatedFrom}
      AND a."model" = ${A_GRADE_MODEL} AND co."sampleKind" = ${A_GRADE_SAMPLE_KIND}
      AND ${firstCallOnRowSql({ sameColumn: "model" })}`;

  // Data continuity: when the newest training sample was banked, and how many in the last hour.
  // A feed that has stopped banking samples has stopped learning.
  const continuityRows = prisma.$queryRaw<{ newest: Date | null; last_hour: bigint }[]>`
    SELECT max("anchorAt") AS newest,
           count(*) FILTER (WHERE "anchorAt" >= now() - INTERVAL '1 hour') AS last_hour
    FROM "CandidateOutcome"
    WHERE "sampleKind" IN ('hourly', 'event') AND "anchorAt" >= now() - INTERVAL '7 days'`;

  const shadowCountCols = Prisma.sql`
           count(*) AS calls,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL) AS graded,
           count(*) FILTER (WHERE ${wonSql(["co."])}) AS won2x,
           count(*) FILTER (WHERE co."hit4xIn1h") AS won4x,
           count(*) FILTER (WHERE co."hit10xIn1h") AS won10x,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL
                              AND (co."hit10xIn1h" IS NOT NULL OR NOT (co."hit2xIn1h" AND NOT COALESCE(co."disqualified", false)))) AS ten_x_graded,
           count(*) FILTER (WHERE co."disqualified") AS doubled_after_stop,
           count(co."simReturnPct") FILTER (WHERE co."hit2xIn1h" IS NOT NULL) AS sim_calls,
           sum(co."simReturnPct") FILTER (WHERE co."hit2xIn1h" IS NOT NULL)::float8 AS sim_sum`;
  const shadowFrom = Prisma.sql`
    FROM "CuratedShadowEmission" s
    LEFT JOIN "CandidateOutcome" co ON co."id" = s."candidateOutcomeId"
    WHERE s."createdAt" >= ${since} AND s."createdAt" < ${until}`;
  const shadowRows = prisma.$queryRaw<(RawCounts & { source: string })[]>`
    SELECT s."source" AS source, ${shadowCountCols}
    ${shadowFrom}
    GROUP BY s."source"
    ORDER BY calls DESC`;
  // The bench's calls together, each token once (as curatedTotalRows).
  const shadowTotalRows = prisma.$queryRaw<RawCounts[]>`
    SELECT ${shadowCountCols}
    ${shadowFrom}
      AND ${firstCallOnRowSql({ alias: "s", table: "CuratedShadowEmission" })}`;

  // Confidence bands across both curators' live and shadow calls - where a cutoff would have to
  // sit for the calls above it to reach the targets.
  const confidenceRows = prisma.$queryRaw<(RawCounts & { side: string; band: number })[]>`
    WITH calls AS (
      SELECT a."source", a."confidence",
             COALESCE(a."hit2xIn1h", co."hit2xIn1h") AS hit2x,
             COALESCE(a."hit4xIn1h", co."hit4xIn1h") AS hit4x,
             COALESCE(a."disqualified", co."disqualified") AS dq,
             ${wonSql(["a.", "co."])} AS won
      FROM "CuratedAlert" a
      LEFT JOIN "CandidateOutcome" co ON co."id" = a."candidateOutcomeId"
      WHERE a."createdAt" >= ${since} AND a."createdAt" < ${until} AND ${notRetiredModelSql()}
      UNION ALL
      SELECT s."source", s."confidence", co."hit2xIn1h", co."hit4xIn1h", co."disqualified",
             ${wonSql(["co."])}
      FROM "CuratedShadowEmission" s
      LEFT JOIN "CandidateOutcome" co ON co."id" = s."candidateOutcomeId"
      WHERE s."createdAt" >= ${since} AND s."createdAt" < ${until}
    )
    SELECT CASE WHEN "source" = ${HEURISTIC_CURATOR_SOURCE} THEN 'heuristic' ELSE 'model' END AS side,
           (LEAST(GREATEST(floor("confidence" / 10), 0), 9) * 10)::int AS band,
           count(*) AS calls,
           count(*) FILTER (WHERE hit2x IS NOT NULL) AS graded,
           count(*) FILTER (WHERE won) AS won2x,
           count(*) FILTER (WHERE hit4x) AS won4x,
           count(*) FILTER (WHERE dq) AS doubled_after_stop
    FROM calls
    GROUP BY 1, 2
    ORDER BY 1, 2`;

  const aiRows = prisma.$queryRaw<(RawCounts & { mode: string; decision: string })[]>`
    SELECT r."mode" AS mode,
           COALESCE(r."decision", 'error') AS decision,
           count(*) AS calls,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL) AS graded,
           count(*) FILTER (WHERE ${wonSql(["co."])}) AS won2x,
           count(*) FILTER (WHERE co."hit4xIn1h") AS won4x,
           count(*) FILTER (WHERE co."hit10xIn1h") AS won10x,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL
                              AND (co."hit10xIn1h" IS NOT NULL OR NOT (co."hit2xIn1h" AND NOT COALESCE(co."disqualified", false)))) AS ten_x_graded,
           count(*) FILTER (WHERE co."disqualified") AS doubled_after_stop,
           count(co."simReturnPct") FILTER (WHERE co."hit2xIn1h" IS NOT NULL) AS sim_calls,
           sum(co."simReturnPct") FILTER (WHERE co."hit2xIn1h" IS NOT NULL)::float8 AS sim_sum
    FROM (${aiReviewsOnePerToken(since, until)}) r
    LEFT JOIN "CandidateOutcome" co ON co."id" = r."candidateOutcomeId"
    GROUP BY 1, 2
    ORDER BY 1, 2`;

  // The reviewer's stated 2x probability against what happened - is it calibrated?
  const aiProbabilityRows = prisma.$queryRaw<(RawCounts & { band: number })[]>`
    SELECT (LEAST(GREATEST(floor(r."probability2x" * 10), 0), 9) * 10)::int AS band,
           count(*) AS calls,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL) AS graded,
           count(*) FILTER (WHERE ${wonSql(["co."])}) AS won2x,
           count(*) FILTER (WHERE co."hit4xIn1h") AS won4x,
           count(*) FILTER (WHERE co."hit10xIn1h") AS won10x,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL
                              AND (co."hit10xIn1h" IS NOT NULL OR NOT (co."hit2xIn1h" AND NOT COALESCE(co."disqualified", false)))) AS ten_x_graded,
           count(*) FILTER (WHERE co."disqualified") AS doubled_after_stop
    FROM (${aiReviewsOnePerToken(since, until)}) r
    LEFT JOIN "CandidateOutcome" co ON co."id" = r."candidateOutcomeId"
    WHERE r."probability2x" IS NOT NULL
    GROUP BY 1
    ORDER BY 1`;

  // Per playbook: the buy record, and how well both odds - the reviewer's and the default model's
  // own - called the 2x (Brier: mean squared error against the outcome, 0.25 = a coin flip).
  const aiPlaybookRows = prisma.$queryRaw<
    (RawCounts & {
      playbookId: string;
      brier_sum: number | null;
      brier_n: bigint;
      curator_brier_sum: number | null;
      curator_brier_n: bigint;
    })[]
  >`
    WITH graded AS (
      SELECT r."playbookId", r."decision", r."probability2x", r."curatorProbability",
             co."hit2xIn1h", co."hit4xIn1h", co."disqualified",
             CASE WHEN co."hit2xIn1h" AND NOT COALESCE(co."disqualified", false) THEN 1 ELSE 0 END AS won
      FROM (${aiReviewsOnePerToken(since, until)}) r
      LEFT JOIN "CandidateOutcome" co ON co."id" = r."candidateOutcomeId"
      WHERE r."decision" IS NOT NULL
    )
    SELECT COALESCE("playbookId", '') AS "playbookId",
           count(*) FILTER (WHERE "decision" = 'buy') AS calls,
           count(*) FILTER (WHERE "decision" = 'buy' AND "hit2xIn1h" IS NOT NULL) AS graded,
           count(*) FILTER (WHERE "decision" = 'buy' AND won = 1) AS won2x,
           count(*) FILTER (WHERE "decision" = 'buy' AND "hit4xIn1h") AS won4x,
           count(*) FILTER (WHERE "decision" = 'buy' AND "disqualified") AS doubled_after_stop,
           sum(power("probability2x" - won, 2)) FILTER (WHERE "probability2x" IS NOT NULL AND "hit2xIn1h" IS NOT NULL) AS brier_sum,
           count(*) FILTER (WHERE "probability2x" IS NOT NULL AND "hit2xIn1h" IS NOT NULL) AS brier_n,
           sum(power("curatorProbability" - won, 2)) FILTER (WHERE "curatorProbability" IS NOT NULL AND "hit2xIn1h" IS NOT NULL) AS curator_brier_sum,
           count(*) FILTER (WHERE "curatorProbability" IS NOT NULL AND "hit2xIn1h" IS NOT NULL) AS curator_brier_n
    FROM graded
    GROUP BY 1
    ORDER BY 1`;

  // Every user's matches over the window, through Match's own (matchedAt) index: this used to
  // list every User id into an = ANY() just to reach the (userId, matchedAt) index, and that list
  // grew with the user base.
  const matchRows = (
    opts.includeFilterMatches === false ? Promise.resolve(false) : Promise.resolve(true)
  ).then((wanted) => {
    if (!wanted) return [];
    // A match is anchored a moment after it is created (anchorMatchOutcome), so an unanchored one
    // only counts as ungradable once it is older than that gap could plausibly be. One whose
    // anchor row closed with no price inside the win window (an outage) is ungradable too, for as
    // long as that row exists to say so; Match carries no closing time of its own.
    return prisma.$queryRaw<(RawCounts & { filterId: string; name: string; ungradable: bigint })[]>`
      SELECT m."filterId" AS "filterId",
             f."name" AS name,
             count(*) AS calls,
             count(*) FILTER (WHERE m."hit2xIn1h" IS NOT NULL) AS graded,
             count(*) FILTER (WHERE ${wonSql(["m."])}) AS won2x,
             count(*) FILTER (WHERE m."hit4xIn1h") AS won4x,
             count(*) FILTER (WHERE m."hit10xIn1h") AS won10x,
             count(*) FILTER (WHERE m."hit2xIn1h" IS NOT NULL
                                AND (m."hit10xIn1h" IS NOT NULL OR NOT (m."hit2xIn1h" AND NOT COALESCE(m."disqualified", false)))) AS ten_x_graded,
             count(*) FILTER (WHERE m."disqualified") AS doubled_after_stop,
             count(*) FILTER (WHERE m."hit2xIn1h" IS NULL
                                AND ((m."candidateOutcomeId" IS NULL
                                      AND m."matchedAt" < now() - interval '10 minutes')
                                  OR EXISTS (SELECT 1 FROM "CandidateOutcome" o
                                              WHERE o."id" = m."candidateOutcomeId"
                                                AND o."finalized24hAt" IS NOT NULL
                                                AND o."finalizedAt" IS NULL))) AS ungradable
      FROM (
        SELECT "filterId", "matchedAt", "candidateOutcomeId", "hit2xIn1h", "hit4xIn1h", "hit10xIn1h", "disqualified", "fillWin"
        FROM "Match"
        WHERE "matchedAt" >= ${since} AND "matchedAt" < ${until}
        -- Matches older than MATCH_ARCHIVE_DAYS were moved here by the cleanup, verdicts included;
        -- this report reaches back MAX_WINDOW_DAYS.
        UNION ALL
        SELECT "filterId", "matchedAt", "candidateOutcomeId", "hit2xIn1h", "hit4xIn1h", "hit10xIn1h", "disqualified",
               -- The archive predates the fill target and carries no verdict on it.
               NULL::boolean AS "fillWin"
        FROM "MatchArchive"
        WHERE "matchedAt" >= ${since} AND "matchedAt" < ${until}
      ) m
      JOIN "UserFilter" f ON f."id" = m."filterId"
      GROUP BY 1, 2`;
  });

  // Every sampled moment by kind. "event" rows are the population curators choose from, so their
  // rate is the base a pick has to beat; "match" rows are filter alerts deduplicated per token.
  const sampleRows = prisma.$queryRaw<(RawCounts & { kind: string })[]>`
    SELECT co."sampleKind" AS kind,
           count(*) AS calls,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL) AS graded,
           count(*) FILTER (WHERE ${wonSql(["co."])}) AS won2x,
           count(*) FILTER (WHERE co."hit4xIn1h") AS won4x,
           count(*) FILTER (WHERE co."hit10xIn1h") AS won10x,
           count(*) FILTER (WHERE co."hit2xIn1h" IS NOT NULL
                              AND (co."hit10xIn1h" IS NOT NULL OR NOT (co."hit2xIn1h" AND NOT COALESCE(co."disqualified", false)))) AS ten_x_graded,
           count(*) FILTER (WHERE co."disqualified") AS doubled_after_stop
    FROM "CandidateOutcome" co
    WHERE co."anchorAt" >= ${since} AND co."anchorAt" < ${until}
      -- Graded "match" rows are deleted MATCH_OUTCOME_RETENTION_DAYS after their watch ends
      -- (cleanupJob) while ungraded ones stay, so over a longer window that kind would read as
      -- mostly pending. Its row covers only the days its graded rows still exist.
      AND (co."sampleKind" <> 'match'
           OR co."anchorAt" >= now() - make_interval(days => ${env.MATCH_OUTCOME_RETENTION_DAYS}::int))
    GROUP BY 1
    ORDER BY 1`;

  // How far clean winners ran after the call: each one stays on the 24h watch once it wins, and
  // its run peak (the highest price over the watch, on the alert price) and when it came are recorded.
  // Curated alerts are the feed's own calls; samples are the training population.
  const winnerRunRows = prisma.$queryRaw<WinnerRunRow[]>`
    WITH winners AS (
      SELECT 'curated' AS population,
             COALESCE(a."peak24hReturnPct", co."peak24hReturnPct") AS peak,
             COALESCE(a."runPeakMinutes", co."runPeakMinutes") AS minutes,
             (a."outcomeFinalizedAt" IS NOT NULL OR co."finalized24hAt" IS NOT NULL) AS done
      FROM "CuratedAlert" a
      LEFT JOIN "CandidateOutcome" co ON co."id" = a."candidateOutcomeId"
      WHERE a."createdAt" >= ${since} AND a."createdAt" < ${until} AND ${notRetiredModelSql()}
        AND COALESCE(a."hit2xIn1h", co."hit2xIn1h")
        AND NOT COALESCE(a."disqualified", co."disqualified", false)
        AND ${firstCallOnRowSql()}
      UNION ALL
      SELECT 'samples', co."peak24hReturnPct", co."runPeakMinutes", co."finalized24hAt" IS NOT NULL
      FROM "CandidateOutcome" co
      WHERE co."anchorAt" >= ${since} AND co."anchorAt" < ${until}
        AND co."sampleKind" IN ('hourly', 'event')
        AND co."hit2xIn1h" AND NOT COALESCE(co."disqualified", false)
    )
    SELECT population,
           count(*) AS winners,
           count(*) FILTER (WHERE done AND peak IS NOT NULL) AS finished,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY 1 + peak / 100)
             FILTER (WHERE done AND peak IS NOT NULL) AS median_multiple,
           max(1 + peak / 100) FILTER (WHERE done AND peak IS NOT NULL) AS best_multiple,
           count(*) FILTER (WHERE done AND peak >= 300) AS reached_4x,
           count(*) FILTER (WHERE done AND peak >= 900) AS reached_10x,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes)
             FILTER (WHERE done AND minutes IS NOT NULL) AS median_minutes
    FROM winners
    GROUP BY population
    ORDER BY population`;

  const [
    curated,
    byModel,
    shadow,
    confidence,
    ai,
    aiProbability,
    aiPlaybooks,
    matches,
    samples,
    byTier,
    continuity,
    winnerRuns,
    [curatedTotal],
    [shadowTotal],
    aiSwitch,
    workerConfig,
    [aGradeTotal],
  ] = await Promise.all([
    curatedRows,
    modelRows,
    shadowRows,
    confidenceRows,
    aiRows,
    aiProbabilityRows,
    aiPlaybookRows,
    matchRows,
    sampleRows,
    tierRows,
    continuityRows,
    winnerRunRows,
    curatedTotalRows,
    shadowTotalRows,
    // The Admin AI reviewer switch: an unreadable switch reads as "off", as it does on the worker.
    readAiReviewerSwitch()
      .then((s) => s.state)
      .catch((): AiReviewerState => "off"),
    // The settings the scanner runs with (aiReviewerRunMode); unreadable reads as none published.
    prisma.systemHeartbeat
      .findUnique({ where: { job: "scan" }, select: { meta: true } })
      .then((b) => readWorkerConfig(b?.meta))
      .catch(() => null),
    aGradeRows,
  ]);
  const aiRun = aiReviewerRunMode(aiSwitch, workerConfig, env);

  const rated = (c: GradedCounts, min?: number) => withRates(c, targets, min);

  const curatedCounts = curated.map((r) => ({ source: r.source, ...toCounts(r) }));
  const shadowCounts = shadow.map((r) => ({ source: r.source, ...toCounts(r) }));
  const aiCounts = ai.map((r) => ({ mode: r.mode, decision: r.decision, ...toCounts(r) }));
  const buys = sumCounts(aiCounts.filter((r) => r.decision === "buy"));
  const allReviewed = sumCounts(aiCounts.filter((r) => r.decision !== "error"));
  const brierOf = (sum: number | null, n: bigint) =>
    Number(n) > 0 && sum !== null ? Math.round((Number(sum) / Number(n)) * 1000) / 1000 : null;
  const sumBy = (key: "brier_sum" | "curator_brier_sum") =>
    aiPlaybooks.reduce((acc, r) => acc + Number(r[key] ?? 0), 0);
  const countBy = (key: "brier_n" | "curator_brier_n") =>
    aiPlaybooks.reduce((acc, r) => acc + r[key], BigInt(0));
  const buyRates = rated(buys, env.AI_REVIEW_MIN_GRADED_BUYS);
  const allRates = rated(allReviewed);
  // The gate's own test (aiGateQualified): buys against passes, graded rows only, 95% interval.
  const passes = sumCounts(aiCounts.filter((r) => r.decision === "no_buy"));
  const lift = judgeLiftFromCounts({
    buys: buys.graded,
    buyWins: buys.won2x,
    passes: passes.graded,
    passWins: passes.won2x,
  });
  const roundPts = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

  // Per filter, largest first and capped so one heavy user can't bloat the reply.
  const byFilter = new Map<string, { name: string; all: GradedCounts[] }>();
  for (const r of matches) {
    const entry = byFilter.get(r.filterId) ?? { name: r.name, all: [] };
    entry.all.push({ ...toCounts(r), ungradable: Number(r.ungradable) });
    byFilter.set(r.filterId, entry);
  }
  const filterList = [...byFilter.entries()]
    .map(([filterId, f]) => ({
      filterId,
      name: f.name,
      ...rated(sumCounts(f.all)),
    }))
    .sort((a, b) => b.graded - a.graded || b.calls - a.calls);
  const allMatchCounts = matches.map((r) => ({ ...toCounts(r), ungradable: Number(r.ungradable) }));

  return {
    window: { since, until },
    // The Helius data gaps inside the window (core's dataOutages.ts): the feed paused through them
    // (the screen fails closed), so a window holding one has fewer calls than its length says.
    dataOutages: await dataOutagesBetween(since, until),
    rules: {
      // The rule the 2x rates in this report follow (WIN_TARGET_RULE; core's curation/winTarget.ts).
      // The 4x and 10x tiers, the stop-out count and the run peaks stay on the alert price.
      win: describeWinTarget(),
      winRule: winTargetRule(),
      goal: `4x on the alert price within ${GOAL_WINDOW_MINUTES} minutes of the alert, same stop`,
      windowsNote:
        "The windows were 1 hour each until 2026-10-05; older alerts were re-graded under the current windows from their recorded price path.",
      runPeak: `clean winners stay watched for ${CANDIDATE_EXTENDED_WATCH_HOURS}h to record how far they ran (winnerRuns)`,
      fill: "the price the token was detected and alerted at (no delay, no slippage)",
      note: "From 2026-10-03 to 2026-10-05 alerts were graded from a fill a minute later plus slippage; those were re-graded from the alert price.",
      exitPlan: describeExitPlan(),
    },
    targets,
    minGradedForVerdict: MIN_GRADED_FOR_VERDICT,
    curatedAlerts: {
      total: rated(curatedTotal ? toCounts(curatedTotal) : sumCounts([])),
      bySource: curatedCounts.map((r) => ({ ...r, ...rated(r) })),
      byModel: byModel.map((r) => {
        const counts = toCounts(r);
        return { model: r.model, ...counts, ...rated(counts) };
      }),
      byTier: byTier.map((r) => {
        const counts = toCounts(r);
        return { tier: r.tier, ...counts, ...rated(counts) };
      }),
      aGrade: { rule: A_GRADE_RULE, ...rated(aGradeTotal ? toCounts(aGradeTotal) : sumCounts([])) },
    },
    shadowEmissions: {
      total: rated(shadowTotal ? toCounts(shadowTotal) : sumCounts([])),
      bySource: shadowCounts.map((r) => ({ ...r, ...rated(r) })),
    },
    // Live and shadow calls together, bucketed by curator confidence (0-100, bands of 10).
    curatorConfidenceBands: confidence.map((r) => ({ side: r.side, band: r.band, ...rated(toCounts(r)) })),
    aiReviewer: {
      // What the reviewer actually runs as: the Admin switch over AI_REVIEW_MODE ("off" when the
      // switch is off or there is no key, gate held to shadow while it is in testing), both read
      // from the scanner's heartbeat (aiReviewerRunMode). configuredMode is the env setting alone,
      // which `mode` reported before the switch existed.
      mode: aiRun.mode,
      configuredMode: aiRun.configuredMode,
      apiKeySet: aiRun.keySet,
      apiKeyReportedBy: aiRun.reportedBy,
      switch: aiSwitch,
      // Gate mode needs AI_REVIEW_MIN_GRADED_BUYS graded buys under the current playbook, with
      // the lift's lower bound above 0.
      buys: buyRates,
      allReviewed: allRates,
      // What the reviewer adds: its buys' 2x rate over the rate of every pick it reviewed, in
      // points, with a 95% interval (judgeLift). One review per token throughout this section.
      liftPts: roundPts(lift.liftPts),
      liftLowPts: roundPts(lift.liftLowPts),
      liftHighPts: roundPts(lift.liftHighPts),
      brier: brierOf(sumBy("brier_sum"), countBy("brier_n")),
      curatorBrier: brierOf(sumBy("curator_brier_sum"), countBy("curator_brier_n")),
      byPlaybook: aiPlaybooks.map((r) => ({
        playbookId: r.playbookId === "" ? null : r.playbookId,
        buys: rated(toCounts(r)),
        brier: brierOf(r.brier_sum, r.brier_n),
        curatorBrier: brierOf(r.curator_brier_sum, r.curator_brier_n),
      })),
      byDecision: aiCounts.map((r) => ({ ...r, ...rated(r) })),
      probability2xBands: aiProbability.map((r) => ({ band: r.band, ...rated(toCounts(r)) })),
    },
    filterMatches: {
      total: rated(sumCounts(allMatchCounts)),
      filterCount: filterList.length,
      byFilter: filterList.slice(0, 50),
    },
    winnerRuns: winnerRuns.map(toWinnerRuns),
    samples: {
      byKind: samples.map((r) => ({ kind: r.kind, ...rated(toCounts(r)) })),
      // When the newest hourly/event sample was banked and how many landed in the last hour: the
      // continuity check (null newest = nothing in a week).
      newestAnchorAt: continuity[0]?.newest ?? null,
      lastHourRows: Number(continuity[0]?.last_hour ?? 0),
    },
  };
}

/**
 * Tables the worker reads and writes on every cycle, and the big ones the hourly and nightly batch
 * reads walk (TokenWalletActivity is the second-largest table; full audit 2026-10-27, DB-9).
 */
const HOT_TABLES = [
  "Token",
  "TokenSnapshot",
  "Match",
  "CandidateOutcome",
  "RugCheckCache",
  "UserFilter",
  "TokenWalletActivity",
  "CandleChunk",
  "TokenNarrative",
  "WalletRisk",
];

/** How many statements the report lists from pg_stat_statements, by total time. */
const TOP_STATEMENTS = 20;

/**
 * The statements that took the most time since the server's statistics were last reset, from
 * pg_stat_statements: what a slow job or a table's sequential scans come from (DB-9, DB-19), which
 * nothing else names. The extension is created by a migration where the server allows it; where it
 * is not there (or not preloaded, which makes the view refuse) the report says why instead.
 * Statement text is normalized by Postgres, constants replaced with $n, so it carries no values.
 */
export async function readTopStatements(limit = TOP_STATEMENTS) {
  const [ext] = await prisma.$queryRaw<{ installed: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') AS installed`;
  if (!ext?.installed) return { available: false as const, reason: "pg_stat_statements is not installed" };
  try {
    const rows = await prisma.$queryRawUnsafe<
      {
        calls: bigint;
        total_ms: number;
        mean_ms: number;
        rows: bigint;
        shared_read_blocks: bigint;
        query: string;
      }[]
    >(
      `SELECT s.calls, s.total_exec_time AS total_ms, s.mean_exec_time AS mean_ms, s.rows,
              s.shared_blks_read AS shared_read_blocks, LEFT(s.query, 400) AS query
       FROM pg_stat_statements s
       WHERE s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
       ORDER BY s.total_exec_time DESC
       LIMIT $1`,
      limit,
    );
    return {
      available: true as const,
      statements: rows.map((r) => ({
        calls: Number(r.calls),
        totalMs: Math.round(r.total_ms),
        meanMs: Math.round(r.mean_ms * 10) / 10,
        rows: Number(r.rows),
        sharedReadBlocks: Number(r.shared_read_blocks),
        query: r.query,
      })),
    };
  } catch (err) {
    // Installed but not in shared_preload_libraries: the view exists and refuses every read.
    return { available: false as const, reason: String(err).slice(0, 200) };
  }
}

/** Exported for the route test. Read-only catalog queries - cheap whatever the table sizes. */
export async function buildDbReport() {
  const [activity, tables, indexes, locks, connections, invalidIndexes, statements] = await Promise.all([
    prisma.$queryRaw<
      {
        pid: number;
        state: string | null;
        wait_event_type: string | null;
        wait_event: string | null;
        running_ms: number | null;
        query: string | null;
      }[]
    >`
      SELECT pid, state, wait_event_type, wait_event,
             (EXTRACT(EPOCH FROM (now() - query_start)) * 1000)::float8 AS running_ms,
             LEFT(query, 400) AS query
      FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND state IS DISTINCT FROM 'idle'
      ORDER BY query_start ASC NULLS LAST
      LIMIT 40`,
    prisma.$queryRaw<
      {
        table: string;
        live_rows: bigint;
        dead_rows: bigint;
        total_bytes: bigint;
        seq_scans: bigint;
        idx_scans: bigint | null;
        last_autovacuum: Date | null;
        last_autoanalyze: Date | null;
      }[]
    >`
      SELECT relname AS table, n_live_tup AS live_rows, n_dead_tup AS dead_rows,
             pg_total_relation_size(relid) AS total_bytes, seq_scan AS seq_scans,
             idx_scan AS idx_scans, last_autovacuum, last_autoanalyze
      FROM pg_stat_user_tables
      WHERE relname = ANY(${HOT_TABLES})
      ORDER BY pg_total_relation_size(relid) DESC`,
    prisma.$queryRaw<{ table: string; index: string; valid: boolean; bytes: bigint; scans: bigint }[]>`
      SELECT t.relname AS table, i.relname AS index, x.indisvalid AS valid,
             pg_relation_size(i.oid) AS bytes, COALESCE(s.idx_scan, 0) AS scans
      FROM pg_index x
      JOIN pg_class i ON i.oid = x.indexrelid
      JOIN pg_class t ON t.oid = x.indrelid
      LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = x.indexrelid
      WHERE t.relname = ANY(${HOT_TABLES})
      ORDER BY t.relname, i.relname`,
    prisma.$queryRaw<{ waiting: bigint }[]>`SELECT count(*) AS waiting FROM pg_locks WHERE NOT granted`,
    // The one hard ceiling a deploy's new instances hit first: every client backend on the server
    // counts against max_connections, idle ones included (the activity list above hides those).
    // State and transaction age are visible for this role's own sessions, which are all of ours.
    prisma.$queryRaw<
      {
        total: bigint;
        here: bigint;
        idle_in_transaction: bigint;
        oldest_transaction_ms: number | null;
        max_connections: number;
        reserved: number;
      }[]
    >`
      SELECT count(*) AS total,
             count(*) FILTER (WHERE datname = current_database()) AS here,
             count(*) FILTER (WHERE datname = current_database() AND state = 'idle in transaction')
               AS idle_in_transaction,
             (EXTRACT(EPOCH FROM (now() - min(xact_start) FILTER (WHERE datname = current_database()))) * 1000)::float8
               AS oldest_transaction_ms,
             current_setting('max_connections')::int AS max_connections,
             current_setting('superuser_reserved_connections')::int AS reserved
      FROM pg_stat_activity
      WHERE backend_type = 'client backend'`,
    // Every table's, not only the hot ones': a failed CONCURRENTLY build leaves its index INVALID,
    // unused by queries, written on every insert, and skipped by a migration's re-run (DB-9). The
    // nightly cleanup fails a stage on one; this shows it between nights.
    prisma.$queryRaw<{ table: string; index: string; bytes: bigint; building: boolean }[]>`
      SELECT t.relname AS table, i.relname AS index, pg_relation_size(i.oid) AS bytes,
             EXISTS (SELECT 1 FROM pg_stat_progress_create_index p WHERE p.relid = x.indrelid) AS building
      FROM pg_index x
      JOIN pg_class i ON i.oid = x.indexrelid
      JOIN pg_class t ON t.oid = x.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = current_schema() AND NOT x.indisvalid
      ORDER BY t.relname, i.relname`,
    readTopStatements(),
  ]);
  const c = connections[0];
  return {
    activity,
    tables: tables.map((t) => ({
      ...t,
      live_rows: Number(t.live_rows),
      dead_rows: Number(t.dead_rows),
      total_mb: Math.round(Number(t.total_bytes) / 1_048_576),
      total_bytes: undefined,
      seq_scans: Number(t.seq_scans),
      idx_scans: t.idx_scans === null ? null : Number(t.idx_scans),
    })),
    indexes: indexes.map((i) => ({
      ...i,
      mb: Math.round(Number(i.bytes) / 1_048_576),
      bytes: undefined,
      scans: Number(i.scans),
    })),
    invalidIndexes: invalidIndexes.map((i) => ({
      table: i.table,
      index: i.index,
      mb: Math.round(Number(i.bytes) / 1_048_576),
      // A build in progress on that table: its index is invalid until the build finishes.
      building: i.building,
    })),
    statements,
    locksWaiting: Number(locks[0]?.waiting ?? 0),
    connections: {
      total: Number(c?.total ?? 0),
      thisDatabase: Number(c?.here ?? 0),
      idleInTransaction: Number(c?.idle_in_transaction ?? 0),
      oldestTransactionMs:
        c?.oldest_transaction_ms === null || c?.oldest_transaction_ms === undefined
          ? null
          : Math.round(c.oldest_transaction_ms),
      maxConnections: c?.max_connections ?? null,
      reservedForSuperuser: c?.reserved ?? null,
    },
  };
}

const mb = (bytes: bigint | number | null) => Math.round((Number(bytes ?? 0) / 1_048_576) * 10) / 10;

/**
 * Exported for the route test. Everything but the Token class count and the snapshot sample
 * reads the catalog or an indexed range; those two are a single pass over Token (no index serves
 * "never traded") and a 1% block sample of TokenSnapshot.
 */
export async function buildStorageReport() {
  const [db, tables, daily, outcomes, tokenClasses, snapshotSample] = await Promise.all([
    prisma.$queryRaw<{ bytes: bigint; stats_reset: Date | null }[]>`
      SELECT pg_database_size(current_database()) AS bytes, stats_reset
      FROM pg_stat_database WHERE datname = current_database()`,
    prisma.$queryRaw<
      {
        table: string;
        live_rows: bigint;
        dead_rows: bigint;
        inserted: bigint;
        deleted: bigint;
        heap: bigint;
        indexes: bigint;
        total: bigint;
        estimated_rows: number;
      }[]
    >`
      SELECT s.relname AS table, s.n_live_tup AS live_rows, s.n_dead_tup AS dead_rows,
             s.n_tup_ins AS inserted, s.n_tup_del AS deleted,
             pg_relation_size(s.relid) AS heap, pg_indexes_size(s.relid) AS indexes,
             pg_total_relation_size(s.relid) AS total,
             c.reltuples::float8 AS estimated_rows
      FROM pg_stat_user_tables s JOIN pg_class c ON c.oid = s.relid
      ORDER BY pg_total_relation_size(s.relid) DESC`,
    // A week of new rows per day, each through an index on its own timestamp.
    prisma.$queryRaw<{ day: Date; table: string; rows: bigint }[]>`
      SELECT date_trunc('day', "firstSeenAt") AS day, 'Token' AS table, count(*) AS rows
        FROM "Token" WHERE "firstSeenAt" >= date_trunc('day', now()) - interval '7 days' GROUP BY 1
      UNION ALL
      SELECT date_trunc('day', "createdAt"), 'CuratedAlert', count(*)
        FROM "CuratedAlert" WHERE "createdAt" >= date_trunc('day', now()) - interval '7 days' GROUP BY 1
      UNION ALL
      SELECT date_trunc('day', "checkedAt"), 'TokenNarrative', count(*)
        FROM "TokenNarrative" WHERE "checkedAt" >= date_trunc('day', now()) - interval '7 days' GROUP BY 1
      UNION ALL
      SELECT date_trunc('day', "createdAt"), 'TokenWalletActivity', count(*)
        FROM "TokenWalletActivity" WHERE "createdAt" >= date_trunc('day', now()) - interval '7 days' GROUP BY 1
      ORDER BY 2, 1`,
    prisma.$queryRaw<{ day: Date; kind: string; rows: bigint; avg_features_bytes: number | null }[]>`
      SELECT date_trunc('day', "anchorAt") AS day, "sampleKind" AS kind, count(*) AS rows,
             avg(pg_column_size("features"))::float8 AS avg_features_bytes
      FROM "CandidateOutcome"
      WHERE "anchorAt" >= date_trunc('day', now()) - interval '7 days'
      GROUP BY 1, 2 ORDER BY 1, 2`,
    prisma.$queryRaw<
      { never_live: bigint; live_never_in_band: bigint; in_band: bigint; older_than_3d: bigint }[]
    >`
      SELECT count(*) FILTER (WHERE "lastLiveAt" IS NULL AND "firstInBandAt" IS NULL) AS never_live,
             count(*) FILTER (WHERE "lastLiveAt" IS NOT NULL AND "firstInBandAt" IS NULL) AS live_never_in_band,
             count(*) FILTER (WHERE "firstInBandAt" IS NOT NULL) AS in_band,
             count(*) FILTER (WHERE "firstSeenAt" < now() - interval '3 days') AS older_than_3d
      FROM "Token"`,
    // "Mattered" = anything the training set, the alert feeds or the grading still points at.
    prisma.$queryRaw<{ age: string; source: string; mattered: boolean; rows: bigint; avg_bytes: number }[]>`
      SELECT CASE WHEN s."takenAt" > now() - interval '1 day' THEN '0-1d'
                  WHEN s."takenAt" > now() - interval '2 days' THEN '1-2d'
                  WHEN s."takenAt" > now() - interval '7 days' THEN '2-7d'
                  WHEN s."takenAt" > now() - interval '30 days' THEN '7-30d'
                  ELSE '30d+' END AS age,
             s."source" AS source,
             (EXISTS (SELECT 1 FROM "CandidateOutcome" c WHERE c."tokenId" = s."tokenId")
              OR EXISTS (SELECT 1 FROM "Match" m WHERE m."tokenId" = s."tokenId")
              OR EXISTS (SELECT 1 FROM "CuratedAlert" a WHERE a."tokenId" = s."tokenId")) AS mattered,
             count(*) AS rows,
             avg(pg_column_size(s.*))::float8 AS avg_bytes
      FROM "TokenSnapshot" s TABLESAMPLE SYSTEM (1)
      GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
  ]);
  // Two more passes, after the first batch so the report never holds more than six connections.
  const [narratives, snapshotColumns] = await Promise.all([
    // TokenNarrative, the second-largest table: one row per launch TokenSage read, most of them a
    // basic read of a coin that never reached the band. The raw document (analysis) is TOAST and
    // the bulk of the table; pg_column_size reads its stored size off the pointer, no detoast.
    prisma.$queryRaw<
      {
        depth: string;
        in_band: boolean;
        age: string;
        rows: bigint;
        with_doc: bigint;
        avg_doc_bytes: number | null;
        doc_bytes: bigint | null;
      }[]
    >`
      SELECT n."depth" AS depth,
             (t."firstInBandAt" IS NOT NULL) AS in_band,
             CASE WHEN n."checkedAt" > now() - interval '2 days' THEN '0-2d'
                  WHEN n."checkedAt" > now() - interval '7 days' THEN '2-7d'
                  WHEN n."checkedAt" > now() - interval '21 days' THEN '7-21d'
                  ELSE '21d+' END AS age,
             count(*) AS rows,
             count(n."analysis") AS with_doc,
             avg(pg_column_size(n."analysis"))::float8 AS avg_doc_bytes,
             sum(pg_column_size(n."analysis"))::bigint AS doc_bytes
      FROM "TokenNarrative" n
      LEFT JOIN "Token" t ON t."mintAddress" = n."mintAddress"
      GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
    // What a day of snapshots carries in its list columns (the holder list, clusters, flagged
    // trades, holder transfers), from the same kind of 1% block sample: how many rows have each and their size.
    prisma.$queryRaw<
      {
        rows: bigint;
        avg_row_bytes: number | null;
        with_holders: bigint;
        avg_holders_bytes: number | null;
        with_clusters: bigint;
        avg_clusters_bytes: number | null;
        with_same_time: bigint;
        avg_same_time_bytes: number | null;
        with_flagged: bigint;
        avg_flagged_bytes: number | null;
        with_transfers: bigint;
        avg_transfers_bytes: number | null;
        with_clusters_ex: bigint;
        avg_clusters_ex_bytes: number | null;
      }[]
    >`
      SELECT count(*) AS rows,
             avg(pg_column_size(s.*))::float8 AS avg_row_bytes,
             count(s."linkedHolders") AS with_holders,
             avg(pg_column_size(s."linkedHolders"))::float8 AS avg_holders_bytes,
             count(s."linkedClusters") AS with_clusters,
             avg(pg_column_size(s."linkedClusters"))::float8 AS avg_clusters_bytes,
             count(s."sameTimeClusters") AS with_same_time,
             avg(pg_column_size(s."sameTimeClusters"))::float8 AS avg_same_time_bytes,
             count(s."flaggedTrades") AS with_flagged,
             avg(pg_column_size(s."flaggedTrades"))::float8 AS avg_flagged_bytes,
             count(s."holderTransfers") AS with_transfers,
             avg(pg_column_size(s."holderTransfers"))::float8 AS avg_transfers_bytes,
             count(s."linkedClustersExTransfers") AS with_clusters_ex,
             avg(pg_column_size(s."linkedClustersExTransfers"))::float8 AS avg_clusters_ex_bytes
      FROM "TokenSnapshot" s TABLESAMPLE SYSTEM (1)
      WHERE s."takenAt" > now() - interval '1 day'`,
  ]);
  const n = (v: bigint | number | null | undefined) => Number(v ?? 0);
  return {
    databaseMb: mb(db[0]?.bytes ?? 0),
    statsResetAt: db[0]?.stats_reset ?? null,
    tables: tables.map((t) => ({
      table: t.table,
      // n_live_tup starts over at a stats reset (a restart, a plan change) and is only corrected by
      // the next vacuum or analyze of the table, so it undercounts for a while; estimatedRows is
      // the planner's last estimate, which survives a reset (-1 on a table never analyzed).
      liveRows: n(t.live_rows),
      estimatedRows: Math.round(t.estimated_rows),
      deadRows: n(t.dead_rows),
      insertedSinceReset: n(t.inserted),
      deletedSinceReset: n(t.deleted),
      heapMb: mb(t.heap),
      toastMb: mb(Number(t.total) - Number(t.heap) - Number(t.indexes)),
      indexMb: mb(t.indexes),
      totalMb: mb(t.total),
    })),
    dailyRows: daily.map((d) => ({ day: d.day, table: d.table, rows: n(d.rows) })),
    candidateOutcomesDaily: outcomes.map((o) => ({
      day: o.day,
      kind: o.kind,
      rows: n(o.rows),
      avgFeaturesBytes: o.avg_features_bytes === null ? null : Math.round(o.avg_features_bytes),
    })),
    tokens: {
      neverLive: n(tokenClasses[0]?.never_live),
      liveNeverInBand: n(tokenClasses[0]?.live_never_in_band),
      inBand: n(tokenClasses[0]?.in_band),
      olderThan3d: n(tokenClasses[0]?.older_than_3d),
    },
    // A 1% block sample: multiply rows by ~100 for the table-wide estimate.
    snapshotSample: snapshotSample.map((s) => ({
      age: s.age,
      source: s.source,
      mattered: s.mattered,
      rows: n(s.rows),
      avgBytes: Math.round(s.avg_bytes),
    })),
    // Exact counts: inBand says whether the coin ever entered the curated band (Token.firstInBandAt;
    // false too for a coin whose Token row is gone), docBytes the stored documents' total size.
    narratives: narratives.map((r) => ({
      depth: r.depth,
      inBand: r.in_band,
      age: r.age,
      rows: n(r.rows),
      withDoc: n(r.with_doc),
      avgDocBytes: r.avg_doc_bytes === null ? null : Math.round(r.avg_doc_bytes),
      docMb: mb(r.doc_bytes),
    })),
    // The last day's snapshots, 1% block sample: multiply rows by ~100 for the day's estimate.
    snapshotColumns: {
      rows: n(snapshotColumns[0]?.rows),
      avgRowBytes: Math.round(snapshotColumns[0]?.avg_row_bytes ?? 0),
      linkedHolders: {
        rows: n(snapshotColumns[0]?.with_holders),
        avgBytes: Math.round(snapshotColumns[0]?.avg_holders_bytes ?? 0),
      },
      linkedClusters: {
        rows: n(snapshotColumns[0]?.with_clusters),
        avgBytes: Math.round(snapshotColumns[0]?.avg_clusters_bytes ?? 0),
      },
      sameTimeClusters: {
        rows: n(snapshotColumns[0]?.with_same_time),
        avgBytes: Math.round(snapshotColumns[0]?.avg_same_time_bytes ?? 0),
      },
      flaggedTrades: {
        rows: n(snapshotColumns[0]?.with_flagged),
        avgBytes: Math.round(snapshotColumns[0]?.avg_flagged_bytes ?? 0),
      },
      // The two list columns added since (database audit 2026-10-19: TokenSnapshot's TOAST went
      // from 37 MB to 1.5 GB and the columns above didn't account for it).
      holderTransfers: {
        rows: n(snapshotColumns[0]?.with_transfers),
        avgBytes: Math.round(snapshotColumns[0]?.avg_transfers_bytes ?? 0),
      },
      linkedClustersExTransfers: {
        rows: n(snapshotColumns[0]?.with_clusters_ex),
        avgBytes: Math.round(snapshotColumns[0]?.avg_clusters_ex_bytes ?? 0),
      },
    },
  };
}
