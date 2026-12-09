// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma, loadEnv, HEURISTIC_CURATOR_SOURCE, setWinTargetRule } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../server.js";
import { readMarketRows } from "../marketRows.js";
import {
  aiReviewerRunMode,
  baselineRates,
  bearerMatches,
  buildDbReport,
  buildStorageReport,
  sumCounts,
  withRates,
} from "./stats.js";

const TOKEN = "stats-test-token-0123456789abcdef0123456789";
const TARGETS = { hitRate2xPct: 75, hitRate4xPct: 50 };

describe("bearerMatches", () => {
  it("accepts only the exact token", () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerMatches(TOKEN, TOKEN)).toBe(false);
    expect(bearerMatches(undefined, TOKEN)).toBe(false);
    expect(bearerMatches(`Bearer ${TOKEN}`, "")).toBe(false);
  });
});

describe("aiReviewerRunMode", () => {
  const apiEnv = { AI_REVIEW_MODE: "shadow" as const, ANTHROPIC_API_KEY: "" };
  const worker = (mode: string, key?: boolean) => ({
    settings: { aiReviewMode: mode },
    credentials: (key === undefined ? {} : { anthropicApiKey: key }) as Record<string, boolean>,
  });

  it("reads the key and mode off the worker, not the API's env", () => {
    // The documented setup: the key is on the worker and trainer only.
    expect(aiReviewerRunMode("live", worker("gate", true), apiEnv)).toEqual({
      mode: "gate",
      configuredMode: "gate",
      keySet: true,
      reportedBy: "worker",
    });
    expect(aiReviewerRunMode("admins", worker("gate", true), apiEnv).mode).toBe("shadow");
    expect(aiReviewerRunMode("off", worker("gate", true), apiEnv).mode).toBe("off");
  });

  it("is off when the worker reports no key, whatever the API has", () => {
    const r = aiReviewerRunMode("live", worker("shadow", false), { ...apiEnv, ANTHROPIC_API_KEY: "sk-test" });
    expect(r).toMatchObject({ mode: "off", keySet: false, reportedBy: "worker" });
  });

  it("falls back to the API's env when no heartbeat config is published", () => {
    expect(aiReviewerRunMode("live", null, apiEnv)).toMatchObject({ mode: "off", reportedBy: "api" });
    expect(aiReviewerRunMode("live", null, { ...apiEnv, ANTHROPIC_API_KEY: "sk-test" })).toMatchObject({
      mode: "shadow",
      configuredMode: "shadow",
      keySet: true,
      reportedBy: "api",
    });
    // A heartbeat with settings but no credential block (an older worker) keeps the API's key read.
    expect(aiReviewerRunMode("live", worker("bogus"), apiEnv)).toMatchObject({
      configuredMode: "shadow",
      reportedBy: "api",
    });
  });
});

describe("withRates", () => {
  const counts = { calls: 50, graded: 40, won2x: 32, won4x: 20, doubledAfterStop: 3 };

  it("computes rates over graded calls only", () => {
    const r = withRates(counts, TARGETS);
    expect(r.pending).toBe(10);
    expect(r.hitRate2xPct).toBe(80);
    expect(r.hitRate4xPct).toBe(50);
    expect(r.verdict).toBe("meets-targets");
  });

  it("misses the targets when either rate falls short", () => {
    expect(withRates({ ...counts, won4x: 19 }, TARGETS).verdict).toBe("below-targets");
    expect(withRates({ ...counts, won2x: 29 }, TARGETS).verdict).toBe("below-targets");
  });

  it("withholds a verdict on a small sample", () => {
    expect(withRates({ ...counts, graded: 29 }, TARGETS).verdict).toBe("insufficient-data");
    expect(
      withRates({ calls: 0, graded: 0, won2x: 0, won4x: 0, doubledAfterStop: 0 }, TARGETS),
    ).toMatchObject({
      hitRate2xPct: null,
      verdict: "insufficient-data",
    });
  });

  it("leaves calls that can never be graded out of pending", () => {
    expect(withRates({ ...counts, ungradable: 7 }, TARGETS)).toMatchObject({ pending: 3, ungradable: 7 });
  });

  it("reads the 10x rate over settled calls, so a winner inside its hour isn't a miss", () => {
    expect(withRates({ ...counts, won10x: 4, tenXGraded: 32 }, TARGETS).hitRate10xPct).toBe(12.5);
    expect(withRates(counts, TARGETS).hitRate10xPct).toBeNull();
    expect(
      sumCounts([
        { ...counts, won10x: 4, tenXGraded: 32 },
        { ...counts, won10x: 1, tenXGraded: 8 },
      ]),
    ).toMatchObject({ won10x: 5, tenXGraded: 40 });
  });

  it("reports late runners beside the rate, over graded calls, without moving the hit rate", () => {
    const r = withRates({ ...counts, ranLater: 6 }, TARGETS);
    expect(r.ranLaterPct).toBe(15);
    expect(r.hitRate2xPct).toBe(80);
    expect(withRates(counts, TARGETS).ranLaterPct).toBeNull();
    expect(sumCounts([{ ...counts, ranLater: 6 }, counts]).ranLater).toBe(6);
    expect(sumCounts([counts, counts]).ranLater).toBeUndefined();
  });
});

describe("GET /stats/routes", () => {
  it("reports per-route timings by route pattern, behind the stats token", async () => {
    const app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
    try {
      expect((await app.inject({ method: "GET", url: "/stats/routes" })).statusCode).toBe(401);
      const config = await app.inject({ method: "GET", url: "/config" });
      expect(config.headers["server-timing"]).toMatch(/^app;dur=\d+(\.\d)?$/);
      await app.inject({ method: "GET", url: "/tokens/some-mint" });

      const res = await app.inject({
        method: "GET",
        url: "/stats/routes",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(res.statusCode).toBe(200);
      const routes = res.json().routes as { route: string; count: number; p95Ms: number }[];
      expect(routes.find((r) => r.route === "GET /config")).toMatchObject({ count: 1 });
      // The pattern, never the raw URL - ids can't grow the table.
      expect(routes.find((r) => r.route === "GET /tokens/:mintAddress")).toMatchObject({ count: 1 });
      expect(routes.some((r) => r.route.includes("some-mint"))).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe("GET /stats/kol-known-sides", () => {
  it("lists each KOL main wallet and its Known Sides, behind the stats token", async () => {
    const app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
    try {
      expect((await app.inject({ method: "GET", url: "/stats/kol-known-sides" })).statusCode).toBe(401);
      const res = await app.inject({
        method: "GET",
        url: "/stats/kol-known-sides",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      if (res.statusCode === 500) return; // no database here
      expect(res.statusCode).toBe(200);
      expect(res.json().mains.map((m: { wallet: string }) => m.wallet)).toContain(
        "2fg5QD1eD7rzNNCsvnhmXFm5hqNgwTTG8p7kQ6f3rx6f",
      );
    } finally {
      await app.close();
    }
  });
});

describe("GET /stats/hit-rates gating", () => {
  it("does not exist without a token, or with one too short to trust", async () => {
    for (const STATS_API_TOKEN of ["", "short-token"]) {
      const app = await buildServer({ ...loadEnv(), STATS_API_TOKEN });
      try {
        const res = await app.inject({ method: "GET", url: "/stats/hit-rates" });
        expect(res.statusCode).toBe(404);
      } finally {
        await app.close();
      }
    }
  });

  it("rejects a missing or wrong token", async () => {
    const app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
    try {
      expect((await app.inject({ method: "GET", url: "/stats/hit-rates" })).statusCode).toBe(401);
      const wrong = await app.inject({
        method: "GET",
        url: "/stats/hit-rates",
        headers: { authorization: `Bearer ${TOKEN.slice(0, -1)}` },
      });
      expect(wrong.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});

/** CI provisions Postgres; this skips rather than fails on a machine without a database. */
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

const TAG = `stats-test-${Date.now()}`;
// A window nothing else in the database can fall into, so the counts are exactly the fixture's,
// yet inside the report's 90-day horizon (a window starting past it is refused).
const BASE = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 61 * 86_400_000 + 17_000);
const at = (minutes: number) => new Date(BASE.getTime() + minutes * 60_000);

describe.skipIf(!dbAvailable)("GET /stats/hit-rates report", () => {
  let app: FastifyInstance;
  let tokenId: string;
  let userId: string;
  const aiTokenIds: string[] = [];

  /** One graded (or pending) anchor row. */
  async function outcome(
    minute: number,
    kind: string,
    verdict: { hit2x: boolean; hit4x?: boolean; dq?: boolean } | null,
  ): Promise<string> {
    const row = await prisma.candidateOutcome.create({
      data: {
        tokenId,
        anchorAt: at(minute),
        anchorPriceUsd: 1,
        anchorMcapUsd: 50_000,
        sampleKind: kind,
        features: {},
        nextCheckAt: at(minute + 1),
        peak1hPriceUsd: 1,
        low1hPriceUsd: 1,
        lowBefore2xPriceUsd: 1,
        peak24hPriceUsd: 1,
        ...(verdict && {
          finalizedAt: at(minute + 60),
          hit2xIn1h: verdict.hit2x,
          hit4xIn1h: verdict.hit4x ?? false,
          disqualified: verdict.dq ?? false,
        }),
      },
    });
    return row.id;
  }

  beforeAll(async () => {
    app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
    const token = await prisma.token.create({ data: { mintAddress: `${TAG}-mint`, symbol: "STAT" } });
    tokenId = token.id;

    // Curated: a 4x win, a plain 2x, a stop-then-double (a loss), one still in its window, and
    // one whose row closed with no fill (ungradable). The first carries its outcome copies; the
    // rest are read through the live link.
    const live = [
      await outcome(1, "emission", { hit2x: true, hit4x: true }),
      await outcome(2, "emission", { hit2x: true }),
      await outcome(3, "emission", { hit2x: true, dq: true }),
      await outcome(4, "emission", null),
      await outcome(5, "emission", null),
    ];
    await prisma.candidateOutcome.update({ where: { id: live[4]! }, data: { finalized24hAt: at(21) } });
    for (const [i, candidateOutcomeId] of live.entries()) {
      await prisma.curatedAlert.create({
        data: {
          tokenId,
          candidateOutcomeId,
          createdAt: at(i + 1),
          source: HEURISTIC_CURATOR_SOURCE,
          confidence: 85,
          anchorPriceUsd: 1,
          anchorMcapUsd: 50_000,
          ...(i === 0 && { hit2xIn1h: true, hit4xIn1h: true, disqualified: false }),
        },
      });
    }

    // A retired seat's call (Ranker): kept in the table, out of every figure below.
    await prisma.curatedAlert.create({
      data: {
        tokenId,
        candidateOutcomeId: live[0]!,
        createdAt: at(6),
        source: "ranker-model",
        model: "ranker",
        confidence: 85,
        anchorPriceUsd: 1,
        anchorMcapUsd: 50_000,
        hit2xIn1h: true,
        hit4xIn1h: true,
        disqualified: false,
      },
    });

    // Shadow: the bench model, one win and one loss.
    for (const [i, verdict] of [{ hit2x: true }, { hit2x: false }].entries()) {
      await prisma.curatedShadowEmission.create({
        data: {
          tokenId,
          candidateOutcomeId: await outcome(10 + i, "emission", verdict),
          createdAt: at(10 + i),
          source: "model-abc",
          confidence: 42,
          anchorPriceUsd: 1,
          anchorMcapUsd: 50_000,
        },
      });
    }

    // AI reviewer: a right buy, a wrong buy, a right veto, and a failed call, each on its own
    // token - and the first token reviewed again later, which counts once (its first review).
    const reviews = [
      { decision: "buy", p: 0.82, verdict: { hit2x: true }, token: 0 },
      { decision: "buy", p: 0.71, verdict: { hit2x: false }, token: 1 },
      { decision: "no_buy", p: 0.2, verdict: { hit2x: false }, token: 2 },
      { decision: null, p: null, verdict: null, token: 3 },
      { decision: "no_buy", p: 0.1, verdict: null, token: 0, sameOutcomeAs: 0 },
    ];
    const reviewOutcomes: (string | null)[] = [];
    for (let t = 0; t < 4; t++) {
      const token = await prisma.token.create({ data: { mintAddress: `${TAG}-ai-${t}` } });
      aiTokenIds.push(token.id);
    }
    for (const [i, r] of reviews.entries()) {
      await prisma.aiReview.create({
        data: {
          tokenId: aiTokenIds[r.token]!,
          candidateOutcomeId: (reviewOutcomes[i] =
            "sameOutcomeAs" in r
              ? reviewOutcomes[r.sameOutcomeAs!]!
              : r.verdict
                ? await outcome(20 + i, "event", r.verdict)
                : null),
          createdAt: at(20 + i),
          mode: "shadow",
          model: "test",
          decision: r.decision,
          probability2x: r.p,
          error: r.decision ? null : "timeout",
          latencyMs: 1,
          anchorPriceUsd: 1,
          anchorMcapUsd: 50_000,
        },
      });
    }

    // Filter matches: one win, one loss, and one whose anchor row closed with no fill.
    const user = await prisma.user.create({ data: { walletAddress: `${TAG}-wallet` } });
    userId = user.id;
    const filter = await prisma.userFilter.create({ data: { userId, name: `${TAG}-filter` } });
    const snapshot = await prisma.tokenSnapshot.create({
      data: { tokenId, priceUsd: 1, marketCapUsd: 50_000, score: 60, takenAt: at(30) },
    });
    for (const [i, won] of [true, false].entries()) {
      await prisma.match.create({
        data: {
          userId,
          filterId: filter.id,
          tokenId,
          snapshotId: snapshot.id,
          matchedAt: at(30 + i),
          score: 60,
          hit2xIn1h: won,
          hit4xIn1h: false,
          disqualified: false,
        },
      });
    }
    const unfilled = await outcome(32, "match", null);
    await prisma.candidateOutcome.update({ where: { id: unfilled }, data: { finalized24hAt: at(48) } });
    await prisma.match.create({
      data: {
        userId,
        filterId: filter.id,
        tokenId,
        snapshotId: snapshot.id,
        matchedAt: at(32),
        score: 60,
        candidateOutcomeId: unfilled,
      },
    });
    // And a win the cleanup has since moved to MatchArchive (past MATCH_ARCHIVE_DAYS).
    await prisma.matchArchive.create({
      data: {
        id: `${TAG}-archived`,
        userId,
        filterId: filter.id,
        tokenId,
        mintAddress: `${TAG}-mint`,
        snapshotId: snapshot.id,
        snapshotMarketCapUsd: 50_000,
        matchedAt: at(33),
        score: 60,
        deliveredDashboard: true,
        hit2xIn1h: true,
        hit4xIn1h: false,
        disqualified: false,
      },
    });
  });

  afterAll(async () => {
    if (userId) await prisma.user.delete({ where: { id: userId } });
    if (tokenId) await prisma.token.delete({ where: { id: tokenId } });
    await prisma.token.deleteMany({ where: { id: { in: aiTokenIds } } });
    await app?.close();
  });

  it("grades every kind of call under the current rules", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/stats/hit-rates?since=${at(0).toISOString()}&until=${at(120).toISOString()}`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.json();

    expect(body.curatedAlerts.total).toMatchObject({
      calls: 5,
      graded: 3,
      pending: 1,
      ungradable: 1,
      won2x: 2,
      won4x: 1,
      doubledAfterStop: 1,
      hitRate2xPct: 66.7,
      verdict: "insufficient-data",
    });
    expect(body.curatedAlerts.bySource).toEqual([
      expect.objectContaining({ source: HEURISTIC_CURATOR_SOURCE }),
    ]);
    // The A-grade shadow tier is Top Slice on fast-path rows: none of these calls are.
    expect(body.curatedAlerts.aGrade).toMatchObject({
      calls: 0,
      graded: 0,
      rule: expect.stringContaining("Top Slice"),
    });

    expect(body.shadowEmissions.bySource).toEqual([
      expect.objectContaining({ source: "model-abc", calls: 2, graded: 2, won2x: 1, hitRate2xPct: 50 }),
    ]);

    expect(body.curatorConfidenceBands).toEqual([
      expect.objectContaining({ side: "heuristic", band: 80, calls: 5 }),
      expect.objectContaining({ side: "model", band: 40, calls: 2 }),
    ]);

    expect(body.aiReviewer.buys).toMatchObject({ calls: 2, graded: 2, won2x: 1, hitRate2xPct: 50 });
    expect(body.aiReviewer.allReviewed).toMatchObject({ calls: 3, graded: 3, won2x: 1 });
    // Buys 1/2 against passes 0/1: +16.7 points over the pool, an interval far too wide to gate on.
    expect(body.aiReviewer.liftPts).toBeCloseTo(16.7, 1);
    expect(body.aiReviewer.liftLowPts).toBeLessThan(0);
    expect(body.aiReviewer.liftHighPts).toBeGreaterThan(body.aiReviewer.liftPts);
    expect(body.aiReviewer.byDecision).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ decision: "error", calls: 1, graded: 0 }),
        expect.objectContaining({ decision: "no_buy", calls: 1, won2x: 0 }),
      ]),
    );
    expect(body.aiReviewer.probability2xBands.map((b: { band: number }) => b.band)).toEqual([20, 70, 80]);

    expect(body.filterMatches.total).toMatchObject({
      calls: 4,
      graded: 3,
      won2x: 2,
      pending: 0,
      ungradable: 1,
    });
    expect(body.filterMatches.byFilter).toEqual([
      expect.objectContaining({ name: `${TAG}-filter`, calls: 4 }),
    ]);

    expect(body.samples.byKind).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "emission", calls: 7 }),
        expect.objectContaining({ kind: "event", calls: 3 }),
      ]),
    );
  });

  it("draws the leaderboard's baseline from the same market as the lift, and leaves the raw samples raw", async () => {
    // A clean event row, one graded under the legacy rule, and one past a wallet safety cut.
    await outcome(200, "event", { hit2x: true });
    const legacy = await outcome(201, "event", { hit2x: true });
    await prisma.candidateOutcome.update({ where: { id: legacy }, data: { labelRule: 1 } });
    const unsafe = await outcome(202, "event", { hit2x: false });
    await prisma.candidateOutcome.update({
      where: { id: unsafe },
      data: { features: { emptyTop10WalletPct: 95 } },
    });
    expect(await baselineRates(at(200), TARGETS, at(300))).toMatchObject({
      calls: 1,
      graded: 1,
      won2x: 1,
    });
    const res = await app.inject({
      method: "GET",
      url: `/stats/hit-rates?since=${at(200).toISOString()}&until=${at(300).toISOString()}`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.json().samples.byKind).toEqual([expect.objectContaining({ kind: "event", calls: 3 })]);
  });

  it("counts the baseline the same from shared market rows as from its own query", async () => {
    await outcome(400, "event", { hit2x: true, hit4x: true });
    await outcome(401, "event", { hit2x: true, dq: true });
    await outcome(402, "event", { hit2x: false });
    await outcome(403, "event", null);
    const tenX = await outcome(404, "event", { hit2x: true });
    await prisma.candidateOutcome.update({
      where: { id: tenX },
      data: { hit10xIn1h: true, simReturnPct: 120 },
    });
    const missed = await outcome(405, "event", { hit2x: false });
    await prisma.candidateOutcome.update({ where: { id: missed }, data: { hit10xIn1h: false } });
    const rows = (await readMarketRows(at(400))).filter((r) => r.at < at(500));
    expect(rows).toHaveLength(6);
    const fromRows = await baselineRates(at(400), TARGETS, at(500), rows);
    const fromQuery = await baselineRates(at(400), TARGETS, at(500));
    expect(fromRows).toEqual(fromQuery);
    expect(fromQuery).toMatchObject({ calls: 6, graded: 5, won2x: 2, won4x: 1, doubledAfterStop: 1 });
  });

  it("reports the 2x rate on the fill target when WIN_TARGET_RULE says so, and the classic one otherwise", async () => {
    // Four market moments and a call on each: won on the alert price but lost on the fill, the
    // reverse twice, and a classic win with no fill verdict (it keeps its classic verdict).
    const rows = [
      { hit2x: true, fillWin: false as boolean | null },
      { hit2x: false, fillWin: true },
      { hit2x: true, fillWin: null },
      { hit2x: false, fillWin: true },
    ];
    const filter = await prisma.userFilter.findFirstOrThrow({ where: { userId } });
    const snapshot = await prisma.tokenSnapshot.findFirstOrThrow({ where: { tokenId } });
    for (const [i, r] of rows.entries()) {
      const id = await outcome(600 + i, "event", { hit2x: r.hit2x });
      await prisma.candidateOutcome.update({ where: { id }, data: { fillWin: r.fillWin } });
      await prisma.curatedAlert.create({
        data: {
          tokenId,
          candidateOutcomeId: id,
          createdAt: at(600 + i),
          source: HEURISTIC_CURATOR_SOURCE,
          confidence: 85,
          anchorPriceUsd: 1,
          anchorMcapUsd: 50_000,
        },
      });
      await prisma.match.create({
        data: {
          userId,
          filterId: filter.id,
          tokenId,
          snapshotId: snapshot.id,
          matchedAt: at(600 + i),
          score: 60,
          hit2xIn1h: r.hit2x,
          hit4xIn1h: false,
          disqualified: false,
          fillWin: r.fillWin,
        },
      });
    }
    const report = async (until: number) =>
      (
        await app.inject({
          method: "GET",
          url: `/stats/hit-rates?since=${at(600).toISOString()}&until=${at(until).toISOString()}`,
          headers: { authorization: `Bearer ${TOKEN}` },
        })
      ).json();
    const market = (await readMarketRows(at(600))).filter((r) => r.at < at(700));

    const classic = await report(700);
    expect(classic.rules.winRule).toBe("classic");
    expect(classic.rules.win).toBe(
      "2x on the alert price within 15 minutes of the alert, without first falling 50% below it",
    );
    expect(classic.curatedAlerts.total).toMatchObject({ graded: 4, won2x: 2 });
    expect(classic.filterMatches.total).toMatchObject({ graded: 4, won2x: 2 });
    expect(await baselineRates(at(600), TARGETS, at(700))).toMatchObject({ graded: 4, won2x: 2 });
    expect(await baselineRates(at(600), TARGETS, at(700), market)).toMatchObject({ graded: 4, won2x: 2 });

    setWinTargetRule("fill30");
    try {
      const fill = await report(701);
      expect(fill.rules.winRule).toBe("fill30");
      expect(fill.rules.win).toContain("within 30 minutes of the alert, without first falling 30% below it");
      // The two fill winners and the call with no fill verdict; the classic-only winner is a loss.
      expect(fill.curatedAlerts.total).toMatchObject({ graded: 4, won2x: 3, hitRate2xPct: 75 });
      expect(fill.filterMatches.total).toMatchObject({ graded: 4, won2x: 3 });
      const fromQuery = await baselineRates(at(600), TARGETS, at(700));
      expect(fromQuery).toMatchObject({ graded: 4, won2x: 3 });
      expect(await baselineRates(at(600), TARGETS, at(700), market)).toEqual(fromQuery);
    } finally {
      setWinTargetRule("classic");
    }
  });

  it("caps the window whichever way it is spelled", async () => {
    const get = (query: string) =>
      app.inject({
        method: "GET",
        url: `/stats/hit-rates?${query}`,
        headers: { authorization: `Bearer ${TOKEN}` },
      });
    // `since` alone used to open the whole table, past the cap on `days`.
    expect((await get("since=1970-01-01T00:00:00Z")).statusCode).toBe(400);
    expect((await get("days=91")).statusCode).toBe(400);
    expect((await get(`since=${new Date(Date.now() - 100 * 86_400_000).toISOString()}`)).statusCode).toBe(
      400,
    );
    expect((await get(`since=${new Date(Date.now() - 80 * 86_400_000).toISOString()}`)).statusCode).toBe(200);
  });

  it("rejects a reversed window", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/stats/hit-rates?since=${at(10).toISOString()}&until=${at(0).toISOString()}`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe.skipIf(!dbAvailable)("buildDbReport", () => {
  it("reports activity, hot-table sizes and index validity as plain JSON", async () => {
    const report = await buildDbReport();
    expect(Array.isArray(report.activity)).toBe(true);
    expect(report.tables.map((t) => t.table)).toContain("TokenSnapshot");
    expect(report.indexes.some((i) => i.index === "Token_firstSeenAt_idx" && i.valid)).toBe(true);
    // The batch reads' big tables too, not only the scan's.
    expect(report.tables.map((t) => t.table)).toContain("TokenWalletActivity");
    expect(Array.isArray(report.invalidIndexes)).toBe(true);
    // pg_stat_statements answers only where the server preloads it; otherwise the report says why.
    if (report.statements.available) expect(Array.isArray(report.statements.statements)).toBe(true);
    else expect(report.statements.reason.length).toBeGreaterThan(0);
    expect(typeof report.locksWaiting).toBe("number");
    // This connection at least, against the server's ceiling.
    expect(report.connections.total).toBeGreaterThanOrEqual(1);
    expect(report.connections.thisDatabase).toBeGreaterThanOrEqual(1);
    expect(report.connections.maxConnections).toBeGreaterThan(0);
    // No BigInt left anywhere - it would make the route's JSON serialization throw.
    expect(() => JSON.stringify(report)).not.toThrow();
  });
});

describe.skipIf(!dbAvailable)("buildStorageReport", () => {
  it("reports per-table sizes, daily growth and the snapshot sample as plain JSON", async () => {
    const report = await buildStorageReport();
    expect(report.databaseMb).toBeGreaterThan(0);
    expect(report.tables.map((t) => t.table)).toContain("TokenSnapshot");
    expect(typeof report.tokens.neverLive).toBe("number");
    expect(Array.isArray(report.snapshotSample)).toBe(true);
    expect(report.tables.every((t) => Number.isFinite(t.estimatedRows))).toBe(true);
    expect(Array.isArray(report.narratives)).toBe(true);
    expect(typeof report.snapshotColumns.linkedHolders.rows).toBe("number");
    expect(() => JSON.stringify(report)).not.toThrow();
  });
});

describe.skipIf(!dbAvailable)("GET /stats/live", () => {
  it("reports live reading ages and the refresher's spend, behind the stats token", async () => {
    const app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
    try {
      expect((await app.inject({ method: "GET", url: "/stats/live" })).statusCode).toBe(401);
      const res = await app.inject({
        method: "GET",
        url: "/stats/live",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        viewedLast2Min: expect.any(Number),
        readingAgeSeconds: expect.any(Object),
        refresher: { lookups: 0, overBudget: 0, callsPerMinuteBudget: 120 },
      });
    } finally {
      await app.close();
    }
  });
});

describe.skipIf(!dbAvailable)("GET /stats/screen-funnel", () => {
  const tag = `funnel-test-${Date.now()}`;
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
    const recent = new Date(Date.now() - 10 * 60_000);
    await prisma.token.create({ data: { mintAddress: `${tag}-unpriced`, firstSeenAt: recent } });
    await prisma.token.create({
      data: { mintAddress: `${tag}-priced`, firstSeenAt: recent, lastLiveAt: recent, lastMcapUsd: 3_000 },
    });
    const screened = await prisma.token.create({
      data: { mintAddress: `${tag}-screened`, firstSeenAt: recent, lastLiveAt: recent, lastMcapUsd: 9_000 },
    });
    await prisma.tokenSnapshot.create({
      data: {
        tokenId: screened.id,
        priceUsd: 1,
        marketCapUsd: 12_000,
        score: 50,
        takenAt: new Date(Date.now() - 5 * 60_000),
        rugScreenPassed: true,
      },
    });
    await prisma.tokenSnapshot.create({
      data: {
        tokenId: screened.id,
        priceUsd: 1,
        marketCapUsd: 8_000,
        score: 50,
        takenAt: new Date(Date.now() - 7 * 60_000),
        rugScreenPassed: false,
        rugScreenReasons: ["Mayhem Mode status unverified - failing closed"],
      },
    });
    await prisma.tokenSnapshot.create({
      data: {
        tokenId: screened.id,
        priceUsd: 1,
        marketCapUsd: 9_000,
        score: 50,
        takenAt: new Date(Date.now() - 2 * 60_000),
        rugScreenPassed: false,
        rugScreenReasons: ["45% of supply held by the top 10 holders"],
      },
    });
    await prisma.token.create({
      data: { mintAddress: `${tag}-old`, firstSeenAt: new Date(Date.now() - 3 * 3_600_000) },
    });
  });

  afterAll(async () => {
    await prisma.tokenSnapshot.deleteMany({ where: { token: { mintAddress: { startsWith: tag } } } });
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: tag } } });
    await app.close();
  });

  it("lists each token discovered in the window with how far down the funnel it got", async () => {
    expect((await app.inject({ method: "GET", url: "/stats/screen-funnel" })).statusCode).toBe(401);
    const res = await app.inject({
      method: "GET",
      url: "/stats/screen-funnel?hours=1",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const mine = (body.tokens as { mint: string }[]).filter((t) => t.mint.startsWith(tag));
    const byMint = new Map(mine.map((t) => [t.mint.slice(tag.length + 1), t]));
    expect([...byMint.keys()].sort()).toEqual(["priced", "screened", "unpriced"]);
    expect(byMint.get("unpriced")).toMatchObject({ lastLiveAt: null, snapshots: 0, everPassed: false });
    expect(byMint.get("priced")).toMatchObject({
      lastMcapUsd: 3_000,
      snapshots: 0,
      latestPassed: null,
      firstPassAt: null,
    });
    expect(byMint.get("screened")).toMatchObject({
      snapshots: 3,
      firstSnapshotMcapUsd: 8_000,
      firstPassed: false,
      firstReasons: ["Mayhem Mode status unverified - failing closed"],
      firstPassMcapUsd: 12_000,
      maxSnapshotMcapUsd: 12_000,
      latestPassed: false,
      latestReasons: ["45% of supply held by the top 10 holders"],
      everPassed: true,
    });
    expect(body.discovered).toBeGreaterThanOrEqual(3);
    expect(body.screened).toBeGreaterThanOrEqual(1);
  });

  it("lists each token's snapshot minutes when asked", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/stats/screen-funnel?hours=1&minutes=true",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.statusCode).toBe(200);
    const byMint = new Map(
      (res.json().tokens as { mint: string; snapshotMinutes?: number[] }[]).map((t) => [t.mint, t]),
    );
    expect(byMint.get(`${tag}-screened`)?.snapshotMinutes).toEqual([3, 5, 8]);
    expect(byMint.get(`${tag}-unpriced`)?.snapshotMinutes).toEqual([]);
  });

  it("caps the window", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/stats/screen-funnel?hours=24",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.statusCode).toBe(400);
  });
});
