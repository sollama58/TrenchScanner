/**
 * New Pairs' holder check run: the shortlisted tokens (every coin the list can show, plus the best
 * scoring) that are due, never-checked first, until the run's
 * limits or the day's budget stop it (holders.ts has the math and the budget's rules).
 */

import { prisma } from "../db.js";
import { addCredits, creditsSpentToday } from "./credits.js";
import { NEWPAIR_LIST_MIN_MCAP, NEWPAIR_WINDOWS } from "./read.js";
import {
  DISCOVERY_RESERVE,
  HOLDERS_CREDIT_SOURCE,
  STATIC_EXCLUDE,
  SYSTEM_PROGRAM_ID,
  largest,
  prioritize,
  summarize,
  type PreviousSample,
} from "./holders.js";

/** Largest wallets looked at for the owner test. */
const CANDIDATES = 100;
/** A 30-page token (300,000 token accounts) is the largest check that may start. */
const MAX_PAGES = 30;
const FIXED_CREDITS = 3;

export interface HolderReads {
  /** HeliusClient.getMintTokenAccounts. */
  mintTokenAccounts: (mint: string) => Promise<
    | {
        status: "ok";
        supply: bigint;
        decimals: number | null;
        accounts: { owner: string; amount: bigint }[];
        pages: number;
      }
    | { status: "failed"; reason: string }
  >;
  /** HeliusClient.getAccountOwners. */
  accountOwners: (addresses: string[]) => Promise<Map<string, string | null> | "failed">;
}

export interface HolderJobDeps {
  reads: HolderReads;
  dailyCap: () => Promise<number>;
  shortlistSize: () => Promise<number>;
  now?: () => number;
  dryRun?: boolean;
}

async function loadPrevious(tokenId: bigint): Promise<PreviousSample | null> {
  const s = await prisma.newPairHolderSample.findFirst({
    where: { tokenId, complete: true },
    orderBy: { takenAt: "desc" },
    select: { takenAt: true, entries: { orderBy: { rank: "asc" }, select: { wallet: true, amount: true } } },
  });
  if (!s) return null;
  return {
    takenAt: s.takenAt.getTime(),
    entries: s.entries.map((e) => ({ wallet: e.wallet, amount: BigInt(e.amount.toFixed(0)) })),
  };
}

export function createHolderJob(deps: HolderJobDeps) {
  const now = deps.now ?? Date.now;

  async function creditsLeft(): Promise<number> {
    return Math.max(0, (await deps.dailyCap()) - DISCOVERY_RESERVE) - (await creditsSpentToday(now()));
  }

  /** One token's check. Throws on a failed read, with the credits it spent. */
  async function checkToken(token: {
    id: bigint;
    mint: string;
    priceUsd: number | null;
    devWallet: string | null;
  }) {
    let credits = 0;
    const spend = async (n: number) => {
      credits += n;
      await addCredits(HOLDERS_CREDIT_SOURCE, n, now());
    };
    try {
      // Mint account and the first accounts page, recorded before the call
      await spend(2);
      const read = await deps.reads.mintTokenAccounts(token.mint);
      if (read.status !== "ok") throw new Error(read.reason);
      if (read.pages > 1) await spend(read.pages - 1);
      const complete = read.pages < MAX_PAGES;
      const balances = new Map<string, bigint>();
      for (const a of read.accounts)
        if (a.amount > 0n) balances.set(a.owner, (balances.get(a.owner) ?? 0n) + a.amount);

      const candidates = largest(balances, CANDIDATES)
        .map((h) => h.wallet)
        .filter((w) => !STATIC_EXCLUDE.has(w));
      const programOwned = new Set<string>();
      for (let i = 0; i < candidates.length; i += 100) {
        const batch = candidates.slice(i, i + 100);
        await spend(1);
        const owners = await deps.reads.accountOwners(batch);
        if (owners === "failed") throw new Error("owner lookup failed");
        for (const [wallet, owner] of owners)
          if (owner && owner !== SYSTEM_PROGRAM_ID) programOwned.add(wallet);
      }
      const takenAt = now();
      const prev = await loadPrevious(token.id);
      const s = summarize({
        balances,
        supplyRaw: read.supply,
        decimals: read.decimals,
        priceUsd: token.priceUsd,
        devWallet: token.devWallet,
        programOwned,
        prev,
        takenAt,
      });
      await prisma.$transaction(async (tx) => {
        const sample = await tx.newPairHolderSample.create({
          data: {
            tokenId: token.id,
            takenAt: new Date(takenAt),
            holderCount: s.holderCount,
            dustCount: s.dustCount,
            accounts: read.accounts.length,
            pages: read.pages,
            complete,
            top1Pct: s.top1,
            top10Pct: s.top10,
            top50Pct: s.top50,
            devPct: s.devPct,
            retention12: s.retention12,
            newIn: s.newIn,
            exits: s.exits,
            equalBags: s.equalBags,
            credits,
          },
        });
        if (s.entries.length) {
          await tx.newPairHolderEntry.createMany({
            data: s.entries.map((e) => ({
              sampleId: sample.id,
              rank: e.rank,
              wallet: e.wallet,
              amount: e.amount.toString(),
            })),
          });
        }
        // Wallet rows only for the newest two samples; older samples keep their header
        const older = await tx.newPairHolderSample.findMany({
          where: { tokenId: token.id },
          orderBy: { takenAt: "desc" },
          skip: 2,
          select: { id: true },
        });
        if (older.length)
          await tx.newPairHolderEntry.deleteMany({ where: { sampleId: { in: older.map((o) => o.id) } } });
        // Scored again with the new sample on the next scoring pass
        await tx.newPairToken.update({ where: { id: token.id }, data: { scoredAt: null } });
      });
      return { mint: token.mint, credits, complete, holderCount: s.holderCount, top10: s.top10 };
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { credits });
    }
  }

  async function loadShortlist(size: number) {
    const rows = await prisma.$queryRaw<
      {
        id: bigint;
        mint: string;
        graduatedAt: Date;
        score: number;
        priceUsd: number | null;
        devWallet: string | null;
        lastSampleAt: Date | null;
      }[]
    >`SELECT t."id", t."mint", t."graduatedAt", t."score", t."priceUsd", t."devWallet",
        (SELECT MAX(s."takenAt") FROM "NewPairHolderSample" s WHERE s."tokenId" = t."id") AS "lastSampleAt"
      FROM "NewPairToken" t
      WHERE t."status" = 'active' AND NOT t."hidden" AND t."unlistedReason" IS NULL AND t."score" IS NOT NULL
        AND (
          -- Every coin the list or the base view can show (owner ask 2026-12-11: "run rug checks on all
          -- the new pairs we are showing"), rugged ones included since the base view keeps those with
          -- liquidity. Before, only the best \`size\` were checked, and LIFT (one wallet on 76%) was
          -- listed unchecked.
          (t."mcap" >= ${NEWPAIR_LIST_MIN_MCAP} AND t."graduatedAt" >= ${new Date(now() - NEWPAIR_WINDOWS["14d"])})
          -- and, as before, the best-scoring ones (the admin's shortlist size)
          OR t."id" IN (SELECT b."id" FROM "NewPairToken" b
            WHERE b."status" = 'active' AND NOT b."rugged" AND NOT b."hidden" AND b."unlistedReason" IS NULL AND b."score" IS NOT NULL
            ORDER BY b."score" DESC, b."id" LIMIT ${size})
        )
      ORDER BY t."score" DESC, t."id"`;
    return rows.map((r) => ({
      ...r,
      graduatedAt: r.graduatedAt.getTime(),
      lastSampleAt: r.lastSampleAt ? r.lastSampleAt.getTime() : null,
    }));
  }

  /** Never throws. */
  async function run({ maxChecks = 20, deadline = Infinity } = {}) {
    const tally = {
      shortlist: 0,
      due: 0,
      checked: 0,
      failed: 0,
      credits: 0,
      stopped: null as string | null,
      dryRun: !!deps.dryRun,
    };
    const shortlist = await loadShortlist(await deps.shortlistSize());
    const due = prioritize(shortlist, now());
    tally.shortlist = shortlist.length;
    tally.due = due.length;
    if (deps.dryRun) return tally;
    let failuresInARow = 0;
    for (const token of due.slice(0, maxChecks)) {
      if (now() > deadline) {
        tally.stopped = "time budget";
        break;
      }
      // Room for a 30-page token, so a check never starts that could cross the cap
      if ((await creditsLeft()) < FIXED_CREDITS + MAX_PAGES) {
        tally.stopped = "daily credit budget";
        break;
      }
      try {
        const r = await checkToken(token);
        tally.checked++;
        tally.credits += r.credits;
        failuresInARow = 0;
      } catch (error) {
        tally.failed++;
        tally.credits += (error as { credits?: number }).credits ?? 0;
        // Helius is having trouble: stop instead of burning credits on failures
        if (++failuresInARow >= 3) {
          tally.stopped = "three failures in a row";
          break;
        }
      }
    }
    return tally;
  }

  return {
    run,
    checkToken,
    creditsLeft,
    /** The coins a run would consider, best score first. */
    shortlist: async () => loadShortlist(await deps.shortlistSize()),
  };
}
