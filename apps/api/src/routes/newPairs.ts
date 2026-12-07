import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { newPairs, walletTag, createLogger, type Env } from "@trenchscanner/core";
import { isMintAddress } from "../extensionLookup.js";

const logger = createLogger("new-pairs");

/** The list is the same for everyone and the worker rescoring every 5 minutes: a minute's cache. */
const LIST_CACHE_MS = 60_000;
const LIST_RATE_LIMIT = { max: 60, timeWindow: "1 minute" };
const TOKEN_RATE_LIMIT = { max: 120, timeWindow: "1 minute" };

const windowSchema = z.enum(
  Object.keys(newPairs.NEWPAIR_WINDOWS) as [newPairs.NewPairWindow, ...newPairs.NewPairWindow[]],
);

/**
 * The Utilities tab's New Pairs (core newPairs/, moved from HolDEX on 2026-12-07): open to
 * anyone signed in, no Burn Credits (user decision "Signed-in users, free"). 404 while
 * NEWPAIRS_ENABLED is off, so the page can say the feature is not on yet.
 *
 *   GET /new-pairs?window=3d|7d|14d    the listed tokens, best score first
 *   GET /new-pairs/:mint               one listed token's page
 */
export async function registerNewPairRoutes(app: FastifyInstance, { env }: { env: Env }) {
  app.addHook("preHandler", app.authenticate);
  const cache = new Map<string, { at: number; body: unknown }>();

  app.get("/", { config: { rateLimit: LIST_RATE_LIMIT } }, async (request, reply) => {
    if (!env.NEWPAIRS_ENABLED) return reply.code(404).send({ error: "New Pairs is not on yet" });
    const q = z.object({ window: windowSchema.optional() }).safeParse(request.query);
    if (!q.success) return reply.code(400).send({ error: "window must be 3d, 7d or 14d" });
    const windowKey = q.data.window ?? newPairs.DEFAULT_NEWPAIR_WINDOW;
    const hit = cache.get(windowKey);
    if (hit && Date.now() - hit.at < LIST_CACHE_MS) return hit.body;
    const s = await newPairs.getNewPairSettings(env.NEWPAIRS_HELIUS_DAILY_CREDITS);
    const body = await newPairs.buildNewPairList(windowKey, {
      floors: { minMcap: s.minMcap, minLiquidity: s.minLiquidity },
    });
    cache.set(windowKey, { at: Date.now(), body });
    return body;
  });

  app.get("/:mint", { config: { rateLimit: TOKEN_RATE_LIMIT } }, async (request, reply) => {
    if (!env.NEWPAIRS_ENABLED) return reply.code(404).send({ error: "New Pairs is not on yet" });
    const { mint } = request.params as { mint: string };
    if (!isMintAddress(mint)) return reply.code(400).send({ error: "not a token address" });
    const token = await newPairs.buildNewPairToken(mint);
    if (!token) return reply.code(404).send({ error: "New Pairs does not list this token" });
    return token;
  });
}

const hideSchema = z.object({ hidden: z.boolean() });

/**
 * Admin > New Pairs, inside the admin block (authenticateAdmin, admin action log):
 *
 *   GET /admin/new-pairs               pipeline preview: counts by status and cut, detectors, credits
 *   GET /admin/new-pairs/settings      floors, shortlist, daily credits, blocked names
 *   PUT /admin/new-pairs/settings      saves them; a changed blocklist applies at once
 *   PUT /admin/new-pairs/:mint/hidden  { hidden } hides or shows one token
 */
export async function registerAdminNewPairRoutes(app: FastifyInstance, { env }: { env: Env }) {
  const ceiling = env.NEWPAIRS_HELIUS_DAILY_CREDITS;

  app.get("/new-pairs", async () => ({
    enabled: env.NEWPAIRS_ENABLED,
    ...(await newPairs.buildNewPairPreview()),
  }));

  app.get("/new-pairs/settings", async () => newPairs.getNewPairSettings(ceiling));

  app.put("/new-pairs/settings", async (request, reply) => {
    const by = request.user!.walletAddress;
    let saved: newPairs.NewPairSettingsValue;
    try {
      saved = await newPairs.saveNewPairSettings(request.body, ceiling, by);
    } catch (error) {
      if (error instanceof newPairs.NewPairSettingsError)
        return reply.code(400).send({ error: error.message });
      throw error;
    }
    // The cut applies now rather than at the next rescore, and a name taken off the list is rescored
    const applied = await newPairs.applyBlockedNames(saved.blockedNames);
    logger.info("New Pairs settings saved", { by: walletTag(by), ...applied });
    return { ...saved, applied };
  });

  app.put("/new-pairs/:mint/hidden", async (request, reply) => {
    const { mint } = request.params as { mint: string };
    if (!isMintAddress(mint)) return reply.code(400).send({ error: "not a token address" });
    const body = hideSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "hidden must be true or false" });
    const found = await newPairs.setNewPairHidden(mint, body.data.hidden);
    if (!found) return reply.code(404).send({ error: "New Pairs has no such token" });
    return { mint, hidden: body.data.hidden };
  });
}
