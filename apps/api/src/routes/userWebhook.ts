import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  adminWalletSet,
  createLogger,
  newWebhookSecret,
  prisma,
  resolveAccess,
  webhookUrlProblem,
  type Env,
} from "@trenchscanner/core";
import { modelAlertKeyAccess } from "../modelAlertKey.js";
import {
  READ_RATE_LIMIT,
  SIGNING,
  WEBHOOK_SELECT,
  WRITE_RATE_LIMIT,
  deliveriesSchema,
  putSchema,
} from "./statsWebhook.js";

const logger = createLogger("user-webhook");

/**
 * /settings/webhook: a subscriber's own alert webhook (Agentic Trading phase 3, 2026-12-09; owner
 * decision "Both poll and push"), so their agent gets each model call POSTed the moment it fires
 * without holding the websocket open. Same row, dispatcher, signing and limits as a partner's
 * (routes/statsWebhook.ts, core's webhooks/dispatch.ts), one per user, named "user:<userId>".
 *
 * Paid access only, like API keys: checked to make one or turn it back on, and by the dispatcher
 * before each send, which pauses it ("no_access") when the subscription lapses. The URL is the
 * user's choice and untrusted: https on 443 to a public address, checked here and at every send.
 * The signing secret is shown once, when made and on rotation.
 */
export async function registerUserWebhookRoutes(app: FastifyInstance, opts: { env: Env }) {
  const admins = adminWalletSet(opts.env);
  const partnerOf = (userId: string) => `user:${userId}`;

  async function paid(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const access = await resolveAccess(request.user!.walletAddress, admins);
    if (modelAlertKeyAccess(access)) return true;
    await reply.code(403).send({
      error:
        access.reason === "free_access"
          ? "Free access does not include alert webhooks. A paid subscription, admin wallet, or whitelist entry is required."
          : "Alert webhooks require a paid subscription, an admin wallet, or a whitelist entry.",
    });
    return false;
  }

  app.addHook("preHandler", app.authenticate);
  app.addHook("onSend", async (_request, reply) => {
    reply.header("cache-control", "no-store");
  });

  app.get("/", { config: { rateLimit: READ_RATE_LIMIT } }, async (request) => {
    const webhook = await prisma.partnerWebhook.findUnique({
      where: { userId: request.user!.userId },
      select: WEBHOOK_SELECT,
    });
    return { webhook, signing: SIGNING };
  });

  /** Makes the webhook (answering with its secret) or changes it; turning it on clears a pause. */
  app.put("/", { config: { rateLimit: WRITE_RATE_LIMIT } }, async (request, reply) => {
    const { userId } = request.user!;
    const parsed = putSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
    }
    const { url, models, enabled } = parsed.data;
    const problem = webhookUrlProblem(url);
    if (problem) return reply.code(400).send({ error: "invalid_url", details: `url ${problem}` });

    const existing = await prisma.partnerWebhook.findUnique({ where: { userId }, select: { enabled: true } });
    const turningOn = enabled !== false && (!existing || !existing.enabled);
    if (turningOn && !(await paid(request, reply))) return reply;
    const now = new Date();
    if (!existing) {
      const secret = newWebhookSecret();
      const webhook = await prisma.partnerWebhook.create({
        data: {
          partner: partnerOf(userId),
          userId,
          url,
          secret,
          models: models ?? [],
          enabled: enabled ?? true,
          sentThrough: now,
        },
        select: WEBHOOK_SELECT,
      });
      logger.info("user webhook created", { userId });
      return reply.code(201).send({ webhook, secret, signing: SIGNING });
    }
    const webhook = await prisma.partnerWebhook.update({
      where: { userId },
      data: {
        url,
        ...(models !== undefined ? { models } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
        // Back on: no backlog from while it was paused, and a clean failure count.
        ...(turningOn ? { enabled: true, pausedReason: null, consecutiveFailures: 0, sentThrough: now } : {}),
      },
      select: WEBHOOK_SELECT,
    });
    return { webhook, signing: SIGNING };
  });

  app.post("/rotate-secret", { config: { rateLimit: WRITE_RATE_LIMIT } }, async (request, reply) => {
    const secret = newWebhookSecret();
    const { count } = await prisma.partnerWebhook.updateMany({
      where: { userId: request.user!.userId },
      data: { secret },
    });
    if (count === 0) return reply.code(404).send({ error: "no_webhook" });
    return { secret };
  });

  /** Queues a "ping" delivery, sent on the worker's next pass like any other. */
  app.post("/test", { config: { rateLimit: WRITE_RATE_LIMIT } }, async (request, reply) => {
    const hook = await prisma.partnerWebhook.findUnique({
      where: { userId: request.user!.userId },
      select: { id: true, enabled: true },
    });
    if (!hook) return reply.code(404).send({ error: "no_webhook" });
    if (!hook.enabled) return reply.code(409).send({ error: "webhook_paused" });
    if (!(await paid(request, reply))) return reply;
    const delivery = await prisma.partnerWebhookDelivery.create({
      data: { webhookId: hook.id, event: "ping", payload: { message: "TrenchScanner webhook test" } },
      select: { id: true, createdAt: true },
    });
    return reply.code(202).send({ queued: delivery });
  });

  app.delete("/", { config: { rateLimit: WRITE_RATE_LIMIT } }, async (request) => {
    const { count } = await prisma.partnerWebhook.deleteMany({ where: { userId: request.user!.userId } });
    return { deleted: count > 0 };
  });

  app.get("/deliveries", { config: { rateLimit: READ_RATE_LIMIT } }, async (request, reply) => {
    const parsed = deliveriesSchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_query", details: parsed.error.flatten() });
    }
    const deliveries = await prisma.partnerWebhookDelivery.findMany({
      where: { webhook: { userId: request.user!.userId } },
      orderBy: { createdAt: "desc" },
      take: parsed.data.limit,
      select: {
        id: true,
        event: true,
        curatedAlertId: true,
        status: true,
        attempts: true,
        lastStatus: true,
        lastError: true,
        createdAt: true,
        deliveredAt: true,
      },
    });
    return { deliveries };
  });
}
