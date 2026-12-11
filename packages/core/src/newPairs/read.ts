/**
 * New Pairs read side: the ranked list, one token's page and the admin preview, from Postgres
 * only. Nothing here calls an upstream; the worker's jobs are the only writers besides the admin's
 * hide and blocklist.
 *
 * Every row carries the time each family of data was read (`at.market`, `at.holders`, `at.top50`,
 * `at.scored`) so the page can show its age. Names, symbols and logo URLs are creator-written text:
 * passed through as data, and escaped by the page that renders them.
 */

import { Prisma, prisma } from "../db.js";
import { normalizeName } from "./safety.js";
import { PARAMS, HOUR, DAY, type StoredMarket } from "./score.js";
import { BASE_PARAMS, type BaseResult, type BaseStage } from "./base.js";

export const NEWPAIR_WINDOWS = { "3d": 3 * DAY, "7d": 7 * DAY, "14d": 14 * DAY } as const;
export type NewPairWindow = keyof typeof NEWPAIR_WINDOWS;
export const DEFAULT_NEWPAIR_WINDOW: NewPairWindow = "7d";
/**
 * The list's two orders: `score` (the New Pairs score, rugs left out) and `base` (the Base score,
 * base.ts, for the New Pairs tab's consolidation view). The base view lists a token the peak
 * drawdown alone marked rugged when it is still over the liquidity floor: a base after a deep
 * retrace is what it is for, and a base 30% under its low has no Base score at all.
 */
export const NEWPAIR_VIEWS = ["score", "base"] as const;
export type NewPairView = (typeof NEWPAIR_VIEWS)[number];
export const NEWPAIR_LIST_CAP = 300;
const PREVIEW_CAP = 500;
// A top-50 sample older than this is shown as stale (it stops counting at 36h)
const TOP50_STALE_MS = 14 * HOUR;
const HISTORY_ROWS = 30;

/**
 * The market cap a token must hold now to be listed (owner ask 2026-12-11). The admin floors are
 * cleared once, on the way in; this one is read on every list, so a coin that bled out under $10k
 * drops off until it climbs back.
 */
export const NEWPAIR_LIST_MIN_MCAP = 10_000;

/**
 * The holders a token must have now to be listed (owner decision 2026-12-11). TFEX (7hFaGT...)
 * passed every holder cut with a top ten of 24%, yet had 163 holders at a $135k market cap, no
 * organic volume and Jupiter-tagged insiders on 35%: a coin that few wallets is held by its own.
 */
export const NEWPAIR_LIST_MIN_HOLDERS = 250;

// What a listed token is: found, above the floors at some point, scored, passing the safety cuts,
// worth NEWPAIR_LIST_MIN_MCAP and held by NEWPAIR_LIST_MIN_HOLDERS now
const LISTED = Prisma.sql`t."status" = 'active' AND t."unlistedReason" IS NULL AND NOT t."hidden" AND t."score" IS NOT NULL
  AND t."mcap" >= ${NEWPAIR_LIST_MIN_MCAP} AND t."holderCount" >= ${NEWPAIR_LIST_MIN_HOLDERS}`;

interface Row {
  id: bigint;
  mint: string;
  name: string | null;
  symbol: string | null;
  logoUri: string | null;
  launchpad: string | null;
  graduatedAt: Date;
  graduatedSource: string;
  status: string;
  score: number | null;
  scoreParts: {
    confidence?: number;
    risk?: number;
    coverage?: number;
    quality?: number;
    terms?: Record<string, number>;
    riskParts?: Record<string, number>;
    growth24?: number | null;
    base?: BaseResult | null;
  } | null;
  holdersPending: boolean;
  priceUsd: number | null;
  mcap: number | null;
  liquidity: number | null;
  peakMcap: number | null;
  holderCount: number | null;
  market: StoredMarket | null;
  rugged: boolean;
  hidden: boolean;
  hiddenAt: Date | null;
  unlistedReason: string | null;
  marketAt: Date | null;
  holdersAt: Date | null;
  scoredAt: Date | null;
  sampleId: bigint | null;
  sampleAt: Date | null;
  sampleHolders: number | null;
  top10Pct: number | null;
  top50Pct: number | null;
  devPct: number | null;
  retention12: number | null;
}

const SELECT = Prisma.sql`
  SELECT t."id", t."mint", t."name", t."symbol", t."logoUri", t."launchpad", t."graduatedAt", t."graduatedSource", t."status",
    t."score", t."scoreParts", t."holdersPending", t."priceUsd", t."mcap", t."liquidity", t."peakMcap", t."holderCount", t."market",
    t."rugged", t."hidden", t."hiddenAt", t."unlistedReason", t."marketAt", t."holdersAt", t."scoredAt",
    s."id" AS "sampleId", s."takenAt" AS "sampleAt", s."holderCount" AS "sampleHolders",
    s."top10Pct", s."top50Pct", s."devPct", s."retention12"
  FROM "NewPairToken" t
  LEFT JOIN LATERAL (
    SELECT * FROM "NewPairHolderSample" h WHERE h."tokenId" = t."id" AND h."complete" ORDER BY h."takenAt" DESC LIMIT 1
  ) s ON TRUE`;

const iso = (v: Date | null) => (v ? v.toISOString() : null);

export interface NewPairRow {
  mint: string;
  name: string | null;
  symbol: string | null;
  logo: string | null;
  launchpad: string | null;
  graduatedAt: string;
  score: number | null;
  scoreState: "holders_pending" | "holders_stale" | "full";
  confidence: number | null;
  risk: number | null;
  terms: Record<string, number>;
  riskParts: Record<string, number>;
  price: number | null;
  marketCap: number | null;
  liquidity: number | null;
  volume24h: number | null;
  priceChange24h: number | null;
  drawdown: number | null;
  holders: number | null;
  holdersChange24h: number | null;
  top10Pct: number | null;
  top50Pct: number | null;
  devPct: number | null;
  retention12h: number | null;
  flags: string[];
  rugged: boolean;
  /** The Base score and its parts; null when the token has no base (base.ts). */
  base: NewPairBase | null;
  at: { market: string | null; holders: string | null; top50: string | null; scored: string | null };
}

export interface NewPairBase {
  score: number;
  stage: Exclude<BaseStage, "broken">;
  startedAt: string;
  hours: number;
  low: number;
  high: number;
  width: number;
  contraction: number | null;
  holderGrowth: number | null;
  position: number;
  move: number;
  health: number;
  terms: Record<string, number>;
}

function shapeBase(b: BaseResult | null | undefined): NewPairBase | null {
  if (!b || b.stage === "broken") return null;
  return {
    score: b.score,
    stage: b.stage,
    startedAt: new Date(b.startAt).toISOString(),
    hours: b.hours,
    low: b.lo,
    high: b.hi,
    width: b.width,
    contraction: b.contraction,
    holderGrowth: b.holderGrowth,
    position: b.position,
    move: b.move,
    health: b.health,
    terms: b.terms,
  };
}

/** One stored row → the shape the page reads. */
export function shapeRow(r: Row, now: number): NewPairRow {
  const parts = r.scoreParts ?? {};
  const s24 = r.market?.stats?.["24h"] ?? {};
  const sampleAt = r.sampleAt ? r.sampleAt.getTime() : null;
  const sampleCounts = sampleAt != null && now - sampleAt <= PARAMS.sampleMaxAgeMs;
  const volume =
    s24.buyVolume != null || s24.sellVolume != null ? (s24.buyVolume ?? 0) + (s24.sellVolume ?? 0) : null;
  const flags: string[] = [];
  if (r.rugged) flags.push("rugged");
  for (const [k, v] of Object.entries(parts.riskParts ?? {}))
    if (k !== "rug" && k !== "total" && v < 1) flags.push(k);
  return {
    mint: r.mint,
    name: r.name,
    symbol: r.symbol,
    logo: r.logoUri,
    launchpad: r.launchpad,
    graduatedAt: r.graduatedAt.toISOString(),
    score: r.score,
    scoreState:
      r.holdersPending || !sampleCounts
        ? "holders_pending"
        : now - (sampleAt as number) > TOP50_STALE_MS
          ? "holders_stale"
          : "full",
    confidence: parts.confidence ?? null,
    risk: parts.risk ?? null,
    terms: parts.terms ?? {},
    riskParts: parts.riskParts ?? {},
    price: r.priceUsd,
    marketCap: r.mcap,
    liquidity: r.liquidity,
    volume24h: volume,
    priceChange24h: s24.priceChange ?? null,
    drawdown:
      r.peakMcap && r.peakMcap > 0 && r.mcap != null
        ? Math.max(0, Math.round((1 - r.mcap / r.peakMcap) * 1000) / 1000)
        : null,
    holders: r.holderCount,
    holdersChange24h: parts.growth24 ?? null,
    top10Pct: sampleAt != null ? r.top10Pct : null,
    top50Pct: sampleAt != null ? r.top50Pct : null,
    devPct: sampleAt != null ? r.devPct : null,
    retention12h: sampleAt != null ? r.retention12 : null,
    flags,
    rugged: r.rugged,
    base: shapeBase(parts.base),
    at: {
      market: iso(r.marketAt),
      holders: iso(r.holdersAt),
      top50: iso(r.sampleAt),
      scored: iso(r.scoredAt),
    },
  };
}

const BASE_SCORE = Prisma.sql`(t."scoreParts"->'base'->>'score')::float8`;
const BASE_STAGE = Prisma.sql`t."scoreParts"->'base'->>'stage'`;

/**
 * The ranked list for a window, at most NEWPAIR_LIST_CAP: best New Pairs score first, or with
 * view "base" best Base score first (with the count of each stage over the whole window).
 */
export async function buildNewPairList(
  windowKey: NewPairWindow,
  {
    now = Date.now(),
    floors,
    view = "score",
  }: { now?: number; floors: { minMcap: number; minLiquidity: number }; view?: NewPairView },
) {
  const since = new Date(now - NEWPAIR_WINDOWS[windowKey]);
  const inBase = Prisma.sql`${LISTED} AND t."graduatedAt" >= ${since} AND ${BASE_STAGE} IN ('basing', 'coiled', 'breaking', 'ran')
    AND (NOT t."rugged" OR t."liquidity" >= ${floors.minLiquidity})`;
  const [rows, counts, stages, outcomes] = await Promise.all([
    view === "base"
      ? prisma.$queryRaw<
          Row[]
        >`${SELECT} WHERE ${inBase} ORDER BY ${BASE_SCORE} DESC, t."id" LIMIT ${NEWPAIR_LIST_CAP}`
      : // Rugged tokens are counted but never listed (HolDEX hid them in the browser: 2,420 of 3,198 on 2026-12-07)
        prisma.$queryRaw<
          Row[]
        >`${SELECT} WHERE ${LISTED} AND NOT t."rugged" AND t."graduatedAt" >= ${since} ORDER BY t."score" DESC, t."id" LIMIT ${NEWPAIR_LIST_CAP}`,
    prisma.$queryRaw<{ total: number; rugged: number; scoredAt: Date | null }[]>`
      SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE t."rugged")::int AS rugged, MAX(t."scoredAt") AS "scoredAt"
      FROM "NewPairToken" t WHERE ${LISTED} AND t."graduatedAt" >= ${since}`,
    view === "base"
      ? prisma.$queryRaw<{ stage: string; n: number }[]>`SELECT ${BASE_STAGE} AS "stage", COUNT(*)::int AS "n"
          FROM "NewPairToken" t WHERE ${inBase} GROUP BY 1`
      : Promise.resolve([]),
    view === "base" ? countOutcomes() : Promise.resolve(null),
  ]);
  const c = counts[0] ?? { total: 0, rugged: 0, scoredAt: null };
  return {
    window: windowKey,
    view,
    scoredAt: iso(c.scoredAt),
    generatedAt: new Date(now).toISOString(),
    total: c.total,
    rugged: c.rugged,
    shown: rows.length,
    floors: { marketCap: floors.minMcap, liquidity: floors.minLiquidity },
    weights: PARAMS.weights,
    ...(view === "base"
      ? {
          baseWeights: BASE_PARAMS.weights,
          outcomes,
          stages: Object.fromEntries(
            ["basing", "coiled", "breaking", "ran"].map((k) => [
              k,
              stages.find((s) => s.stage === k)?.n ?? 0,
            ]),
          ),
        }
      : {}),
    tokens: rows.map((r, i) => ({ rank: i + 1, ...shapeRow(r, now) })),
  };
}

/** Base snapshots by outcome (outcomes.ts): how far the runner model's training data has come. */
export async function countOutcomes(): Promise<Record<"open" | "win" | "loss" | "expired" | "gone", number>> {
  const rows = await prisma.$queryRaw<{ outcome: string; n: number }[]>`
    SELECT "outcome", COUNT(*)::int AS "n" FROM "NewPairBaseSnapshot" GROUP BY 1`;
  const n = (k: string) => rows.find((r) => r.outcome === k)?.n ?? 0;
  return { open: n("open"), win: n("win"), loss: n("loss"), expired: n("expired"), gone: n("gone") };
}

/** One token's page, or null when New Pairs does not list it. */
export async function buildNewPairToken(mint: string, { now = Date.now() } = {}) {
  const rows = await prisma.$queryRaw<Row[]>`${SELECT} WHERE t."mint" = ${mint}`;
  const r = rows[0];
  if (!r || r.status !== "active" || r.unlistedReason || r.hidden || r.score == null) return null;
  if (r.mcap == null || r.mcap < NEWPAIR_LIST_MIN_MCAP) return null;
  if (r.holderCount == null || r.holderCount < NEWPAIR_LIST_MIN_HOLDERS) return null;
  const [history, entries, prevEntries, series, rank] = await Promise.all([
    prisma.newPairHolderSample.findMany({
      where: { tokenId: r.id },
      orderBy: { takenAt: "desc" },
      take: HISTORY_ROWS,
    }),
    r.sampleId
      ? prisma.newPairHolderEntry.findMany({ where: { sampleId: r.sampleId }, orderBy: { rank: "asc" } })
      : Promise.resolve([]),
    r.sampleId
      ? prisma.newPairHolderSample.findFirst({
          where: { tokenId: r.id, complete: true, id: { not: r.sampleId } },
          orderBy: { takenAt: "desc" },
          select: { takenAt: true, entries: { select: { wallet: true, amount: true } } },
        })
      : Promise.resolve(null),
    prisma.newPairPoint.findMany({
      where: { tokenId: r.id },
      orderBy: { at: "asc" },
      select: { at: true, holderCount: true, mcap: true, priceUsd: true },
    }),
    prisma.$queryRaw<{ rank: number }[]>`SELECT COUNT(*)::int + 1 AS rank FROM "NewPairToken" t
      WHERE ${LISTED} AND NOT t."rugged" AND t."graduatedAt" >= ${new Date(now - NEWPAIR_WINDOWS["14d"])} AND (t."score" > ${r.score} OR (t."score" = ${r.score} AND t."id" < ${r.id}))`,
  ]);

  // Shares: the sample stores the top 50's share of supply, so each wallet's share follows from
  // its part of the top 50's total
  const top = entries.slice(0, 50);
  const topTotal = top.reduce((s, e) => s + Number(e.amount), 0);
  const share = (amount: number) =>
    topTotal > 0 && r.top50Pct != null ? Math.round((amount / topTotal) * r.top50Pct * 1000) / 1000 : null;
  const prev = new Map((prevEntries?.entries ?? []).map((e) => [e.wallet, Number(e.amount)]));
  const hasPrev = prev.size > 0;
  const holders = top.map((e) => {
    const amount = Number(e.amount);
    const before = prev.get(e.wallet);
    return {
      rank: e.rank,
      wallet: e.wallet,
      pct: share(amount),
      // Change in balance since the previous sample; null when there is none to compare
      changePct: hasPrev && before && before > 0 ? Math.round((amount / before - 1) * 1000) / 10 : null,
      isNew: hasPrev && !((before ?? 0) * 10 >= amount),
    };
  });
  const current = new Set(top.map((e) => e.wallet));
  const exited = hasPrev
    ? [...prev.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .filter(([w]) => !current.has(w))
        .map(([w]) => w)
    : [];

  return {
    token: { rank: rank[0]?.rank ?? null, ...shapeRow(r, now) },
    generatedAt: new Date(now).toISOString(),
    weights: PARAMS.weights,
    topHolders: {
      sampledAt: iso(r.sampleAt),
      previousSampledAt: iso(prevEntries?.takenAt ?? null),
      holders,
      exited,
    },
    samples: history.map((h) => ({
      at: h.takenAt.toISOString(),
      holders: h.holderCount,
      dust: h.dustCount,
      top10Pct: h.top10Pct,
      top50Pct: h.top50Pct,
      devPct: h.devPct,
      retention12h: h.retention12,
      complete: h.complete,
    })),
    series: series.map((p) => ({
      t: p.at.getTime(),
      holders: p.holderCount,
      marketCap: p.mcap,
      price: p.priceUsd,
    })),
  };
}

/** Everything the admin panel shows, in one read. */
export async function buildNewPairPreview({ now = Date.now(), creditDays = 7 } = {}) {
  const since = new Date(now - NEWPAIR_WINDOWS["14d"]);
  const [rows, counts, credits, detectors] = await Promise.all([
    prisma.$queryRaw<Row[]>`${SELECT} WHERE t."status" = 'active' AND t."graduatedAt" >= ${since}
      ORDER BY t."score" DESC NULLS LAST, t."id" LIMIT ${PREVIEW_CAP}`,
    prisma.$queryRaw<Record<string, number | Date | null>[]>`SELECT
        COUNT(*) FILTER (WHERE "status" = 'new')::int AS waiting,
        COUNT(*) FILTER (WHERE "status" = 'below_floor')::int AS "belowFloor",
        COUNT(*) FILTER (WHERE "status" = 'active')::int AS active,
        COUNT(*) FILTER (WHERE "status" = 'active' AND "hidden")::int AS hidden,
        COUNT(*) FILTER (WHERE "status" = 'active' AND "rugged")::int AS rugged,
        COUNT(*) FILTER (WHERE "status" = 'active' AND "unlistedReason" IS NOT NULL)::int AS unlisted,
        COUNT(*) FILTER (WHERE "status" = 'active' AND NOT "holdersPending")::int AS "holdersChecked",
        MAX("scoredAt") AS "scoredAt", MAX("marketAt") AS "marketAt"
      FROM "NewPairToken" WHERE "graduatedAt" >= ${since}`,
    prisma.newPairCreditDay.findMany({
      where: { day: { gte: new Date(now - (creditDays - 1) * DAY - (now % DAY)) } },
      orderBy: [{ day: "desc" }, { source: "asc" }],
    }),
    prisma.newPairDetector.findMany({ orderBy: { id: "asc" } }),
  ]);
  const days = new Map<string, { day: string; total: number; sources: Record<string, number> }>();
  for (const r of credits) {
    const day = r.day.toISOString().slice(0, 10);
    const d = days.get(day) ?? { day, total: 0, sources: {} };
    d.total += Number(r.credits);
    d.sources[r.source] = Number(r.credits);
    days.set(day, d);
  }
  return {
    generatedAt: new Date(now).toISOString(),
    counts: counts[0] ?? {},
    outcomes: await countOutcomes(),
    creditDays: [...days.values()],
    detectors: detectors.map((d) => {
      const found = Number(d.foundTotal);
      const unhandled = Number(d.unhandledTotal);
      return {
        id: d.id,
        cursorTime: iso(d.cursorTime),
        caughtUpAt: iso(d.caughtUpAt),
        lastRunAt: iso(d.lastRunAt),
        lastOkAt: iso(d.lastOkAt),
        lastHeliusAt: iso(d.lastHeliusAt),
        lastSource: d.lastSource,
        lastError: d.lastError,
        found,
        unhandled,
        // Migration instructions seen that the detector could not read, out of all it saw
        missRate: found + unhandled > 0 ? Math.round((unhandled / (found + unhandled)) * 1000) / 1000 : null,
      };
    }),
    tokens: rows.map((r, i) => ({
      rank: i + 1,
      ...shapeRow(r, now),
      hidden: r.hidden,
      hiddenAt: iso(r.hiddenAt),
      unlistedReason: r.unlistedReason,
      quality: r.scoreParts?.quality ?? null,
    })),
  };
}

/** Hide or show a token. False when New Pairs has no such token. */
export async function setNewPairHidden(mint: string, hidden: boolean): Promise<boolean> {
  const r = await prisma.newPairToken.updateMany({
    where: { mint },
    data: { hidden, hiddenAt: hidden ? new Date() : null },
  });
  return r.count > 0;
}

// safety.ts normalizeName in SQL: ends trimmed, inner whitespace collapsed, lower case
const NAME_KEY = Prisma.sql`lower(regexp_replace(regexp_replace(t."name", '^\\s+|\\s+$', '', 'g'), '\\s+', ' ', 'g'))`;

/**
 * Apply a saved blocklist now instead of at the next scoring pass: a newly blocked name leaves the
 * list at once, and a token whose name was taken off it is rescored by the next market run, which
 * lists it again if nothing else keeps it off.
 */
export async function applyBlockedNames(names: string[]): Promise<{ blocked: number; released: number }> {
  const keys = names.map(normalizeName).filter(Boolean);
  const blocked = await prisma.$executeRaw`
    UPDATE "NewPairToken" t SET "unlistedReason" = 'blocked_name'
    WHERE t."status" = 'active' AND t."unlistedReason" IS NULL AND ${NAME_KEY} = ANY(${keys}::text[])`;
  const released = await prisma.$executeRaw`
    UPDATE "NewPairToken" t SET "scoredAt" = NULL
    WHERE t."status" = 'active' AND t."unlistedReason" = 'blocked_name' AND NOT (COALESCE(${NAME_KEY}, '') = ANY(${keys}::text[]))`;
  return { blocked, released };
}
