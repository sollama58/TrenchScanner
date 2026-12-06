import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import {
  CoinGeckoOverhangClient,
  createLogger,
  mergeOverhangWallets,
  parseTopHolders,
  parseTokenMarket,
  parseTopTraders,
  prisma,
  summarizeOverhang,
  unsoldProfitUsd,
  type Env,
  type OverhangHolderRow,
  type OverhangMarket,
  type OverhangSummary,
  type OverhangWallet,
  type PackedOverhangWallet,
} from "@trenchscanner/core";
import { ipRateLimitKey } from "../clientIp.js";
import { GUEST_DELAY_MINUTES } from "./guest.js";

const logger = createLogger("overhang");

/**
 * The hackathon page's Overhang (owner pick 2026-12-06, the Long Tail hackathon; core's
 * wallets/overhang.ts says what the reading is): the only place Overhang shows (owner, 2026-12-06:
 * "it should only be visible on a specific hackathon page"). Three reads:
 *
 *  - GET /overhang/coin/:mint - any Solana coin's reading now, from CoinGecko's top holders and top
 *    traders on the Analyst key (two credits, kept two minutes), with the wallets behind it.
 *  - GET /overhang/recent - the scanner's recorded readings of recently called coins
 *    (overhangJob.ts) and how each call turned out.
 *  - GET /overhang/study - those readings banded by overhang, with each band's 2x rate.
 *
 * Open to guests like /guest (a hackathon judge has no wallet of ours): it never reads a session,
 * answers nothing per-user, and shows called coins no sooner than the guest feed does. The key
 * expires 2026-12-31; without it, or past the day's cap, a lookup answers from the coin's recorded
 * reading when it has one.
 */

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A lookup costs two credits: per caller (IP) well under what one person pasting coins needs. */
const LOOKUP_RATE_LIMIT = { max: 12, timeWindow: "1 minute", keyGenerator: ipRateLimitKey };
const READ_RATE_LIMIT = { max: 60, timeWindow: "1 minute", keyGenerator: ipRateLimitKey };
/** How long a coin's live reading is served again before CoinGecko is asked anew. */
const LOOKUP_TTL_MS = 2 * 60_000;
const LOOKUP_CACHE_MAX = 500;
/** A scan snapshot this fresh prices the reading; older, the price comes from the holder list. */
const SNAPSHOT_FRESH_MS = 15 * 60_000;
/** Wallets a lookup lists, largest unsold profit first. */
const WALLETS_SHOWN = 30;
const RECENT_TTL_MS = 30_000;
const RECENT_SHOWN = 40;
const STUDY_TTL_MS = 5 * 60_000;
/** A reading counts in the study once this many wallets had a cost to measure against. */
const STUDY_MIN_WALLETS = 3;
/** The study's bands of overhang (unsold profit over liquidity): each `from` up to the next. */
export const OVERHANG_BANDS = [0, 0.25, 1, 3] as const;

export interface OverhangWalletRow {
  address: string;
  /** A KOL's name from our roster, else CoinGecko's label for the address. */
  label: string | null;
  kol: boolean;
  /** Share of supply held, percent; null when CoinGecko didn't say. */
  heldPct: number | null;
  /** Profit not yet sold (negative: under water); null with no cost to measure against. */
  unsoldUsd: number | null;
  realizedUsd: number | null;
  avgBuyUsd: number | null;
  /** The holding is bought minus sold, not a balance. */
  estimated: boolean;
}

export interface OverhangCoinAnswer {
  mintAddress: string;
  symbol: string | null;
  name: string | null;
  /** "live": read from CoinGecko now (or within two minutes); "recorded": the scanner's stored reading. */
  source: "live" | "recorded";
  readAt: string;
  market: OverhangMarket & {
    /** Where the price came from: our newest scan, or the holder list's own value over amount. */
    from: "scan" | "coingecko" | "holders" | "recorded";
  };
  summary: OverhangSummary;
  wallets: OverhangWalletRow[];
}

export interface OverhangRecentRow {
  mintAddress: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  alertAt: string;
  marketCapUsd: number | null;
  overhang: number | null;
  unsoldProfitUsd: number;
  walletsWithBasis: number;
  /** The second reading, about five minutes on; null until taken. */
  overhangAfter: number | null;
  /** Whether the call doubled within 15 minutes before the stop; null until graded. */
  won: boolean | null;
}

export interface OverhangStudyBand {
  /** Overhang from this (inclusive) up to `to` (exclusive; null: no upper bound). */
  from: number;
  to: number | null;
  graded: number;
  wins: number;
}

export interface OverhangStudyAnswer {
  since: string | null;
  /** Readings taken, and those with a graded call and enough wallets to count. */
  readings: number;
  graded: number;
  wins: number;
  bands: OverhangStudyBand[];
}

type LookupClient = Pick<CoinGeckoOverhangClient, "topHolders" | "topTraders" | "tokenMarket" | "available">;

export interface OverhangRouteOptions {
  env: Env;
  /** Tests pass their own; else built from the env's Analyst key (null without one). */
  client?: LookupClient | null;
  now?: () => number;
}

/** The price and supply a holder list implies: a row's USD value over its amount, and amount over its share. */
export function marketFromHolders(
  raw: unknown,
  holders: readonly OverhangHolderRow[],
): { priceUsd: number | null; marketCapUsd: number | null } {
  const rows =
    (raw as { data?: { attributes?: { holders?: { address?: unknown; value?: unknown }[] } } } | null)?.data
      ?.attributes?.holders ?? [];
  const valueOf = new Map<string, number>();
  if (Array.isArray(rows))
    for (const row of rows) {
      const value = Number(row?.value);
      if (typeof row?.address === "string" && Number.isFinite(value) && value > 0)
        valueOf.set(row.address, value);
    }
  for (const h of holders) {
    const value = valueOf.get(h.address);
    if (value === undefined || h.amount === null || h.amount <= 0) continue;
    const priceUsd = value / h.amount;
    const supply = h.pct !== null && h.pct > 0 ? h.amount / (h.pct / 100) : null;
    return { priceUsd, marketCapUsd: supply === null ? null : priceUsd * supply };
  }
  return { priceUsd: null, marketCapUsd: null };
}

function walletRows(
  wallets: readonly OverhangWallet[],
  priceUsd: number | null,
  kols: ReadonlyMap<string, string | null>,
): OverhangWalletRow[] {
  return wallets
    .map((w) => ({
      address: w.address,
      label: kols.get(w.address) ?? w.label,
      kol: kols.has(w.address),
      heldPct: w.pct,
      unsoldUsd: unsoldProfitUsd(w, priceUsd),
      realizedUsd: w.realizedUsd,
      avgBuyUsd: w.avgBuyUsd,
      estimated: w.heldEstimated,
    }))
    .sort((a, b) => (b.unsoldUsd ?? -Infinity) - (a.unsoldUsd ?? -Infinity))
    .slice(0, WALLETS_SHOWN);
}

async function kolNames(addresses: string[]): Promise<Map<string, string | null>> {
  if (addresses.length === 0) return new Map();
  const rows = await prisma.kolWallet.findMany({
    where: { wallet: { in: addresses } },
    select: { wallet: true, name: true },
  });
  return new Map(rows.map((r) => [r.wallet, r.name]));
}

/** A stored reading's wallets, unpacked. */
function unpack(packed: unknown): OverhangWallet[] {
  if (!Array.isArray(packed)) return [];
  return (packed as PackedOverhangWallet[])
    .filter((w) => w !== null && typeof w === "object" && typeof w.a === "string")
    .map((w) => ({
      address: w.a,
      label: w.l ?? null,
      holderRank: w.k ?? null,
      pct: null,
      held: w.h ?? null,
      heldEstimated: w.e === 1,
      avgBuyUsd: w.b ?? null,
      realizedUsd: w.r ?? null,
      cgUnrealizedUsd: w.u ?? null,
    }));
}

export async function registerOverhangRoutes(
  app: FastifyInstance,
  opts: OverhangRouteOptions,
): Promise<void> {
  const { env } = opts;
  const now = opts.now ?? Date.now;
  const client: LookupClient | null =
    opts.client !== undefined
      ? opts.client
      : env.COINGECKO_ANALYST_API_KEY && env.COINGECKO_OVERHANG_PAGE_DAILY_CREDITS > 0
        ? new CoinGeckoOverhangClient({
            apiKey: env.COINGECKO_ANALYST_API_KEY,
            perMinute: env.COINGECKO_ANALYST_REQUESTS_PER_MINUTE,
            dailyCredits: env.COINGECKO_OVERHANG_PAGE_DAILY_CREDITS,
            // Its own day's cap: the scanner's recorded readings are capped apart (overhangJob.ts).
            process: "api",
          })
        : null;

  const lookups = new Map<string, { at: number; answer: OverhangCoinAnswer }>();
  const inFlight = new Map<string, Promise<OverhangCoinAnswer | null>>();

  /** The coin's newest recorded reading as a lookup answers it; null with none worth showing. */
  async function recorded(mintAddress: string): Promise<OverhangCoinAnswer | null> {
    const row = await prisma.overhangReading.findFirst({
      where: {
        mintAddress,
        walletsRead: { gt: 0 },
        alertAt: { lte: new Date(now() - GUEST_DELAY_MINUTES * 60_000) },
      },
      orderBy: { readAt: "desc" },
    });
    if (!row) return null;
    const token = await prisma.token.findUnique({
      where: { mintAddress },
      select: { symbol: true, name: true },
    });
    const wallets = unpack(row.wallets);
    const market = { priceUsd: row.priceUsd, liquidityUsd: row.liquidityUsd, marketCapUsd: row.marketCapUsd };
    return {
      mintAddress,
      symbol: token?.symbol ?? null,
      name: token?.name ?? null,
      source: "recorded",
      readAt: row.readAt.toISOString(),
      market: { ...market, from: "recorded" },
      summary: summarizeOverhang(wallets, market),
      wallets: walletRows(wallets, row.priceUsd, await kolNames(wallets.map((w) => w.address))),
    };
  }

  /** A live reading; null when CoinGecko has nothing for the coin or the client is resting. */
  async function live(mintAddress: string, reader: LookupClient): Promise<OverhangCoinAnswer | null> {
    const [holdersRaw, tradersRaw, tokenRaw, token] = await Promise.all([
      reader.topHolders(mintAddress),
      reader.topTraders(mintAddress),
      // The liquidity the reading is set against: a curve coin's scan snapshot has none, and a
      // coin we never scanned has no snapshot (first live test 2026-12-06). A failure here costs
      // the ratio, not the reading.
      reader.tokenMarket(mintAddress).catch(() => null),
      prisma.token.findUnique({
        where: { mintAddress },
        select: {
          symbol: true,
          name: true,
          pairAddress: true,
          snapshots: {
            orderBy: { takenAt: "desc" },
            take: 1,
            select: { priceUsd: true, liquidityUsd: true, marketCapUsd: true, takenAt: true },
          },
        },
      }),
    ]);
    const { holders } = parseTopHolders(holdersRaw);
    const traders = parseTopTraders(tradersRaw);
    const wallets = mergeOverhangWallets(
      holders,
      traders,
      new Set(token?.pairAddress ? [token.pairAddress] : []),
    );
    if (wallets.length === 0) return null;
    const snapshot = token?.snapshots[0];
    const fresh = snapshot && now() - snapshot.takenAt.getTime() <= SNAPSHOT_FRESH_MS ? snapshot : null;
    const implied = marketFromHolders(holdersRaw, holders);
    const read = parseTokenMarket(tokenRaw);
    // Our own scan first where it is fresh, then CoinGecko's token data, then what the holder
    // list implies.
    const market: OverhangCoinAnswer["market"] = {
      priceUsd: fresh?.priceUsd ?? read.priceUsd ?? implied.priceUsd,
      liquidityUsd: fresh?.liquidityUsd ?? read.liquidityUsd,
      marketCapUsd: fresh?.marketCapUsd ?? read.marketCapUsd ?? implied.marketCapUsd,
      from: fresh ? "scan" : read.priceUsd !== null ? "coingecko" : "holders",
    };
    return {
      mintAddress,
      symbol: token?.symbol ?? read.symbol,
      name: token?.name ?? read.name,
      source: "live",
      readAt: new Date(now()).toISOString(),
      market,
      summary: summarizeOverhang(wallets, market),
      wallets: walletRows(wallets, market.priceUsd, await kolNames(wallets.map((w) => w.address))),
    };
  }

  app.get("/coin/:mint", { config: { rateLimit: LOOKUP_RATE_LIMIT } }, async (request, reply) => {
    const { mint } = request.params as { mint: string };
    if (!MINT_RE.test(mint)) return reply.code(400).send({ error: "not a valid Solana token address" });
    reply.header("Cache-Control", "no-store");
    const held = lookups.get(mint);
    if (held && now() - held.at < LOOKUP_TTL_MS) return held.answer;
    let answer: OverhangCoinAnswer | null = null;
    if (client?.available()) {
      let pending = inFlight.get(mint);
      if (!pending) {
        pending = live(mint, client).finally(() => inFlight.delete(mint));
        inFlight.set(mint, pending);
      }
      try {
        answer = await pending;
      } catch (err) {
        logger.warn("Overhang lookup failed", { mint, error: String(err) });
      }
    }
    if (answer) {
      if (lookups.size >= LOOKUP_CACHE_MAX) lookups.delete(lookups.keys().next().value!);
      lookups.set(mint, { at: now(), answer });
      return answer;
    }
    answer = await recorded(mint);
    if (answer) return answer;
    return reply.code(404).send({
      error: client
        ? "CoinGecko has no holder data for this coin yet. New coins can take a few minutes."
        : "Live Overhang lookups are off (no CoinGecko Analyst key).",
    });
  });

  let recent: { at: number; rows: OverhangRecentRow[] } | null = null;
  app.get("/recent", { config: { rateLimit: READ_RATE_LIMIT } }, async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (recent && now() - recent.at < RECENT_TTL_MS) return { rows: recent.rows };
    const firsts = await prisma.overhangReading.findMany({
      where: {
        kind: "alert",
        walletsRead: { gt: 0 },
        alertAt: { lte: new Date(now() - GUEST_DELAY_MINUTES * 60_000) },
      },
      orderBy: { alertAt: "desc" },
      take: RECENT_SHOWN,
      select: {
        mintAddress: true,
        alertAt: true,
        curatedAlertId: true,
        marketCapUsd: true,
        overhang: true,
        unsoldProfitUsd: true,
        walletsWithBasis: true,
      },
    });
    const mints = firsts.map((r) => r.mintAddress);
    const alertIds = firsts.flatMap((r) => (r.curatedAlertId ? [r.curatedAlertId] : []));
    const [afters, tokens, alerts] = await Promise.all([
      prisma.overhangReading.findMany({
        where: { kind: "after", mintAddress: { in: mints } },
        select: { mintAddress: true, overhang: true },
      }),
      prisma.token.findMany({
        where: { mintAddress: { in: mints } },
        select: { mintAddress: true, symbol: true, name: true, imageUrl: true },
      }),
      prisma.curatedAlert.findMany({
        where: { id: { in: alertIds } },
        select: { id: true, hit2xIn15m: true, outcomeFinalizedAt: true },
      }),
    ]);
    const afterOf = new Map(afters.map((r) => [r.mintAddress, r.overhang]));
    const tokenOf = new Map(tokens.map((t) => [t.mintAddress, t]));
    const alertOf = new Map(alerts.map((a) => [a.id, a]));
    const rows = firsts.map((r): OverhangRecentRow => {
      const token = tokenOf.get(r.mintAddress);
      const alert = r.curatedAlertId ? alertOf.get(r.curatedAlertId) : undefined;
      return {
        mintAddress: r.mintAddress,
        symbol: token?.symbol ?? null,
        name: token?.name ?? null,
        imageUrl: token?.imageUrl ?? null,
        alertAt: r.alertAt.toISOString(),
        marketCapUsd: r.marketCapUsd,
        overhang: r.overhang,
        unsoldProfitUsd: r.unsoldProfitUsd,
        walletsWithBasis: r.walletsWithBasis,
        overhangAfter: afterOf.get(r.mintAddress) ?? null,
        won: alert?.hit2xIn15m ?? (alert?.outcomeFinalizedAt ? false : null),
      };
    });
    recent = { at: now(), rows };
    return { rows };
  });

  let study: { at: number; answer: OverhangStudyAnswer } | null = null;
  app.get("/study", { config: { rateLimit: READ_RATE_LIMIT } }, async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (study && now() - study.at < STUDY_TTL_MS) return study.answer;
    const [totals] = await prisma.$queryRaw<{ readings: bigint; since: Date | null }[]>(Prisma.sql`
      SELECT COUNT(*) AS readings, MIN("alertAt") AS since FROM "OverhangReading" WHERE "kind" = 'alert'`);
    // Each called coin once, on the call its reading is pinned to; a call counts once it is graded.
    const rows = await prisma.$queryRaw<{ overhang: number; won: boolean }[]>(Prisma.sql`
      SELECT r."overhang" AS overhang, COALESCE(a."hit2xIn15m", false) AS won
      FROM "OverhangReading" r
      JOIN "CuratedAlert" a ON a."id" = r."curatedAlertId"
      WHERE r."kind" = 'alert' AND r."overhang" IS NOT NULL
        AND r."walletsWithBasis" >= ${STUDY_MIN_WALLETS}
        AND a."outcomeFinalizedAt" IS NOT NULL`);
    const bands: OverhangStudyBand[] = OVERHANG_BANDS.map((from, i) => ({
      from,
      to: OVERHANG_BANDS[i + 1] ?? null,
      graded: 0,
      wins: 0,
    }));
    for (const row of rows) {
      const band = [...bands].reverse().find((b) => row.overhang >= b.from) ?? bands[0]!;
      band.graded += 1;
      if (row.won) band.wins += 1;
    }
    const answer: OverhangStudyAnswer = {
      since: totals?.since ? totals.since.toISOString() : null,
      readings: Number(totals?.readings ?? 0),
      graded: rows.length,
      wins: rows.filter((r) => r.won).length,
      bands,
    };
    study = { at: now(), answer };
    return answer;
  });
}
