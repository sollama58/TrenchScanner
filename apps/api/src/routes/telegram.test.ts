// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma, loadEnv, webhookSecret, issueTelegramLinkCode, hashTelegramCode } from "@trenchscanner/core";
import { buildServer } from "../server.js";
import { createSessionSigner, SESSION_COOKIE_NAME } from "../auth/session.js";
import { BadSecretLog, secretMatches } from "./telegram.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `tgroute-test-${Date.now()}`;
const TOKEN = "123456:TEST-token-never-real";

describe("secretMatches", () => {
  it("compares the header against the derived secret", () => {
    const secret = webhookSecret(TOKEN);
    expect(secretMatches(secret, secret)).toBe(true);
    expect(secretMatches([secret], secret)).toBe(true);
    expect(secretMatches(secret.slice(1), secret)).toBe(false);
    expect(secretMatches(undefined, secret)).toBe(false);
    expect(secretMatches(secret, "")).toBe(false);
  });
});

describe.skipIf(!dbAvailable)("telegram routes", () => {
  const env = loadEnv();
  const signer = createSessionSigner(env.JWT_SECRET, env.SESSION_TTL_HOURS);
  let app: FastifyInstance;
  let off: FastifyInstance;
  let userId = "";
  let cookie = "";

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { walletAddress: `${TAG}-wallet` } })).id;
    cookie = await signer.sign({ userId, walletAddress: `${TAG}-wallet`, sessionVersion: 0 });
    // No TELEGRAM_WEBHOOK_URL: a test server must never call Telegram on listen (it never listens anyway).
    app = await buildServer({ ...env, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_URL: "" });
    off = await buildServer({ ...env, TELEGRAM_BOT_TOKEN: "" });
  });
  afterAll(async () => {
    await app?.close();
    await off?.close();
    if (dbAvailable) await prisma.user.deleteMany({ where: { walletAddress: { startsWith: TAG } } });
  });

  // A getter: the cookie is signed in beforeAll, after this block is evaluated.
  const auth = () => ({ cookies: { [SESSION_COOKIE_NAME]: cookie } });

  it("is inert without a token: the webhook does not exist and the card says so", async () => {
    const hook = await off.inject({ method: "POST", url: "/telegram/webhook", payload: { update_id: 1 } });
    expect(hook.statusCode).toBe(404);
    const state = await off.inject({ method: "GET", url: "/telegram", ...auth() });
    expect(state.statusCode).toBe(200);
    expect(state.json()).toMatchObject({ configured: false, botUsername: null, chats: [] });
    const code = await off.inject({ method: "POST", url: "/telegram/link/code", ...auth() });
    expect(code.statusCode).toBe(503);
  });

  it("needs a session for the account routes", async () => {
    expect((await app.inject({ method: "GET", url: "/telegram" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/telegram/link/code" })).statusCode).toBe(401);
  });

  it("refuses webhook calls without the secret, and accepts one with it", async () => {
    const bad = await app.inject({ method: "POST", url: "/telegram/webhook", payload: { update_id: 1 } });
    expect(bad.statusCode).toBe(401);
    const good = await app.inject({
      method: "POST",
      url: "/telegram/webhook",
      headers: { "x-telegram-bot-api-secret-token": webhookSecret(TOKEN) },
      // A message with no command: handled as "ignored", still 200 so Telegram doesn't retry.
      payload: {
        update_id: 1,
        message: { message_id: 1, chat: { id: 1, type: "private" }, date: 0, text: "gm" },
      },
    });
    expect(good.statusCode).toBe(200);
    expect(good.json()).toEqual({ ok: true });
    // Garbage with the right secret is also swallowed.
    const junk = await app.inject({
      method: "POST",
      url: "/telegram/webhook",
      headers: { "x-telegram-bot-api-secret-token": webhookSecret(TOKEN) },
      payload: { nope: true },
    });
    expect(junk.statusCode).toBe(200);
  });

  it("checks the webhook secret before reading the body", async () => {
    // Over the API's 64KB body cap but under the webhook's own 1MB: with the secret missing it is
    // refused as unauthorized, not read and then refused.
    const big = { update_id: 1, pad: "x".repeat(100_000) };
    const bad = await app.inject({ method: "POST", url: "/telegram/webhook", payload: big });
    expect(bad.statusCode).toBe(401);
    const good = await app.inject({
      method: "POST",
      url: "/telegram/webhook",
      headers: { "x-telegram-bot-api-secret-token": webhookSecret(TOKEN) },
      payload: big,
    });
    expect(good.statusCode).toBe(200);
  });

  it("lists, adjusts and unlinks only the caller's chats", async () => {
    const mine = await prisma.telegramChat.create({
      data: {
        chatId: BigInt(-4_000_000_000_000 - Math.floor(Math.random() * 1e6)),
        kind: "supergroup",
        title: "Mine",
        userId,
      },
    });
    const other = (await prisma.user.create({ data: { walletAddress: `${TAG}-other` } })).id;
    const theirs = await prisma.telegramChat.create({
      data: {
        chatId: BigInt(-5_000_000_000_000 - Math.floor(Math.random() * 1e6)),
        kind: "private",
        userId: other,
      },
    });

    const list = await app.inject({ method: "GET", url: "/telegram", ...auth() });
    expect(list.json().chats.map((c: { id: string }) => c.id)).toEqual([mine.id]);
    expect(list.json().chats[0]).not.toHaveProperty("chatId");

    const patched = await app.inject({
      method: "PATCH",
      url: `/telegram/chats/${mine.id}`,
      payload: { modelCalls: false },
      ...auth(),
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().chat).toMatchObject({ id: mine.id, modelCalls: false, filterMatches: true });
    const parts = await app.inject({
      method: "PATCH",
      url: `/telegram/chats/${mine.id}`,
      ...auth(),
      payload: { hidden: ["reasons", "links", "reasons"] },
    });
    expect(parts.statusCode).toBe(200);
    expect(parts.json().chat.hidden).toEqual(["reasons", "links"]);
    // Resuming a paused chat moves its cursor to now, so the pause is not replayed.
    const stale = new Date(Date.now() - 10 * 60_000);
    await prisma.telegramChat.update({
      where: { id: mine.id },
      data: { enabled: false, sentThrough: stale },
    });
    const resumed = await app.inject({
      method: "PATCH",
      url: `/telegram/chats/${mine.id}`,
      ...auth(),
      payload: { enabled: true },
    });
    expect(resumed.json().chat.enabled).toBe(true);
    const cursor = (await prisma.telegramChat.findUnique({ where: { id: mine.id } }))!.sentThrough;
    expect(cursor.getTime()).toBeGreaterThan(Date.now() - 60_000);
    const badPart = await app.inject({
      method: "PATCH",
      url: `/telegram/chats/${mine.id}`,
      ...auth(),
      payload: { hidden: ["everything"] },
    });
    expect(badPart.statusCode).toBe(400);
    expect(
      (await app.inject({ method: "PATCH", url: `/telegram/chats/${mine.id}`, payload: {}, ...auth() }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/telegram/chats/${mine.id}`,
          payload: { chatId: 1 },
          ...auth(),
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/telegram/chats/${theirs.id}`,
          payload: { enabled: false },
          ...auth(),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "DELETE", url: `/telegram/chats/${theirs.id}`, ...auth() })).statusCode,
    ).toBe(404);
    expect((await prisma.telegramChat.findUnique({ where: { id: theirs.id } }))?.enabled).toBe(true);

    expect(
      (await app.inject({ method: "DELETE", url: `/telegram/chats/${mine.id}`, ...auth() })).statusCode,
    ).toBe(200);
    expect((await prisma.telegramChat.findUnique({ where: { id: mine.id } }))?.revokedAt).not.toBeNull();
    expect((await app.inject({ method: "GET", url: "/telegram", ...auth() })).json().chats).toEqual([]);
  });

  it("keeps Telegram on the Live Feed's models until it gets its own", async () => {
    const get = async () => (await app.inject({ method: "GET", url: "/telegram", ...auth() })).json().models;
    expect(await get()).toEqual({ sameAsFeed: true, models: [], highConvictionOnly: false });
    // The feed has hand picks: turning "same as feed" off starts Telegram from them.
    await prisma.user.update({
      where: { id: userId },
      data: { followBestModel: false, feedModels: ["rules"], curatedModel: "rules" },
    });
    const put = (payload: object) =>
      app.inject({ method: "PUT", url: "/telegram/models", payload, ...auth() });
    const off = await put({ sameAsFeed: false });
    expect(off.statusCode).toBe(200);
    expect(off.json().models).toEqual({ sameAsFeed: false, models: ["rules"], highConvictionOnly: false });
    // Clearing the picks follows the top models; the feed's own picks are untouched.
    expect((await put({ models: null })).json().models).toEqual({
      sameAsFeed: false,
      models: [],
      highConvictionOnly: false,
    });
    expect((await prisma.user.findUnique({ where: { id: userId } }))?.feedModels).toEqual(["rules"]);
    expect((await put({ models: ["no-such-model"] })).statusCode).toBe(400);
    expect((await put({})).statusCode).toBe(400);
    expect((await put({ sameAsFeed: true })).json().models.sameAsFeed).toBe(true);
    expect(await get()).toEqual({ sameAsFeed: true, models: [], highConvictionOnly: false });
    // High-conviction only is its own switch, kept apart from the model choice.
    expect((await put({ highConvictionOnly: true })).json().models).toEqual({
      sameAsFeed: true,
      models: [],
      highConvictionOnly: true,
    });
    expect((await put({ highConvictionOnly: false })).json().models.highConvictionOnly).toBe(false);
    expect(
      (await app.inject({ method: "PUT", url: "/telegram/models", payload: { sameAsFeed: false } }))
        .statusCode,
    ).toBe(401);
  });

  it("issues codes for the session's own account only", async () => {
    // The bot lookup needs Telegram; a code already minted shows the row shape without it.
    const { code } = await issueTelegramLinkCode(userId);
    const row = await prisma.telegramLinkCode.findUnique({ where: { codeHash: hashTelegramCode(code) } });
    expect(row?.userId).toBe(userId);
  });

  it("says whether the caller's own code was used", async () => {
    const { id } = await issueTelegramLinkCode(userId);
    const ask = () => app.inject({ method: "GET", url: `/telegram/link/code/${id}`, ...auth() });
    expect((await ask()).json()).toEqual({ claimed: false });
    await prisma.telegramLinkCode.update({ where: { id }, data: { claimedAt: new Date() } });
    expect((await ask()).json()).toEqual({ claimed: true });
    const other = (await prisma.user.create({ data: { walletAddress: `${TAG}-coder` } })).id;
    const theirs = await issueTelegramLinkCode(other);
    expect(
      (await app.inject({ method: "GET", url: `/telegram/link/code/${theirs.id}`, ...auth() })).statusCode,
    ).toBe(404);
  });
});

describe("BadSecretLog", () => {
  it("lets one line through a minute and counts the calls it held back into the next", () => {
    const log = new BadSecretLog(60_000);
    expect(log.take(0)).toBe(0);
    expect(log.take(1_000)).toBeNull();
    expect(log.take(59_999)).toBeNull();
    expect(log.take(60_000)).toBe(2);
    expect(log.take(60_001)).toBeNull();
  });
});
