// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv, packPath, prisma, processKey, type Env } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer, routesOf } from "../server.js";
import {
  buildDailyPerformance,
  buildFitInputs,
  buildPricePaths,
  clearStatsAccessLog,
  dailyLift,
  endpointWarning,
  fdsaIdleWarnings,
  fdsaProblem,
  jobProblem,
  TokenRateLimit,
} from "./statsDiagnostics.js";

const TOKEN = "stats-diag-test-token-0123456789abcdef01234567";

describe("TokenRateLimit", () => {
  it("lets max requests through a window, then answers how long to wait", () => {
    const limit = new TokenRateLimit(3, 60_000);
    const t = 1_000_000;
    expect(limit.take(t)).toBeNull();
    expect(limit.take(t + 1)).toBeNull();
    expect(limit.take(t + 2)).toBeNull();
    expect(limit.take(t + 3)).toBe(60);
    // The oldest falls out of the window.
    expect(limit.take(t + 60_001)).toBeNull();
  });
});

describe("the summary's problem lines (program review 2026-12-03)", () => {
  const job = { job: "wallet-cohorts", hung: false, orphaned: false, stale: false, failing: false };

  it("names a run lost with its process as that, not as a hang", () => {
    // /health marks an orphaned run hung as well; the summary must not send anyone after a hang.
    expect(jobProblem({ ...job, hung: true, orphaned: true })).toBe(
      "job wallet-cohorts lost its last run with its process (it runs again at its next slot)",
    );
    expect(jobProblem({ ...job, hung: true })).toBe("job wallet-cohorts is hung");
    expect(jobProblem({ ...job, stale: true, failing: true })).toBe("job wallet-cohorts is stale");
    expect(jobProblem({ ...job, failing: true })).toBe("job wallet-cohorts is failing");
    expect(jobProblem(job)).toBeNull();
  });

  it("tells FDSA calls that are failing, on pipeline-watch's rule", () => {
    // 2026-12-01 to 12-03: every decide failed on the key for 63 hours.
    expect(fdsaProblem("decide", 9, 9, "invalid ANTHROPIC_API_KEY")).toBe(
      "FDSA decide is failing: 9 of 9 calls in the last 6 h (invalid ANTHROPIC_API_KEY)",
    );
    expect(fdsaProblem("revise", 6, 3, null)).toBe("FDSA revise is failing: 3 of 6 calls in the last 6 h");
    // Under half, or too few to call an outage.
    expect(fdsaProblem("decide", 10, 4, "rate limited")).toBeNull();
    expect(fdsaProblem("decide", 2, 2, "rate limited")).toBeNull();
    expect(fdsaProblem("decide", 0, 0, null)).toBeNull();
  });
});

describe("the summary's warning lines (live audit 2026-12-04)", () => {
  it("names an endpoint that fails half its calls, inside a provider that mostly works", () => {
    // 2026-12-04 17:10 UTC: Pump.fun's coin details, as the hour's usage rows read.
    expect(
      endpointWarning({
        provider: "pumpfun",
        endpoint: "GET /coins-v3/:id",
        calls: 59,
        errors: 59,
        rateLimited: 0,
      }),
    ).toBe("pumpfun GET /coins-v3/:id failed 59 of 59 calls in the last hour");
    expect(
      endpointWarning({
        provider: "geckoterminal",
        endpoint: "GET /pools/:id/ohlcv/minute",
        calls: 240,
        errors: 128,
        rateLimited: 82,
      }),
    ).toBe(
      "geckoterminal GET /pools/:id/ohlcv/minute failed 128 of 240 calls in the last hour, 82 refused for rate",
    );
    // Under half, or too few calls to say.
    expect(
      endpointWarning({
        provider: "jupiter",
        endpoint: "GET /tokens/v2/search",
        calls: 1544,
        errors: 71,
        rateLimited: 71,
      }),
    ).toBeNull();
    expect(
      endpointWarning({
        provider: "ipfs.io",
        endpoint: "GET /ipfs/:id",
        calls: 3,
        errors: 3,
        rateLimited: 3,
      }),
    ).toBeNull();
  });

  it("tells a running desk that cannot trade, or has not", () => {
    const now = Date.parse("2026-12-04T17:10:00Z");
    const desk = { running: true, tradeTopPct: 20, usableDecides7d: 12, now };
    // 12 usable decides in the week, the last position opened on 12-01.
    expect(fdsaIdleWarnings({ ...desk, lastOpenedAt: new Date("2026-12-01T02:10:00Z") })).toEqual([
      "FDSA's trade line is not ranked: 12 usable decides in the last 7 days, under the 20 it ranks on, so it trades only above the fixed bar",
      "FDSA is running and has not opened a position for 3 days",
    ]);
    // Enough decides and a recent trade; a fixed line by choice; a paused desk.
    expect(
      fdsaIdleWarnings({ ...desk, usableDecides7d: 40, lastOpenedAt: new Date("2026-12-04T09:00:00Z") }),
    ).toEqual([]);
    expect(fdsaIdleWarnings({ ...desk, tradeTopPct: 0, lastOpenedAt: null })).toEqual([]);
    expect(
      fdsaIdleWarnings({ ...desk, running: false, lastOpenedAt: new Date("2026-11-01T00:00:00Z") }),
    ).toEqual([]);
  });
});

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);

describe.skipIf(!dbAvailable)("/stats/ops diagnostics", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const env: Env = { ...loadEnv(), STATS_API_TOKEN: TOKEN };
    app = await buildServer(env);
  });

  afterAll(async () => {
    await app?.close();
  });

  const get = (url: string, auth = `Bearer ${TOKEN}`) =>
    app.inject({ method: "GET", url, headers: { authorization: auth } });

  it.each([
    "/stats/ops/diagnostics",
    "/stats/ops/processes",
    "/stats/ops/freshness",
    "/stats/ops/spend",
    "/stats/ops/queues",
    "/stats/ops/access",
    "/stats/ops/performance/daily",
    "/stats/ops/trainer/inputs",
  ])("%s answers the token and refuses anyone else", async (url) => {
    const res = await get(url);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((await get(url, "")).statusCode).toBe(401);
    expect((await get(url, "Bearer not-the-token-not-the-token-not-the")).statusCode).toBe(401);
  });

  it("reports a process's memory from its heartbeat row", async () => {
    const process_ = processKey("test-diag", `host-${Date.now()}`);
    const now = new Date();
    await prisma.processHeartbeat.create({
      data: {
        process: process_,
        role: "scanner",
        startedAt: new Date(now.getTime() - 3_600_000),
        updatedAt: now,
        rssMb: 812,
        heapUsedMb: 400,
        heapTotalMb: 500,
        externalMb: 20,
        peakRssMb: 900,
        loopStalls: 2,
        worstStallMs: 4100,
      },
    });
    try {
      const body = (await get("/stats/ops/diagnostics")).json() as {
        processes: { process: string; rssMb: number; peakRssMb: number; uptimeMinutes: number }[];
        freshness: Record<string, { newestAt: string | null }>;
        spend: Record<string, number>;
        deeper: Record<string, string>;
      };
      const row = body.processes.find((p) => p.process === process_);
      expect(row).toMatchObject({ rssMb: 812, peakRssMb: 900, uptimeMinutes: 60 });
      expect(body.freshness.processHeartbeats?.newestAt).not.toBeNull();
      expect(typeof body.spend.heliusProjected30d).toBe("number");
      // Every deeper link is itself a read the token can make here.
      for (const path of Object.values(body.deeper)) {
        if (!path.startsWith("/stats/ops/")) continue;
        expect((await get(path.replace("<name>", "scan"))).statusCode, path).toBe(200);
      }
    } finally {
      await prisma.processHeartbeat.delete({ where: { process: process_ } });
    }
  });

  it("counts FDSA's failed calls and every ledger's spend", async () => {
    const tag = `diag-fdsa-${Date.now()}`;
    const token = await prisma.token.create({ data: { mintAddress: `${tag}-t`, symbol: "T" } });
    const today = new Date().toISOString().slice(0, 10);
    const source = `${tag}-decide`;
    await prisma.fdsaReview.createMany({
      data: Array.from({ length: 4 }, () => ({
        tokenId: token.id,
        stage: "decide",
        model: "test-model",
        effort: "high",
        promptVersion: "test",
        error: "invalid ANTHROPIC_API_KEY",
        latencyMs: 120,
        alertAt: new Date(),
        anchorPriceUsd: 0.00001,
        anchorMcapUsd: 10_000,
      })),
    });
    await prisma.aiSpend.create({
      data: { day: today, source, ledger: "fdsa", costUsd: 1.25, calls: 4, capUsd: 20 },
    });
    try {
      const body = (await get("/stats/ops/diagnostics")).json() as {
        failuresLastHour: { fdsaErrors: number };
        fdsa: { stage: string; calls: number; failed: number; lastError: string | null }[];
        spend: { anthropicTodayUsd: number; anthropicTodayByLedger: { ledger: string; costUsd: number }[] };
        worker: { hung: string[]; lostRuns: string[] };
        warnings: string[];
      };
      expect(Array.isArray(body.warnings)).toBe(true);
      expect(body.failuresLastHour.fdsaErrors).toBeGreaterThanOrEqual(4);
      const decide = body.fdsa.find((f) => f.stage === "decide");
      expect(decide?.failed).toBeGreaterThanOrEqual(4);
      expect(decide?.lastError).toBe("invalid ANTHROPIC_API_KEY");
      expect(body.spend.anthropicTodayUsd).toBeGreaterThanOrEqual(1.25);
      expect(
        body.spend.anthropicTodayByLedger.find((l) => l.ledger === "fdsa")?.costUsd,
      ).toBeGreaterThanOrEqual(1.25);
      expect(Array.isArray(body.worker.lostRuns)).toBe(true);
    } finally {
      await prisma.aiSpend.delete({ where: { day_source: { day: today, source } } });
      await prisma.token.delete({ where: { id: token.id } });
    }
  });

  it("logs each /stats request with its caller, never its query or token", async () => {
    clearStatsAccessLog();
    await get("/stats/ops/queues?secret=dont-log-me");
    await get("/stats/ops/queues", "");
    const res = await get("/stats/ops/access?limit=10");
    const body = res.json() as {
      recent: { caller: string; route: string; status: number; ipHash: string }[];
    };
    expect(body.recent.slice(0, 2)).toMatchObject([
      { caller: "none", route: "/stats/ops/queues", status: 401 },
      { caller: "operator", route: "/stats/ops/queues", status: 200 },
    ]);
    expect(res.body).not.toContain("dont-log-me");
    expect(res.body).not.toContain(TOKEN);
    expect(body.recent[0]!.ipHash).toMatch(/^[0-9a-f]{12}$/);
  });
});

/**
 * The guarantee the diagnostics token rests on (user ask 2026-12-03, "read-only ... secure"):
 * STATS_API_TOKEN opens no write anywhere on the API. Every route the server registers is walked;
 * for each method other than GET, HEAD and OPTIONS, a request carrying the token must be refused
 * under /stats and /admin, and anywhere else must get no further than a request with no
 * credentials at all - the token is no session, no admin and no API key.
 */
describe("dailyLift", () => {
  const cell = (ratePct: number | null) => ({ rows: 10, wins: 1, ratePct, avgSimReturnPct: null });
  it("is the called rate over every decision's, and null without both", () => {
    expect(dailyLift(cell(24), cell(16))).toBe(1.5);
    expect(dailyLift(cell(null), cell(16))).toBeNull();
    expect(dailyLift(cell(24), cell(0))).toBeNull();
  });
});

describe.skipIf(!dbAvailable)("daily performance and fit inputs (in-depth evaluation 2026-12-10)", () => {
  const TAG = `diag-daily-${Date.now()}`;
  // A day no other test writes to, so the counts are this test's own.
  const DAY = "2019-03-05";
  const tokenIds: string[] = [];
  const modelIds: string[] = [];

  afterAll(async () => {
    await prisma.candidateOutcome.deleteMany({ where: { tokenId: { in: tokenIds } } });
    await prisma.token.deleteMany({ where: { id: { in: tokenIds } } });
    await prisma.curatorModel.deleteMany({ where: { id: { in: modelIds } } });
  });

  async function outcome(o: {
    kind: string;
    calls: string[] | null;
    won: boolean;
    sim: number | null;
    finalized?: boolean;
    disqualified?: boolean;
  }) {
    const token = await prisma.token.create({ data: { mintAddress: `${TAG}-${tokenIds.length}` } });
    tokenIds.push(token.id);
    const at = new Date(`${DAY}T12:00:00.000Z`);
    await prisma.candidateOutcome.create({
      data: {
        tokenId: token.id,
        anchorAt: at,
        anchorPriceUsd: 1,
        anchorMcapUsd: 9_000,
        features: {},
        nextCheckAt: at,
        peak1hPriceUsd: 1,
        low1hPriceUsd: 1,
        lowBefore2xPriceUsd: 1,
        peak24hPriceUsd: 1,
        sampleKind: o.kind,
        ...(o.calls ? { seatCalls: o.calls } : {}),
        finalizedAt: o.finalized === false ? null : at,
        hit2xIn15m: o.won,
        disqualified: o.disqualified ?? false,
        simReturnPct: o.sim,
      },
    });
  }

  it("counts a day's decisions, called and not, by path, and leaves out what is not a decision", async () => {
    await outcome({ kind: "entry", calls: ["catcher"], won: true, sim: 100 });
    await outcome({ kind: "entry", calls: ["catcher", "runner"], won: false, sim: -50 });
    await outcome({ kind: "entry", calls: [], won: false, sim: -50 });
    await outcome({ kind: "event", calls: null, won: false, sim: null });
    // Not decisions, not graded, or thrown out: none of these is counted.
    await outcome({ kind: "hourly", calls: ["catcher"], won: true, sim: 100 });
    await outcome({ kind: "match", calls: ["catcher"], won: true, sim: 100 });
    await outcome({ kind: "entry", calls: ["catcher"], won: true, sim: 100, finalized: false });
    await outcome({ kind: "entry", calls: ["catcher"], won: true, sim: 100, disqualified: true });

    const report = await buildDailyPerformance(1, new Date(`${DAY}T23:00:00.000Z`).getTime());
    const day = report.days.find((d) => d.day === DAY);
    expect(day).toBeDefined();
    expect(day?.all).toEqual({ rows: 4, wins: 1, ratePct: 25, avgSimReturnPct: 0 });
    expect(day?.called).toEqual({ rows: 2, wins: 1, ratePct: 50, avgSimReturnPct: 25 });
    expect(day?.uncalled).toEqual({ rows: 2, wins: 0, ratePct: 0, avgSimReturnPct: -50 });
    expect(day?.lift).toBe(2);
    expect(Object.keys(day?.byPath ?? {}).sort()).toEqual(["entry", "event"]);
    expect(day?.byPath.entry?.called.rows).toBe(2);
    expect(day?.byPath.event?.all).toEqual({ rows: 1, wins: 0, ratePct: 0, avgSimReturnPct: null });
  });

  it("returns a coin's stored price paths unpacked, oldest first, and refuses a bad mint list", async () => {
    const mint = "So11111111111111111111111111111111111111112";
    const at = new Date("2019-03-05T12:00:00.000Z");
    const save = (
      startSec: number,
      rows: { sec: number; price: number; netSol: number; changes: number }[],
    ) =>
      prisma.pricePathRecord.create({
        data: {
          mint,
          startAt: new Date(at.getTime() + startSec * 1_000),
          endAt: new Date(at.getTime() + (startSec + 60) * 1_000),
          seconds: rows.length,
          bytes: 1,
          reason: "aged",
          data: packPath(rows),
        },
      });
    const later = await save(60, [{ sec: 0, price: 2, netSol: 0, changes: 1 }]);
    const first = await save(0, [
      { sec: 0, price: 1, netSol: 0.5, changes: 1 },
      { sec: 7, price: 1.5, netSol: -0.25, changes: 3 },
    ]);
    try {
      const report = await buildPricePaths([mint]);
      expect(report.paths.map((p) => p.startAt.toISOString())).toEqual([
        first.startAt.toISOString(),
        later.startAt.toISOString(),
      ]);
      expect(report.paths[0]?.rows).toEqual([
        [0, 1, 0.5, 1],
        [7, 1.5, -0.25, 3],
      ]);
      const server = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
      try {
        const get = (url: string) =>
          server.inject({ method: "GET", url, headers: { authorization: `Bearer ${TOKEN}` } });
        expect((await get(`/stats/ops/price-paths?mints=${mint}`)).statusCode).toBe(200);
        expect((await get("/stats/ops/price-paths")).statusCode).toBe(400);
        expect((await get("/stats/ops/price-paths?mints=not-a-mint")).statusCode).toBe(400);
      } finally {
        await server.close();
      }
    } finally {
      await prisma.pricePathRecord.deleteMany({ where: { id: { in: [first.id, later.id] } } });
    }
  });

  it("lists the inputs the newest run held, with the seats holding each, and skips unwired ones", async () => {
    // Later than any fit another test stores, so this pair is the newest run.
    const at = new Date("2099-01-01T00:00:00.000Z");
    const fit = async (contestant: string, minutesBefore: number, evalMetrics: object) => {
      const row = await prisma.curatorModel.create({
        data: {
          contestant,
          createdAt: new Date(at.getTime() - minutesBefore * 60_000),
          kind: "test",
          params: {},
          trainingRows: 1,
          trainingFrom: at,
          trainingTo: at,
          evalMetrics,
          status: "retired",
        },
      });
      modelIds.push(row.id);
    };
    const waiting = { feature: "shapeBuys30s", referencePct: 10, recentPct: 70 };
    const fading = { feature: "devInitialBuySol", referencePct: 30, recentPct: 5 };
    const unwired = { feature: "neverWired", referencePct: 0, recentPct: 1 };
    await fit(`${TAG}-a`, 0, { heldFeatures: [waiting, fading, unwired] });
    await fit(`${TAG}-b`, 5, { heldFeatures: [waiting] });
    await fit(`${TAG}-stacked`, 6, {});
    await fit(`${TAG}-earlier-run`, 120, {
      heldFeatures: [{ feature: "old", referencePct: 50, recentPct: 5 }],
    });

    const report = await buildFitInputs();
    expect(report.fitAt?.toISOString()).toBe(at.toISOString());
    expect(report.fitsInRun).toBe(3);
    expect(report.fitsWithGuard).toBe(2);
    expect(report.held).toEqual([
      { feature: "shapeBuys30s", state: "waiting", referencePct: 10, recentPct: 70, seats: 2 },
      { feature: "devInitialBuySol", state: "fading", referencePct: 30, recentPct: 5, seats: 1 },
    ]);
  });
});

describe.skipIf(!dbAvailable)("STATS_API_TOKEN on every write route", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer({ ...loadEnv(), STATS_API_TOKEN: TOKEN });
  });

  afterAll(async () => {
    await app?.close();
  });

  const READS = new Set(["GET", "HEAD", "OPTIONS"]);
  const fill = (url: string) => url.replace(/:[A-Za-z0-9_]+/g, "x").replace(/\*$/, "x");

  it("reaches none of them", async () => {
    const writes = routesOf(app).filter((r) => !r.websocket);
    const failures: string[] = [];
    let walked = 0;
    for (const route of writes) {
      for (const method of route.methods.filter((m) => !READS.has(m))) {
        const url = fill(route.url);
        walked += 1;
        const withToken = await app.inject({
          method: method as "POST",
          url,
          headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
          payload: "{}",
        });
        const guarded = url.startsWith("/stats") || url.startsWith("/admin");
        if (guarded) {
          if (![401, 403, 404, 429].includes(withToken.statusCode)) {
            failures.push(`${method} ${route.url} answered ${withToken.statusCode} to the token`);
          }
          continue;
        }
        if (withToken.statusCode < 200 || withToken.statusCode >= 300) continue;
        // A 2xx with the token: only fine if the route answers anyone the same way.
        const anonymous = await app.inject({
          method: method as "POST",
          url,
          headers: { "content-type": "application/json" },
          payload: "{}",
        });
        if (anonymous.statusCode !== withToken.statusCode && anonymous.statusCode !== 429) {
          failures.push(
            `${method} ${route.url}: ${withToken.statusCode} with the token, ${anonymous.statusCode} without`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
    // A sanity floor: the walk must have had something to walk.
    expect(walked).toBeGreaterThan(50);
  }, 120_000);
});
