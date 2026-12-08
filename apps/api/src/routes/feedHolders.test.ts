// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv, prisma, type Env } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../server.js";
import { createSessionSigner, SESSION_COOKIE_NAME } from "../auth/session.js";

/** The signed-in feed leaves its scans' holder lists out; GET /matches/holders hands them back. */

const WALLET = "FeedHoldersAdmin11111111111111111111111111";
const MINT = "FeedHoldersToken11111111111111111111111111";
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const LIST = [
  { wallet: "HolderA", pct: 4.2 },
  { wallet: "HolderB", pct: 1.1 },
];

describe.skipIf(!dbAvailable)("feed holder lists", () => {
  const env: Env = dbAvailable ? { ...loadEnv(), ADMIN_WALLET_ADDRESSES: WALLET } : (undefined as never);
  let app: FastifyInstance;
  let cookie = "";
  let userId = "";
  let tokenId = "";
  const ids = { counted: "", uncounted: "", carried: "" };

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { walletAddress: WALLET } })).id;
    cookie = await createSessionSigner(env.JWT_SECRET, env.SESSION_TTL_HOURS).sign({
      userId,
      walletAddress: WALLET,
    });
    const filter = await prisma.userFilter.create({ data: { userId } });
    tokenId = (await prisma.token.create({ data: { mintAddress: MINT, symbol: "HOLD" } })).id;
    const at = (ago: number) => new Date(Date.now() - ago);
    // An older scan that kept its count and list; the alert's scan, which kept only a list (no
    // count); and the newest, which kept neither and has the older list carried onto it.
    ids.counted = (
      await prisma.tokenSnapshot.create({
        data: {
          tokenId,
          priceUsd: 1e-5,
          marketCapUsd: 20_000,
          takenAt: at(120_000),
          linkedHolders: LIST,
          linkedWalletPct: 5.3,
          linkedWalletCount: 2,
          linkedWalletsChecked: 25,
        },
      })
    ).id;
    ids.uncounted = (
      await prisma.tokenSnapshot.create({
        data: {
          tokenId,
          priceUsd: 1e-5,
          marketCapUsd: 20_000,
          takenAt: at(90_000),
          linkedHolders: LIST,
          linkedWalletPct: 5.3,
        },
      })
    ).id;
    ids.carried = (
      await prisma.tokenSnapshot.create({
        data: { tokenId, priceUsd: 1e-5, marketCapUsd: 20_000, takenAt: at(10_000) },
      })
    ).id;
    await prisma.match.create({
      data: {
        userId,
        filterId: filter.id,
        tokenId,
        snapshotId: ids.counted,
        score: 1,
        matchedAt: at(60_000),
      },
    });
    app = await buildServer(env);
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    await app?.close();
    await prisma.token.deleteMany({ where: { id: tokenId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  const get = (url: string) => app.inject({ method: "GET", url, cookies: { [SESSION_COOKIE_NAME]: cookie } });

  it("leaves a counted reading's list off the feed card and marks it", async () => {
    const body = (await get("/matches?page=1")).json() as {
      matches: { snapshot: Record<string, unknown>; latestSnapshot: Record<string, unknown> | null }[];
    };
    const card = body.matches.find((m) => m.snapshot.id === ids.counted)!;
    expect(card.snapshot.linkedHolders).toBeUndefined();
    expect(card.snapshot.linkedHoldersOmitted).toBe(true);
    expect(card.snapshot.linkedWalletCount).toBe(2);
  });

  it("hands back each scan's list, or the one carried onto it", async () => {
    const res = await get(`/matches/holders?ids=${ids.counted},${ids.uncounted},${ids.carried}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, max-age=600");
    const { holders } = res.json() as { holders: Record<string, unknown> };
    expect(holders[ids.counted]).toEqual(LIST);
    expect(holders[ids.uncounted]).toEqual(LIST);
    expect(holders[ids.carried]).toEqual(LIST);
  });

  it("turns away a malformed or oversized ask, and a reader without a session", async () => {
    expect((await get("/matches/holders?ids=")).statusCode).toBe(400);
    expect((await get("/matches/holders?ids=a,b,c,d,e")).statusCode).toBe(400);
    expect((await get("/matches/holders?ids=x;drop")).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `/matches/holders?ids=${ids.counted}` })).statusCode).toBe(
      401,
    );
  });
});
