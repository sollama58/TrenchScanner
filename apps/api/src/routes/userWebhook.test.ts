// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { AccessSource } from "@prisma/client";
import { loadEnv, prisma, type Env } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSessionSigner, SESSION_COOKIE_NAME } from "../auth/session.js";
import { buildServer } from "../server.js";
import { pauseRemovedPartnerWebhooks } from "./statsWebhook.js";

// A subscriber's own alert webhook (Agentic Trading phase 3, 2026-12-09): Settings sets it with the
// session, paid access only, one per user, the secret shown once.

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `uwh${Date.now().toString(36)}`;
const URL_OK = "https://hooks.example.com/agent";

describe.skipIf(!dbAvailable)("Settings > Webhook", () => {
  let app: FastifyInstance;
  const env: Env = loadEnv();
  let paid = "";
  let free = "";
  let paidUserId = "";

  async function sessionFor(suffix: string, withSubscription: boolean) {
    const user = await prisma.user.create({ data: { walletAddress: `${TAG}-${suffix}` } });
    if (withSubscription) {
      await prisma.subscription.create({
        data: { userId: user.id, expiresAt: new Date(Date.now() + 86_400_000), source: AccessSource.BURN },
      });
    }
    const cookie = await createSessionSigner(env.JWT_SECRET, env.SESSION_TTL_HOURS).sign({
      userId: user.id,
      walletAddress: user.walletAddress,
    });
    return { cookie: `${SESSION_COOKIE_NAME}=${cookie}`, id: user.id };
  }

  const call = (method: "GET" | "PUT" | "POST" | "DELETE", url: string, cookie: string, body?: unknown) =>
    app.inject({
      method,
      url: `/settings/webhook${url}`,
      headers: { cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });

  beforeAll(async () => {
    app = await buildServer(env);
    await app.ready();
    const p = await sessionFor("paid", true);
    paid = p.cookie;
    paidUserId = p.id;
    free = (await sessionFor("free", false)).cookie;
  });

  afterAll(async () => {
    await app?.close();
    if (!dbAvailable) return;
    await prisma.user.deleteMany({ where: { walletAddress: { startsWith: TAG } } });
  }, 30_000);

  it("needs a session", async () => {
    const res = await app.inject({ method: "GET", url: "/settings/webhook" });
    expect(res.statusCode).toBe(401);
  });

  it("refuses an account without paid access", async () => {
    const res = await call("PUT", "/", free, { url: URL_OK });
    expect(res.statusCode).toBe(403);
  });

  it("refuses an address the dispatcher would never send to", async () => {
    for (const url of [
      "http://hooks.example.com/x",
      "https://127.0.0.1/x",
      "https://hooks.example.com:8443/x",
    ]) {
      const res = await call("PUT", "/", paid, { url });
      expect(res.statusCode, url).toBe(400);
    }
  });

  it("makes one webhook per user, shows the secret once, tests, rotates and deletes it", async () => {
    const made = await call("PUT", "/", paid, { url: URL_OK });
    expect(made.statusCode).toBe(201);
    const body = made.json() as { secret: string; webhook: { url: string; enabled: boolean } };
    expect(body.secret.length).toBeGreaterThan(20);
    expect(body.webhook).toMatchObject({ url: URL_OK, enabled: true });

    const read = await call("GET", "/", paid);
    expect(JSON.stringify(read.json())).not.toContain(body.secret);
    const row = await prisma.partnerWebhook.findUniqueOrThrow({ where: { userId: paidUserId } });
    expect(row.partner).toBe(`user:${paidUserId}`);

    const changed = await call("PUT", "/", paid, { url: "https://hooks.example.com/other" });
    expect(changed.statusCode).toBe(200);
    expect(await prisma.partnerWebhook.count({ where: { userId: paidUserId } })).toBe(1);

    expect((await call("POST", "/test", paid)).statusCode).toBe(202);
    const deliveries = await call("GET", "/deliveries?limit=5", paid);
    expect((deliveries.json() as { deliveries: { event: string }[] }).deliveries[0]?.event).toBe("ping");

    const rotated = await call("POST", "/rotate-secret", paid);
    expect((rotated.json() as { secret: string }).secret).not.toBe(body.secret);

    // A partner cleanup at the API's start leaves subscribers' webhooks alone.
    await pauseRemovedPartnerWebhooks({ ...env, STATS_PARTNER_TOKENS: "" });
    expect(await prisma.partnerWebhook.findUniqueOrThrow({ where: { userId: paidUserId } })).toMatchObject({
      enabled: true,
    });

    expect((await call("DELETE", "/", paid)).json()).toEqual({ deleted: true });
    expect((await call("GET", "/", paid)).json()).toMatchObject({ webhook: null });
  });

  it("lets a paused webhook be turned off without paid access, not back on", async () => {
    const owner = await sessionFor("lapsed", true);
    expect((await call("PUT", "/", owner.cookie, { url: URL_OK })).statusCode).toBe(201);
    await prisma.subscription.deleteMany({ where: { userId: owner.id } });
    await prisma.partnerWebhook.update({
      where: { userId: owner.id },
      data: { enabled: false, pausedReason: "no_access" },
    });
    expect((await call("PUT", "/", owner.cookie, { url: URL_OK, enabled: true })).statusCode).toBe(403);
    expect((await call("PUT", "/", owner.cookie, { url: URL_OK, enabled: false })).statusCode).toBe(200);
  });
});
