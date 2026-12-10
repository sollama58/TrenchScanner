// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv, prisma, type Env } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../server.js";
import type { LighthouseScreen, LighthouseSignals, MarketLighthouse } from "../marketLighthouse.js";

/**
 * GET /guest/lighthouse and /curated/lighthouse: TokenSage's reads in aggregate for the Models
 * tab. Open to guests, so it must never name a coin: no mint, symbol, referent or summary.
 */

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = "lighthouse-test";
const MINT_DOG = "LightDog111111111111111111111111111111111111";
const MINT_DOG2 = "LightDog211111111111111111111111111111111111";
const MINT_AI = "LightAi1111111111111111111111111111111111111";
const MINT_BAD = "LightBad111111111111111111111111111111111111";
const MINTS = [MINT_DOG, MINT_DOG2, MINT_AI, MINT_BAD];
// Hourly rollup rows far in the past, both at 13:00 UTC, for the hour-of-day chart: one in
// northern winter, one in summer (08:00 and 09:00 in New York, either side of DST).
const ROLLUP_HOUR = new Date(Date.UTC(2021, 0, 5, 13));
const SUMMER_HOUR = new Date(Date.UTC(2021, 6, 5, 13));
const SUMMER_CALLS = 100_000;
// Recent rollup hours for the safety screen's counts: one inside the last day, one only in the week.
const NOW_HOUR = Math.floor(Date.now() / 3_600_000) * 3_600_000;
const SCREEN_DAY_HOUR = new Date(NOW_HOUR - 2 * 3_600_000);
const SCREEN_WEEK_HOUR = new Date(NOW_HOUR - 3 * 24 * 3_600_000);

async function cleanup() {
  await prisma.lighthouseHour.deleteMany({
    where: { hour: { in: [ROLLUP_HOUR, SUMMER_HOUR, SCREEN_DAY_HOUR, SCREEN_WEEK_HOUR] } },
  });
  await prisma.curatedAlert.deleteMany({ where: { source: TAG } });
  await prisma.candidateOutcome.deleteMany({ where: { token: { mintAddress: { in: MINTS } } } });
  await prisma.token.deleteMany({ where: { mintAddress: { in: MINTS } } });
  await prisma.tokenNarrative.deleteMany({ where: { mintAddress: { in: MINTS } } });
}

describe.skipIf(!dbAvailable)("market lighthouse", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await cleanup();
    const env: Env = loadEnv();
    app = await buildServer(env);
    const tokens = await Promise.all(
      MINTS.map((mintAddress) =>
        prisma.token.create({ data: { mintAddress, symbol: `SECRET${mintAddress.slice(5, 8)}` } }),
      ),
    );
    await prisma.tokenNarrative.createMany({
      data: [
        {
          mintAddress: MINT_DOG,
          depth: "full",
          status: "complete",
          categories: [
            { label: "meme", confidence: 0.4 },
            { label: "lhanimal/dog", confidence: 0.9 },
          ],
          referentLabel: "Secret Referent",
          referentKind: "animal",
          referentSupport: ["name", "x"],
          summary: "secret summary",
          flags: ["copycat"],
          xVerdict: "about_this_coin",
          xFit: 0.8,
          copiesRecent: true,
          trendMatched: true,
        },
        {
          mintAddress: MINT_DOG2,
          depth: "basic",
          status: "complete",
          categories: [{ label: "lhanimal/dog", confidence: 0.7 }],
          referentKind: "animal",
          copiesRecent: false,
        },
        {
          mintAddress: MINT_AI,
          depth: "basic",
          status: "partial",
          // A malformed confidence must not break the query.
          categories: [{ label: "lhtech/ai", confidence: "high" }],
          referentConfidence: 0.5,
        },
        { mintAddress: MINT_BAD, depth: "basic", status: "failed", failReason: "not_pumpfun: secret reason" },
      ],
    });
    // Decision moments for screened tokens: one clean 4x, one 2x after the stop (a loss), one
    // dud, one still open; and an hourly row, which isn't a decision moment.
    const at = new Date(Date.now() - 2 * 3_600_000);
    const row = {
      anchorAt: at,
      anchorPriceUsd: 1,
      anchorMcapUsd: 50_000,
      features: {},
      nextCheckAt: at,
      peak1hPriceUsd: 1,
      low1hPriceUsd: 1,
      lowBefore2xPriceUsd: 1,
      peak24hPriceUsd: 1,
      sampleKind: "event",
    };
    await prisma.candidateOutcome.createMany({
      data: [
        {
          ...row,
          tokenId: tokens[0]!.id,
          hit2xIn1h: true,
          hit4xIn1h: true,
          hit10xIn1h: false,
          simReturnPct: 150,
        },
        {
          ...row,
          tokenId: tokens[1]!.id,
          hit2xIn1h: true,
          disqualified: true,
          hit4xIn1h: false,
          simReturnPct: -50,
        },
        { ...row, tokenId: tokens[2]!.id, hit2xIn1h: false, hit4xIn1h: false, simReturnPct: -20 },
        { ...row, tokenId: tokens[3]!.id },
        { ...row, tokenId: tokens[3]!.id, sampleKind: "hourly", hit2xIn1h: true, simReturnPct: 900 },
      ],
    });
    const base = { source: TAG, confidence: 80, anchorPriceUsd: 1, anchorMcapUsd: 50_000 };
    await prisma.curatedAlert.createMany({
      data: [
        { ...base, tokenId: tokens[0]!.id, hit2xIn1h: true, hit4xIn1h: false, simReturnPct: 40 },
        { ...base, tokenId: tokens[1]!.id, hit2xIn1h: false, hit4xIn1h: false, simReturnPct: -50 },
        { ...base, tokenId: tokens[2]!.id },
      ],
    });
    await prisma.lighthouseHour.createMany({
      data: [
        {
          hour: ROLLUP_HOUR,
          screenedCalls: 10,
          screenedGraded: 5,
          screenedWon2x: 2,
          screenedReturnN: 4,
          screenedReturnSum: 40,
        },
        { hour: SUMMER_HOUR, screenedCalls: SUMMER_CALLS },
        { hour: SCREEN_DAY_HOUR, screenAccepted: 3, screenRejected: 9 },
        { hour: SCREEN_WEEK_HOUR, screenAccepted: 100, screenRejected: 100 },
      ],
    });
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    await app.close();
    await cleanup();
  });

  it("serves guests aggregates that name no coin", async () => {
    const res = await app.inject({ method: "GET", url: "/guest/lighthouse?days=1" });
    expect(res.statusCode).toBe(200);
    for (const secret of [...MINTS, "SECRET", "Secret Referent", "secret summary", "secret reason"]) {
      expect(res.body).not.toContain(secret);
    }
    const d = res.json<MarketLighthouse>();
    // Other suites share the database, so this test's rows are checked as a floor, and its
    // narratives carry labels no other suite uses.
    expect(d.reads.total).toBeGreaterThanOrEqual(4);
    expect(d.reads.failed).toBeGreaterThanOrEqual(1);
    expect(d.reads.deep).toBeGreaterThanOrEqual(1);
    expect(d.reads.described).toBe(d.reads.total - d.reads.failed);
    expect(d.window.bucketHours).toBe(1);
    expect(d.tide.buckets.length).toBeGreaterThanOrEqual(24);
    const sum = (label: string) =>
      d.tide.series.find((s) => s.label === label)?.values.reduce((a, b) => a + b, 0);
    expect(sum("lhanimal")).toBe(2);
    expect(sum("lhtech")).toBe(1);
    expect(d.categories.find((c) => c.label === "lhanimal/dog")?.count).toBe(2);
    expect(d.xVerdicts.find((v) => v.label === "about_this_coin")?.count).toBeGreaterThanOrEqual(1);
    expect(d.copies.map((c) => c.label)).toEqual(
      expect.arrayContaining(["copies a recent coin", "original"]),
    );
    expect(d.news.find((n) => n.label === "in the news")?.count).toBeGreaterThanOrEqual(1);
    const animalCalls = d.outcomes.byCategory.find((t) => t.label === "lhanimal");
    expect(animalCalls).toMatchObject({
      alerts: 2,
      graded: 2,
      won2x: 1,
      won10x: 0,
      returnN: 2,
      returnSum: -10,
    });
  });

  it("grades every screened decision moment and says what the pre-checks are", async () => {
    const d = (await app.inject({ method: "GET", url: "/guest/lighthouse?days=1" })).json<MarketLighthouse>();
    const s = d.screened;
    // Other suites may bank event rows too, so check this test's rows are counted, not exact totals.
    expect(s.graded).toBeGreaterThanOrEqual(3);
    expect(s.bucketHours).toBe(3);
    expect(s.checks).toMatchObject({ freshWalletMaxPct: 70, emptyWalletRejectPct: 80 });
    expect(s.exitPlan).toMatch(/2x/);
    const mine = await prisma.candidateOutcome.findMany({
      where: { token: { mintAddress: { in: MINTS } }, sampleKind: "event" },
    });
    expect(mine).toHaveLength(4);
    const bucket = s.byBucket.find((b) => b.graded >= 3);
    expect(bucket).toBeDefined();
    expect(s.hit2xPct).not.toBeNull();
  });

  it("sums the screened field by hour of the day over the whole hourly history", async () => {
    const d = (await app.inject({ method: "GET", url: "/guest/lighthouse?days=1" })).json<MarketLighthouse>();
    const h = d.screened.byHourOfDay;
    expect(h.hours).toHaveLength(24);
    expect(h.hours.map((x) => x.hour)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    // Other suites keep hourly rows too, so the 13:00 column holds at least this test's row.
    const one = h.hours[13]!;
    expect(one.calls).toBeGreaterThanOrEqual(10);
    expect(one.graded).toBeGreaterThanOrEqual(5);
    expect(one.returnGraded).toBeGreaterThanOrEqual(4);
    expect(one.hit2xPct).not.toBeNull();
    expect(one.avgReturnPct).not.toBeNull();
    expect(h.timeZone).toBe("UTC");
    // From the winter row through the summer one at least: 181 days and the summer row's hour.
    expect(h.days).toBeGreaterThanOrEqual(182);
  });

  it("buckets each hour by its own offset in the reader's zone", async () => {
    const url = (tz: string) => `/guest/lighthouse?days=1&tz=${encodeURIComponent(tz)}`;
    const ny = (await app.inject({ method: "GET", url: url("america/new_york") })).json<MarketLighthouse>();
    const h = ny.screened.byHourOfDay;
    expect(h.timeZone).toBe("America/New_York");
    // 13:00 UTC is 08:00 EST in January and 09:00 EDT in July.
    expect(h.hours[8]!.calls).toBeGreaterThanOrEqual(10);
    expect(h.hours[8]!.calls).toBeLessThan(SUMMER_CALLS);
    expect(h.hours[9]!.calls).toBeGreaterThanOrEqual(SUMMER_CALLS);
    // A half-hour zone: 13:00 UTC is 18:30 in Kolkata, so hour 18.
    const ist = (await app.inject({ method: "GET", url: url("Asia/Kolkata") })).json<MarketLighthouse>();
    expect(ist.screened.byHourOfDay.hours[18]!.calls).toBeGreaterThanOrEqual(SUMMER_CALLS + 10);
    // A zone this server can't read gets UTC hours (the web then shifts them), not a failed page.
    const unknown = await app.inject({ method: "GET", url: url("Etc/Unknown") });
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json<MarketLighthouse>().screened.byHourOfDay.timeZone).toBe("UTC");
  });

  it("counts the safety screen's accepted and Probable Rug tokens over the window", async () => {
    const day = (
      await app.inject({ method: "GET", url: "/guest/lighthouse?days=1" })
    ).json<MarketLighthouse>();
    expect(day.safetyScreen).toMatchObject({ accepted: 3, rejected: 9, rejectedPct: 75 });
    expect(new Date(day.safetyScreen.oldestHour!).getTime()).toBe(SCREEN_DAY_HOUR.getTime());
    const week = (
      await app.inject({ method: "GET", url: "/guest/lighthouse?days=7" })
    ).json<MarketLighthouse>();
    expect(week.safetyScreen).toMatchObject({ accepted: 103, rejected: 109 });
  });

  it("serves three days, a week and a fortnight, and rejects others", async () => {
    for (const [days, bucketHours] of [
      [3, 3],
      [7, 6],
      [14, 12],
    ] as const) {
      const res = await app.inject({ method: "GET", url: `/guest/lighthouse?days=${days}` });
      expect(res.statusCode).toBe(200);
      expect(res.json<MarketLighthouse>().window).toMatchObject({ days, bucketHours });
    }
    // A month of TokenSage's aggregates is left to the cheaper screen and signals routes.
    for (const days of [2, 30])
      expect((await app.inject({ method: "GET", url: `/guest/lighthouse?days=${days}` })).statusCode).toBe(
        400,
      );
  });

  it("serves the screen alone up to a month, and a day's from the full answer", async () => {
    const res = await app.inject({ method: "GET", url: "/guest/lighthouse/screen?days=30" });
    expect(res.statusCode).toBe(200);
    for (const secret of [...MINTS, "SECRET", "Secret Referent", "secret summary", "secret reason"]) {
      expect(res.body).not.toContain(secret);
    }
    const month = res.json<LighthouseScreen & { computedAt: string }>();
    expect(month.window.days).toBe(30);
    expect(month.computedAt).toBeTruthy();
    expect(month.screened.bucketHours).toBe(24);
    expect(month.screened.graded).toBeGreaterThanOrEqual(3);
    expect(month.safetyScreen).toMatchObject({ accepted: 103, rejected: 109 });
    const three = (
      await app.inject({ method: "GET", url: "/guest/lighthouse/screen?days=3" })
    ).json<LighthouseScreen>();
    expect(three.screened.bucketHours).toBe(6);

    const day = (
      await app.inject({ method: "GET", url: "/guest/lighthouse/screen?days=1" })
    ).json<LighthouseScreen>();
    const full = (
      await app.inject({ method: "GET", url: "/guest/lighthouse?days=1" })
    ).json<MarketLighthouse>();
    expect(day.safetyScreen).toEqual(full.safetyScreen);
    const { byHourOfDay: _hours, ...screened } = full.screened;
    expect(day.screened).toEqual(screened);
    expect((await app.inject({ method: "GET", url: "/guest/lighthouse/screen?days=2" })).statusCode).toBe(
      400,
    );
  });

  it("sums the hour of day over a window, or everything kept", async () => {
    const url = (days: number) => `/guest/lighthouse/hours?days=${days}`;
    const all = await app.inject({ method: "GET", url: url(0) });
    expect(all.statusCode).toBe(200);
    const full = (
      await app.inject({ method: "GET", url: "/guest/lighthouse?days=1" })
    ).json<MarketLighthouse>();
    expect(all.json()).toEqual(full.screened.byHourOfDay);
    // The 2021 rows fall outside a month: the month's hours don't hold the summer row.
    const month = (await app.inject({ method: "GET", url: url(30) })).json<
      MarketLighthouse["screened"]["byHourOfDay"]
    >();
    expect(month.window).toBe(30);
    expect(month.hours).toHaveLength(24);
    expect(month.days).toBeLessThanOrEqual(31);
    expect(month.hours.reduce((n, h) => n + h.calls, 0)).toBeLessThan(SUMMER_CALLS);
    // A day is one sample an hour: not offered.
    expect((await app.inject({ method: "GET", url: url(1) })).statusCode).toBe(400);
  });

  it("serves Signals at a glance over a month, and a day's from the full answer", async () => {
    const res = await app.inject({ method: "GET", url: "/guest/lighthouse/signals?days=30" });
    expect(res.statusCode).toBe(200);
    for (const secret of [...MINTS, "SECRET", "Secret Referent", "secret summary", "secret reason"]) {
      expect(res.body).not.toContain(secret);
    }
    const month = res.json<LighthouseSignals>();
    expect(month.window.days).toBe(30);
    // Floors: other suites share the database. The failed read is never counted.
    expect(month.reads.described).toBeGreaterThanOrEqual(3);
    expect(month.reads.deep).toBeGreaterThanOrEqual(1);
    expect(month.xVerdicts.find((v) => v.label === "about_this_coin")?.count).toBeGreaterThanOrEqual(1);
    expect(month.news.find((n) => n.label === "in the news")?.count).toBeGreaterThanOrEqual(1);
    expect(month.copies.map((c) => c.label)).toEqual(
      expect.arrayContaining(["copies a recent coin", "original"]),
    );
    const copyCalls = month.outcomes.byCopy.find((t) => t.label === "copies a recent coin");
    expect(copyCalls?.won2x).toBeGreaterThanOrEqual(1);
    expect(month.outcomes.byCopy.find((t) => t.label === "original")?.graded).toBeGreaterThanOrEqual(1);
    // "Which narratives pay" over the month: every call counted, those with a read by narrative.
    expect(month.outcomes.alerts).toBeGreaterThanOrEqual(month.outcomes.described);
    expect(month.outcomes.byCategory.reduce((n, t) => n + t.alerts, 0)).toBe(month.outcomes.described);

    const day = (
      await app.inject({ method: "GET", url: "/guest/lighthouse/signals?days=1" })
    ).json<LighthouseSignals>();
    const full = (
      await app.inject({ method: "GET", url: "/guest/lighthouse?days=1" })
    ).json<MarketLighthouse>();
    expect(day.window.days).toBe(1);
    expect(day.copies).toEqual(full.copies);
    expect(day.outcomes.byCopy).toEqual(full.outcomes.byCopy);
    expect(day.outcomes.byCategory).toEqual(full.outcomes.byCategory);
    expect(day.outcomes.graded).toBe(full.outcomes.graded);
    expect((await app.inject({ method: "GET", url: "/guest/lighthouse/signals?days=14" })).statusCode).toBe(
      200,
    );
    expect((await app.inject({ method: "GET", url: "/guest/lighthouse/signals?days=2" })).statusCode).toBe(
      400,
    );
  });

  it("keeps the subscriber route behind access", async () => {
    expect((await app.inject({ method: "GET", url: "/curated/lighthouse" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/curated/lighthouse/signals" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/curated/lighthouse/screen" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/curated/lighthouse/hours" })).statusCode).toBe(401);
  });
});
