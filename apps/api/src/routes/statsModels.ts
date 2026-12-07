import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma, CANDIDATE_FEATURE_NAMES, TRADE_FLOW_FEATURES, type Env } from "@trenchscanner/core";
import { SharedCache } from "../sharedCache.js";
import { buildLeaderboard } from "../contest.js";
import { buildLearningCurve } from "../learningCurve.js";
import { statsGuard } from "./statsAccess.js";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Same budget as the hit-rate report: a script's endpoint, not a page's. */
const STATS_RATE_LIMIT = { max: 30, timeWindow: "1 minute" };

const modelsQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(30).default(7) });
/** How long one /stats/models answer stands - see modelsCaches. */
const MODELS_CACHE_MS = 60_000;
/** The row kinds a CandidateOutcome is banked as (the export's SAMPLE_KINDS). */
const FEATURE_ROW_KINDS = ["hourly", "event", "second", "entry", "emission", "match"] as const;
/** How far back a window may end: the rows are kept 90 days (CANDIDATE_OUTCOME_RETENTION_DAYS). */
const MAX_FEATURES_HOURS_AGO = 90 * 24;
const featuresQuerySchema = z.object({
  hours: z.coerce.number().int().min(1).max(48).default(6),
  /** Only this row kind's rows. Default: every kind, pooled, as before. */
  kind: z.enum(FEATURE_ROW_KINDS).optional(),
  /** The window ends this many hours ago: 168 is the same hours a week back. Default 0 (now). */
  hoursAgo: z.coerce.number().int().min(0).max(MAX_FEATURES_HOURS_AGO).default(0),
});
/** Most windows the fill report keeps cached at once (hours x kind x hoursAgo is unbounded). */
const FEATURE_FILL_CACHE_MAX = 64;

/**
 * The two reads a daily check-in needs beside /stats/hit-rates, behind the same STATS_API_TOKEN:
 * which model leads and whether the feed's edge over the market is holding (/stats/models), and
 * whether every model input is actually arriving on the rows being banked now (/stats/features).
 * The dashboard shows both behind a subscriber session; a script has no session.
 */
export async function registerStatsModelRoutes(app: FastifyInstance, opts: { env: Env }) {
  // /models is the board subscribers see on the Models tab, so partners read it too; /features
  // (every model input's fill) is the operator's alone.
  const guard = statsGuard(opts.env, { partner: false });
  const partnerGuard = statsGuard(opts.env, { partner: true });

  // One cache per window (days is 1-30, so at most 30 of them). The leaderboard and learning curve
  // are dozens of aggregates and move as calls are graded, so a minute old is current; without it
  // every poll of a monitoring script re-ran them all.
  const modelsCaches = new Map<number, SharedCache<Awaited<ReturnType<typeof buildModelsReport>>>>();
  async function buildModelsReport(days: number) {
    const until = new Date();
    const since = new Date(until.getTime() - days * DAY_MS);
    const targets = {
      hitRate2xPct: opts.env.CURATED_TARGET_WIN_RATE_PCT,
      hitRate4xPct: opts.env.CURATED_TARGET_GOAL_RATE_PCT,
    };
    const [board, learning] = await Promise.all([
      buildLeaderboard(opts.env, days),
      buildLearningCurve(since, until, targets, days),
    ]);
    return {
      window: { days, since, until },
      defaultModel: board.defaultModel,
      defaultModels: board.defaultModels,
      bestModel: board.bestModel,
      champion: board.champion,
      // The ranking and each seat's records - descriptions and lineage are the Models tab's.
      entries: board.entries.map((e) => ({
        rank: e.rank,
        id: e.id,
        name: e.name,
        status: e.status,
        isDefault: e.isDefault,
        isBest: e.isBest,
        score: e.composite.score,
        band: e.composite.band,
        warmingUp: e.composite.warmingUp,
        live: e.composite.live,
        vsMarket: e.vsMarket,
        exam: e.composite.exam,
        highConviction: e.highConviction,
      })),
      // Feed vs market by day, and the trend verdict the Models tab's lift panel shows.
      learning: { days: learning.days, trend: learning.trend, minGradedForLift: learning.minGradedForLift },
    };
  }

  app.get(
    "/models",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: partnerGuard },
    async (request, reply) => {
      const parsed = modelsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        reply.code(400).send({ error: "invalid_query", details: parsed.error.flatten() });
        return;
      }
      const { days } = parsed.data;
      let cache = modelsCaches.get(days);
      if (!cache) {
        cache = new SharedCache(MODELS_CACHE_MS);
        modelsCaches.set(days, cache);
      }
      const report = await cache.get(() => buildModelsReport(days));
      reply.header("cache-control", "no-store");
      return report;
    },
  );

  // One cache per window asked for (hours, kind and how long ago it ends), the oldest dropped
  // past FEATURE_FILL_CACHE_MAX so a script walking back through the weeks can't grow it forever.
  const featureFillCaches = new Map<
    string,
    SharedCache<Awaited<ReturnType<typeof buildFeatureFillReport>>>
  >();
  app.get(
    "/features",
    { config: { rateLimit: STATS_RATE_LIMIT }, preHandler: guard },
    async (request, reply) => {
      const parsed = featuresQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        reply.code(400).send({ error: "invalid_query", details: parsed.error.flatten() });
        return;
      }
      const { hours, kind, hoursAgo } = parsed.data;
      reply.header("cache-control", "no-store");
      // jsonb_each over every row of the window: one fill per window serves every reader for a
      // minute, so polling it can't keep the database busy with it.
      const key = `${hours}|${kind ?? ""}|${hoursAgo}`;
      let cache = featureFillCaches.get(key);
      if (!cache) {
        cache = new SharedCache(60_000);
        if (featureFillCaches.size >= FEATURE_FILL_CACHE_MAX) {
          const oldest = featureFillCaches.keys().next().value;
          if (oldest !== undefined) featureFillCaches.delete(oldest);
        }
        featureFillCaches.set(key, cache);
      }
      return cache.get(() => {
        const until = new Date(Date.now() - hoursAgo * HOUR_MS);
        return buildFeatureFillReport(new Date(until.getTime() - hours * HOUR_MS), until, kind);
      });
    },
  );
}

/**
 * How often each model input was present on the rows banked since `since`, and what its values
 * looked like. The training run's own feature report covers its whole window, so a new input
 * reads as mostly null there for weeks; this one says whether it is arriving today. A feature
 * that is present but always zero is as dead as a null one, hence the zero share and range.
 */
/** Inputs that legitimately read 0 on every row of a window, so all-zero is not a dead wire. */
const ZERO_IS_NORMAL: ReadonlySet<string> = new Set(["ctxWeekend"]);

/**
 * `kind` narrows the report to one row kind. Without it the top-level figures pool every kind, as
 * they always have, and `kinds` splits them: a decision row ("event", "entry", "second") and an
 * hourly background sample carry different inputs by design (a two-second-old coin has no
 * five-minute window), so a pooled fill rate cannot say whether an input the models decide on is
 * arriving where they decide (live audit 2026-12-04, api-gap 1; model evaluation 2026-12-07). Ask
 * for the same window ending earlier (the route's `hoursAgo`) to see what the fill was then.
 */
export async function buildFeatureFillReport(since: Date, until: Date = new Date(), kind?: string) {
  const onlyKind = kind ?? null;
  // The denominator is counted on its own: jsonb_each yields nothing for a row whose features
  // are `{}`, so counting rows through the join below left those rows out and overstated every
  // input's fill rate - which is exactly the case the "under 10%" flag exists to catch.
  const kindCounts = await prisma.$queryRaw<{ kind: string; rows: bigint }[]>`
    SELECT co."sampleKind" AS kind, count(*) AS rows
    FROM "CandidateOutcome" co
    WHERE co."anchorAt" >= ${since} AND co."anchorAt" < ${until}
      AND (${onlyKind}::text IS NULL OR co."sampleKind" = ${onlyKind})
    GROUP BY 1`;
  const rows = await prisma.$queryRaw<
    {
      kind: string;
      feature: string;
      rows: bigint;
      present: bigint;
      zeros: bigint;
      min: number | null;
      max: number | null;
      avg: number | null;
    }[]
  >`
    SELECT co."sampleKind" AS kind,
           e.key AS feature,
           count(*) AS rows,
           count(*) FILTER (WHERE jsonb_typeof(e.value) = 'number') AS present,
           count(*) FILTER (WHERE jsonb_typeof(e.value) = 'number' AND (e.value #>> '{}')::float8 = 0) AS zeros,
           min((e.value #>> '{}')::float8) FILTER (WHERE jsonb_typeof(e.value) = 'number') AS min,
           max((e.value #>> '{}')::float8) FILTER (WHERE jsonb_typeof(e.value) = 'number') AS max,
           avg((e.value #>> '{}')::float8) FILTER (WHERE jsonb_typeof(e.value) = 'number') AS avg
    FROM "CandidateOutcome" co
    CROSS JOIN LATERAL jsonb_each(co."features"::jsonb) e
    WHERE co."anchorAt" >= ${since} AND co."anchorAt" < ${until}
      AND (${onlyKind}::text IS NULL OR co."sampleKind" = ${onlyKind})
    GROUP BY 1, 2`;

  // Pooled over sample kinds: the hourly and event rows are what the models train and decide on.
  const pooled = new Map<
    string,
    { rows: number; present: number; zeros: number; min: number | null; max: number | null; sum: number }
  >();
  const rowsByKind = new Map<string, number>(kindCounts.map((k) => [k.kind, Number(k.rows)]));
  for (const r of rows) {
    const rowCount = Number(r.rows);
    const present = Number(r.present);
    const p = pooled.get(r.feature) ?? { rows: 0, present: 0, zeros: 0, min: null, max: null, sum: 0 };
    p.rows += rowCount;
    p.present += present;
    p.zeros += Number(r.zeros);
    if (r.min !== null) p.min = p.min === null ? r.min : Math.min(p.min, r.min);
    if (r.max !== null) p.max = p.max === null ? r.max : Math.max(p.max, r.max);
    if (r.avg !== null) p.sum += r.avg * present;
    pooled.set(r.feature, p);
  }
  const totalRows = [...rowsByKind.values()].reduce((a, b) => a + b, 0);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
  const tradeFlow = new Set<string>(TRADE_FLOW_FEATURES);
  const features = CANDIDATE_FEATURE_NAMES.map((name) => {
    const p = pooled.get(name);
    // A feature missing from a row's JSON (banked before it existed) counts as absent too.
    const present = p?.present ?? 0;
    return {
      feature: name,
      tradeFlow: tradeFlow.has(name),
      presentPct: pct(present, totalRows),
      zeroPct: pct(p?.zeros ?? 0, present),
      min: p?.min ?? null,
      max: p?.max ?? null,
      avg: p && present > 0 ? round(p.sum / present) : null,
    };
  });
  // Present on under 10% of the rows, or present but zero on every one of them - except an input
  // whose 0 is the everyday value (the weekend flag reads 0 all week).
  const isDead = (feature: string, presentPct: number | null, zeroPct: number | null) =>
    (presentPct ?? 0) < 10 || (zeroPct !== null && zeroPct === 100 && !ZERO_IS_NORMAL.has(feature));
  // The same fill, one row kind at a time: each input's share of that kind's rows, its zero share
  // where it is present, and the kind's own dead list (the pooled rule, on that kind's rows).
  const perKind = new Map<string, Map<string, { present: number; zeros: number }>>();
  for (const r of rows) {
    let byFeature = perKind.get(r.kind);
    if (!byFeature) perKind.set(r.kind, (byFeature = new Map()));
    byFeature.set(r.feature, { present: Number(r.present), zeros: Number(r.zeros) });
  }
  const kinds = Object.fromEntries(
    [...rowsByKind.entries()].map(([k, kindRows]) => {
      const byFeature = perKind.get(k);
      const presentPct: Record<string, number | null> = {};
      const zeroPct: Record<string, number | null> = {};
      const dead: string[] = [];
      for (const name of CANDIDATE_FEATURE_NAMES) {
        const f = byFeature?.get(name);
        const present = f?.present ?? 0;
        presentPct[name] = pct(present, kindRows);
        zeroPct[name] = pct(f?.zeros ?? 0, present);
        if (isDead(name, presentPct[name]!, zeroPct[name]!)) dead.push(name);
      }
      return [k, { rows: kindRows, dead, presentPct, zeroPct }];
    }),
  );
  return {
    window: { since, until },
    kind: onlyKind,
    rows: totalRows,
    rowsByKind: Object.fromEntries(rowsByKind),
    dead: features.filter((f) => isDead(f.feature, f.presentPct, f.zeroPct)).map((f) => f.feature),
    features,
    kinds,
  };
}
