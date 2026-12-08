// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "./bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv, prisma } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer } from "./server.js";
import { foldRanking, rankAuc, RANKING_MIN_ROWS } from "./modelRanking.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

describe("rankAuc", () => {
  it("is 1 when every winner outscores every loser, 0 the other way, and splits ties", () => {
    const won = (score: number) => ({ score, won: true });
    const lost = (score: number) => ({ score, won: false });
    expect(rankAuc([won(3), won(2), lost(1), lost(0)])).toBe(1);
    expect(rankAuc([won(0), lost(1)])).toBe(0);
    expect(rankAuc([won(1), lost(1)])).toBe(0.5);
    // One winner above one loser and tied with another: (1 + 0.5) / 2.
    expect(rankAuc([won(2), lost(1), lost(2)])).toBe(0.75);
    expect(rankAuc([won(1), won(2)])).toBeNull();
  });
});

describe("foldRanking", () => {
  it("gives each seat its AUC and its 2x rate by tenth, and skips thin seats and bad scores", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      // "flat-top": the bottom half never doubles, the top half doubles every other row.
      // "thin": scored on 50 rows only. A string score and a missing map are skipped.
      seatScores: { "flat-top": i, ...(i < 50 && { thin: i }), ...(i === 7 && { bad: "x" }) },
      won: i >= 500 && i % 2 === 0,
    }));
    rows.push({ seatScores: null as never, won: true });
    const out = foldRanking(rows);
    expect(out.pool).toEqual({ rows: 1001, wins: 251, ratePct: (251 / 1001) * 100 });
    const flat = out.seats.find((s) => s.seat === "flat-top")!;
    expect(flat.rows).toBe(1000);
    expect(flat.wins).toBe(250);
    expect(flat.tenths.map((t) => t.ratePct)).toEqual([0, 0, 0, 0, 0, 50, 50, 50, 50, 50]);
    // Winners beat all 500 bottom losers, and k of the top half's losers for the k-th winner.
    expect(flat.auc).toBeCloseTo((250 * 500 + (249 * 250) / 2) / (250 * 750), 9);
    const thin = out.seats.find((s) => s.seat === "thin")!;
    expect(thin.rows).toBeLessThan(RANKING_MIN_ROWS);
    expect(thin.auc).toBeNull();
    expect(thin.tenths).toEqual([]);
    expect(out.seats.some((s) => s.seat === "bad")).toBe(false);
    // Thin seats sort last.
    expect(out.seats.at(-1)!.seat).toBe("thin");
  });
});

const TOKEN = "model-ranking-test-token-0123456789abcdef0123";
const SEAT = `ranking-test-${Date.now()}`;

describe.skipIf(!dbAvailable)("GET /stats/ops/models/ranking", () => {
  let app: FastifyInstance;
  let tokenId = "";

  beforeAll(async () => {
    app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
    tokenId = (await prisma.token.create({ data: { mintAddress: `${SEAT}-mint`, firstSeenAt: new Date() } }))
      .id;
    const at = new Date(Date.now() - 3_600_000);
    await prisma.candidateOutcome.createMany({
      data: Array.from({ length: RANKING_MIN_ROWS }, (_, i) => ({
        tokenId,
        // Second rows, which the other suites leave alone; the seat name is this run's own.
        sampleKind: "second",
        anchorAt: new Date(at.getTime() + i * 1000),
        anchorPriceUsd: 1,
        anchorMcapUsd: 10_000,
        features: {},
        seatScores: { [SEAT]: i },
        nextCheckAt: at,
        peak1hPriceUsd: 1,
        low1hPriceUsd: 1,
        lowBefore2xPriceUsd: 1,
        peak24hPriceUsd: 1,
        finalizedAt: at,
        // The top quarter wins.
        labelValue: i >= RANKING_MIN_ROWS * 0.75 ? 1 : -1,
      })),
    });
  });

  afterAll(async () => {
    await prisma.candidateOutcome.deleteMany({ where: { tokenId } });
    await prisma.token.delete({ where: { id: tokenId } });
    await app?.close();
  });

  const get = (url: string) =>
    app.inject({ method: "GET", url, headers: { authorization: `Bearer ${TOKEN}` } });

  it("reads each seat's ranking of one row kind, and refuses a bad window or kind", async () => {
    const res = await get("/stats/ops/models/ranking?days=1&kind=second");
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as {
      kind: string;
      seats: { seat: string; auc: number; tenths: { ratePct: number }[] }[];
    };
    expect(body.kind).toBe("second");
    const seat = body.seats.find((s) => s.seat === SEAT)!;
    expect(seat.auc).toBe(1);
    expect(seat.tenths.map((t) => t.ratePct)).toEqual([0, 0, 0, 0, 0, 0, 0, 50, 100, 100]);
    expect((await get("/stats/ops/models/ranking?days=30")).statusCode).toBe(400);
    expect((await get("/stats/ops/models/ranking?kind=match")).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/stats/ops/models/ranking" })).statusCode).toBe(401);
  });
});
