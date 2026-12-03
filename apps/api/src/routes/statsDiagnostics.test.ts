// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv, prisma, processKey, type Env } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer, routesOf } from "../server.js";
import { clearStatsAccessLog, TokenRateLimit } from "./statsDiagnostics.js";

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
