import {
  CreditTally,
  createLogger,
  LINKED_TOP_N,
  newPairs,
  prisma,
  tallyHeliusCredits,
  type HeliusClient,
} from "@trenchscanner/core";
import { cexReadingOf, linkedReadingOf, resolveLinkedWallets, type LinkedGroup } from "./linkedWallets.js";
import { resolveMintExtensions } from "./mintExtensions.js";
import { computeFreshPct, resolveEarliestActivity } from "./walletFreshness.js";

const logger = createLogger("newpairs-wallets");

/**
 * The alert screen's wallet and extension checks for New Pairs (owner's yes, 2026-12-11): over
 * each listable coin's latest holder sample, the top 25 (pools aside, as the sample keeps them)
 * read for linked wallets, exchange-funded wallets and fresh wallets, and each mint's Token-2022
 * extensions. The readings land on the sample (NewPairHolderSample.walletsReadAt and the counts)
 * and the mint (NewPairToken.mintExtensions); the token is marked for a rescore, and the scoring
 * pass applies the cuts (core newPairs/safety.ts walletReason, risky_extensions).
 *
 * The reads are the scan's own (linkedWallets.ts, walletFreshness.ts, mintExtensions.ts), so a
 * wallet either side has read comes from the shared caches (WalletFunder, FunderActivity,
 * WalletActivityCache) for free. What is sent is billed to New Pairs' daily credits under
 * "newpairs:wallets", as the meter counts it, and no run starts without room under the cap.
 */

const CREDIT_SOURCE = "newpairs:wallets";
/** Samples read a run, never-read coins first, best score first. */
const GROUPS_PER_RUN = 30;
/** New wallet reads a run, per kind (funders, freshness); each is 1 credit, at most 10. */
const MAX_LOOKUPS = 60;
/** A run starts only with this much left under the cap: a full run at its worst. */
const WORST_RUN_CREDITS = MAX_LOOKUPS * 2 * 10 + MAX_LOOKUPS;

export interface WalletCheckDeps {
  helius: HeliusClient;
  dailyCap: () => Promise<number>;
  now?: () => number;
}

interface Candidate {
  tokenId: bigint;
  mint: string;
  devWallet: string | null;
  sampleId: bigint;
  top10Pct: number | null;
}

/** Holders of one sample, top 25, with their share of the supply (%), largest first. */
export function holderShares(
  entries: { rank: number; wallet: string; amount: bigint }[],
  top10Pct: number | null,
): { owner: string; pct: number }[] {
  const ranked = [...entries].sort((a, b) => a.rank - b.rank);
  const top10 = ranked.slice(0, 10).reduce((n, e) => n + e.amount, 0n);
  if (!top10Pct || !(top10Pct > 0) || top10 <= 0n) return [];
  // The sample keeps shares of the supply less burned, as the top 10's percentage: one scale
  const supply = (Number(top10) * 100) / top10Pct;
  return ranked
    .slice(0, LINKED_TOP_N)
    .map((e) => ({ owner: e.wallet, pct: (Number(e.amount) / supply) * 100 }));
}

export function createNewPairsWalletChecks(deps: WalletCheckDeps) {
  const now = deps.now ?? Date.now;

  async function creditsLeft(): Promise<number> {
    const cap = Math.max(0, (await deps.dailyCap()) - newPairs.DISCOVERY_RESERVE);
    return cap - (await newPairs.creditsSpentToday(now()));
  }

  async function loadCandidates(): Promise<Candidate[]> {
    const since = new Date(now() - newPairs.NEWPAIR_WINDOWS["14d"]);
    return prisma.$queryRaw<Candidate[]>`
      SELECT t."id" AS "tokenId", t."mint", t."devWallet", s."id" AS "sampleId", s."top10Pct"
      FROM "NewPairToken" t
      JOIN LATERAL (
        SELECT x."id", x."top10Pct", x."walletsReadAt" FROM "NewPairHolderSample" x
        WHERE x."tokenId" = t."id" AND x."complete" ORDER BY x."takenAt" DESC LIMIT 1
      ) s ON TRUE
      WHERE t."status" = 'active' AND NOT t."hidden" AND t."unlistedReason" IS NULL AND t."score" IS NOT NULL
        AND t."mcap" >= ${newPairs.NEWPAIR_LIST_MIN_MCAP} AND t."graduatedAt" >= ${since}
        AND s."walletsReadAt" IS NULL
      ORDER BY (SELECT COUNT(*) FROM "NewPairHolderSample" r WHERE r."tokenId" = t."id" AND r."walletsReadAt" IS NOT NULL) = 0 DESC,
        t."score" DESC, t."id"
      LIMIT ${GROUPS_PER_RUN}`;
  }

  /** Token-2022 extensions for listable coins not read yet (final once read). */
  async function readExtensions(): Promise<number> {
    const since = new Date(now() - newPairs.NEWPAIR_WINDOWS["14d"]);
    const rows = await prisma.$queryRaw<{ id: bigint; mint: string }[]>`
      SELECT "id", "mint" FROM "NewPairToken"
      WHERE "status" = 'active' AND "unlistedReason" IS NULL AND "mintExtensions" IS NULL
        AND "mcap" >= ${newPairs.NEWPAIR_LIST_MIN_MCAP} AND "graduatedAt" >= ${since}
      ORDER BY "score" DESC NULLS LAST, "id" LIMIT 300`;
    if (rows.length === 0) return 0;
    const read = await resolveMintExtensions(
      rows.map((r) => r.mint),
      deps.helius,
      undefined,
      now(),
    );
    const done = rows.filter((r) => read.has(r.mint));
    for (const r of done) {
      await prisma.$executeRaw`UPDATE "NewPairToken" SET "mintExtensions" = ${read.get(r.mint) ?? []}::text[],
        "scoredAt" = NULL WHERE "id" = ${r.id}`;
    }
    return done.length;
  }

  /** Never throws. */
  async function run() {
    const tally = { candidates: 0, read: 0, extensions: 0, credits: 0, stopped: null as string | null };
    try {
      if ((await creditsLeft()) < WORST_RUN_CREDITS) {
        tally.stopped = "daily credit budget";
        return tally;
      }
      const credits = new CreditTally();
      try {
        await tallyHeliusCredits(credits, async () => {
          tally.extensions = await readExtensions();
          const candidates = await loadCandidates();
          tally.candidates = candidates.length;
          if (candidates.length === 0) return;
          const entries = await prisma.newPairHolderEntry.findMany({
            where: { sampleId: { in: candidates.map((c) => c.sampleId) }, rank: { lte: LINKED_TOP_N } },
            select: { sampleId: true, rank: true, wallet: true, amount: true },
          });
          const groups = new Map<bigint, LinkedGroup>();
          for (const c of candidates) {
            const own = entries
              .filter((e) => e.sampleId === c.sampleId)
              .map((e) => ({ rank: e.rank, wallet: e.wallet, amount: BigInt(e.amount.toFixed(0)) }));
            const holders = holderShares(own, c.top10Pct);
            if (holders.length > 0)
              groups.set(c.sampleId, { mintAddress: c.mint, holders, creator: c.devWallet });
          }
          const list = [...groups.values()];
          const [lookups, earliest] = await Promise.all([
            resolveLinkedWallets(list, deps.helius, { maxNewLookups: MAX_LOOKUPS, nowMs: now() }),
            resolveEarliestActivity(
              list.map((g) => g.holders.map((h) => h.owner)),
              deps.helius,
              { maxNewLookups: MAX_LOOKUPS },
            ),
          ]);
          const readAt = new Date(now());
          for (const c of candidates) {
            const g = groups.get(c.sampleId);
            if (!g) continue;
            const linked = linkedReadingOf(g, lookups);
            const cex = cexReadingOf(g, lookups);
            if (!linked || !cex) continue;
            const owners = g.holders.map((h) => h.owner);
            const freshPct = computeFreshPct(owners, earliest);
            const fresh = freshPct == null ? null : Math.round((freshPct * owners.length) / 100);
            await prisma.$executeRaw`UPDATE "NewPairHolderSample" SET "walletsReadAt" = ${readAt},
              "walletsChecked" = ${linked.linkedWalletsChecked}, "linkedCount" = ${linked.linkedWalletCount},
              "cexFundedCount" = ${cex.cexFundedCount}, "cexFundedHolders" = ${cex.cexFundedHolders},
              "freshCount" = ${fresh}
              WHERE "id" = ${c.sampleId}`;
            await prisma.$executeRaw`UPDATE "NewPairToken" SET "scoredAt" = NULL WHERE "id" = ${c.tokenId}`;
            tally.read++;
          }
        });
      } finally {
        tally.credits = credits.take();
        await newPairs.addCredits(CREDIT_SOURCE, tally.credits, now());
      }
    } catch (error) {
      tally.stopped = String(error instanceof Error ? error.message : error).slice(0, 200);
      logger.warn("New Pairs wallet checks failed", { error: tally.stopped });
    }
    return tally;
  }

  return { run, loadCandidates };
}
