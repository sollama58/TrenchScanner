/**
 * New Pairs market tier: identity, market data and holder counts for discovered tokens, from
 * Jupiter's Tokens v2 batch search (100 mints a call), then the score.
 *
 *   fileNewTokens   (after each discovery run) reads each newly found token once and files it
 *                   `active` (above both floors) or `below_floor`.
 *   recheck         re-reads below-floor tokens at +1h, +6h, +24h and +3d after graduation to
 *                   catch late bloomers; one still below the floors after the last look is deleted.
 *   refreshMarket   re-reads every active token that is due (every 9 minutes, hourly once under
 *                   the floors), updates its row and appends to its stored series.
 *   scoreActive     scores every token whose data changed (score.ts) and applies the safety cuts
 *                   (safety.ts).
 *
 * Status of a token: new → active | below_floor → active | (deleted). An active token stays for
 * its whole 14 days even if it later falls under the floors (it is then marked rugged and hidden
 * from the list unless asked for).
 *
 * Names, symbols and logo URLs are whatever the token's creator wrote: stored trimmed, never
 * interpreted, and escaped where they are rendered.
 *
 * Ported from HolDEX (newPairMarket.js) on 2026-12-07. HolDEX fell back to DexScreener when
 * Jupiter failed; here a failed Jupiter call ends the run and the same tokens are due next run,
 * since TrenchScanner's Jupiter is a paid key with its own gate.
 */

import { prisma } from "../db.js";
import { LAUNCHPAD_LABELS } from "./launchpads.js";
import {
  buildFeatures,
  scoreToken,
  HOUR,
  DAY,
  type HolderPoint,
  type HolderSample,
  type StoredMarket,
} from "./score.js";
import { unlistedReason } from "./safety.js";
import { buildMark, dueMarks, type Mark } from "./replay.js";
import { toScoreSample } from "./holders.js";
import { scoreBase, type BasePoint } from "./base.js";
import { recordBaseOutcomes, type SnapshotInput } from "./outcomes.js";

const MIN = 60_000;
/** After graduation: when a below-floor token gets another look. */
export const RECHECK_AT_MS = [HOUR, 6 * HOUR, DAY, 3 * DAY] as const;
/** A token Jupiter has never heard of an hour after graduating is filed below the floor. */
const UNKNOWN_GRACE_MS = HOUR;
const ACTIVE_REFRESH_MS = 9 * MIN; // just under the job's 10 minutes
const RUGGED_REFRESH_MS = 55 * MIN;
const POINT_EARLY_MS = 3 * DAY;
const POINT_EARLY_EVERY_MS = 55 * MIN; // hourly, with slack for job timing
const POINT_LATE_EVERY_MS = 175 * MIN; // every 3 hours
const BATCH = 100;
// The Base score (base.ts) needs a day in a range, so younger tokens skip it; it reads at most the
// last 8 days of the series (a longer base scores the same as one of 5 days)
const BASE_MIN_AGE_MS = 30 * HOUR;
const BASE_LOOKBACK_MS = 8 * DAY;
const BASE_SERIES_CHUNK = 1000;
// The list's longest window (read.ts NEWPAIR_WINDOWS 14d, prune.ts WINDOW_MS)
const LIST_WINDOW_MS = 14 * DAY;
const STAT_WINDOWS = ["5m", "1h", "6h", "24h"] as const;
const STAT_FIELDS = [
  "priceChange",
  "holderChange",
  "liquidityChange",
  "volumeChange",
  "buyVolume",
  "sellVolume",
  "buyOrganicVolume",
  "sellOrganicVolume",
  "numBuys",
  "numSells",
  "numTraders",
  "numNetBuyers",
  "numOrganicBuyers",
] as const;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const nonNeg = (v: unknown): number | null => {
  const n = num(v);
  return n != null && n >= 0 ? n : null;
};
const text = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
const address = (v: unknown): string | null =>
  typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) ? v : null;
const httpsUrl = (v: unknown): string | null =>
  typeof v === "string" && /^https:\/\/[^\s"'<>]{1,500}$/.test(v) ? v : null;

export interface Floors {
  minMcap: number;
  minLiquidity: number;
}

export function aboveFloors(row: { mcap: number | null; liquidity: number | null }, floors: Floors): boolean {
  return (row.mcap ?? 0) >= floors.minMcap && (row.liquidity ?? 0) >= floors.minLiquidity;
}

export interface MappedToken {
  mint: string | null;
  name: string | null;
  symbol: string | null;
  logoUri: string | null;
  decimals: number | null;
  jupLaunchpad: string | null;
  devWallet: string | null;
  tokenProgram: string | null;
  graduatedPool: string | null;
  price: number | null;
  mcap: number | null;
  liquidity: number | null;
  holderCount: number | null;
  market: StoredMarket;
}

/** One Jupiter Tokens v2 row → the columns stored. Unknown or malformed fields become null. */
export function mapJupiter(raw: unknown): MappedToken {
  const token = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const stats: Record<string, Record<string, number>> = {};
  for (const w of STAT_WINDOWS) {
    const src = token[`stats${w}`];
    if (!src || typeof src !== "object") continue;
    const out: Record<string, number> = {};
    for (const f of STAT_FIELDS) {
      const n = num((src as Record<string, unknown>)[f]);
      if (n != null) out[f] = n;
    }
    if (Object.keys(out).length) stats[w] = out;
  }
  const a = (token.audit && typeof token.audit === "object" ? token.audit : {}) as Record<string, unknown>;
  const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
  const decimals = token.decimals;
  const holderCount = token.holderCount;
  return {
    mint: address(token.id),
    name: text(token.name, 100),
    symbol: text(token.symbol, 32),
    logoUri: httpsUrl(token.icon),
    decimals:
      typeof decimals === "number" && Number.isInteger(decimals) && decimals >= 0 && decimals <= 18
        ? decimals
        : null,
    jupLaunchpad: text(token.launchpad, 32),
    devWallet: address(token.dev),
    tokenProgram: address(token.tokenProgram),
    graduatedPool: address(token.graduatedPool),
    price: nonNeg(token.usdPrice),
    mcap: nonNeg(token.mcap) ?? nonNeg(token.fdv),
    liquidity: nonNeg(token.liquidity),
    holderCount:
      typeof holderCount === "number" && Number.isInteger(holderCount) && holderCount >= 0
        ? holderCount
        : null,
    market: {
      stats,
      audit: {
        mintAuthorityDisabled: bool(a.mintAuthorityDisabled),
        freezeAuthorityDisabled: bool(a.freezeAuthorityDisabled),
        topHoldersPercentage: num(a.topHoldersPercentage),
        devBalancePercentage: num(a.devBalancePercentage),
        devMigrations: num(a.devMigrations),
        devMints: num(a.devMints),
        // Present only on a token Jupiter flags as suspicious (safety.ts)
        isSus: a.isSus === true ? true : null,
      },
      organicScore: num(token.organicScore),
      circSupply: nonNeg(token.circSupply),
      totalSupply: nonNeg(token.totalSupply),
      launchedAt: curveStart(token),
    },
  };
}

/**
 * When the token's bonding curve opened, for the bundled-launch cut (safety.ts), or null. Only
 * pump.fun's is trusted: Jupiter's createdAt there is the mint's creation, which opens the curve.
 * On Raydium LaunchLab it reads as the graduation itself (TFEX, 2026-12-11: createdAt and
 * graduatedAt both 20:07:50 with insiders funded half an hour earlier), which would cut every
 * LaunchLab coin.
 */
function curveStart(token: Record<string, unknown>): number | null {
  if (token.launchpad !== "pump.fun" || typeof token.createdAt !== "string") return null;
  const at = Date.parse(token.createdAt);
  return Number.isFinite(at) ? at : null;
}

/** When a below-floor token is next looked at, or null when its last look has passed. */
export function nextRecheck(graduatedAt: number, now: number): { step: number; at: number } | null {
  for (let step = 0; step < RECHECK_AT_MS.length; step++) {
    const at = graduatedAt + (RECHECK_AT_MS[step] as number);
    if (at > now) return { step, at };
  }
  return null;
}

export interface FileTally {
  calls: number;
  active: number;
  below: number;
  deleted: number;
  waiting: number;
  error: string | null;
}

export interface MarketDeps {
  /** Jupiter's raw rows for up to 100 mints; throws when the call fails (JupiterClient.searchRaw). */
  searchTokens: (mints: string[]) => Promise<unknown[]>;
  floors: () => Promise<Floors>;
  /** Normalized blocked names (settings.ts blockedNameSet). */
  blockedNames: () => Promise<ReadonlySet<string>>;
  now?: () => number;
}

export function createMarket(deps: MarketDeps) {
  const now = deps.now ?? Date.now;

  async function readJupiter(mints: string[]): Promise<Map<string, MappedToken & { mint: string }>> {
    const rows = (await deps.searchTokens(mints))
      .map(mapJupiter)
      .filter((r): r is MappedToken & { mint: string } => r.mint != null);
    return new Map(rows.map((r) => [r.mint, r]));
  }

  /** Write Jupiter rows: identity, market, holders, peak. */
  async function writeJupiter(rows: MappedToken[], at: number): Promise<void> {
    if (rows.length === 0) return;
    const payload = JSON.stringify(
      rows.map((r) => ({
        ...r,
        label: r.jupLaunchpad ? (LAUNCHPAD_LABELS[r.jupLaunchpad]?.label ?? null) : null,
      })),
    );
    const t = new Date(at);
    await prisma.$executeRaw`
      UPDATE "NewPairToken" t SET
        "name" = COALESCE(r."name", t."name"), "symbol" = COALESCE(r."symbol", t."symbol"), "logoUri" = COALESCE(r."logoUri", t."logoUri"),
        "decimals" = COALESCE(r."decimals", t."decimals"), "jupLaunchpad" = COALESCE(r."jupLaunchpad", t."jupLaunchpad"),
        "launchpad" = COALESCE(r."label", t."launchpad"),
        "devWallet" = COALESCE(r."devWallet", t."devWallet"), "tokenProgram" = COALESCE(r."tokenProgram", t."tokenProgram"),
        "graduatedPool" = COALESCE(r."graduatedPool", t."graduatedPool"),
        "priceUsd" = r."price", "mcap" = r."mcap", "liquidity" = r."liquidity",
        "holderCount" = COALESCE(r."holderCount", t."holderCount"),
        "holdersAt" = CASE WHEN r."holderCount" IS NOT NULL THEN ${t} ELSE t."holdersAt" END,
        "peakMcap" = GREATEST(COALESCE(t."peakMcap", 0), COALESCE(r."mcap", 0)),
        "peakMcapAt" = CASE WHEN COALESCE(r."mcap", 0) > COALESCE(t."peakMcap", 0) THEN ${t} ELSE t."peakMcapAt" END,
        "market" = r."market", "marketAt" = ${t}, "marketSource" = 'jupiter'
      FROM jsonb_to_recordset(${payload}::jsonb) AS r("mint" text, "name" text, "symbol" text, "logoUri" text, "decimals" int,
        "jupLaunchpad" text, "label" text, "devWallet" text, "tokenProgram" text, "graduatedPool" text,
        "price" double precision, "mcap" double precision, "liquidity" double precision, "holderCount" int, "market" jsonb)
      WHERE t."mint" = r."mint"`;
  }

  async function setActive(mints: string[], at: number): Promise<void> {
    if (mints.length === 0) return;
    await prisma.$executeRaw`
      UPDATE "NewPairToken" SET "status" = 'active', "activeAt" = COALESCE("activeAt", ${new Date(at)}),
        "nextMarketAt" = ${new Date(at + ACTIVE_REFRESH_MS)}, "nextRecheckAt" = NULL
      WHERE "mint" = ANY(${mints})`;
  }

  /** below_floor with each token's own next look; deletes those whose last look has passed. */
  async function setBelow(mints: string[], graduated: Map<string, number>, at: number): Promise<number> {
    const keep: { mint: string; step: number; at: number }[] = [];
    const drop: string[] = [];
    for (const m of mints) {
      const next = nextRecheck(graduated.get(m) ?? at, at);
      if (next) keep.push({ mint: m, ...next });
      else drop.push(m);
    }
    if (keep.length) {
      await prisma.$executeRaw`
        UPDATE "NewPairToken" t SET "status" = 'below_floor', "recheckStep" = r."step", "nextRecheckAt" = to_timestamp(r."at" / 1000.0)
        FROM jsonb_to_recordset(${JSON.stringify(keep)}::jsonb) AS r("mint" text, "step" int, "at" double precision)
        WHERE t."mint" = r."mint"`;
    }
    if (drop.length)
      await prisma.$executeRaw`DELETE FROM "NewPairToken" WHERE "mint" = ANY(${drop}) AND "status" <> 'active'`;
    return drop.length;
  }

  async function fileBatch(
    tokens: { mint: string; graduatedAt: Date; status: string }[],
    floors: Floors,
    tally: FileTally,
  ): Promise<void> {
    const at = now();
    const seen = await readJupiter(tokens.map((t) => t.mint));
    tally.calls++;
    await writeJupiter([...seen.values()], at);
    const graduated = new Map(tokens.map((t) => [t.mint, t.graduatedAt.getTime()]));
    const active: string[] = [];
    const below: string[] = [];
    for (const t of tokens) {
      const row = seen.get(t.mint);
      if (row && aboveFloors(row, floors)) active.push(t.mint);
      // Jupiter indexes a new token within minutes; until the grace passes, ask again next run
      else if (row || at - t.graduatedAt.getTime() > UNKNOWN_GRACE_MS || t.status === "below_floor")
        below.push(t.mint);
      else tally.waiting++;
    }
    await setActive(active, at);
    const deleted = await setBelow(below, graduated, at);
    tally.deleted += deleted;
    tally.active += active.length;
    tally.below += below.length - deleted;
  }

  async function fileFrom(tokens: { mint: string; graduatedAt: Date; status: string }[]): Promise<FileTally> {
    const tally: FileTally = { calls: 0, active: 0, below: 0, deleted: 0, waiting: 0, error: null };
    const floors = await deps.floors();
    for (let i = 0; i < tokens.length; i += BATCH) {
      try {
        await fileBatch(tokens.slice(i, i + BATCH), floors, tally);
      } catch (error) {
        // Jupiter down or throttling: stop, the same tokens are due again next run
        tally.error = String(error instanceof Error ? error.message : error).slice(0, 120);
        break;
      }
    }
    return tally;
  }

  /** Newly discovered tokens: oldest graduations first so a backfill drains in order. */
  async function fileNewTokens({ maxBatches = 20 } = {}): Promise<FileTally> {
    const tokens = await prisma.newPairToken.findMany({
      where: { status: "new" },
      orderBy: { graduatedAt: "asc" },
      take: maxBatches * BATCH,
      select: { mint: true, graduatedAt: true, status: true },
    });
    return fileFrom(tokens);
  }

  /** Below-floor tokens whose next look is due. */
  async function recheck({ maxBatches = 30 } = {}): Promise<FileTally> {
    const tokens = await prisma.newPairToken.findMany({
      where: { status: "below_floor", nextRecheckAt: { lte: new Date(now()) } },
      orderBy: { nextRecheckAt: "asc" },
      take: maxBatches * BATCH,
      select: { mint: true, graduatedAt: true, status: true },
    });
    return fileFrom(tokens);
  }

  /** Append a point for the refreshed tokens whose series is due one. */
  async function appendPoints(mints: string[], at: number): Promise<number> {
    if (mints.length === 0) return 0;
    const t = new Date(at);
    return prisma.$executeRaw`
      WITH due AS (
        UPDATE "NewPairToken" SET "lastPointAt" = ${t}
        WHERE "mint" = ANY(${mints}) AND "status" = 'active' AND "marketAt" = ${t}
          AND ("lastPointAt" IS NULL OR "lastPointAt" <= ${t}::timestamp -
            CASE WHEN ${t}::timestamp - "graduatedAt" < ${POINT_EARLY_MS} * INTERVAL '1 millisecond'
                 THEN ${POINT_EARLY_EVERY_MS} * INTERVAL '1 millisecond' ELSE ${POINT_LATE_EVERY_MS} * INTERVAL '1 millisecond' END)
        RETURNING "id", "priceUsd", "mcap", "liquidity", "marketSource", "holderCount"
      )
      INSERT INTO "NewPairPoint" ("tokenId", "at", "priceUsd", "mcap", "liquidity", "holderCount", "source")
      SELECT "id", ${t}, "priceUsd", "mcap", "liquidity", "holderCount", "marketSource" FROM due
      ON CONFLICT ("tokenId", "at") DO NOTHING`;
  }

  /** Re-read every active token that is due. */
  async function refreshMarket({ maxBatches = 80, deadline = Infinity } = {}) {
    const tally = {
      due: 0,
      refreshed: 0,
      live: 0,
      underFloor: 0,
      missing: 0,
      points: 0,
      calls: 0,
      error: null as string | null,
    };
    const floors = await deps.floors();
    const due = await prisma.newPairToken.findMany({
      where: { status: "active", OR: [{ nextMarketAt: null }, { nextMarketAt: { lte: new Date(now()) } }] },
      orderBy: { nextMarketAt: { sort: "asc", nulls: "first" } },
      take: maxBatches * BATCH,
      select: { mint: true, graduatedAt: true },
    });
    tally.due = due.length;
    // Past the 14-day list a token is kept only to see how its base ends (outcomes.ts): hourly
    const late = new Set(
      due.filter((r) => now() - r.graduatedAt.getTime() > LIST_WINDOW_MS).map((r) => r.mint),
    );
    const mints = due.map((r) => r.mint);
    for (let i = 0; i < mints.length; i += BATCH) {
      if (now() > deadline) {
        tally.error = "time budget reached";
        break;
      }
      const batch = mints.slice(i, i + BATCH);
      const at = now();
      let rows: (MappedToken & { mint: string })[];
      try {
        rows = [...(await readJupiter(batch)).values()];
        tally.calls++;
        await writeJupiter(rows, at);
      } catch (error) {
        tally.error = `jupiter: ${String(error instanceof Error ? error.message : error).slice(0, 100)}`;
        break;
      }
      // A token Jupiter did not return (delisted, not indexed): look again in an hour instead of
      // leaving it at the front of every run
      const got = new Set(rows.map((r) => r.mint));
      const missing = batch.filter((m) => !got.has(m));
      const live = rows.filter((r) => aboveFloors(r, floors) && !late.has(r.mint)).map((r) => r.mint);
      const under = [
        ...rows.filter((r) => !aboveFloors(r, floors) || late.has(r.mint)).map((r) => r.mint),
        ...missing,
      ];
      if (live.length)
        await prisma.newPairToken.updateMany({
          where: { mint: { in: live } },
          data: { nextMarketAt: new Date(at + ACTIVE_REFRESH_MS) },
        });
      if (under.length)
        await prisma.newPairToken.updateMany({
          where: { mint: { in: under } },
          data: { nextMarketAt: new Date(at + RUGGED_REFRESH_MS) },
        });
      tally.missing += missing.length;
      tally.live += live.length;
      tally.underFloor += rows.filter((r) => !aboveFloors(r, floors)).length;
      tally.refreshed += rows.length;
      tally.points += await appendPoints(
        rows.map((r) => r.mint),
        at,
      );
    }
    return tally;
  }

  /** Latest complete sample per token, for scoring and the safety cuts. */
  async function loadLatestSamples(ids: bigint[]): Promise<Map<bigint, HolderSample>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.$queryRaw<
      {
        tokenId: bigint;
        takenAt: Date;
        top1Pct: number | null;
        top10Pct: number | null;
        top50Pct: number | null;
        devPct: number | null;
        holderCount: number | null;
        dustCount: number | null;
        retention12: number | null;
        equalBags: boolean;
        walletsReadAt: Date | null;
        walletsChecked: number | null;
        linkedCount: number | null;
        cexFundedCount: number | null;
        cexFundedHolders: number | null;
        freshCount: number | null;
      }[]
    >`SELECT DISTINCT ON ("tokenId") "tokenId", "takenAt", "top1Pct", "top10Pct", "top50Pct", "devPct", "holderCount", "dustCount", "retention12", "equalBags",
        "walletsReadAt", "walletsChecked", "linkedCount", "cexFundedCount", "cexFundedHolders", "freshCount"
      FROM "NewPairHolderSample" WHERE "tokenId" = ANY(${ids}) AND "complete" ORDER BY "tokenId", "takenAt" DESC`;
    return new Map(rows.map((r) => [r.tokenId, toScoreSample(r)]));
  }

  /**
   * Each token's price and holder series over the Base score's look-back, as one row per token
   * (arrays, not a row per point: a pass can cover thousands of tokens).
   */
  async function loadBaseSeries(ids: bigint[], at: number): Promise<Map<bigint, BasePoint[]>> {
    const out = new Map<bigint, BasePoint[]>();
    for (let i = 0; i < ids.length; i += BASE_SERIES_CHUNK) {
      const chunk = ids.slice(i, i + BASE_SERIES_CHUNK);
      const rows = await prisma.$queryRaw<
        { tokenId: bigint; at: number[]; price: (number | null)[]; holders: (number | null)[] }[]
      >`SELECT "tokenId", array_agg((extract(epoch FROM "at") * 1000)::float8 ORDER BY "at") AS "at",
          array_agg("priceUsd" ORDER BY "at") AS "price", array_agg("holderCount" ORDER BY "at") AS "holders"
        FROM "NewPairPoint" WHERE "tokenId" = ANY(${chunk}) AND "at" >= ${new Date(at - BASE_LOOKBACK_MS)}
        GROUP BY "tokenId"`;
      for (const r of rows)
        out.set(
          r.tokenId,
          r.at.map((t, k) => ({ at: t, price: r.price[k] ?? null, holders: r.holders[k] ?? null })),
        );
    }
    return out;
  }

  /**
   * Score every active token whose data changed since it was last scored. Pure math over stored
   * rows: no upstream call.
   */
  async function scoreActive({ limit = 10_000, loadSamples = loadLatestSamples } = {}) {
    const at = now();
    const [floors, blocked] = await Promise.all([deps.floors(), deps.blockedNames()]);
    const tokens = await prisma.$queryRaw<
      {
        id: bigint;
        mint: string;
        name: string | null;
        graduatedAt: Date;
        holderCount: number | null;
        mcap: number | null;
        liquidity: number | null;
        peakMcap: number | null;
        priceUsd: number | null;
        market: StoredMarket | null;
        marks: Record<string, Mark> | null;
        mintExtensions: string[] | null;
      }[]
    >`SELECT "id", "mint", "name", "graduatedAt", "holderCount", "mcap", "liquidity", "peakMcap", "priceUsd", "market", "marks", "mintExtensions" FROM "NewPairToken"
      WHERE "status" = 'active' AND "marketAt" IS NOT NULL AND ("scoredAt" IS NULL OR "scoredAt" < "marketAt")
      ORDER BY "scoredAt" ASC NULLS FIRST LIMIT ${limit}`;
    const tally = {
      scored: 0,
      rugged: 0,
      pending: 0,
      unlisted: 0,
      marks: 0,
      snapshots: 0,
      resolved: 0,
      wins: 0,
    };
    if (tokens.length === 0) return tally;
    const ids = tokens.map((t) => t.id);
    // 8 six-hour windows plus the 24h look-back, with slack for point timing
    const pointRows = await prisma.newPairPoint.findMany({
      where: { tokenId: { in: ids }, holderCount: { not: null }, at: { gte: new Date(at - 52 * HOUR) } },
      orderBy: [{ tokenId: "asc" }, { at: "asc" }],
      select: { tokenId: true, at: true, holderCount: true },
    });
    const series = new Map<bigint, HolderPoint[]>();
    for (const p of pointRows) {
      const list = series.get(p.tokenId) ?? [];
      list.push({ at: p.at.getTime(), holders: p.holderCount });
      series.set(p.tokenId, list);
    }
    const samples = await loadSamples(ids);
    const baseSeries = await loadBaseSeries(
      tokens.filter((t) => at - t.graduatedAt.getTime() >= BASE_MIN_AGE_MS).map((t) => t.id),
      at,
    );
    const out = [];
    const seen: SnapshotInput[] = [];
    for (const t of tokens) {
      const token = {
        graduatedAt: t.graduatedAt.getTime(),
        holders: t.holderCount,
        mcap: t.mcap,
        liquidity: t.liquidity,
        peakMcap: t.peakMcap,
        market: t.market,
      };
      const sample = samples.get(t.id) ?? null;
      const features = buildFeatures(token, series.get(t.id) ?? [], sample, {
        now: at,
        minLiquidity: floors.minLiquidity,
      });
      const r = scoreToken(features);
      // The Base score (base.ts) reads health without the drawdown: a base after a deep retrace is
      // what it looks for, so neither the trend term nor the peak-drawdown rug rule counts there
      const h = scoreToken({ ...features, drawdown: undefined, chg24: undefined });
      const s6 = t.market?.stats?.["6h"];
      const vol = (w: { buyVolume?: number; sellVolume?: number } | undefined) =>
        w && (w.buyVolume != null || w.sellVolume != null) ? (w.buyVolume ?? 0) + (w.sellVolume ?? 0) : null;
      const points = baseSeries.get(t.id);
      const base = points
        ? scoreBase({
            points,
            price: t.priceUsd,
            holders: t.holderCount,
            volume6h: vol(s6),
            volume24h: features.vol24 ?? null,
            health: (h.quality ?? 0) * h.risk,
            now: at,
          })
        : null;
      // The safety cuts read the latest sample whatever its age; the score drops one past 36 hours
      const unlisted = unlistedReason(
        {
          name: t.name,
          market: t.market,
          sample,
          graduatedAt: token.graduatedAt,
          mintExtensions: t.mintExtensions,
        },
        blocked,
      );
      const ageMs = at - token.graduatedAt;
      const marks: Record<string, Mark> = {};
      for (const day of dueMarks(ageMs, t.marks)) {
        marks[day] = buildMark({
          at,
          ageMs,
          score: r.score,
          rugged: r.rugged,
          features,
          holders: t.holderCount,
          mcap: t.mcap,
          liquidity: t.liquidity,
        });
        tally.marks++;
      }
      seen.push({
        mint: t.mint,
        ageMs: at - token.graduatedAt,
        base,
        score: r.score,
        features,
        price: t.priceUsd,
        mcap: t.mcap,
        liquidity: t.liquidity,
        holders: t.holderCount,
      });
      out.push({
        id: t.id.toString(),
        score: r.score,
        rugged: r.rugged,
        pending: r.pending,
        unlisted,
        marks,
        parts: {
          quality: r.quality,
          confidence: r.confidence,
          risk: r.risk,
          coverage: r.coverage,
          terms: r.terms,
          riskParts: r.riskParts,
          growth24: features.growth24 == null ? null : Math.round(features.growth24 * 10) / 10,
          base,
        },
      });
      tally.scored++;
      if (r.rugged) tally.rugged++;
      if (r.pending) tally.pending++;
      if (unlisted) tally.unlisted++;
    }
    await prisma.$executeRaw`
      UPDATE "NewPairToken" t SET "score" = r."score", "scoreParts" = r."parts", "rugged" = r."rugged", "holdersPending" = r."pending",
        "unlistedReason" = r."unlisted", "scoredAt" = ${new Date(at)}, "marks" = t."marks" || r."marks"
      FROM jsonb_to_recordset(${JSON.stringify(out)}::jsonb) AS r("id" bigint, "score" double precision, "rugged" boolean, "pending" boolean,
        "unlisted" text, "parts" jsonb, "marks" jsonb)
      WHERE t."id" = r."id"`;
    // Base snapshots and their outcomes, the runner model's training rows (outcomes.ts)
    Object.assign(tally, await recordBaseOutcomes(seen, at));
    return tally;
  }

  return { fileNewTokens, recheck, refreshMarket, scoreActive, loadLatestSamples };
}

export type NewPairMarket = ReturnType<typeof createMarket>;

/** Store graduations; a mint already present keeps its first row. @returns rows inserted */
export async function insertGraduations(
  detectorId: string,
  launchpadLabel: string | null,
  graduations: {
    mint: string;
    quoteMint: string | null;
    graduatedAt: number | null;
    signature: string | null;
    slot: number | null;
  }[],
): Promise<number> {
  const rows = graduations.filter((g) => g.mint && g.graduatedAt);
  if (rows.length === 0) return 0;
  const payload = JSON.stringify(
    rows.map((g) => ({
      mint: g.mint,
      quote: g.quoteMint,
      at: g.graduatedAt,
      sig: g.signature,
      slot: g.slot,
    })),
  );
  return prisma.$executeRaw`
    INSERT INTO "NewPairToken" ("mint", "detector", "launchpad", "quoteMint", "graduatedAt", "graduatedSource", "graduationSig", "graduationSlot")
    SELECT r."mint", ${detectorId}, ${launchpadLabel}, r."quote", to_timestamp(r."at" / 1000.0), ${`onchain:${detectorId}`}, r."sig", r."slot"
    FROM jsonb_to_recordset(${payload}::jsonb) AS r("mint" text, "quote" text, "at" double precision, "sig" text, "slot" bigint)
    ON CONFLICT ("mint") DO NOTHING`;
}
