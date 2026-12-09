import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { adminWalletSet, createLogger, type Env } from "@trenchscanner/core";
import { authenticateAccessToken, authenticateApiKey } from "../apiKeyAuth.js";
import { ipRateLimitKey } from "../clientIp.js";
import { isModelAlertKeyShape } from "../modelAlertKey.js";
import { handleMcpPost, JSONRPC } from "../mcp/protocol.js";
import { isAccessTokenShape, MCP_SCOPE } from "../oauth/tokens.js";
import { buildMcpServer } from "../mcp/server.js";
import type { ReportCaches } from "./curated.js";
import { mcpResourceOf, resourceMetadataUrl } from "./oauth.js";

const logger = createLogger("mcp");

/**
 * Tool calls per key per minute. An agent polling alerts every few seconds and reading each new
 * coin stays well under it; a loop that calls a tool flat out is stopped within the minute. Every
 * read is cached or a bounded index read, so this bounds database work, not upstream spend.
 */
export const MCP_CALLS_PER_MINUTE = 60;
const MCP_BODY_LIMIT = 64 * 1024;

/** The key the caller presented, without checking it: `Authorization: Bearer` or `X-Api-Key`. */
export function presentedKey(request: FastifyRequest): string | null {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string") {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
    return match?.[1] ?? null;
  }
  const header = request.headers["x-api-key"];
  return typeof header === "string" ? header.trim() : null;
}

/**
 * Per key when one of the right shape is presented, else per address: a key's own minute, so one
 * busy agent can't use up another's, and a caller cycling made-up keys still shares one bucket.
 */
function mcpRateLimitKey(request: FastifyRequest): string {
  const key = presentedKey(request);
  if (key && (isModelAlertKeyShape(key) || isAccessTokenShape(key))) {
    return `mcp:${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
  }
  return `mcp-${ipRateLimitKey(request)}`;
}

/**
 * The MCP endpoint (owner decisions 2026-12-09, "Agentic Trading over MCP"): Streamable HTTP,
 * stateless, read-only, for a user's own trading agents. A user API key from Settings
 * (`tsma_`, the Model Alert key) is the credential, sent as a bearer; access follows the
 * subscription exactly as the Model Alert websocket's does (admin, whitelist, live paid
 * subscription), checked on every request. The key is never read from the query string and never
 * logged. A browser Origin outside CORS_ORIGINS is refused by the server-wide hook (server.ts),
 * which is the transport's DNS-rebinding check.
 */
export async function registerMcpRoutes(app: FastifyInstance, opts: { env: Env; reports: ReportCaches }) {
  const admins = adminWalletSet(opts.env);
  const spec = buildMcpServer(opts);

  const notAllowed = async (_request: FastifyRequest, reply: import("fastify").FastifyReply) =>
    reply.code(405).header("allow", "POST").send({ error: "method_not_allowed" });
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);

  app.post(
    "/mcp",
    {
      bodyLimit: MCP_BODY_LIMIT,
      config: {
        rateLimit: { max: MCP_CALLS_PER_MINUTE, timeWindow: "1 minute", keyGenerator: mcpRateLimitKey },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const key = presentedKey(request);
      // Points an OAuth client at the sign-in (RFC 9728), so claude.ai and ChatGPT can start it.
      const challenge = `Bearer resource_metadata="${resourceMetadataUrl(request)}", scope="${MCP_SCOPE}"`;
      if (!key) {
        return reply
          .code(401)
          .header("www-authenticate", challenge)
          .send({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: JSONRPC.INVALID_REQUEST,
              message:
                "Missing API key. Send a TrenchScanner API key (Settings > API keys) as Authorization: Bearer.",
            },
          });
      }
      // An OAuth access token (claude.ai, ChatGPT) or a pasted API key (Settings > API keys).
      const auth = isAccessTokenShape(key)
        ? await authenticateAccessToken(key, admins, opts.env.JWT_SECRET, mcpResourceOf(request))
        : await authenticateApiKey(key, admins, opts.env.JWT_SECRET);
      if (!auth.ok) {
        if (auth.status === 401) reply.header("www-authenticate", `${challenge}, error="invalid_token"`);
        return reply.code(auth.status).send({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: JSONRPC.INVALID_REQUEST,
            message: auth.status === 401 ? "Invalid, expired or revoked credential." : auth.error,
          },
        });
      }

      const answer = await handleMcpPost(
        spec,
        { headers: request.headers, body: request.body },
        { caller: auth.client, now: new Date() },
        (err, method) => logger.warn("mcp request failed", { method, error: String(err) }),
      );
      if (answer.body === undefined) return reply.code(answer.status).send();
      return reply.code(answer.status).type("application/json").send(answer.body);
    },
  );
}
