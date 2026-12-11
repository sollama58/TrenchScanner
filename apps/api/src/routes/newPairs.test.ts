// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadEnv, prisma, type Env } from "@trenchscanner/core";
import { buildServer } from "../server.js";
import { createSessionSigner, SESSION_COOKIE_NAME } from "../auth/session.js";

const ADMIN_WALLET = "NewPairsAdmin111111111111111111111111111111";
const READER_WALLET = "NewPairsReader11111111111111111111111111111";
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `newpairs-test-${Date.now()}`;
const MINT = "8RwatZUYnjbJrTkty9AFa9QNEsyNajUYtA5uKksgeUzK";

describe.skipIf(!dbAvailable)("New Pairs routes", () => {
  const apps: Record<"on", FastifyInstance | null> = { on: null };
  const cookies = { admin: "", reader: "" };
  let savedSettings: Awaited<ReturnType<typeof prisma.newPairSettings.findMany>> = [];

  beforeAll(async () => {
    const base = loadEnv();
    const on: Env = { ...base, ADMIN_WALLET_ADDRESSES: ADMIN_WALLET };
    apps.on = await buildServer(on);
    const signer = createSessionSigner(on.JWT_SECRET, on.SESSION_TTL_HOURS);
    const admin = await prisma.user.create({ data: { walletAddress: `${TAG}-admin` } });
    const reader = await prisma.user.create({ data: { walletAddress: `${TAG}-reader` } });
    cookies.admin = await signer.sign({ userId: admin.id, walletAddress: ADMIN_WALLET });
    cookies.reader = await signer.sign({ userId: reader.id, walletAddress: READER_WALLET });
    savedSettings = await prisma.newPairSettings.findMany();
    await prisma.newPairToken.deleteMany({ where: { mint: MINT } });
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    await prisma.newPairToken.deleteMany({ where: { mint: MINT } });
    await prisma.newPairSettings.deleteMany({});
    for (const s of savedSettings) await prisma.newPairSettings.create({ data: s });
    await prisma.user.deleteMany({ where: { walletAddress: { startsWith: TAG } } });
    await apps.on?.close();
  });

  const as = (who: "admin" | "reader") => ({ [SESSION_COOKIE_NAME]: cookies[who] });

  it("needs a signed-in user", async () => {
    expect((await apps.on!.inject({ method: "GET", url: "/new-pairs" })).statusCode).toBe(401);
  });

  it("lists for any signed-in user, free, and checks the window and the mint", async () => {
    const list = await apps.on!.inject({ method: "GET", url: "/new-pairs?window=3d", cookies: as("reader") });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ window: "3d", view: "score", tokens: expect.any(Array) });
    const base = await apps.on!.inject({
      method: "GET",
      url: "/new-pairs?window=7d&view=base",
      cookies: as("reader"),
    });
    expect(base.statusCode).toBe(200);
    expect(base.json()).toMatchObject({
      view: "base",
      stages: {
        basing: expect.any(Number),
        coiled: expect.any(Number),
        breaking: expect.any(Number),
        ran: expect.any(Number),
      },
    });
    expect(
      (await apps.on!.inject({ method: "GET", url: "/new-pairs?view=hot", cookies: as("reader") }))
        .statusCode,
    ).toBe(400);
    expect(
      (await apps.on!.inject({ method: "GET", url: "/new-pairs?window=1y", cookies: as("reader") }))
        .statusCode,
    ).toBe(400);
    expect(
      (await apps.on!.inject({ method: "GET", url: "/new-pairs/nope", cookies: as("reader") })).statusCode,
    ).toBe(400);
    expect(
      (await apps.on!.inject({ method: "GET", url: `/new-pairs/${MINT}`, cookies: as("reader") })).statusCode,
    ).toBe(404);
  });

  it("keeps the admin routes to admins", async () => {
    expect(
      (await apps.on!.inject({ method: "GET", url: "/admin/new-pairs", cookies: as("reader") })).statusCode,
    ).toBe(403);
    const preview = await apps.on!.inject({ method: "GET", url: "/admin/new-pairs", cookies: as("admin") });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ detectors: expect.any(Array) });
  });

  it("saves settings, refuses out-of-range values, and applies the blocklist at once", async () => {
    await prisma.newPairToken.create({
      data: {
        mint: MINT,
        detector: "pumpfun",
        graduatedSource: "onchain:pumpfun",
        name: "United States Oil Venutres",
        graduatedAt: new Date(),
        status: "active",
        score: 50,
      },
    });
    const bad = await apps.on!.inject({
      method: "PUT",
      url: "/admin/new-pairs/settings",
      cookies: as("admin"),
      payload: { shortlistSize: 5 },
    });
    expect(bad.statusCode).toBe(400);
    const saved = await apps.on!.inject({
      method: "PUT",
      url: "/admin/new-pairs/settings",
      cookies: as("admin"),
      payload: { blockedNames: ["united states oil venutres", "UOX"] },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      blockedNames: ["united states oil venutres", "UOX"],
      applied: { blocked: 1 },
    });
    expect((await prisma.newPairToken.findUniqueOrThrow({ where: { mint: MINT } })).unlistedReason).toBe(
      "blocked_name",
    );

    const hide = await apps.on!.inject({
      method: "PUT",
      url: `/admin/new-pairs/${MINT}/hidden`,
      cookies: as("admin"),
      payload: { hidden: true },
    });
    expect(hide.statusCode).toBe(200);
    expect((await prisma.newPairToken.findUniqueOrThrow({ where: { mint: MINT } })).hidden).toBe(true);
  });
});
