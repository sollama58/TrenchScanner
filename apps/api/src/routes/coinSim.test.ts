// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BUYER_GROUPS,
  fitCoinSim,
  loadEnv,
  prisma,
  prng,
  SIM_PATH_POINTS,
  simBagInput,
  simInputsOf,
  storeCoinSim,
  type Env,
  type SimMix,
  type SimTrainingRow,
} from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../server.js";
import { createSessionSigner, SESSION_COOKIE_NAME } from "../auth/session.js";
import { coinSimQuerySchema, resetCoinSimCache } from "./coinSim.js";

describe("coinSimQuerySchema", () => {
  it("reads knob:value pairs and refuses anything else", () => {
    expect(coinSimQuerySchema.parse({ set: "simBag_web:12,devBuySupplyPct:5" }).set).toEqual({
      simBag_web: 12,
      devBuySupplyPct: 5,
    });
    expect(coinSimQuerySchema.parse({}).set).toEqual({});
    expect(coinSimQuerySchema.safeParse({ set: "simBag_web:x" }).success).toBe(false);
    expect(coinSimQuerySchema.safeParse({ set: "simBag_web:1:2" }).success).toBe(false);
    expect(coinSimQuerySchema.safeParse({ set: "simBag_slowHolder:1" }).success).toBe(false);
  });
});

const READER_WALLET = "CoinSimReader111111111111111111111111111111";
const OTHER_WALLET = "CoinSimOther1111111111111111111111111111111";
const TAG = "coin-sim-test";
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const T0 = Date.parse("2026-11-01T00:00:00Z");

function syntheticRows(n: number): SimTrainingRow[] {
  const rand = prng(11);
  return Array.from({ length: n }, (_, i) => {
    const web = rand() * 30;
    const bag = Object.fromEntries(BUYER_GROUPS.map((g) => [g, rand() * 5])) as SimMix["bag"];
    bag.web = web;
    const mix: SimMix = { bag, preBuyers: 40, webBuyers: 5, webCount: 1, webMaxWallets: 5, devInWeb: 0 };
    const win = rand() < 0.05 + web / 40;
    const peak = win ? 2.5 : 0.8;
    return {
      tokenId: `t${i}`,
      mint: `m${i}`,
      symbol: null,
      anchorAt: new Date(T0 + i * 60_000),
      inputs: simInputsOf(mix, { devBuySupplyPct: rand() * 20, mcapUsd: 7_000 + rand() * 20_000 }),
      win,
      stop: !win && rand() < 0.4,
      peak,
      path: Array.from({ length: SIM_PATH_POINTS }, () => peak),
      solIn: BUYER_GROUPS.map(() => 1),
      solOut: BUYER_GROUPS.map(() => 0.5),
      buyers: BUYER_GROUPS.map(() => 2),
    };
  });
}

describe.skipIf(!dbAvailable)("coin simulator page", () => {
  const env: Env = dbAvailable ? loadEnv() : (undefined as never);
  let app: FastifyInstance;
  const cookies: Record<string, string> = {};
  const ids: string[] = [];
  const get = (url: string, as: "reader" | "other" | "nobody" = "reader") =>
    app.inject({
      method: "GET",
      url,
      ...(as === "nobody" ? {} : { cookies: { [SESSION_COOKIE_NAME]: cookies[as]! } }),
    });

  beforeAll(async () => {
    resetCoinSimCache();
    await prisma.coinSimModel.deleteMany({});
    await prisma.whitelist.deleteMany({ where: { walletAddress: READER_WALLET } });
    await prisma.user.deleteMany({ where: { walletAddress: { in: [READER_WALLET, OTHER_WALLET] } } });
    const signer = createSessionSigner(env.JWT_SECRET, env.SESSION_TTL_HOURS);
    for (const [as, walletAddress] of [
      ["reader", READER_WALLET],
      ["other", OTHER_WALLET],
    ] as const) {
      const id = (await prisma.user.create({ data: { walletAddress } })).id;
      ids.push(id);
      cookies[as] = await signer.sign({ userId: id, walletAddress });
    }
    // A subscriber (whitelisted); the other wallet has no access.
    await prisma.whitelist.create({ data: { walletAddress: READER_WALLET, addedBy: TAG } });
    app = await buildServer(env);
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    await app?.close();
    await prisma.whitelist.deleteMany({ where: { walletAddress: READER_WALLET } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.coinSimModel.deleteMany({});
  });

  it("is for subscribers, and says when no model is stored yet", async () => {
    expect((await get("/coin-sim", "nobody")).statusCode).toBe(401);
    expect((await get("/coin-sim", "other")).statusCode).toBe(402);
    expect((await get("/coin-sim/generic", "other")).statusCode).toBe(402);
    const none = await get("/coin-sim");
    expect(none.statusCode).toBe(200);
    expect(none.json()).toEqual({ model: null });
    expect((await get("/coin-sim/generic")).statusCode).toBe(503);
  });

  it("reads the generic coin with its knobs moved across their 0th to 100th percentile", async () => {
    const { model, library } = await fitCoinSim(syntheticRows(600), new Date(T0 + 86_400_000));
    await storeCoinSim(model, library);

    const summary = (await get("/coin-sim")).json();
    expect(summary.model.rows).toBe(600);
    // No model internals reach a reader.
    expect(summary.model.id).toBeUndefined();
    expect(summary.model.oof).toBeUndefined();
    const web = summary.knobs.find((k: { knob: string }) => k.knob === simBagInput("web"));
    expect(web.pcts).toHaveLength(101);
    expect(web.pcts[100]).toBeGreaterThan(25);
    expect(web.value).toBeCloseTo(web.pcts[50], 1);
    // The generic coin starts at the lowest market cap read, not the median.
    const mcap = summary.knobs.find((k: { knob: string }) => k.knob === "mcapUsd");
    expect(mcap.value).toBe(mcap.pcts[0]);
    expect(mcap.value).toBeLessThan(mcap.pcts[50]);

    const untouched = (await get("/coin-sim/generic")).json();
    expect(untouched.settings).toEqual({});
    expect(untouched.withKnobs.winPct).toBe(untouched.untouched.winPct);

    // The top of the range (the 100th percentile) is allowed; past it is refused.
    const top = await get(`/coin-sim/generic?set=${simBagInput("web")}:${web.pcts[100]}`);
    expect(top.statusCode).toBe(200);
    const g = top.json();
    expect(g.bags.find((b: { group: string }) => b.group === "web").pct).toBe(web.pcts[100]);
    expect(g.withKnobs.winPct).toBeGreaterThan(g.untouched.winPct);
    expect(g.withKnobs.lookalikes.coins).toBe(150);
    expect(g.withKnobs.lookalikes.band).toHaveLength(SIM_PATH_POINTS);
    expect(g.withKnobs.lookalikes.band[0]).toHaveProperty("p25");
    expect(g.withKnobs.lookalikes.traded).toHaveLength(BUYER_GROUPS.length);
    expect(g.withKnobs.lookalikes.paths).toBeUndefined();
    // This fit has no 4x or 10x winners, so those odds are unknown rather than made up.
    expect(g.withKnobs.tiers).toEqual({ "4x": null, "10x": null });
    expect(summary.model.baseTierPct).toEqual({ "4x": null, "10x": null });
    expect(g.untouched.lookalikes.band).toHaveLength(SIM_PATH_POINTS);

    const refused = await get(`/coin-sim/generic?set=${simBagInput("web")}:${web.pcts[100] + 5}`);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/outside the supported range/);
    expect((await get("/coin-sim/generic?set=simBag_latecomer:1")).statusCode).toBe(400);
    expect(summary.maxSupplyPct).toBe(100);
    expect(summary.fixedBagPct).toBeGreaterThanOrEqual(0);
  }, 60_000);
});
