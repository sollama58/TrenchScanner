import { gunzipSync, gzipSync } from "node:zlib";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { BUYER_GROUPS, type BuyerGroup } from "../wallets/webs.js";
import { SIM_TRAITS, type CoinSimParams, type SimLibraryCoin, type SimMix } from "./coinSim.js";

/**
 * The coin simulator's reads (sim/coinSim.ts): each coin's buyer mix at its decision off the
 * stored tape, its decision row's traits, and the stored model. Shared by the trainer's
 * coinSimJob.ts and the API's adminCoinSim.ts so the coin a reading asks about is read exactly as
 * the training coins were.
 */

/** One coin's buyer mix at its tape's anchor, and what each group did over the whole tape. */
export interface SimTapeMix {
  mix: SimMix;
  /** BUYER_GROUPS order: wallets that bought before the anchor, and SOL in and out over the tape. */
  buyers: number[];
  solIn: number[];
  solOut: number[];
  /** The tape's status: "done" from the launch, "partial" when the read stopped short of it. */
  status: string;
}

/**
 * The group a tape wallet trades as, in SQL, as wallets/webs.ts buyerGroupOf reads it: its web
 * first, then its behaviour type, then thin when the wallet book (WalletRisk, wallets from two
 * coins) knows it, else new. The scanner's live mix reads the same three books.
 *
 * The books are the newest hourly rebuild, not as they stood at each coin's decision: a training
 * coin's own trades can count toward its wallets' types and webs. The study kept them point in
 * time; this preview accepts the leak, and says so on the page.
 */
const GROUP_SQL = Prisma.sql`
  CASE
    WHEN w."webId" IS NOT NULL THEN CASE WHEN w."creatorTied" THEN 'webCreatorTied' ELSE 'web' END
    WHEN b."type" IS NOT NULL THEN b."type"
    WHEN r."wallet" IS NOT NULL THEN 'thin'
    ELSE 'newWallet'
  END`;

/** The buyer mix at each coin's tape anchor, for coins with a usable tape ("done" or "partial"). */
export async function simTapeMixes(tokenIds: readonly string[]): Promise<Map<string, SimTapeMix>> {
  const out = new Map<string, SimTapeMix>();
  if (tokenIds.length === 0) return out;
  const ids = [...tokenIds];
  const [groups, webs, tapes] = await Promise.all([
    prisma.$queryRaw<
      { tokenId: string; grp: string; buyers: bigint; held: number; solIn: number; solOut: number }[]
    >`
      SELECT a."tokenId", ${GROUP_SQL} AS grp,
             COUNT(*) FILTER (WHERE a."buys" > 0 AND a."firstBuyAt" < t."anchorAt") AS buyers,
             COALESCE(SUM(GREATEST(a."heldPctAtAnchor", 0)), 0)::float8 AS held,
             COALESCE(SUM(a."solIn"), 0)::float8 AS "solIn",
             COALESCE(SUM(a."solOut"), 0)::float8 AS "solOut"
      FROM "TokenWalletActivity" a
      JOIN "TokenTradeTape" t ON t."tokenId" = a."tokenId"
      LEFT JOIN "WalletWeb" w ON w."wallet" = a."wallet" AND w."webId" IS NOT NULL
      LEFT JOIN "WalletBehaviour" b ON b."wallet" = a."wallet"
      LEFT JOIN "WalletRisk" r ON r."wallet" = a."wallet"
      WHERE a."tokenId" = ANY(${ids}) AND t."status" IN ('done', 'partial')
      GROUP BY 1, 2`,
    prisma.$queryRaw<{ tokenId: string; webs: bigint; maxWallets: bigint; webBuyers: bigint }[]>`
      WITH per AS (
        SELECT a."tokenId", w."webId", COUNT(*) AS c
        FROM "TokenWalletActivity" a
        JOIN "TokenTradeTape" t ON t."tokenId" = a."tokenId"
        JOIN "WalletWeb" w ON w."wallet" = a."wallet" AND w."webId" IS NOT NULL
        WHERE a."tokenId" = ANY(${ids}) AND a."buys" > 0 AND a."firstBuyAt" < t."anchorAt"
        GROUP BY 1, 2
      )
      SELECT "tokenId", COUNT(*) AS webs, MAX(c) AS "maxWallets", SUM(c) AS "webBuyers"
      FROM per GROUP BY 1`,
    prisma.$queryRaw<{ tokenId: string; status: string; devInWeb: boolean | null }[]>`
      SELECT t."tokenId", t."status",
             CASE WHEN t."creator" IS NULL THEN NULL
                  ELSE EXISTS (SELECT 1 FROM "WalletWeb" w WHERE w."wallet" = t."creator" AND w."webId" IS NOT NULL)
             END AS "devInWeb"
      FROM "TokenTradeTape" t
      WHERE t."tokenId" = ANY(${ids}) AND t."status" IN ('done', 'partial')`,
  ]);
  const index = new Map<string, number>(BUYER_GROUPS.map((g, i) => [g, i]));
  const webBy = new Map(webs.map((w) => [w.tokenId, w]));
  for (const t of tapes) {
    const bag = Object.fromEntries(BUYER_GROUPS.map((g) => [g, 0])) as Record<BuyerGroup, number>;
    const web = webBy.get(t.tokenId);
    out.set(t.tokenId, {
      mix: {
        bag,
        preBuyers: 0,
        webBuyers: web ? Number(web.webBuyers) : 0,
        webCount: web ? Number(web.webs) : 0,
        webMaxWallets: web ? Number(web.maxWallets) : 0,
        devInWeb: t.devInWeb === null ? null : t.devInWeb ? 1 : 0,
      },
      buyers: BUYER_GROUPS.map(() => 0),
      solIn: BUYER_GROUPS.map(() => 0),
      solOut: BUYER_GROUPS.map(() => 0),
      status: t.status,
    });
  }
  for (const g of groups) {
    const row = out.get(g.tokenId);
    const gi = index.get(g.grp);
    if (!row || gi === undefined) continue;
    const group = BUYER_GROUPS[gi]!;
    row.mix.bag[group] = Math.round(g.held * 1000) / 1000;
    row.buyers[gi] = Number(g.buyers);
    row.solIn[gi] = g.solIn;
    row.solOut[gi] = g.solOut;
    row.mix.preBuyers = (row.mix.preBuyers ?? 0) + Number(g.buyers);
  }
  return out;
}

/** The SQL that pulls only the traits the model reads out of a decision row's features. */
export const SIM_TRAITS_SQL = Prisma.raw(
  `jsonb_build_object(${SIM_TRAITS.map((t) => {
    if (!/^[A-Za-z0-9]+$/.test(t)) throw new Error(`unsafe trait name ${t}`);
    return `'${t}', o."features"->'${t}'`;
  }).join(", ")})`,
);

/** How many models are kept; older ones are deleted when a new one is stored. */
export const COIN_SIM_KEEP = 3;

/** Stores a fitted model and its library, keeping the newest COIN_SIM_KEEP. */
export async function storeCoinSim(
  model: CoinSimParams,
  library: readonly SimLibraryCoin[],
): Promise<{ id: string; bytes: number; removed: number }> {
  const packed = gzipSync(Buffer.from(JSON.stringify(library)), { level: 6 });
  const row = await prisma.coinSimModel.create({
    data: {
      trainedAt: new Date(model.trainedAt),
      rows: model.rows,
      model: model as unknown as Prisma.InputJsonValue,
      library: packed,
      bytes: packed.length,
    },
    select: { id: true },
  });
  const keep = await prisma.coinSimModel.findMany({
    orderBy: { trainedAt: "desc" },
    take: COIN_SIM_KEEP,
    select: { id: true },
  });
  const removed = await prisma.coinSimModel.deleteMany({
    where: { id: { notIn: keep.map((k) => k.id) } },
  });
  return { id: row.id, bytes: packed.length, removed: removed.count };
}

/** The newest stored model's id and when it was trained, without its library. */
export async function latestCoinSimId(): Promise<{ id: string; trainedAt: Date } | null> {
  return prisma.coinSimModel.findFirst({
    orderBy: { trainedAt: "desc" },
    select: { id: true, trainedAt: true },
  });
}

/** A stored model and its unpacked library. */
export async function loadCoinSim(
  id: string,
): Promise<{ id: string; model: CoinSimParams; library: SimLibraryCoin[] } | null> {
  const row = await prisma.coinSimModel.findUnique({ where: { id } });
  if (!row) return null;
  return {
    id: row.id,
    model: row.model as unknown as CoinSimParams,
    library: JSON.parse(gunzipSync(Buffer.from(row.library)).toString("utf8")) as SimLibraryCoin[],
  };
}
