import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../db.js";
import { createMarket, insertGraduations } from "./market.js";
import {
  applyBlockedNames,
  buildNewPairList,
  buildNewPairPreview,
  buildNewPairToken,
  setNewPairHidden,
} from "./read.js";
import { normalizeName } from "./safety.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

const HOUR = 3_600_000;
// Base58-looking test mints, unique to this file
const mint = (tag: string) => `NPtest${tag}`.padEnd(44, "1");
const GOOD = mint("Good");
const NAMED = mint("Named");
const SUS = mint("Sus");
const SMALL = mint("Small");
const ALL = [GOOD, NAMED, SUS, SMALL];

const jup = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: "Fine Token",
  symbol: "FINE",
  decimals: 6,
  usdPrice: 0.0001,
  mcap: 100_000,
  liquidity: 20_000,
  holderCount: 400,
  stats24h: { buyVolume: 30_000, sellVolume: 25_000, priceChange: 12, numBuys: 300, numSells: 250 },
  audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true },
  ...over,
});

const UPSTREAM: Record<string, unknown> = {
  [GOOD]: jup(GOOD),
  [NAMED]: jup(NAMED, { name: "  united states  OIL fund ", symbol: "USO" }),
  [SUS]: jup(SUS, {
    name: "Sus Token",
    audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true, isSus: true },
  }),
  [SMALL]: jup(SMALL, { name: "Small", mcap: 1_000, liquidity: 500 }),
};

const cleanup = () => prisma.newPairToken.deleteMany({ where: { mint: { in: ALL } } });

describe.skipIf(!dbAvailable)("New Pairs pipeline on the database", () => {
  const now = Date.now();
  let blocked = new Set(["United States Oil Fund"].map(normalizeName));
  const market = createMarket({
    searchTokens: async (mints) => mints.flatMap((m) => (UPSTREAM[m] ? [UPSTREAM[m]] : [])),
    floors: async () => ({ minMcap: 25_000, minLiquidity: 5_000 }),
    blockedNames: async () => blocked,
  });
  const rescore = () =>
    prisma.newPairToken.updateMany({ where: { mint: { in: ALL } }, data: { scoredAt: null } });
  const listed = async () =>
    (await buildNewPairList("7d", { floors: { minMcap: 25_000, minLiquidity: 5_000 } })).tokens
      .map((t) => t.mint)
      .filter((m) => ALL.includes(m));

  beforeAll(async () => {
    await cleanup();
    await insertGraduations(
      "pumpfun",
      "Pump.fun",
      ALL.map((m, i) => ({
        mint: m,
        quoteMint: null,
        graduatedAt: now - 30 * HOUR,
        signature: `sig-${i}-${m}`,
        slot: 1000 + i,
      })),
    );
  });
  afterAll(async () => {
    if (dbAvailable) await cleanup();
  });

  it("files tokens over the floors as active and the rest below", async () => {
    const tally = await market.fileNewTokens();
    expect(tally.error).toBeNull();
    const rows = await prisma.newPairToken.findMany({
      where: { mint: { in: ALL } },
      select: { mint: true, status: true, name: true },
    });
    const status = Object.fromEntries(rows.map((r) => [r.mint, r.status]));
    expect(status).toEqual({ [GOOD]: "active", [NAMED]: "active", [SUS]: "active", [SMALL]: "below_floor" });
  });

  it("scores the active tokens and cuts a blocked name and Jupiter's suspicious flag", async () => {
    await market.scoreActive();
    const rows = await prisma.newPairToken.findMany({
      where: { mint: { in: ALL } },
      select: { mint: true, unlistedReason: true, score: true },
    });
    const by = Object.fromEntries(rows.map((r) => [r.mint, r]));
    expect(by[GOOD]?.unlistedReason).toBeNull();
    expect(by[GOOD]?.score).not.toBeNull();
    expect(by[NAMED]?.unlistedReason).toBe("blocked_name");
    expect(by[SUS]?.unlistedReason).toBe("jupiter_suspicious");
    expect(await listed()).toEqual([GOOD]);
    expect(await buildNewPairToken(NAMED)).toBeNull();
    const page = await buildNewPairToken(GOOD);
    expect(page?.token.mint).toBe(GOOD);
    expect(page?.topHolders.holders).toEqual([]);
  });

  it("lists a token only while its market cap is $10k or more", async () => {
    await prisma.newPairToken.update({ where: { mint: GOOD }, data: { mcap: 9_999 } });
    expect(await listed()).toEqual([]);
    expect(await buildNewPairToken(GOOD)).toBeNull();
    await prisma.newPairToken.update({ where: { mint: GOOD }, data: { mcap: 10_000 } });
    expect(await listed()).toEqual([GOOD]);
    await prisma.newPairToken.update({ where: { mint: GOOD }, data: { mcap: 100_000 } });
  });

  it("lists a token only while it has 250 holders or more", async () => {
    await prisma.newPairToken.update({ where: { mint: GOOD }, data: { holderCount: 249 } });
    expect(await listed()).toEqual([]);
    expect(await buildNewPairToken(GOOD)).toBeNull();
    await prisma.newPairToken.update({ where: { mint: GOOD }, data: { holderCount: 250 } });
    expect(await listed()).toEqual([GOOD]);
    await prisma.newPairToken.update({ where: { mint: GOOD }, data: { holderCount: 400 } });
  });

  it("cuts a fake holder book once a top-holder sample shows one", async () => {
    const token = await prisma.newPairToken.findUniqueOrThrow({
      where: { mint: GOOD },
      select: { id: true },
    });
    await prisma.newPairHolderSample.create({
      data: {
        tokenId: token.id,
        takenAt: new Date(now - HOUR),
        holderCount: 400,
        top10Pct: 1.5,
        top50Pct: 6,
        complete: true,
      },
    });
    await rescore();
    await market.scoreActive();
    expect((await prisma.newPairToken.findUniqueOrThrow({ where: { mint: GOOD } })).unlistedReason).toBe(
      "fake_holders",
    );
    expect(await listed()).toEqual([]);
    await prisma.newPairHolderSample.deleteMany({ where: { tokenId: token.id } });
    await rescore();
    await market.scoreActive();
    expect(await listed()).toEqual([GOOD]);
  });

  it("applies a saved blocklist at once: a removed name is rescored, an added one cut", async () => {
    blocked = new Set();
    const released = await applyBlockedNames([]);
    expect(released.released).toBeGreaterThanOrEqual(1);
    await market.scoreActive();
    expect((await listed()).sort()).toEqual([GOOD, NAMED].sort());

    const cut = await applyBlockedNames(["UNITED STATES OIL FUND"]);
    expect(cut.blocked).toBeGreaterThanOrEqual(1);
    expect(await listed()).toEqual([GOOD]);
  });

  it("hides one token from the list and shows it in the admin preview", async () => {
    expect(await setNewPairHidden(GOOD, true)).toBe(true);
    expect(await listed()).toEqual([]);
    const preview = await buildNewPairPreview();
    expect(preview.tokens.find((t) => t.mint === GOOD)?.hidden).toBe(true);
    expect(await setNewPairHidden(GOOD, false)).toBe(true);
    expect(await setNewPairHidden(mint("Nobody"), true)).toBe(false);
  });

  it("scores a base, and lists a coin in one after a deep retrace in the base view only", async () => {
    const token = await prisma.newPairToken.findUniqueOrThrow({
      where: { mint: GOOD },
      select: { id: true },
    });
    // Four days in a ±15% range around the live price, holders doubling, after a launch peak 10x higher
    await prisma.newPairPoint.createMany({
      data: Array.from({ length: 96 }, (_, i) => ({
        tokenId: token.id,
        at: new Date(now - (96 - i) * HOUR),
        priceUsd: 0.0001 * (1 + 0.15 * Math.sin(i / 3)),
        holderCount: 200 + Math.round((200 * i) / 95),
      })),
    });
    await prisma.newPairToken.update({ where: { mint: GOOD }, data: { peakMcap: 1_000_000 } });
    await rescore();
    await market.scoreActive();
    const row = await prisma.newPairToken.findUniqueOrThrow({ where: { mint: GOOD } });
    expect(row.rugged).toBe(true);
    expect(await listed()).not.toContain(GOOD);

    const floors = { minMcap: 25_000, minLiquidity: 5_000 };
    const base = await buildNewPairList("7d", { floors, view: "base" });
    const t = base.tokens.find((x) => x.mint === GOOD);
    expect(t?.base).toMatchObject({ stage: expect.stringMatching(/^(basing|coiled)$/) });
    expect(t?.base?.hours).toBeGreaterThan(80);
    expect(t?.base?.holderGrowth).toBeGreaterThan(0.5);
    expect(base.stages).toBeDefined();

    // Under the liquidity floor it is a rug in the base view too
    const thin = await buildNewPairList("7d", { floors: { ...floors, minLiquidity: 50_000 }, view: "base" });
    expect(thin.tokens.find((x) => x.mint === GOOD)).toBeUndefined();
  });
});
