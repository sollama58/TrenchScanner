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
import { coinSimQuerySchema, resetCoinSimCache } from "./adminCoinSim.js";

describe("coinSimQuerySchema", () => {
  const mint = "CoinSimMint1111111111111111111111111111111";
  it("reads knob:value pairs and refuses anything else", () => {
    expect(coinSimQuerySchema.parse({ mint, set: "simBag_web:12,devBuySupplyPct:5" }).set).toEqual({
      simBag_web: 12,
      devBuySupplyPct: 5,
    });
    expect(coinSimQuerySchema.parse({ mint }).set).toEqual({});
    expect(coinSimQuerySchema.safeParse({ mint, set: "simBag_web:x" }).success).toBe(false);
    expect(coinSimQuerySchema.safeParse({ mint, set: "simBag_slowHolder:1" }).success).toBe(false);
    expect(coinSimQuerySchema.safeParse({ mint: "nope", set: "" }).success).toBe(false);
  });
});

const ADMIN_WALLET = "CoinSimAdmin1111111111111111111111111111111";
const MINT = "CoinSimMint1111111111111111111111111111111";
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
      inputs: simInputsOf(mix, { devBuySupplyPct: rand() * 20 }),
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

describe.skipIf(!dbAvailable)("admin coin simulator", () => {
  const env: Env = dbAvailable
    ? { ...loadEnv(), ADMIN_WALLET_ADDRESSES: ADMIN_WALLET }
    : (undefined as never);
  let app: FastifyInstance;
  let cookie = "";
  let userId = "";
  const get = (url: string, c = cookie) =>
    app.inject({ method: "GET", url, cookies: c ? { [SESSION_COOKIE_NAME]: c } : {} });

  beforeAll(async () => {
    resetCoinSimCache();
    await prisma.coinSimModel.deleteMany({});
    userId = (await prisma.user.create({ data: { walletAddress: ADMIN_WALLET } })).id;
    cookie = await createSessionSigner(env.JWT_SECRET, env.SESSION_TTL_HOURS).sign({
      userId,
      walletAddress: ADMIN_WALLET,
    });
    app = await buildServer(env);
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    await app?.close();
    await prisma.token.deleteMany({ where: { mintAddress: MINT } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.coinSimModel.deleteMany({});
  });

  it("is for admins only, and says when no model is stored yet", async () => {
    expect((await get("/admin/coin-sim", "")).statusCode).toBe(401);
    const none = await get("/admin/coin-sim");
    expect(none.statusCode).toBe(200);
    expect(none.json()).toEqual({ model: null });
    expect((await get(`/admin/coin-sim/coin?mint=${MINT}`)).statusCode).toBe(503);
    expect((await get("/admin/coin-sim/generic")).statusCode).toBe(503);
  });

  it("reads a coin as it was and with its knobs moved, and refuses knobs outside their range", async () => {
    const { model, library } = await fitCoinSim(syntheticRows(600), new Date(T0 + 86_400_000));
    await storeCoinSim(model, library);

    const summary = (await get("/admin/coin-sim")).json();
    expect(summary.model.rows).toBe(600);
    expect(summary.knobs.find((k: { knob: string }) => k.knob === simBagInput("web")).hi).toBeGreaterThan(20);

    // The generic coin needs no mint: the median coin, and the same coin with its web bag raised.
    const generic = await get(`/admin/coin-sim/generic?set=${simBagInput("web")}:28`);
    expect(generic.statusCode).toBe(200);
    const g = generic.json();
    expect(g.coin).toBeUndefined();
    expect(
      g.knobs.find((k: { knob: string; mid: number; value: number }) => k.knob === simBagInput("web")).value,
    ).toBeCloseTo(summary.knobs.find((k: { knob: string }) => k.knob === simBagInput("web")).mid, 1);
    expect(g.bags.find((b: { group: string }) => b.group === "web").pct).toBe(28);
    expect(g.withKnobs.winPct).toBeGreaterThan(g.asIs.winPct);
    expect(g.withKnobs.lookalikes.paths).toHaveLength(150);
    expect((await get(`/admin/coin-sim/generic?set=${simBagInput("web")}:95`)).statusCode).toBe(400);

    expect((await get(`/admin/coin-sim/coin?mint=${MINT}`)).statusCode).toBe(404);
    const token = await prisma.token.create({ data: { mintAddress: MINT, symbol: "SIM" } });
    const anchorAt = new Date(T0 + 2 * 86_400_000);
    const features: Record<string, number> = {
      devBuySupplyPct: 5,
      mixBagLaunchSniperPct: 0,
      mixBagFastBotPct: 3,
      mixBagRegularPct: 2,
      mixBagQuickFlipperPct: 0,
      mixBagSingleShotPct: 0,
      mixBagLatecomerPct: 0,
      mixBagSlowHolderPct: 0,
      mixBagExitLiquidityPct: 0,
      mixBagThinPct: 1,
      mixBagNewWalletPct: 4,
      mixBagWebPct: 2,
      mixBagWebCreatorPct: 0,
      mixPageBuyers: 40,
      mixWebBuyers: 3,
      mixWebCount: 1,
      mixWebMaxWallets: 3,
      mixDevInWeb: 0,
      mixPageComplete: 1,
    };
    await prisma.candidateOutcome.create({
      data: {
        tokenId: token.id,
        anchorAt,
        anchorPriceUsd: 1,
        anchorMcapUsd: 20_000,
        features,
        sampleKind: "event",
        nextCheckAt: anchorAt,
        peak1hPriceUsd: 1,
        low1hPriceUsd: 1,
        lowBefore2xPriceUsd: 1,
        peak24hPriceUsd: 1,
      },
    });

    const res = await get(`/admin/coin-sim/coin?mint=${MINT}&set=${simBagInput("web")}:28`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.coin.mixSource).toBe("live");
    expect(body.coin.outcome).toBeNull();
    expect(body.settings).toEqual({ [simBagInput("web")]: 28 });
    expect(body.knobs.find((k: { knob: string }) => k.knob === simBagInput("web")).value).toBe(2);
    expect(body.withKnobs.winPct).toBeGreaterThan(body.asIs.winPct);
    expect(body.withKnobs.lookalikes.coins).toBe(150);
    expect(body.withKnobs.lookalikes.paths).toHaveLength(150);
    expect(body.withKnobs.lookalikes.band).toHaveLength(SIM_PATH_POINTS);
    expect(body.withKnobs.lookalikes.traded).toHaveLength(BUYER_GROUPS.length);
    expect(body.asIs.lookalikes.band).toHaveLength(SIM_PATH_POINTS);

    const refused = await get(`/admin/coin-sim/coin?mint=${MINT}&set=${simBagInput("web")}:95`);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/outside the supported range/);
    expect(refused.json().range.hi).toBeLessThan(95);
    expect((await get(`/admin/coin-sim/coin?mint=${MINT}&set=simBag_latecomer:1`)).statusCode).toBe(400);
  }, 60_000);
});
