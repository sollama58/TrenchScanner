/**
 * Which coins the holder check covers: every coin the list can show, plus the best-scoring ones.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../db.js";
import { createHolderJob } from "./holderJob.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

const HOUR = 3_600_000;
const mint = (tag: string) => `NPhj${tag}`.padEnd(44, "1");
const LOW = mint("Low"); // a low score but listable: checked although outside a shortlist of 1
const TOP = mint("Top"); // the best score
const OLD = mint("Old"); // past the 14-day window and not in the shortlist
const TINY = mint("Tiny"); // under the $10k list floor
const ALL = [LOW, TOP, OLD, TINY];

const cleanup = () => prisma.newPairToken.deleteMany({ where: { mint: { in: ALL } } });

describe.skipIf(!dbAvailable)("New Pairs holder check shortlist", () => {
  const now = Date.now();
  beforeAll(async () => {
    await cleanup();
    const row = (m: string, score: number, mcap: number, ageH: number) => ({
      mint: m,
      detector: "test",
      graduatedAt: new Date(now - ageH * HOUR),
      graduatedSource: "test",
      status: "active",
      score,
      mcap,
    });
    await prisma.newPairToken.createMany({
      data: [
        row(TOP, 0.9, 50_000, 30),
        row(LOW, 0.1, 20_000, 30),
        row(OLD, 0.05, 50_000, 20 * 24),
        row(TINY, 0.04, 5_000, 30),
      ],
    });
  });
  afterAll(async () => {
    if (dbAvailable) await cleanup();
  });

  it("covers every listable coin and the best-scoring ones, and nothing else", async () => {
    const job = createHolderJob({
      reads: {
        mintTokenAccounts: async () => ({ status: "failed", reason: "test" }),
        accountOwners: async () => "failed",
      },
      dailyCap: async () => 0,
      shortlistSize: async () => 1,
    });
    const mints = (await job.shortlist()).map((t) => t.mint).filter((m) => ALL.includes(m));
    expect(mints).toEqual([TOP, LOW]);
  });

  it("keeps the best-scoring coin in a shortlist of one even past the list's window", async () => {
    await prisma.newPairToken.update({ where: { mint: OLD }, data: { score: 1e6 } }); // above any other suite's coin
    const job = createHolderJob({
      reads: {
        mintTokenAccounts: async () => ({ status: "failed", reason: "test" }),
        accountOwners: async () => "failed",
      },
      dailyCap: async () => 0,
      shortlistSize: async () => 1,
    });
    const mints = (await job.shortlist()).map((t) => t.mint).filter((m) => ALL.includes(m));
    expect(mints).toEqual([OLD, TOP, LOW]);
  });
});
