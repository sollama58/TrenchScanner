import {
  createLogger,
  mergeOverhangWallets,
  packOverhangWallets,
  parseTopHolders,
  parseTokenMarket,
  parseTopTraders,
  prisma,
  summarizeOverhang,
  type CoinGeckoOverhangClient,
  type OverhangMarket,
} from "@trenchscanner/core";
import type { Prisma } from "@prisma/client";

const logger = createLogger("overhang");

/**
 * Records called coins' Overhang readings (core's wallets/overhang.ts; owner pick 2026-12-06, the
 * Long Tail hackathon): the profit each coin's largest wallets have not sold, from CoinGecko's top
 * holders and top traders on the Analyst key. Two readings a coin, two credits each:
 *
 *  - "alert": as soon as the job sees the coin's model call, measured at the call's own price.
 *  - "after": about five minutes on, at the coin's newest scan snapshot. Both endpoints are beta
 *    and say nothing of their delay on a minutes-old coin, so the second reading shows what the
 *    first one missed.
 *
 * Recorded only: nothing screens, scores or alerts on a reading. A coin CoinGecko has nothing for
 * yet is recorded as that (walletsRead 0), because how soon it knows a new coin is part of what is
 * being measured. A failed call records nothing and is tried again on the next pass while the coin
 * is inside its window.
 */

/** How long after a call its "alert" reading may still be taken: later, it is no longer the call. */
const ALERT_WINDOW_MS = 3 * 60_000;
/** The "after" reading's window, measured from the call. */
const AFTER_FROM_MS = 5 * 60_000;
const AFTER_UNTIL_MS = 12 * 60_000;
/** Readings a pass at most (two or three CoinGecko calls each), newest calls first. */
const MAX_READINGS_PER_RUN = 15;

export interface OverhangJobDeps {
  /** Null without the Analyst key on this service, or with a day's cap of 0: the job idles. */
  client: Pick<CoinGeckoOverhangClient, "topHolders" | "topTraders" | "tokenMarket" | "available"> | null;
  now?: () => number;
}

export interface OverhangJobResult {
  enabled: boolean;
  /** Readings recorded this pass, and how many of them CoinGecko had nothing for. */
  read: number;
  empty: number;
  failed: number;
  /** Coins left for the next pass: over the pass's limit, or the client resting (cap, refused key). */
  waiting: number;
  [key: string]: boolean | number;
}

interface Due {
  kind: "alert" | "after";
  mintAddress: string;
  alertAt: Date;
  curatedAlertId: string | null;
  exclude: Set<string>;
  market: OverhangMarket;
}

/** Called coins without their "alert" reading, newest call first; each coin's earliest call in the window. */
async function dueAlertReadings(now: number): Promise<Due[]> {
  const alerts = await prisma.curatedAlert.findMany({
    where: { createdAt: { gte: new Date(now - ALERT_WINDOW_MS) } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      createdAt: true,
      anchorPriceUsd: true,
      anchorMcapUsd: true,
      token: { select: { mintAddress: true, pairAddress: true } },
      snapshot: { select: { liquidityUsd: true } },
    },
  });
  const first = new Map<string, (typeof alerts)[number]>();
  for (const alert of alerts)
    if (!first.has(alert.token.mintAddress)) first.set(alert.token.mintAddress, alert);
  if (first.size === 0) return [];
  const done = await prisma.overhangReading.findMany({
    where: { kind: "alert", mintAddress: { in: [...first.keys()] } },
    select: { mintAddress: true },
  });
  for (const row of done) first.delete(row.mintAddress);
  return [...first.values()]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((alert) => ({
      kind: "alert" as const,
      mintAddress: alert.token.mintAddress,
      alertAt: alert.createdAt,
      curatedAlertId: alert.id,
      exclude: new Set(alert.token.pairAddress ? [alert.token.pairAddress] : []),
      market: {
        priceUsd: alert.anchorPriceUsd,
        liquidityUsd: alert.snapshot?.liquidityUsd ?? null,
        marketCapUsd: alert.anchorMcapUsd,
      },
    }));
}

/** Coins whose "alert" reading is five to twelve minutes old and that have no "after" reading yet. */
async function dueAfterReadings(now: number): Promise<Due[]> {
  const firsts = await prisma.overhangReading.findMany({
    where: {
      kind: "alert",
      alertAt: { gte: new Date(now - AFTER_UNTIL_MS), lte: new Date(now - AFTER_FROM_MS) },
    },
    orderBy: { alertAt: "asc" },
    select: { mintAddress: true, alertAt: true, curatedAlertId: true },
  });
  if (firsts.length === 0) return [];
  const mints = firsts.map((r) => r.mintAddress);
  const [done, tokens] = await Promise.all([
    prisma.overhangReading.findMany({
      where: { kind: "after", mintAddress: { in: mints } },
      select: { mintAddress: true },
    }),
    prisma.token.findMany({
      where: { mintAddress: { in: mints } },
      select: {
        mintAddress: true,
        pairAddress: true,
        snapshots: {
          orderBy: { takenAt: "desc" },
          take: 1,
          select: { priceUsd: true, liquidityUsd: true, marketCapUsd: true },
        },
      },
    }),
  ]);
  const have = new Set(done.map((r) => r.mintAddress));
  const byMint = new Map(tokens.map((t) => [t.mintAddress, t]));
  return firsts
    .filter((r) => !have.has(r.mintAddress))
    .map((r) => {
      const token = byMint.get(r.mintAddress);
      const snapshot = token?.snapshots[0];
      return {
        kind: "after" as const,
        mintAddress: r.mintAddress,
        alertAt: r.alertAt,
        curatedAlertId: r.curatedAlertId,
        exclude: new Set(token?.pairAddress ? [token.pairAddress] : []),
        market: {
          priceUsd: snapshot?.priceUsd ?? null,
          liquidityUsd: snapshot?.liquidityUsd ?? null,
          marketCapUsd: snapshot?.marketCapUsd ?? null,
        },
      };
    });
}

export async function runOverhangJob(deps: OverhangJobDeps): Promise<OverhangJobResult> {
  const result: OverhangJobResult = {
    enabled: deps.client !== null,
    read: 0,
    empty: 0,
    failed: 0,
    waiting: 0,
  };
  const client = deps.client;
  if (!client) return result;
  const now = (deps.now ?? Date.now)();
  // The call's own reading first: it cannot be taken later, the second one has minutes of slack.
  const due = [...(await dueAlertReadings(now)), ...(await dueAfterReadings(now))];
  for (const [index, coin] of due.entries()) {
    if (result.read + result.failed >= MAX_READINGS_PER_RUN || !client.available()) {
      result.waiting = due.length - index;
      break;
    }
    let holdersRaw: unknown;
    let tradersRaw: unknown;
    let tokenRaw: unknown;
    // A curve coin's scan snapshot carries no liquidity (every reading of 2026-12-06's first hour
    // was kept without a ratio): CoinGecko's own count of the pools fills what the scan lacks.
    const needsMarket = coin.market.liquidityUsd === null || coin.market.priceUsd === null;
    try {
      [holdersRaw, tradersRaw, tokenRaw] = await Promise.all([
        client.topHolders(coin.mintAddress),
        client.topTraders(coin.mintAddress),
        needsMarket ? client.tokenMarket(coin.mintAddress) : null,
      ]);
    } catch (err) {
      result.failed += 1;
      logger.warn("Overhang reading failed", { mint: coin.mintAddress, kind: coin.kind, error: String(err) });
      continue;
    }
    const { updatedAt, holders } = parseTopHolders(holdersRaw);
    const traders = parseTopTraders(tradersRaw);
    const wallets = mergeOverhangWallets(holders, traders, coin.exclude);
    const read = needsMarket ? parseTokenMarket(tokenRaw) : null;
    const market = {
      priceUsd: coin.market.priceUsd ?? read?.priceUsd ?? null,
      liquidityUsd: coin.market.liquidityUsd ?? read?.liquidityUsd ?? null,
      marketCapUsd: coin.market.marketCapUsd ?? read?.marketCapUsd ?? null,
    };
    const summary = summarizeOverhang(wallets, market);
    await prisma.overhangReading.createMany({
      data: [
        {
          mintAddress: coin.mintAddress,
          kind: coin.kind,
          alertAt: coin.alertAt,
          curatedAlertId: coin.curatedAlertId,
          readAt: new Date(),
          priceUsd: market.priceUsd,
          liquidityUsd: market.liquidityUsd,
          marketCapUsd: market.marketCapUsd,
          holdersRead: holders.length,
          tradersRead: traders.length,
          holdersUpdatedAt: updatedAt,
          ...summary,
          wallets: packOverhangWallets(wallets) as unknown as Prisma.InputJsonValue,
        },
      ],
      // Another process's pass (a deploy's overlap) may have kept the same reading first.
      skipDuplicates: true,
    });
    result.read += 1;
    if (wallets.length === 0) result.empty += 1;
  }
  return result;
}
