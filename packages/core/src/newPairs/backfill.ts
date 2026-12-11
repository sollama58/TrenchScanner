/**
 * New Pairs history backfill (owner's go-ahead 2026-12-11, "keep series + extend + backfill"): base
 * snapshots and outcomes for coins that graduated before New Pairs started recording them, so a
 * runner model has months of examples instead of waiting for them live.
 *
 * Which coins: the scanner's own tokens (Token) first seen 15 to 60 days ago with a pair, that
 * some scan saw graduated (TokenSnapshot.graduated), walked newest first from a cursor kept on the
 * NewPairDetector row "backfill". For each, one call for its pool's hourly candles (about 41 days,
 * GeckoTerminal's free API: geckoterminal.ts poolHourCandles), then a replay: every 6 hours from
 * the 30th hour to day 23 the Base score (base.ts) is run on the closes so far, exactly as the
 * scoring pass would, and a snapshot in a base (basing or coiled) is judged on the hours after it
 * with the live rule (outcomes.ts): a high at 2x the base's middle wins, a close under half its low
 * loses, 7 days of neither expires. A snapshot whose 7 days run past the candles is left out.
 *
 * What it cannot see: holders (no history for them) and the New Pairs health, so the backfilled
 * Base score has no accumulation term and is scored at full health. Rows are marked
 * source 'backfill' so a model can tell them apart, and every coin also gets a NewPairArchive row
 * (detector 'backfill') with its series every 3 hours, holders null. Graduation is taken as the
 * pool's first candle.
 */

import { Prisma, prisma } from "../db.js";
import { scoreBase, type BaseResult } from "./base.js";
import {
  FLOOR_MULTIPLE,
  HORIZON_MS,
  RUN_MULTIPLE,
  SNAPSHOT_EVERY_MS,
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOT_STAGES,
} from "./outcomes.js";
import { DAY, HOUR } from "./score.js";

export const BACKFILL_ID = "backfill";
export const BACKFILL_FROM_MS = 15 * DAY;
export const BACKFILL_TO_MS = 60 * DAY;
const FIRST_STEP_MS = 30 * HOUR;
const SCAN_PAGE = 300;

export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  vol: number | null;
}

/** GeckoTerminal's OHLCV list ([unix s, o, h, l, c, usd volume], newest first) as bars, oldest first. */
export function parseHourBars(body: unknown): Bar[] {
  const list = (body as { data?: { attributes?: { ohlcv_list?: unknown } } } | null)?.data?.attributes
    ?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  const out: Bar[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [t, o, h, l, c, v] = row.map(Number) as number[];
    if (![t, o, h, l, c].every((x) => Number.isFinite(x)) || Math.min(o!, h!, l!, c!) <= 0) continue;
    out.push({
      t: t! * 1000,
      o: o!,
      h: Math.max(h!, o!, c!),
      l: Math.min(l!, o!, c!),
      c: c!,
      vol: Number.isFinite(v) ? (v as number) : null,
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface ReplayedSnapshot {
  at: number;
  ageHours: number;
  base: BaseResult;
  price: number;
  outcome: "win" | "loss" | "expired";
  outcomeAt: number;
  maxPrice: number;
  minPrice: number;
}

const volumeOver = (bars: Bar[], from: number, to: number): number | null => {
  let sum = 0;
  let any = false;
  for (const b of bars) {
    if (b.t < from || b.t >= to || b.vol == null) continue;
    sum += b.vol;
    any = true;
  }
  return any ? sum : null;
};

/** The snapshots the live scoring pass would have taken on these hourly bars, each with its outcome. Pure. */
export function replayBases(bars: Bar[]): ReplayedSnapshot[] {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (!first || !last) return [];
  const out: ReplayedSnapshot[] = [];
  for (
    let at = first.t + FIRST_STEP_MS;
    at - first.t < SNAPSHOT_MAX_AGE_MS && at + HORIZON_MS <= last.t;
    at += SNAPSHOT_EVERY_MS
  ) {
    // The scoring pass reads closes up to now; an hourly bar closes an hour after it opens
    const seen = bars.filter((b) => b.t + HOUR <= at);
    const now = seen[seen.length - 1];
    if (!now) continue;
    const base = scoreBase({
      points: seen.slice(0, -1).map((b) => ({ at: b.t + HOUR, price: b.c, holders: null })),
      price: now.c,
      holders: null,
      volume6h: volumeOver(bars, at - 6 * HOUR, at),
      volume24h: volumeOver(bars, at - DAY, at),
      health: 1,
      now: at,
    });
    if (!base || !(SNAPSHOT_STAGES as readonly string[]).includes(base.stage)) continue;
    const mid = (base.lo + base.hi) / 2;
    let maxPrice = now.c;
    let minPrice = now.c;
    let outcome: ReplayedSnapshot["outcome"] = "expired";
    let outcomeAt = at + HORIZON_MS;
    for (const b of bars) {
      if (b.t < at || b.t >= at + HORIZON_MS) continue;
      maxPrice = Math.max(maxPrice, b.h);
      minPrice = Math.min(minPrice, b.c);
      if (b.h >= mid * RUN_MULTIPLE) {
        outcome = "win";
        outcomeAt = b.t + HOUR;
        break;
      }
      if (b.c <= base.lo * FLOOR_MULTIPLE) {
        outcome = "loss";
        outcomeAt = b.t + HOUR;
        break;
      }
    }
    out.push({
      at,
      ageHours: Math.round(((at - first.t) / HOUR) * 10) / 10,
      base,
      price: now.c,
      outcome,
      outcomeAt,
      maxPrice,
      minPrice,
    });
  }
  return out;
}

/** Bars to the archive's series: every 3 hours, t in hours since the first bar. */
export function seriesFromBars(bars: Bar[]): { t: number[]; p: number[]; h: null[] } {
  const first = bars[0];
  const out = { t: [] as number[], p: [] as number[], h: [] as null[] };
  if (!first) return out;
  for (const b of bars) {
    const hours = (b.t - first.t) / HOUR;
    if (hours % 3 !== 0) continue;
    out.t.push(hours);
    out.p.push(Number(b.c.toPrecision(6)));
    out.h.push(null);
  }
  return out;
}

export interface BackfillDeps {
  /** GeckoTerminal's hourly OHLCV body for a pool (geckoterminal.ts poolHourCandles); null when unknown. */
  hourCandles: (pool: string, mint: string) => Promise<unknown>;
  now?: () => number;
}

export function createBackfill(deps: BackfillDeps) {
  const now = deps.now ?? Date.now;

  async function store(mint: string, token: { symbol: string | null; name: string | null }, bars: Bar[]) {
    const first = bars[0] as Bar;
    const snaps = replayBases(bars);
    const mid = (b: BaseResult) => (b.lo + b.hi) / 2;
    const at = new Date(now());
    const rows = snaps.map((s) => ({
      mint,
      at: new Date(s.at),
      ageHours: s.ageHours,
      stage: s.base.stage,
      baseScore: s.base.score,
      price: s.price,
      baseLow: s.base.lo,
      baseHigh: s.base.hi,
      features: { base: { ...s.base } } as Prisma.InputJsonObject,
      outcome: s.outcome,
      outcomeAt: new Date(s.outcomeAt),
      maxPrice: s.maxPrice,
      minPrice: s.minPrice,
      maxMove: Math.round((s.maxPrice / mid(s.base)) * 1000) / 1000,
      minMove: Math.round((s.minPrice / mid(s.base)) * 1000) / 1000,
      source: BACKFILL_ID,
    }));
    await prisma.$transaction([
      prisma.newPairArchive.upsert({
        where: { mint },
        create: {
          mint,
          detector: BACKFILL_ID,
          name: token.name,
          symbol: token.symbol,
          graduatedAt: new Date(first.t),
          archivedAt: at,
          series: seriesFromBars(bars),
        },
        // A coin New Pairs itself listed keeps its own row: the backfill only fills a missing series
        update: {},
      }),
      prisma.newPairBaseSnapshot.createMany({ data: rows }),
    ]);
    return { snapshots: rows.length, wins: rows.filter((r) => r.outcome === "win").length };
  }

  /**
   * Up to `maxTokens` coins' candles, newest first from the cursor. Stops early at the deadline or
   * when GeckoTerminal fails; the cursor only moves past coins it has finished.
   */
  async function run({ maxTokens = 3, deadline = Infinity } = {}) {
    const tally = {
      scanned: 0,
      fetched: 0,
      stored: 0,
      snapshots: 0,
      wins: 0,
      done: false,
      error: null as string | null,
    };
    const t = now();
    const row = await prisma.newPairDetector.upsert({
      where: { id: BACKFILL_ID },
      create: { id: BACKFILL_ID, cursorTime: new Date(t - BACKFILL_FROM_MS) },
      update: {},
    });
    const floor = new Date(t - BACKFILL_TO_MS);
    let cursor = row.cursorTime ?? new Date(t - BACKFILL_FROM_MS);
    if (cursor <= floor) return { ...tally, done: true };
    // Graduated per some scan, with a pair, and not yet in the archive
    const candidates = await prisma.$queryRaw<
      {
        mintAddress: string;
        pairAddress: string | null;
        symbol: string | null;
        name: string | null;
        firstSeenAt: Date;
        graduated: boolean;
      }[]
    >`SELECT k."mintAddress", k."pairAddress", k."symbol", k."name", k."firstSeenAt",
        (k."pairAddress" IS NOT NULL
          AND EXISTS (SELECT 1 FROM "TokenSnapshot" s WHERE s."tokenId" = k."id" AND s."graduated")
          AND NOT EXISTS (SELECT 1 FROM "NewPairArchive" a WHERE a."mint" = k."mintAddress")) AS "graduated"
      FROM "Token" k WHERE k."firstSeenAt" < ${cursor} AND k."firstSeenAt" >= ${floor}
      ORDER BY k."firstSeenAt" DESC LIMIT ${SCAN_PAGE}`;
    let stopped = false;
    for (const c of candidates) {
      if (c.graduated) {
        if (tally.fetched >= maxTokens || now() > deadline) {
          stopped = true;
          break;
        }
        try {
          const body = await deps.hourCandles(c.pairAddress as string, c.mintAddress);
          tally.fetched++;
          const bars = parseHourBars(body);
          if (bars.length >= 48) {
            const r = await store(c.mintAddress, c, bars);
            tally.stored++;
            tally.snapshots += r.snapshots;
            tally.wins += r.wins;
          }
        } catch (error) {
          tally.error = String(error instanceof Error ? error.message : error).slice(0, 120);
          stopped = true;
          break;
        }
      }
      tally.scanned++;
      cursor = c.firstSeenAt;
    }
    // A page with nothing left in it: the walk has reached the floor
    if (!stopped && candidates.length < SCAN_PAGE) {
      cursor = floor;
      tally.done = true;
    }
    await prisma.newPairDetector.update({
      where: { id: BACKFILL_ID },
      data: {
        cursorTime: cursor,
        lastRunAt: new Date(t),
        lastError: tally.error,
        foundTotal: { increment: tally.stored },
      },
    });
    return tally;
  }

  return { run };
}
