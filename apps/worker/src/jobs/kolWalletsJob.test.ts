// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { KOL_MAINS, KOL_OVERRIDES, prisma, type KolEntry, type KolPage } from "@trenchscanner/core";
import { applyKnownSides, runKolWalletsJob } from "./kolWalletsJob.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
// Base58 addresses unique to this run.
const tag = Date.now()
  .toString(36)
  .replace(/[0lIO]/g, "x");
const w = (n: string) => `Ko1${tag}${n}`.padEnd(40, "z");

const kol = (wallet: string, name: string): KolEntry => ({
  wallet,
  name,
  twitter: name.toLowerCase(),
  realizedPnlUsd: 1_000,
  winRate: 60,
  lastTradeAt: new Date("2026-10-13T00:00:00Z"),
});

describe.skipIf(!dbAvailable)("kol-wallets job", () => {
  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.kolWallet.deleteMany({ where: { wallet: { startsWith: `Ko1${tag}` } } });
    await prisma.kolPossibleSide.deleteMany({ where: { kolWallet: { startsWith: `Ko1${tag}` } } });
    await prisma.kolWallet.deleteMany({
      where: {
        wallet: {
          in: [...KOL_OVERRIDES.keys(), ...KOL_MAINS.flatMap((m) => [m.wallet, ...(m.sides ?? [])])],
        },
      },
    });
  });

  it("reads every page into the table and drops wallets gone from the roster for a week", async () => {
    await prisma.kolWallet.create({
      data: { wallet: w("old"), name: "Gone", seenAt: new Date("2026-10-01T00:00:00Z") },
    });
    const pages: KolPage[] = [
      { kols: [kol(w("a"), "Alpha")], nextCursor: "c1" },
      { kols: [kol(w("b"), "Beta"), kol(w("a"), "Dupe")], nextCursor: null },
    ];
    const kolPage = vi.fn(async () => pages.shift()!);
    const meta = await runKolWalletsJob(
      { kolPage },
      { now: () => Date.parse("2026-10-13T12:00:00Z"), pauseMs: 0 },
    );
    expect(kolPage).toHaveBeenCalledTimes(2);
    expect(kolPage).toHaveBeenLastCalledWith("c1");
    expect(meta).toMatchObject({ pages: 2, kols: 2, complete: true });
    const rows = await prisma.kolWallet.findMany({
      where: { wallet: { startsWith: `Ko1${tag}` } },
      orderBy: { wallet: "asc" },
    });
    expect(rows.map((r) => [r.name, r.twitter])).toEqual([
      ["Alpha", "alpha"],
      ["Beta", "beta"],
    ]);
  });

  it("keeps a KOL gone from the roster while a high-confidence side label points at it", async () => {
    const side = (wallet: string, kolWallet: string, highConfidence: boolean) => ({
      wallet,
      kolWallet,
      pct: 100,
      shared: highConfidence ? 30 : 10,
      kolCoins: 30,
      hours: 24,
      computedAt: new Date("2026-10-10T00:00:00Z"),
      highConfidence,
    });
    const gone = new Date("2026-10-01T00:00:00Z");
    await prisma.kolWallet.createMany({
      data: [
        { wallet: w("strong"), name: "Strong", seenAt: gone },
        { wallet: w("weak"), name: "Weak", seenAt: gone },
      ],
    });
    await prisma.kolPossibleSide.createMany({
      data: [side(w("s1"), w("strong"), true), side(w("s2"), w("weak"), false)],
    });
    const meta = await runKolWalletsJob(
      { kolPage: async () => ({ kols: [kol(w("a"), "Alpha")], nextCursor: null }) },
      { now: () => Date.parse("2026-10-13T12:00:00Z"), pauseMs: 0 },
    );
    expect(meta).toMatchObject({ removed: 1 });
    const left = await prisma.kolWallet.findMany({
      where: { wallet: { in: [w("strong"), w("weak")] } },
      select: { name: true },
    });
    expect(left.map((r) => r.name)).toEqual(["Strong"]);
    await prisma.kolWallet.delete({ where: { wallet: w("strong") } });
  });

  it("keeps the table when the roster comes back empty", async () => {
    const meta = await runKolWalletsJob(
      { kolPage: async () => ({ kols: [], nextCursor: null }) },
      { now: () => Date.parse("2026-11-30T00:00:00Z"), pauseMs: 0 },
    );
    expect(meta).toMatchObject({ kols: 0, removed: 0 });
    expect(await prisma.kolWallet.count({ where: { wallet: { startsWith: `Ko1${tag}` } } })).toBe(2);
  });

  it("names the hand-named KOLs over the roster and never drops them", async () => {
    const [wallet, override] = [...KOL_OVERRIDES][0]!;
    await runKolWalletsJob(
      { kolPage: async () => ({ kols: [kol(wallet, "Broken")], nextCursor: null }) },
      { now: () => Date.parse("2026-12-01T00:00:00Z"), pauseMs: 0 },
    );
    let row = await prisma.kolWallet.findUnique({ where: { wallet } });
    expect(row).toMatchObject({ name: override.name, source: "manual", realizedPnlUsd: 1_000 });
    // Gone from the roster a month later: still there, still named.
    await runKolWalletsJob(
      { kolPage: async () => ({ kols: [kol(w("c"), "Gamma")], nextCursor: null }) },
      { now: () => Date.parse("2027-01-01T00:00:00Z"), pauseMs: 0 },
    );
    row = await prisma.kolWallet.findUnique({ where: { wallet } });
    expect(row?.name).toBe(override.name);
  });

  it("points a KOL's other roster entries at its main wallet, and clears one that stops matching", async () => {
    const main = KOL_MAINS[0]!;
    const side = w("side");
    await prisma.kolWallet.upsert({
      where: { wallet: side },
      create: { wallet: side, name: `${main.names[0]} 2`, seenAt: new Date() },
      update: { name: `${main.names[0]} 2`, mainWallet: null },
    });
    const sides = await applyKnownSides();
    expect(sides).toContain(side);
    expect(sides).not.toContain(main.wallet);
    expect((await prisma.kolWallet.findUnique({ where: { wallet: side } }))?.mainWallet).toBe(main.wallet);
    expect(await prisma.kolWallet.findUnique({ where: { wallet: main.wallet } })).toMatchObject({
      mainWallet: null,
    });
    await prisma.kolWallet.update({ where: { wallet: side }, data: { name: "Someone else", twitter: null } });
    await applyKnownSides();
    expect((await prisma.kolWallet.findUnique({ where: { wallet: side } }))?.mainWallet).toBeNull();
  });

  it("puts a hand-listed side the roster leaves out on it, as its KOL's Known Side", async () => {
    const main = KOL_MAINS.find((m) => m.sides?.length)!;
    const listed = main.sides![0]!;
    await prisma.kolWallet.deleteMany({ where: { wallet: listed } });
    const sides = await applyKnownSides();
    expect(sides).toContain(listed);
    expect(await prisma.kolWallet.findUnique({ where: { wallet: listed } })).toMatchObject({
      name: main.name,
      source: "manual",
      mainWallet: main.wallet,
    });
  });
});
