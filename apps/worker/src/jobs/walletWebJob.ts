import {
  behaviourTypeOf,
  buildWebs,
  countCoPairs,
  createLogger,
  prisma,
  WEB_MIN_PAIR_COINS,
  WEB_MIN_WALLET_COINS,
  WEB_PAIR_GAP_SEC,
  WEB_TYPE_MIN_COINS,
  type CoPair,
  type SideEvents,
} from "@trenchscanner/core";
import type { JobRunMeta } from "../scheduler.js";
import { withLongReads } from "./longReads.js";
import { replaceRows, type ReplaceRowsSpec } from "./replaceRows.js";

const logger = createLogger("wallet-webs");

/**
 * The wallet webs and behaviour types (core's wallets/webs.ts says what each is), rebuilt hourly
 * into WalletWeb and WalletBehaviour from the trade tape already stored: no outside call. Read by
 * the scanner's webBook.ts for the recorded-only buyer mix at each decision (coin simulator study
 * 2026-12-03, notes/coin-simulator-2026-12/README.md section 4 item 2; owner pick "Store stream and
 * record buyer mix").
 *
 * The study found webs durable and their wallets short-lived (29% of links still had both wallets
 * active two weeks on, and those traded together again 87% of the time), so the book is rebuilt
 * hourly and keyed to the web, as the cohort book is.
 *
 * The types are a grouped read in Postgres (medians per wallet). The webs pair every wallet's first
 * buy and first sell against the others' on the same coin at any point of the tape, which is tens of
 * millions of pairs a month: a self-join in Postgres would hash them all, so the first trades are
 * read a batch of coins at a time into typed arrays here and paired in bounded memory (core's
 * countCoPairs).
 */
/** Pinned to 30 days, the window the study read and the cohorts read (walletCohortJob.ts). */
export const WEB_WINDOW_DAYS = 30;
/** Coins per read of first trades. */
const COIN_BATCH = 200;

const WALLET_WEB_TABLE: ReplaceRowsSpec = {
  table: "WalletWeb",
  key: "wallet",
  columns: [
    { name: "wallet", type: "text" },
    { name: "webId", type: "text" },
    { name: "size", type: "integer" },
    { name: "creatorTied", type: "boolean" },
    { name: "leader", type: "text" },
    { name: "coins", type: "integer" },
    { name: "computedAt", type: "timestamp(3)" },
  ],
  stampColumns: ["computedAt"],
};

const WALLET_BEHAVIOUR_TABLE: ReplaceRowsSpec = {
  table: "WalletBehaviour",
  key: "wallet",
  columns: [
    { name: "wallet", type: "text" },
    { name: "type", type: "text" },
    { name: "coins", type: "integer" },
    { name: "computedAt", type: "timestamp(3)" },
  ],
  stampColumns: ["computedAt"],
};

/** An Int32 column that grows as rows arrive, so a month of first trades stays a few tens of MB. */
class Int32Column {
  data = new Int32Array(1 << 16);
  length = 0;
  push(v: number): void {
    if (this.length === this.data.length) {
      const next = new Int32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  view(): Int32Array {
    return this.data.subarray(0, this.length);
  }
}

class SideBuffer {
  coin = new Int32Column();
  wallet = new Int32Column();
  atDs = new Int32Column();
  push(coin: number, wallet: number, atDs: number): void {
    this.coin.push(coin);
    this.wallet.push(wallet);
    this.atDs.push(atDs);
  }
  events(): SideEvents {
    return {
      coin: this.coin.view(),
      wallet: this.wallet.view(),
      atDs: this.atDs.view(),
      length: this.coin.length,
    };
  }
}

function toPairs(p: { a: Int32Array; b: Int32Array; coins: Int32Array }): CoPair[] {
  const out: CoPair[] = [];
  for (let i = 0; i < p.a.length; i++) out.push({ a: p.a[i]!, b: p.b[i]!, coins: p.coins[i]! });
  return out;
}

export async function runWalletWebJob(opts: { now?: () => number } = {}): Promise<JobRunMeta> {
  const now = new Date((opts.now ?? Date.now)());
  const since = new Date(now.getTime() - WEB_WINDOW_DAYS * 24 * 3_600_000);
  // An indexed bound on the tapes that drops none of the window's rows: a tape is read after its
  // coin's trades, and the day's margin is slack (walletCohortJob.ts says why it matters).
  const tapeSince = new Date(since.getTime() - 24 * 3_600_000);
  const started = Date.now();

  // ---- Behaviour types: each wallet's medians over its coins in the window.
  const profiles = await withLongReads(
    (tx) =>
      tx.$queryRaw<
        {
          wallet: string;
          coins: bigint;
          sinceLaunch: number | null;
          pre: number;
          buySol: number;
          hold: number | null;
          exitMult: number | null;
          won: number | null;
          oneShot: number;
        }[]
      >`
    WITH r AS (
      SELECT a."wallet",
             CASE WHEN t."launchAt" IS NOT NULL AND a."firstBuyAt" >= t."launchAt"
                  THEN LEAST(extract(epoch FROM a."firstBuyAt" - t."launchAt"), 3600) END AS since_launch,
             (a."firstBuyAt" < t."anchorAt")::int AS pre,
             a."solIn" / a."buys" AS buy_sol,
             CASE WHEN a."firstSellAt" IS NOT NULL AND a."firstSellAt" >= a."firstBuyAt"
                  THEN extract(epoch FROM a."firstSellAt" - a."firstBuyAt") END AS hold,
             CASE WHEN a."tokensSold" > 0 AND a."tokensBought" > 0 AND a."solOut" > 0
                  THEN (a."solOut" / a."tokensSold") / (a."solIn" / a."tokensBought") END AS exit_mult,
             CASE WHEN a."tokensSold" >= 0.9 * a."tokensBought" THEN (a."solOut" > a."solIn")::int END AS won,
             (a."buys" = 1 AND a."sells" = 1)::int AS one_shot
      FROM "TokenWalletActivity" a
      JOIN "TokenTradeTape" t ON t."tokenId" = a."tokenId" AND t."readAt" >= ${tapeSince}
      WHERE a."buys" > 0 AND a."solIn" > 0 AND a."tokensBought" > 0
        AND a."firstBuyAt" IS NOT NULL AND a."firstBuyAt" >= ${since}
    )
    SELECT r."wallet", COUNT(*) AS coins,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.since_launch) AS "sinceLaunch",
           AVG(r.pre)::float8 AS pre,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.buy_sol) AS "buySol",
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.hold) AS hold,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.exit_mult) AS "exitMult",
           AVG(r.won)::float8 AS won,
           AVG(r.one_shot)::float8 AS "oneShot"
    FROM r
    GROUP BY r."wallet"
    HAVING COUNT(*) >= ${WEB_TYPE_MIN_COINS}`,
  );
  const typeRows: { wallet: string; type: string; coins: number; computedAt: Date }[] = [];
  const typeCounts: Record<string, number> = {};
  for (const p of profiles) {
    const type = behaviourTypeOf({
      coins: Number(p.coins),
      sinceLaunchSec: p.sinceLaunch,
      preShare: p.pre,
      buySol: p.buySol,
      holdSec: p.hold,
      exitMult: p.exitMult,
      closedProfitShare: p.won,
      oneShotShare: p.oneShot,
    });
    if (!type) continue;
    typeRows.push({ wallet: p.wallet, type, coins: Number(p.coins), computedAt: now });
    typeCounts[type] = (typeCounts[type] ?? 0) + 1;
  }
  const typesMs = Date.now() - started;

  // ---- Webs: the wallets that can pair (3+ coins bought), then the window's first trades by coin.
  const websStarted = Date.now();
  const { pairable, tapes } = await withLongReads(async (tx) => {
    const pairable = await tx.$queryRaw<{ wallet: string; coins: bigint }[]>`
      SELECT a."wallet", COUNT(*) AS coins
      FROM "TokenWalletActivity" a
      JOIN "TokenTradeTape" t ON t."tokenId" = a."tokenId" AND t."readAt" >= ${tapeSince}
      WHERE a."buys" > 0 AND a."firstBuyAt" IS NOT NULL AND a."firstBuyAt" >= ${since}
      GROUP BY a."wallet"
      HAVING COUNT(*) >= ${WEB_MIN_WALLET_COINS}`;
    const tapes = await tx.$queryRaw<{ tokenId: string }[]>`
      SELECT t."tokenId" FROM "TokenTradeTape" t WHERE t."readAt" >= ${tapeSince} ORDER BY t."tokenId"`;
    return { pairable, tapes };
  });
  const wallets = pairable.map((p) => p.wallet);
  const index = new Map(wallets.map((w, i) => [w, i]));
  const buyCoins = new Int32Array(wallets.length);
  const sellCoins = new Int32Array(wallets.length);
  const creators = new Set<number>();
  const buys = new SideBuffer();
  const sells = new SideBuffer();
  const sinceMs = since.getTime();
  const ds = (ms: number) => Math.round((ms - sinceMs) / 100);
  for (let i = 0; i < tapes.length; i += COIN_BATCH) {
    const batch = tapes.slice(i, i + COIN_BATCH).map((t) => t.tokenId);
    const rows = await prisma.$queryRaw<
      { tokenId: string; wallet: string; fb: number | null; fs: number | null; isCreator: boolean }[]
    >`
      SELECT a."tokenId", a."wallet",
             CASE WHEN a."buys" > 0 AND a."firstBuyAt" >= ${since}
                  THEN extract(epoch FROM a."firstBuyAt")::float8 * 1000 END AS fb,
             CASE WHEN a."sells" > 0 AND a."firstSellAt" >= ${since}
                  THEN extract(epoch FROM a."firstSellAt")::float8 * 1000 END AS fs,
             a."isCreator"
      FROM "TokenWalletActivity" a
      WHERE a."tokenId" = ANY(${batch})
        AND (a."firstBuyAt" >= ${since} OR a."firstSellAt" >= ${since})`;
    const coinOf = new Map(batch.map((t, k) => [t, i + k]));
    for (const r of rows) {
      const w = index.get(r.wallet);
      if (w === undefined) continue;
      const coin = coinOf.get(r.tokenId)!;
      if (r.isCreator) creators.add(w);
      if (r.fb !== null) {
        buys.push(coin, w, ds(r.fb));
        buyCoins[w] = buyCoins[w]! + 1;
      }
      if (r.fs !== null) {
        sells.push(coin, w, ds(r.fs));
        sellCoins[w] = sellCoins[w]! + 1;
      }
    }
  }
  const readMs = Date.now() - websStarted;
  const gapDs = WEB_PAIR_GAP_SEC * 10;
  const buyPairs = toPairs(countCoPairs(buys.events(), gapDs, WEB_MIN_PAIR_COINS));
  const sellPairs = toPairs(countCoPairs(sells.events(), gapDs, WEB_MIN_PAIR_COINS));
  const webRows = buildWebs({ wallets, buyCoins, sellCoins, buyPairs, sellPairs, creators }).map((r) => ({
    ...r,
    computedAt: now,
  }));

  const written = await prisma.$transaction(
    async (tx) => {
      const webs = await replaceRows(tx, WALLET_WEB_TABLE, webRows);
      const types = await replaceRows(tx, WALLET_BEHAVIOUR_TABLE, typeRows);
      return { webs, types };
    },
    { maxWait: 30_000, timeout: 180_000 },
  );

  const members = webRows.filter((r) => r.webId !== null);
  const webSizes = new Map<string, number>();
  for (const r of members) webSizes.set(r.webId!, r.size);
  const meta: JobRunMeta = {
    typed: typeRows.length,
    ...Object.fromEntries(Object.entries(typeCounts).map(([k, v]) => [`type_${k}`, v])),
    pairable: wallets.length,
    coins: tapes.length,
    firstBuys: buys.coin.length,
    firstSells: sells.coin.length,
    buyPairs: buyPairs.length,
    sellPairs: sellPairs.length,
    webs: webSizes.size,
    webWallets: members.length,
    creatorTiedWebs: new Set(members.filter((r) => r.creatorTied).map((r) => r.webId)).size,
    largestWeb: Math.max(0, ...webSizes.values()),
    followers: webRows.length - members.length,
    websWritten: written.webs.written,
    websRemoved: written.webs.deleted,
    typesWritten: written.types.written,
    typesRemoved: written.types.deleted,
    typesMs,
    readMs,
    totalMs: Date.now() - started,
  };
  logger.info("wallet webs rebuilt", meta);
  return meta;
}
