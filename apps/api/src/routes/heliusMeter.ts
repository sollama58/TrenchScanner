import {
  HELIUS_CREDITS_OUT_ROW,
  HELIUS_GOVERNOR_ROW,
  HELIUS_SHED_TTL_MS,
  heliusFeatureTier,
  prisma,
  Prisma,
  type Env,
  type HeliusFeatureTier,
} from "@trenchscanner/core";
import { USAGE_WINDOWS, type UsageWindow } from "./adminUsage.js";

/**
 * Admin > Helius (user ask 2026-12-16, "a Helius metering page ... showing all Helius usage"):
 * every Helius credit this deployment spends, in one report. API usage shows Helius beside every
 * other provider; this reads only Helius's ApiUsage rows and puts them against what governs them:
 * the billing cycle and its ceiling (pipeline-watch's heliusPlan, worker's heliusBudget.ts), the
 * burn alarm's usual day, the governor's shed level (core's heliusGovernor.ts) and the credits-out
 * stand-down (core's apiUsage.ts). Credits are the meter's estimates from Helius's per-method
 * prices; the Helius dashboard has the billed figure.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Features drawn as their own band; the rest are pooled as "other". */
const CHART_FEATURES = 5;
/** The methods listed under each feature. */
const FEATURE_METHODS = 6;
/** Days in the hour-of-day heatmap: ApiUsage keeps 8, so 7 whole UTC days and today. */
const HEATMAP_DAYS = 8;

/** How Helius bills a line: RPC (mostly 1 credit), DAS (10), REST APIs (100), or websocket bytes. */
export type HeliusKind = "rpc" | "das" | "rest" | "stream";

const DAS_METHODS = new Set([
  "getAsset",
  "getAssetBatch",
  "getAssetsByOwner",
  "getAssetsByGroup",
  "getAssetsByCreator",
  "getAssetsByAuthority",
  "searchAssets",
  "getAssetProof",
  "getAssetProofBatch",
  "getSignaturesForAsset",
  "getTokenAccounts",
  "getNftEditions",
]);

/** Pure: the kind of an ApiUsage endpoint on Helius ("websocket", "GET /v0/...", or an RPC method). */
export function heliusKind(endpoint: string): HeliusKind {
  if (endpoint === "websocket") return "stream";
  if (endpoint.includes(" ")) return "rest";
  return DAS_METHODS.has(endpoint) ? "das" : "rpc";
}

interface Totals {
  calls: number;
  requests: number;
  errors: number;
  rateLimited: number;
  credits: number;
  avgMs: number | null;
}

interface RawRow {
  process: string;
  feature: string;
  endpoint: string;
  calls: bigint | number | null;
  requests: bigint | number | null;
  errors: bigint | number | null;
  rateLimited: bigint | number | null;
  credits: bigint | number | null;
  msTotal: bigint | number | null;
}

const num = (v: bigint | number | null | undefined) => (v === null || v === undefined ? 0 : Number(v));

class Acc {
  calls = 0;
  requests = 0;
  errors = 0;
  rateLimited = 0;
  credits = 0;
  msTotal = 0;
  add(r: RawRow): void {
    this.calls += num(r.calls);
    this.requests += num(r.requests);
    this.errors += num(r.errors);
    this.rateLimited += num(r.rateLimited);
    this.credits += num(r.credits);
    this.msTotal += num(r.msTotal);
  }
  totals(): Totals {
    return {
      calls: this.calls,
      requests: this.requests,
      errors: this.errors,
      rateLimited: this.rateLimited,
      credits: this.credits,
      avgMs: this.requests > 0 ? Math.round(this.msTotal / this.requests) : null,
    };
  }
}

function group<K extends string>(rows: RawRow[], key: (r: RawRow) => K): Map<K, Acc> {
  const out = new Map<K, Acc>();
  for (const r of rows) {
    const k = key(r);
    const a = out.get(k) ?? new Acc();
    a.add(r);
    out.set(k, a);
  }
  return out;
}

export interface HeliusCyclePlan {
  planCredits: number;
  cycleStart: string;
  cycleEnd: string;
  countedSince: string | null;
  cycleCredits: number;
  through: string | null;
  last24h: number;
  projectedCycle: number;
  projectedRunOutAt: string | null;
  ceilingCredits: number | null;
  shedLevel: number;
  checkedAt: string;
}

export interface HeliusMeter {
  window: UsageWindow;
  since: string;
  stepMs: number;
  generatedAt: string;
  countingSince: string | null;
  /** The cycle as pipeline-watch last worked it out (about hourly); null without a plan or ceiling set. */
  plan: HeliusCyclePlan | null;
  /** What the API booted with: the plan the cycle is judged against. */
  config: { monthlyCredits: number | null; cycleStartDay: number; ceilingCredits: number | null };
  /** The burn alarm's last check: the last 24 h against the median day before. */
  burn: { last24h: number; baselineDaily: number | null; baselineDays: number; checkedAt: string } | null;
  /** The governor's published level; 0 sheds nothing. Lapses at expiresAt unless renewed. */
  governor: { level: number; setAt: string | null; expiresAt: string | null };
  /** The credits-out stand-down: active while `until` is ahead. */
  creditsOut: { active: boolean; since: string | null; until: string | null; clearedAt: string | null };
  pace: { lastHour: number; last24h: number; last7d: number; dailyAvg7d: number; projected30d: number };
  total: Totals;
  kinds: ({ kind: HeliusKind } & Totals)[];
  tiers: { tier: HeliusFeatureTier; credits: number; calls: number }[];
  features: ({
    feature: string;
    tier: HeliusFeatureTier;
    methods: { method: string; calls: number; credits: number }[];
  } & Totals)[];
  methods: ({ method: string; kind: HeliusKind; unitCredits: number | null } & Totals)[];
  processes: { process: string; calls: number; credits: number }[];
  /** Bar start times (ms), oldest first; the last bar is still filling. */
  buckets: number[];
  creditsByFeature: { feature: string; values: number[] }[];
  creditsByKind: { kind: HeliusKind; values: number[] }[];
  errorsByBucket: number[];
  /** Every UTC day ApiUsage still keeps, oldest first; the last is today, still filling. */
  daily: { day: string; credits: number; calls: number; errors: number }[];
  /** Credits per UTC hour: rows are days (oldest first), columns hours 0-23. */
  heatmap: { days: string[]; cells: (number | null)[][] };
}

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const numOr = <T>(v: unknown, d: T): number | T => (typeof v === "number" && Number.isFinite(v) ? v : d);
const strOr = <T>(v: unknown, d: T): string | T => (typeof v === "string" && v !== "" ? v : d);
const iso = (ms: number) => (ms > 0 ? new Date(ms).toISOString() : null);

/** Pure: pipeline-watch's heliusPlan meta, read defensively (it is JSON written by another service). */
export function readCyclePlan(meta: unknown): HeliusCyclePlan | null {
  const p = obj(meta);
  if (!p) return null;
  const planCredits = numOr(p.planCredits, null);
  const cycleStart = strOr(p.cycleStart, null);
  const cycleEnd = strOr(p.cycleEnd, null);
  const checkedAt = strOr(p.checkedAt, null);
  if (planCredits === null || !cycleStart || !cycleEnd || !checkedAt) return null;
  return {
    planCredits,
    cycleStart,
    cycleEnd,
    countedSince: strOr(p.countedSince, null),
    cycleCredits: numOr(p.cycleCredits, 0),
    through: strOr(p.through, null),
    last24h: numOr(p.last24h, 0),
    projectedCycle: numOr(p.projectedCycle, 0),
    projectedRunOutAt: strOr(p.projectedRunOutAt, null),
    ceilingCredits: numOr(p.ceilingCredits, null),
    shedLevel: numOr(p.shedLevel, 0),
    checkedAt,
  };
}

/** The whole Helius report for one window. */
export async function buildHeliusMeter(
  window: UsageWindow,
  env: Pick<Env, "HELIUS_MONTHLY_CREDITS" | "HELIUS_CYCLE_START_DAY" | "HELIUS_CYCLE_CEILING_CREDITS">,
  now = Date.now(),
): Promise<HeliusMeter> {
  const { spanMs, stepMs } = USAGE_WINDOWS[window];
  const since = new Date(Math.floor((now - spanMs) / stepMs) * stepMs);
  const stepSec = stepMs / 1000;
  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const heatStart = new Date(todayStart - (HEATMAP_DAYS - 1) * DAY_MS);
  const SUMS = Prisma.sql`SUM("calls") AS "calls", SUM("requests") AS "requests", SUM("errors") AS "errors",
    SUM("rateLimited") AS "rateLimited", SUM("credits") AS "credits", SUM("msTotal") AS "msTotal"`;

  const [rows, series, hourly, pace, oldest, beats] = await Promise.all([
    prisma.$queryRaw<RawRow[]>`
      SELECT "process", "feature", "endpoint", ${SUMS} FROM "ApiUsage"
      WHERE "provider" = 'helius' AND "bucket" >= ${since}
      GROUP BY 1, 2, 3`,
    prisma.$queryRaw<
      { t: bigint | number; feature: string; endpoint: string; credits: bigint; errors: bigint }[]
    >`
      SELECT (FLOOR(EXTRACT(EPOCH FROM "bucket") / ${stepSec}) * ${stepSec})::bigint AS "t",
        "feature", "endpoint", SUM("credits") AS "credits", SUM("errors") AS "errors"
      FROM "ApiUsage" WHERE "provider" = 'helius' AND "bucket" >= ${since} GROUP BY 1, 2, 3`,
    // "bucket" is a timestamp without a zone holding UTC, as Prisma writes it.
    prisma.$queryRaw<{ t: Date; calls: bigint; errors: bigint; credits: bigint }[]>`
      SELECT date_trunc('hour', "bucket") AS "t", SUM("calls") AS "calls", SUM("errors") AS "errors",
        SUM("credits") AS "credits"
      FROM "ApiUsage" WHERE "provider" = 'helius' AND "bucket" >= ${heatStart} GROUP BY 1`,
    prisma.$queryRaw<{ lastHour: bigint | null; last24h: bigint | null; last7d: bigint | null }[]>`
      SELECT SUM("credits") FILTER (WHERE "bucket" >= ${new Date(now - HOUR_MS)}) AS "lastHour",
        SUM("credits") FILTER (WHERE "bucket" >= ${new Date(now - DAY_MS)}) AS "last24h",
        SUM("credits") AS "last7d"
      FROM "ApiUsage" WHERE "provider" = 'helius' AND "bucket" >= ${new Date(now - 7 * DAY_MS)}`,
    prisma.$queryRaw<{ oldest: Date | null }[]>`
      SELECT MIN("bucket") AS "oldest" FROM "ApiUsage" WHERE "provider" = 'helius'`,
    prisma.systemHeartbeat.findMany({
      where: { job: { in: ["pipeline-watch", HELIUS_GOVERNOR_ROW, HELIUS_CREDITS_OUT_ROW] } },
      select: { job: true, meta: true },
    }),
  ]);

  const total =
    group(rows, () => "all")
      .get("all")
      ?.totals() ?? new Acc().totals();

  const kinds = [...group(rows, (r) => heliusKind(r.endpoint))]
    .map(([kind, a]) => ({ kind, ...a.totals() }))
    .sort((a, b) => b.credits - a.credits);

  const tierAcc = group(rows, (r) => heliusFeatureTier(r.feature));
  const tiers = (["keep", "training", "display"] as const).map((tier) => ({
    tier,
    credits: tierAcc.get(tier)?.credits ?? 0,
    calls: tierAcc.get(tier)?.calls ?? 0,
  }));

  const featureMethods = group(rows, (r) => `${r.feature}\u0000${r.endpoint}`);
  const features = [...group(rows, (r) => r.feature)]
    .map(([feature, a]) => ({
      feature,
      tier: heliusFeatureTier(feature),
      methods: [...featureMethods]
        .filter(([k]) => k.startsWith(`${feature}\u0000`))
        .map(([k, m]) => ({ method: k.slice(feature.length + 1), calls: m.calls, credits: m.credits }))
        .sort((x, y) => y.credits - x.credits || y.calls - x.calls)
        .slice(0, FEATURE_METHODS),
      ...a.totals(),
    }))
    .sort((a, b) => b.credits - a.credits || b.calls - a.calls);

  const methods = [...group(rows, (r) => r.endpoint)]
    .map(([method, a]) => ({
      method,
      kind: heliusKind(method),
      // Credits per call where it is a price (streams bill by bytes, not per call).
      unitCredits: method !== "websocket" && a.calls > 0 ? Math.round((10 * a.credits) / a.calls) / 10 : null,
      ...a.totals(),
    }))
    .sort((a, b) => b.credits - a.credits || b.calls - a.calls);

  const processes = [...group(rows, (r) => r.process)]
    .map(([process, a]) => ({ process, calls: a.calls, credits: a.credits }))
    .sort((a, b) => b.credits - a.credits);

  // The charts: every bar in the window, empty ones included.
  const first = since.getTime();
  const buckets: number[] = [];
  for (let t = first; t <= now; t += stepMs) buckets.push(t);
  const zeros = () => buckets.map(() => 0);
  const slot = (tSec: bigint | number) => Math.round((Number(tSec) * 1000 - first) / stepMs);
  const topFeatures = features
    .filter((f) => f.credits > 0)
    .slice(0, CHART_FEATURES)
    .map((f) => f.feature);
  const creditsByFeature = [...topFeatures, "other"].map((feature) => ({ feature, values: zeros() }));
  const kindOrder: HeliusKind[] = ["rpc", "das", "rest", "stream"];
  const creditsByKind = kindOrder.map((kind) => ({ kind, values: zeros() }));
  const errorsByBucket = zeros();
  for (const r of series) {
    const i = slot(r.t);
    if (i < 0 || i >= buckets.length) continue;
    const c = num(r.credits);
    const fi = topFeatures.indexOf(r.feature);
    creditsByFeature[fi === -1 ? topFeatures.length : fi]!.values[i]! += c;
    creditsByKind[kindOrder.indexOf(heliusKind(r.endpoint))]!.values[i]! += c;
    errorsByBucket[i]! += num(r.errors);
  }

  // Days and the heatmap, by UTC hour. An hour before counting started (or still ahead) is null.
  const countingSince = oldest[0]?.oldest ? new Date(oldest[0].oldest).getTime() : null;
  const byHour = new Map(hourly.map((h) => [new Date(h.t).getTime(), h]));
  const heatDays: string[] = [];
  const cells: (number | null)[][] = [];
  const daily: HeliusMeter["daily"] = [];
  for (let d = 0; d < HEATMAP_DAYS; d += 1) {
    const dayStart = heatStart.getTime() + d * DAY_MS;
    const dayKey = new Date(dayStart).toISOString().slice(0, 10);
    const row: (number | null)[] = [];
    let credits = 0;
    let calls = 0;
    let errors = 0;
    for (let h = 0; h < 24; h += 1) {
      const t = dayStart + h * HOUR_MS;
      const known = countingSince !== null && t + HOUR_MS > countingSince && t <= now;
      const v = byHour.get(t);
      row.push(known ? num(v?.credits) : null);
      credits += num(v?.credits);
      calls += num(v?.calls);
      errors += num(v?.errors);
    }
    if (countingSince === null || dayStart + DAY_MS <= countingSince) continue;
    heatDays.push(dayKey);
    cells.push(row);
    daily.push({ day: dayKey, credits, calls, errors });
  }

  const beat = (job: string) => obj(beats.find((b) => b.job === job)?.meta);
  const watch = beat("pipeline-watch");
  const plan = readCyclePlan(watch?.heliusPlan);
  const burnMeta = obj(watch?.heliusBurn);
  const burnChecked = strOr(burnMeta?.checkedAt, null);
  const gov = beat(HELIUS_GOVERNOR_ROW);
  const govSetAt = numOr(gov?.setAt, 0);
  const govLive = govSetAt > 0 && now - govSetAt < HELIUS_SHED_TTL_MS;
  const out = beat(HELIUS_CREDITS_OUT_ROW);
  const outUntil = numOr(out?.until, 0);

  const p = pace[0];
  const last24h = num(p?.last24h);
  const last7d = num(p?.last7d);
  // Over the days actually counted, so a table younger than a week doesn't read as a quiet week.
  const days7 = countingSince === null ? 0 : Math.min(7, Math.max(1 / 24, (now - countingSince) / DAY_MS));

  return {
    window,
    since: since.toISOString(),
    stepMs,
    generatedAt: new Date(now).toISOString(),
    countingSince: countingSince === null ? null : new Date(countingSince).toISOString(),
    plan,
    config: {
      monthlyCredits: env.HELIUS_MONTHLY_CREDITS ?? null,
      cycleStartDay: env.HELIUS_CYCLE_START_DAY,
      ceilingCredits: env.HELIUS_CYCLE_CEILING_CREDITS ?? null,
    },
    burn:
      burnMeta && burnChecked
        ? {
            last24h: numOr(burnMeta.last24h, 0),
            baselineDaily: numOr(burnMeta.baselineDaily, null),
            baselineDays: numOr(burnMeta.baselineDays, 0),
            checkedAt: burnChecked,
          }
        : null,
    governor: {
      level: govLive ? numOr(gov?.level, 0) : 0,
      setAt: iso(govSetAt),
      expiresAt: govSetAt > 0 ? iso(govSetAt + HELIUS_SHED_TTL_MS) : null,
    },
    creditsOut: {
      active: outUntil > now,
      since: iso(numOr(out?.since, 0)),
      until: iso(outUntil),
      clearedAt: iso(numOr(out?.clearedAt, 0)),
    },
    pace: {
      lastHour: num(p?.lastHour),
      last24h,
      last7d,
      dailyAvg7d: days7 > 0 ? Math.round(last7d / days7) : 0,
      projected30d: last24h * 30,
    },
    total,
    kinds,
    tiers,
    features,
    methods,
    processes,
    buckets,
    creditsByFeature: creditsByFeature.filter((s) => s.values.some((v) => v > 0)),
    creditsByKind: creditsByKind.filter((s) => s.values.some((v) => v > 0)),
    errorsByBucket,
    daily,
    heatmap: { days: heatDays, cells },
  };
}
