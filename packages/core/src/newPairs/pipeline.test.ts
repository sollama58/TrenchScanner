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
});
