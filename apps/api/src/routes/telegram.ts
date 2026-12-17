import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  ALERT_LINKS,
  ALERT_PARTS,
  MAX_MCAP_FLOOR,
  TELEGRAM_LINK_CODE_TTL_MS,
  alertParts,
  alertStyle,
  HoldRecordingTelegramApi,
  adminWalletSet,
  dashboardUrl,
  formatTestMessage,
  handleTelegramUpdate,
  issueTelegramLinkCode,
  telegramConfigured,
  webhookSecret,
  prisma,
  type Env,
  type TelegramUpdate,
} from "@trenchscanner/core";
import { clientIp } from "../clientIp.js";
import { contestState, resolveFeedModels, SAVED_FEED_SELECT, toSavedFeed } from "../contest.js";
import type { OnDemandLiveRefresher } from "../liveRefresh.js";
import { createTelegramBoards } from "../telegramBoards.js";

/**
 * Telegram alerts, the dashboard half: mint a one-time link code for the signed-in account, list
 * and adjust the chats linked to it, and receive the bot's updates from Telegram (the webhook).
 * The sending happens in the worker (telegram-dispatch, packages/core/src/telegram/dispatch.ts).
 *
 * Inert without TELEGRAM_BOT_TOKEN: GET / says so, the code route answers 503 and the webhook 404.
 */

/** Minting a code writes a row; nobody legitimate needs more than a few a minute. */
const LINK_ROUTE_RATE_LIMIT = { max: 20, timeWindow: "1 minute" };
/** A test message costs a Telegram call per press. */
const TEST_ROUTE_RATE_LIMIT = { max: 6, timeWindow: "1 minute" };
/**
 * Telegram delivers every update from a handful of IPs, so this is in effect the bot's whole
 * inbound budget: at 1,200 a minute one busy group (an admin bot sees every message) could fill it,
 * and the 429s made Telegram back off the one webhook queue every chat shares. The secret is
 * checked before the body is read, so a caller without it costs next to nothing.
 */
const WEBHOOK_RATE_LIMIT = { max: 12_000, timeWindow: "1 minute" };
/** An update is a few KB; Fastify's 1MB default, above the API's own 64KB, so none is ever cut. */
const WEBHOOK_BODY_LIMIT = 1024 * 1024;

const CHAT_SELECT = {
  id: true,
  kind: true,
  title: true,
  linkedByName: true,
  filterMatches: true,
  modelCalls: true,
  enabled: true,
  hidden: true,
  layout: true,
  links: true,
  alertsMinMcapUsd: true,
  lastSentAt: true,
  lastError: true,
  createdAt: true,
} as const;

/** Which models' calls go to this account's chats (curation/feedModels.ts resolveTelegramModels). */
const TELEGRAM_MODELS_SELECT = {
  telegramSameAsFeed: true,
  telegramModels: true,
  telegramHighConvictionOnly: true,
} as const;

function toTelegramModels(
  user: { telegramSameAsFeed: boolean; telegramModels: string[]; telegramHighConvictionOnly: boolean } | null,
) {
  return {
    sameAsFeed: user?.telegramSameAsFeed ?? true,
    models: user?.telegramModels ?? [],
    highConvictionOnly: user?.telegramHighConvictionOnly ?? false,
  };
}

/** Constant-time compare of the webhook's secret header, as routes/stats.ts does for its bearer. */
export function secretMatches(header: string | string[] | undefined, secret: string): boolean {
  const given = Array.isArray(header) ? header[0] : header;
  if (!given || !secret) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

/**
 * Lets one "bad secret" warning through a minute and counts the rest into it. The webhook's limit
 * is sized for Telegram's own few addresses (WEBHOOK_RATE_LIMIT), so a caller without the secret
 * could write 12,000 warn lines a minute from one address (endpoint audit 2026-12-17).
 */
export class BadSecretLog {
  private lastAt = -Infinity;
  private held = 0;

  constructor(private readonly everyMs = 60_000) {}

  /** null while held back; otherwise how many calls were held back since the last line. */
  take(now: number): number | null {
    if (now - this.lastAt < this.everyMs) {
      this.held += 1;
      return null;
    }
    const held = this.held;
    this.lastAt = now;
    this.held = 0;
    return held;
  }
}

export async function registerTelegramRoutes(
  app: FastifyInstance,
  { env, liveRefresher }: { env: Env; liveRefresher?: OnDemandLiveRefresher },
) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const configured = telegramConfigured(token);
  // A 429 on any reply or edit here is kept on the chat's row, so the worker's alerts and the next
  // press wait out the same flood wait instead of stretching it (packages/core/src/telegram/hold.ts).
  const api = configured ? new HoldRecordingTelegramApi(token) : null;
  const secret = configured ? webhookSecret(token) : "";
  const badSecretLog = new BadSecretLog();
  // A Refresh press under an alert waits briefly for a fresh DexScreener reading (free, under the
  // same call budget as the dashboard's live tick) before reading the database.
  const boards = createTelegramBoards(Date.now, { liveRefresher });
  // /alerts and /trenchboard answer only for a chat whose owner still has access, by the same
  // rule the worker applies before sending it alerts.
  const admins = adminWalletSet(env);

  // The bot's @username, for the t.me links. Asked once and kept; asked again on the next
  // request if Telegram was unreachable the first time.
  let botUsername: string | null = null;
  let lookingUp: Promise<string | null> | null = null;
  const lookupBot = (): Promise<string | null> => {
    if (botUsername) return Promise.resolve(botUsername);
    if (!api) return Promise.resolve(null);
    if (!lookingUp) {
      lookingUp = api
        .getMe()
        .then((me) => {
          if (me.ok && me.result.username) botUsername = me.result.username;
          return botUsername;
        })
        .finally(() => {
          lookingUp = null;
        });
    }
    return lookingUp;
  };

  /** What the Filters tab shows: whether the bot exists, and this account's chats. */
  app.get("/", { preHandler: app.authenticate }, async (request) => {
    const [bot, chats, user] = await Promise.all([
      lookupBot(),
      prisma.telegramChat.findMany({
        where: { userId: request.user!.userId, revokedAt: null },
        orderBy: { createdAt: "asc" },
        select: CHAT_SELECT,
      }),
      prisma.user.findUnique({ where: { id: request.user!.userId }, select: TELEGRAM_MODELS_SELECT }),
    ]);
    return {
      configured,
      botUsername: bot,
      chats,
      models: toTelegramModels(user),
      linkTtlMs: TELEGRAM_LINK_CODE_TTL_MS,
    };
  });

  /**
   * Mint a code. The user id comes from the session, never the body, so an account can only ever
   * mint codes for itself. The raw code is returned exactly once, here, inside the two deep links.
   */
  app.post(
    "/link/code",
    { preHandler: app.authenticate, config: { rateLimit: LINK_ROUTE_RATE_LIMIT } },
    async (request, reply) => {
      if (!api) return reply.code(503).send({ error: "telegram_not_configured" });
      const bot = await lookupBot();
      if (!bot) return reply.code(503).send({ error: "telegram_unreachable" });
      const { id, code, expiresAt } = await issueTelegramLinkCode(request.user!.userId);
      request.log.info({ userId: request.user!.userId }, "issued a telegram link code");
      return {
        codeId: id,
        code,
        expiresAt: expiresAt.toISOString(),
        ttlMs: TELEGRAM_LINK_CODE_TTL_MS,
        privateUrl: `https://t.me/${bot}?start=${code}`,
        groupUrl: `https://t.me/${bot}?startgroup=${code}`,
      };
    },
  );

  /**
   * Whether a code this account minted has been used. The card waiting on it needs this for a
   * chat that was already listed (paused, or linked again): redeeming it keeps the chat's id.
   */
  app.get("/link/code/:id", { preHandler: app.authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = await prisma.telegramLinkCode.findFirst({
      where: { id, userId: request.user!.userId },
      select: { claimedAt: true },
    });
    if (!row) return reply.code(404).send({ error: "not_found" });
    return { claimed: row.claimedAt !== null };
  });

  const patchSchema = z
    .object({
      filterMatches: z.boolean(),
      modelCalls: z.boolean(),
      enabled: z.boolean(),
      /** The parts of the card switched off (ALERT_PARTS); [] shows everything. */
      hidden: z.array(z.enum(ALERT_PARTS)).max(ALERT_PARTS.length),
      /** "full" or "compact", as /settings sets it in the chat. */
      layout: z.enum(["full", "compact"]),
      /** The trade and chart links each alert carries (ALERT_LINKS). */
      links: z.array(z.enum(ALERT_LINKS)).max(ALERT_LINKS.length),
      /** /alerts leaves out alerts under this market cap, in USD; 0 lists them all. */
      alertsMinMcapUsd: z.number().min(0).max(MAX_MCAP_FLOOR),
    })
    .partial()
    .strict()
    .refine((v) => Object.keys(v).length > 0, "nothing to change");

  /** Which alerts a chat gets, what they include, or pause it. Scoped to the caller's chats by the where clause. */
  app.patch("/chats/:id", { preHandler: app.authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = patchSchema.safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    if (parsed.data.enabled === true) {
      // Resuming starts from now, as linking does: what was raised while paused is not replayed.
      await prisma.telegramChat.updateMany({
        where: { id, userId: request.user!.userId, revokedAt: null, enabled: false },
        data: { sentThrough: new Date() },
      });
    }
    const updated = await prisma.telegramChat.updateMany({
      where: { id, userId: request.user!.userId, revokedAt: null },
      data: {
        ...parsed.data,
        ...(parsed.data.hidden ? { hidden: [...new Set(parsed.data.hidden)] } : {}),
        ...(parsed.data.links ? { links: ALERT_LINKS.filter((l) => parsed.data.links!.includes(l)) } : {}),
        ...(parsed.data.enabled === true ? { failures: 0, lastError: null } : {}),
      },
    });
    if (updated.count === 0) return reply.code(404).send({ error: "not_found" });
    const chat = await prisma.telegramChat.findUnique({ where: { id }, select: CHAT_SELECT });
    return { chat };
  });

  const modelsSchema = z
    .object({
      /** Telegram carries the Live Feed's models; false = the picks below. */
      sameAsFeed: z.boolean(),
      /** Telegram's own picks; null or [] = follow the top models. */
      models: z.array(z.string().min(1).max(64)).max(64).nullable(),
      /** Only the high-conviction tier's calls, from any model, in place of the models above. */
      highConvictionOnly: z.boolean(),
    })
    .partial()
    .strict()
    .refine((v) => Object.keys(v).length > 0, "nothing to change");

  /**
   * Which models' calls go to this account's Telegram chats: the same as the Live Feed (the
   * default), or a list of their own. Turning "same as feed" off with no picks yet starts from the
   * feed's own hand picks, so nothing changes until a box is ticked.
   */
  app.put("/models", { preHandler: app.authenticate }, async (request, reply) => {
    const parsed = modelsSchema.safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "invalid request" });
    const { sameAsFeed, models, highConvictionOnly } = parsed.data;
    const state = await contestState(env);
    const data: {
      telegramSameAsFeed?: boolean;
      telegramModels?: string[];
      telegramHighConvictionOnly?: boolean;
    } = {};
    if (highConvictionOnly !== undefined) data.telegramHighConvictionOnly = highConvictionOnly;
    if (models !== undefined) {
      const wanted = new Set(models ?? []);
      if ([...wanted].some((id) => !state.roster.some((c) => c.id === id))) {
        return reply.code(400).send({ error: "unknown model" });
      }
      // Roster order, as the feed stores its picks.
      data.telegramModels = state.roster.filter((c) => wanted.has(c.id)).map((c) => c.id);
    }
    if (sameAsFeed !== undefined) data.telegramSameAsFeed = sameAsFeed;
    const userId = request.user!.userId;
    const user = await prisma.$transaction(async (tx) => {
      if (sameAsFeed === false && models === undefined) {
        // Read under the row lock, so a concurrent save of the picks isn't overwritten by the seed.
        const rows = await tx.$queryRaw<{ telegramModels: string[] }[]>`
          SELECT "telegramModels" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
        const feed = await tx.user.findUnique({ where: { id: userId }, select: SAVED_FEED_SELECT });
        if (rows.length > 0 && rows[0]!.telegramModels.length === 0 && feed) {
          const resolved = resolveFeedModels(state, toSavedFeed(feed));
          if (!resolved.followsDefault) data.telegramModels = resolved.models;
        }
      }
      return tx.user.update({ where: { id: userId }, data, select: TELEGRAM_MODELS_SELECT });
    });
    request.log.info({ userId, sameAsFeed: user.telegramSameAsFeed }, "changed telegram models");
    return { models: toTelegramModels(user) };
  });

  /** Unlink a chat. The bot is told, so the people there know why it went quiet. */
  app.delete("/chats/:id", { preHandler: app.authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = await prisma.telegramChat.findFirst({
      where: { id, userId: request.user!.userId, revokedAt: null },
      select: { chatId: true },
    });
    if (!row) return reply.code(404).send({ error: "not_found" });
    await prisma.telegramChat.updateMany({
      where: { id, userId: request.user!.userId, revokedAt: null },
      data: { revokedAt: new Date(), lastError: null },
    });
    request.log.info({ userId: request.user!.userId, chat: id }, "unlinked a telegram chat");
    if (api) {
      void api.sendMessage(
        row.chatId,
        "This chat was unlinked from TrenchScanner. Link it again any time from the Filters tab.",
        { silent: true },
      );
    }
    return { ok: true };
  });

  /** A sample alert to the chat, so the person can see it arrive. */
  app.post(
    "/chats/:id/test",
    { preHandler: app.authenticate, config: { rateLimit: TEST_ROUTE_RATE_LIMIT } },
    async (request, reply) => {
      if (!api) return reply.code(503).send({ error: "telegram_not_configured" });
      const { id } = request.params as { id: string };
      const row = await prisma.telegramChat.findFirst({
        where: { id, userId: request.user!.userId, revokedAt: null },
        select: { chatId: true, hidden: true, layout: true, links: true },
      });
      if (!row) return reply.code(404).send({ error: "not_found" });
      const result = await api.sendAlert(
        row.chatId,
        formatTestMessage({ dashboardUrl: dashboardUrl(env) }, alertParts(row.hidden), alertStyle(row)),
      );
      if (!result.ok) {
        await prisma.telegramChat.updateMany({
          where: { id },
          data: { lastError: `${result.code}: ${result.description}`.slice(0, 300) },
        });
        return reply.code(502).send({ error: "telegram_refused", description: result.description });
      }
      await prisma.telegramChat.updateMany({ where: { id }, data: { lastError: null } });
      return { ok: true };
    },
  );

  /**
   * Telegram's webhook. Unauthenticated by nature; the secret header set at setWebhook time is
   * the credential, and without the bot configured the route doesn't exist. Always 200 once the
   * secret checks out: a non-2xx makes Telegram re-deliver the same update, and every handler
   * here is already safe to run once.
   */
  async function guard(request: FastifyRequest, reply: FastifyReply) {
    if (!configured) return reply.code(404).send({ error: "not_found" });
    if (!secretMatches(request.headers["x-telegram-bot-api-secret-token"], secret)) {
      const heldBack = badSecretLog.take(Date.now());
      if (heldBack !== null) {
        request.log.warn({ ip: clientIp(request), heldBack }, "telegram webhook call with a bad secret");
      }
      return reply.code(401).send({ error: "unauthorized" });
    }
  }
  // onRequest, not preHandler: the secret is checked before the body is read, so a caller without
  // it can't make the API download and parse a body first.
  app.post(
    "/webhook",
    { onRequest: guard, bodyLimit: WEBHOOK_BODY_LIMIT, config: { rateLimit: WEBHOOK_RATE_LIMIT } },
    async (request) => {
      const update = request.body as TelegramUpdate | null;
      if (!update || typeof update !== "object" || typeof update.update_id !== "number") return { ok: true };
      try {
        const outcome = await handleTelegramUpdate(api!, update, {
          botUsername: lookupBot,
          boards,
          links: { dashboardUrl: dashboardUrl(env) },
          admins,
        });
        // A throttled command is someone hammering it: not worth a log line each.
        if (outcome.action !== "ignored" && outcome.action !== "throttled")
          request.log.info({ action: outcome.action }, "telegram update handled");
      } catch (err) {
        request.log.error({ err }, "telegram update failed");
      }
      return { ok: true };
    },
  );

  /**
   * Tells Telegram where to deliver updates, once the server listens. Only when both the token
   * and the public URL are set; a failure is logged and the next deploy tries again.
   */
  if (api && env.TELEGRAM_WEBHOOK_URL) {
    app.addHook("onListen", async () => {
      const [hook] = await Promise.all([
        api.setWebhook(env.TELEGRAM_WEBHOOK_URL),
        api.describeBot(),
        lookupBot(),
      ]);
      if (hook.ok)
        app.log.info({ url: env.TELEGRAM_WEBHOOK_URL, bot: botUsername }, "telegram webhook registered");
      else app.log.error({ description: hook.description }, "telegram webhook registration failed");
    });
  }
}
