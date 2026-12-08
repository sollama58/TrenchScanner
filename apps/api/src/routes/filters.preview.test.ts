// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma, loadEnv } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../server.js";
import { createSessionSigner, SESSION_COOKIE_NAME } from "../auth/session.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `filters-preview-test-${Date.now()}`;
const WALLET = `${TAG}-wallet`;
// A band no other test seeds, so the market tally is these rows alone.
const BAND = { mcapMin: 913_100, mcapMax: 913_900 };

describe.skipIf(!dbAvailable)("filter preview and record windows", () => {
  let app: FastifyInstance;
  let cookie: string;
  let userId: string;
  const tokenIds: string[] = [];

  beforeAll(async () => {
    const env = loadEnv();
    app = await buildServer(env);
    userId = (await prisma.user.create({ data: { walletAddress: WALLET } })).id;
    await prisma.whitelist.create({ data: { walletAddress: WALLET, addedBy: TAG } });
    cookie = await createSessionSigner(env.JWT_SECRET, env.SESSION_TTL_HOURS).sign({
      userId,
      walletAddress: WALLET,
      sessionVersion: 0,
    });
    // Three coins in the band: two clean (one doubled, one didn't), one with a 30% top-10.
    // The clean winner has an earlier moment with a fat top 10, so the filter catches it later.
    const now = Date.now();
    const coins = [
      { top10: [35, 20], won: true },
      { top10: [15], won: false },
      { top10: [32], won: true },
    ];
    for (const [i, c] of coins.entries()) {
      const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${i}`, symbol: `FP${i}` } });
      tokenIds.push(token.id);
      for (const [j, top10] of c.top10.entries()) {
        const at = new Date(now - (60 - i * 5 - j) * 60_000);
        await prisma.candidateOutcome.create({
          data: {
            tokenId: token.id,
            sampleKind: "event",
            labelRule: 4,
            anchorAt: at,
            anchorPriceUsd: 1,
            anchorMcapUsd: 913_500,
            features: { mcapUsd: 913_500, ageMinutes: 5, top10HolderPct: top10 },
            nextCheckAt: at,
            peak1hPriceUsd: 1,
            low1hPriceUsd: 1,
            lowBefore2xPriceUsd: 1,
            peak24hPriceUsd: 1,
            hit2xIn1h: c.won,
            hit4xIn1h: false,
            hit10xIn1h: c.won ? false : null,
            disqualified: false,
          },
        });
      }
    }
  });

  afterAll(async () => {
    await app?.close();
    if (!dbAvailable) return;
    await prisma.candidateOutcome.deleteMany({ where: { tokenId: { in: tokenIds } } });
    await prisma.token.deleteMany({ where: { id: { in: tokenIds } } });
    await prisma.userFilter.deleteMany({ where: { userId } });
    await prisma.whitelist.deleteMany({ where: { walletAddress: WALLET } });
    await prisma.user.deleteMany({ where: { walletAddress: WALLET } });
  });

  function call(method: "GET" | "POST", url: string, payload?: object) {
    return app.inject({ method, url, payload, cookies: { [SESSION_COOKIE_NAME]: cookie } });
  }

  it("replays a draft over the window's moments, each coin once", async () => {
    const res = await call("POST", "/filters/preview", {
      hours: 24,
      criteria: { ...BAND, maxTop10HolderPct: 30, name: "draft" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.market).toMatchObject({ tokens: 3, graded: 3, won2x: 2 });
    // Coin 0 at its second moment (20%) and coin 1; coin 2 stays out.
    expect(body.caught).toMatchObject({ tokens: 2, graded: 2, won2x: 1 });
    expect(body.unchecked).toEqual([]);
  });

  it("names the criteria it can't check and refuses a broken draft or window", async () => {
    const res = await call("POST", "/filters/preview", {
      criteria: { ...BAND, narrativeKeywords: ["cat"], excludeCriticalRiskFlags: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().unchecked.sort()).toEqual(["excludeCriticalRiskFlags", "narrativeKeywords"]);
    expect(
      (await call("POST", "/filters/preview", { criteria: { mcapMin: 9e5, mcapMax: 8e5 } })).statusCode,
    ).toBe(400);
    expect((await call("POST", "/filters/preview", { hours: 5, criteria: BAND })).statusCode).toBe(400);
  });

  it("reads the records over the asked window", async () => {
    expect((await call("GET", "/filters?days=7")).statusCode).toBe(200);
    expect((await call("GET", "/filters?days=3")).statusCode).toBe(400);
  });
});
