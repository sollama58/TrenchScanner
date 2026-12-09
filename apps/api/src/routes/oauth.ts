import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  adminWalletSet,
  createLogger,
  dashboardUrl,
  prisma,
  resolveAccess,
  type Env,
} from "@trenchscanner/core";
import { ipRateLimitKey } from "../clientIp.js";
import { modelAlertKeyAccess, modelAlertKeyDeniedMessage } from "../modelAlertKey.js";
import {
  fetchClientMetadata,
  isMetadataClientId,
  parseRegistration,
  redirectUriAllowed,
  type MetadataFetcher,
} from "../oauth/clients.js";
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_TTL_MS,
  AUTH_CODE_PREFIX,
  AUTH_CODE_TTL_MS,
  AUTH_REQUEST_TTL_MS,
  CLIENT_ID_PREFIX,
  MCP_SCOPE,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_MS,
  hashSecret,
  isSecretShape,
  newRequestId,
  newSecret,
  pkceMatches,
} from "../oauth/tokens.js";

const logger = createLogger("oauth");

/** A metadata document is read again after a day, so a changed redirect list is picked up. */
const METADATA_REFRESH_MS = 86_400_000;
/** Expired authorization requests are swept this long after they lapse, by the next authorize. */
const REQUEST_SWEEP_AFTER_MS = 86_400_000;

/**
 * The OAuth issuer and the MCP server's canonical URL, from the host this request reached. The
 * API answers on more than one host (api.trenchscanner.app and its onrender.com name); each is its
 * own issuer, and a token is bound to the host it was issued for (RFC 8707), so one host's token
 * never works on the other. Behind Render's proxy, protocol and host come from the forwarded
 * headers (trustProxy).
 */
export function issuerOf(request: FastifyRequest): string {
  return `${request.protocol}://${request.host}`;
}

export function mcpResourceOf(request: FastifyRequest): string {
  return `${issuerOf(request)}/mcp`;
}

/** Where a 401 from /mcp points a client to learn how to sign in (RFC 9728). */
export function resourceMetadataUrl(request: FastifyRequest): string {
  return `${issuerOf(request)}/.well-known/oauth-protected-resource/mcp`;
}

function oauthError(reply: FastifyReply, status: number, error: string, description: string) {
  return reply
    .code(status)
    .header("cache-control", "no-store")
    .send({ error, error_description: description });
}

/** The client's redirect with the code or the error, the state, and our issuer (RFC 9207). */
function redirectWith(
  redirectUri: string,
  issuer: string,
  params: Record<string, string | null | undefined>,
): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  url.searchParams.set("iss", issuer);
  return url.href;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 ? value : undefined;
}

/**
 * OAuth 2.1 for the MCP server (owner decision 2026-12-09, "OAuth from the start"), so claude.ai,
 * ChatGPT and any MCP client can connect with a wallet sign-in instead of a pasted key. This API
 * is its own authorization server; the consent page is the dashboard's #connect, where the user
 * signs in with their wallet (SIWS) and allows or denies the app. Public clients only, PKCE S256
 * required, one scope (mcp:read). Access tokens last an hour, refresh tokens rotate on every use
 * and a reused one revokes the whole connection. Every grant shows in Settings > Connected apps.
 */
export async function registerOAuthRoutes(
  app: FastifyInstance,
  opts: { env: Env; fetchMetadata?: MetadataFetcher },
) {
  const admins = adminWalletSet(opts.env);
  const fetchMetadata = opts.fetchMetadata ?? fetchClientMetadata;
  const secret = opts.env.JWT_SECRET;

  // The token and revocation endpoints take form bodies (RFC 6749); this scope only.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 16 * 1024 },
    (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    },
  );

  const protectedResource = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header("cache-control", "public, max-age=3600");
    return {
      resource: mcpResourceOf(request),
      authorization_servers: [issuerOf(request)],
      scopes_supported: [MCP_SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: "TrenchScanner",
      resource_documentation: dashboardUrl(opts.env) || undefined,
    };
  };
  app.get("/.well-known/oauth-protected-resource", protectedResource);
  app.get("/.well-known/oauth-protected-resource/mcp", protectedResource);

  app.get("/.well-known/oauth-authorization-server", async (request, reply) => {
    const issuer = issuerOf(request);
    reply.header("cache-control", "public, max-age=3600");
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      // offline_access is accepted and ignored (a refresh token always comes back); ChatGPT's
      // connector asks for it only when the metadata lists it.
      scopes_supported: [MCP_SCOPE, "offline_access"],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  });

  /** The client a client_id names, reading (or re-reading) a metadata document when it is a URL. */
  async function resolveClient(clientId: string) {
    if (clientId.startsWith(CLIENT_ID_PREFIX)) {
      return prisma.oAuthClient.findUnique({ where: { id: clientId } });
    }
    if (!isMetadataClientId(clientId)) return null;
    const known = await prisma.oAuthClient.findUnique({ where: { id: clientId } });
    if (known?.metadataFetchedAt && Date.now() - known.metadataFetchedAt.getTime() < METADATA_REFRESH_MS) {
      return known;
    }
    let doc: unknown;
    try {
      doc = await fetchMetadata(clientId);
    } catch (err) {
      logger.warn("client metadata fetch failed", { host: new URL(clientId).host, error: String(err) });
      return known;
    }
    if (typeof doc !== "object" || doc === null || (doc as { client_id?: unknown }).client_id !== clientId) {
      return null;
    }
    const parsed = parseRegistration(doc, new URL(clientId).host);
    if (!parsed.ok) return null;
    const data = {
      name: parsed.client.name,
      clientUri: parsed.client.clientUri,
      redirectUris: parsed.client.redirectUris,
      metadataFetchedAt: new Date(),
    };
    return prisma.oAuthClient.upsert({
      where: { id: clientId },
      create: { id: clientId, kind: "metadata", ...data },
      update: data,
    });
  }

  app.post(
    "/oauth/register",
    { config: { rateLimit: { max: 20, timeWindow: "1 hour", keyGenerator: ipRateLimitKey } } },
    async (request, reply) => {
      const parsed = parseRegistration(request.body, "MCP client");
      if (!parsed.ok) return oauthError(reply, 400, parsed.error, parsed.description);
      const row = await prisma.oAuthClient.create({
        data: {
          id: newSecret(CLIENT_ID_PREFIX).slice(0, 36),
          kind: "registered",
          name: parsed.client.name,
          clientUri: parsed.client.clientUri,
          redirectUris: parsed.client.redirectUris,
        },
      });
      return reply
        .code(201)
        .header("cache-control", "no-store")
        .send({
          client_id: row.id,
          client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
          client_name: row.name,
          ...(row.clientUri ? { client_uri: row.clientUri } : {}),
          redirect_uris: row.redirectUris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: MCP_SCOPE,
        });
    },
  );

  app.get(
    "/oauth/authorize",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute", keyGenerator: ipRateLimitKey } } },
    async (request, reply) => {
      const q = (request.query ?? {}) as Record<string, unknown>;
      const clientId = str(q.client_id);
      const redirectUri = str(q.redirect_uri);
      // Until the client and its redirect check out, errors are shown here, never redirected.
      const client = clientId ? await resolveClient(clientId) : null;
      if (!client) {
        return reply
          .code(400)
          .type("text/plain")
          .send("Unknown or invalid client_id. Ask the app to register again.");
      }
      if (!redirectUri || !redirectUriAllowed(redirectUri, client.redirectUris)) {
        return reply.code(400).type("text/plain").send("redirect_uri is not one this app registered.");
      }
      const issuer = issuerOf(request);
      const state = str(q.state);
      const fail = (error: string, description: string) =>
        reply.redirect(
          redirectWith(redirectUri, issuer, { error, error_description: description, state }),
          302,
        );

      if (q.response_type !== "code") return fail("unsupported_response_type", "response_type must be code");
      const challenge = str(q.code_challenge);
      if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || q.code_challenge_method !== "S256") {
        return fail("invalid_request", "PKCE with code_challenge_method S256 is required");
      }
      const scopes = (str(q.scope) ?? MCP_SCOPE).split(" ").filter((s) => s && s !== "offline_access");
      if (scopes.some((s) => s !== MCP_SCOPE)) return fail("invalid_scope", `the only scope is ${MCP_SCOPE}`);
      const resource = mcpResourceOf(request);
      const askedResource = str(q.resource);
      if (askedResource && askedResource.replace(/\/$/, "") !== resource) {
        return fail("invalid_target", `resource must be ${resource}`);
      }
      if (state && state.length > 1024) return fail("invalid_request", "state is too long");

      const now = Date.now();
      await prisma.oAuthAuthRequest.deleteMany({
        where: { expiresAt: { lt: new Date(now - REQUEST_SWEEP_AFTER_MS) } },
      });
      const row = await prisma.oAuthAuthRequest.create({
        data: {
          id: newRequestId(),
          clientId: client.id,
          redirectUri,
          codeChallenge: challenge,
          state: state ?? null,
          scope: MCP_SCOPE,
          resource,
          expiresAt: new Date(now + AUTH_REQUEST_TTL_MS),
        },
      });
      const dashboard = dashboardUrl(opts.env);
      const page = `${dashboard}/#connect?request=${row.id}`;
      // ?return= brings a signed-out visitor back to the page after the wallet sign-in (returnTo.ts).
      return reply.redirect(
        `${dashboard}/?return=${encodeURIComponent(page)}#connect?request=${row.id}`,
        302,
      );
    },
  );

  /** A pending request, as the consent page shows it. Signed-in only. */
  async function pendingRequest(id: string) {
    if (!/^[A-Za-z0-9_-]{32}$/.test(id)) return null;
    const row = await prisma.oAuthAuthRequest.findUnique({ where: { id }, include: { client: true } });
    if (!row || row.decidedAt || row.expiresAt.getTime() <= Date.now()) return null;
    return row;
  }

  app.get("/oauth/requests/:id", { preHandler: app.authenticate }, async (request, reply) => {
    const row = await pendingRequest((request.params as { id: string }).id);
    if (!row)
      return reply
        .code(410)
        .send({ error: "This sign-in link has expired or was already used. Start again from the app." });
    const redirect = new URL(row.redirectUri);
    return {
      client: {
        name: row.client.name,
        uri: row.client.clientUri,
        verified: row.client.kind === "metadata",
        idHost: row.client.kind === "metadata" ? new URL(row.client.id).host : null,
      },
      redirectTo:
        redirect.protocol === "https:" || redirect.protocol === "http:"
          ? redirect.origin
          : `${redirect.protocol}//`,
      scope: row.scope,
      expiresAt: row.expiresAt,
    };
  });

  app.post("/oauth/requests/:id/decision", { preHandler: app.authenticate }, async (request, reply) => {
    const allow = (request.body as { allow?: unknown } | undefined)?.allow === true;
    const row = await pendingRequest((request.params as { id: string }).id);
    if (!row)
      return reply
        .code(410)
        .send({ error: "This sign-in link has expired or was already used. Start again from the app." });
    const { userId, walletAddress } = request.user!;
    if (allow) {
      const access = await resolveAccess(walletAddress, admins);
      if (!modelAlertKeyAccess(access)) {
        return reply.code(403).send({
          error: modelAlertKeyDeniedMessage(access.reason).replace(
            "Model Alert API keys",
            "Connecting an app",
          ),
        });
      }
    }
    const issuer = row.resource.replace(/\/mcp$/, "");
    const decided = await prisma.oAuthAuthRequest.updateMany({
      where: { id: row.id, decidedAt: null },
      data: { decidedAt: new Date(), userId },
    });
    if (decided.count === 0) return reply.code(410).send({ error: "This sign-in link was already used." });
    if (!allow) {
      return {
        redirectTo: redirectWith(row.redirectUri, issuer, { error: "access_denied", state: row.state }),
      };
    }
    // One connection per app and server: allowing it again reuses it rather than listing it twice.
    const existing = await prisma.oAuthGrant.findFirst({
      where: { userId, clientId: row.clientId, resource: row.resource, revokedAt: null },
      select: { id: true },
    });
    const grant =
      existing ??
      (await prisma.oAuthGrant.create({
        data: { userId, clientId: row.clientId, scope: row.scope, resource: row.resource },
        select: { id: true },
      }));
    const code = newSecret(AUTH_CODE_PREFIX);
    await prisma.oAuthAuthRequest.update({
      where: { id: row.id },
      data: {
        codeHash: hashSecret(code, secret),
        codeExpiresAt: new Date(Date.now() + AUTH_CODE_TTL_MS),
        grantId: grant.id,
      },
    });
    return { redirectTo: redirectWith(row.redirectUri, issuer, { code, state: row.state }) };
  });

  /** A fresh access and refresh token for a grant. */
  async function issueTokens(grantId: string) {
    const access = newSecret(ACCESS_TOKEN_PREFIX);
    const refresh = newSecret(REFRESH_TOKEN_PREFIX);
    const now = Date.now();
    await prisma.$transaction([
      // Each grant's expired tokens go as it issues new ones, so the table never grows past what's live.
      prisma.oAuthToken.deleteMany({ where: { grantId, expiresAt: { lt: new Date(now) } } }),
      prisma.oAuthToken.createMany({
        data: [
          {
            grantId,
            kind: "access",
            tokenHash: hashSecret(access, secret),
            expiresAt: new Date(now + ACCESS_TOKEN_TTL_MS),
          },
          {
            grantId,
            kind: "refresh",
            tokenHash: hashSecret(refresh, secret),
            expiresAt: new Date(now + REFRESH_TOKEN_TTL_MS),
          },
        ],
      }),
    ]);
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
      refresh_token: refresh,
      scope: MCP_SCOPE,
    };
  }

  async function revokeGrant(grantId: string) {
    const now = new Date();
    await prisma.$transaction([
      prisma.oAuthGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: now } }),
      prisma.oAuthToken.updateMany({ where: { grantId, revokedAt: null }, data: { revokedAt: now } }),
    ]);
  }

  /** The grant's owner still has paid access: a lapsed subscription can't refresh its way back in. */
  async function ownerHasAccess(grantId: string): Promise<boolean> {
    const grant = await prisma.oAuthGrant.findUnique({
      where: { id: grantId },
      select: { user: { select: { walletAddress: true } } },
    });
    if (!grant) return false;
    return modelAlertKeyAccess(await resolveAccess(grant.user.walletAddress, admins));
  }

  app.post(
    "/oauth/token",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute", keyGenerator: ipRateLimitKey } } },
    async (request, reply) => {
      reply.header("cache-control", "no-store").header("pragma", "no-cache");
      const b = (request.body ?? {}) as Record<string, unknown>;
      const clientId = str(b.client_id);
      if (!clientId) return oauthError(reply, 401, "invalid_client", "client_id is required");
      const resource = mcpResourceOf(request);
      const askedResource = str(b.resource);
      if (askedResource && askedResource.replace(/\/$/, "") !== resource) {
        return oauthError(reply, 400, "invalid_target", `resource must be ${resource}`);
      }

      if (b.grant_type === "authorization_code") {
        const code = str(b.code);
        const verifier = str(b.code_verifier);
        const redirectUri = str(b.redirect_uri);
        if (!code || !isSecretShape(code, AUTH_CODE_PREFIX) || !verifier) {
          return oauthError(reply, 400, "invalid_request", "code and code_verifier are required");
        }
        const row = await prisma.oAuthAuthRequest.findUnique({
          where: { codeHash: hashSecret(code, secret) },
        });
        if (!row || !row.grantId || row.clientId !== clientId || row.resource !== resource) {
          return oauthError(reply, 400, "invalid_grant", "unknown code");
        }
        if (row.consumedAt) {
          // A code used twice was intercepted somewhere: the connection it made is withdrawn.
          await revokeGrant(row.grantId);
          return oauthError(reply, 400, "invalid_grant", "code already used");
        }
        if (!row.codeExpiresAt || row.codeExpiresAt.getTime() <= Date.now()) {
          return oauthError(reply, 400, "invalid_grant", "code expired");
        }
        if (redirectUri !== row.redirectUri)
          return oauthError(reply, 400, "invalid_grant", "redirect_uri does not match");
        if (!pkceMatches(verifier, row.codeChallenge))
          return oauthError(reply, 400, "invalid_grant", "code_verifier does not match");
        const consumed = await prisma.oAuthAuthRequest.updateMany({
          where: { id: row.id, consumedAt: null },
          data: { consumedAt: new Date() },
        });
        if (consumed.count === 0) return oauthError(reply, 400, "invalid_grant", "code already used");
        if (!(await ownerHasAccess(row.grantId))) {
          return oauthError(reply, 400, "invalid_grant", "the account no longer has a paid subscription");
        }
        return issueTokens(row.grantId);
      }

      if (b.grant_type === "refresh_token") {
        const presented = str(b.refresh_token);
        if (!presented || !isSecretShape(presented, REFRESH_TOKEN_PREFIX)) {
          return oauthError(reply, 400, "invalid_request", "refresh_token is required");
        }
        const token = await prisma.oAuthToken.findUnique({
          where: { tokenHash: hashSecret(presented, secret) },
          include: { grant: true },
        });
        if (
          !token ||
          token.kind !== "refresh" ||
          token.grant.clientId !== clientId ||
          token.grant.resource !== resource
        ) {
          return oauthError(reply, 400, "invalid_grant", "unknown refresh token");
        }
        if (token.revokedAt) {
          // A rotated-out refresh token came back: someone else holds a copy. End the connection.
          if (!token.grant.revokedAt) await revokeGrant(token.grantId);
          return oauthError(reply, 400, "invalid_grant", "refresh token was already used or revoked");
        }
        if (token.grant.revokedAt || token.expiresAt.getTime() <= Date.now()) {
          return oauthError(reply, 400, "invalid_grant", "refresh token expired or revoked");
        }
        const rotated = await prisma.oAuthToken.updateMany({
          where: { id: token.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        if (rotated.count === 0)
          return oauthError(reply, 400, "invalid_grant", "refresh token was already used");
        if (!(await ownerHasAccess(token.grantId))) {
          return oauthError(reply, 400, "invalid_grant", "the account no longer has a paid subscription");
        }
        return issueTokens(token.grantId);
      }

      return oauthError(
        reply,
        400,
        "unsupported_grant_type",
        "grant_type must be authorization_code or refresh_token",
      );
    },
  );

  app.post(
    "/oauth/revoke",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute", keyGenerator: ipRateLimitKey } } },
    async (request, reply) => {
      const presented = str(((request.body ?? {}) as Record<string, unknown>).token);
      if (
        presented &&
        (isSecretShape(presented, ACCESS_TOKEN_PREFIX) || isSecretShape(presented, REFRESH_TOKEN_PREFIX))
      ) {
        const token = await prisma.oAuthToken.findUnique({
          where: { tokenHash: hashSecret(presented, secret) },
          select: { grantId: true },
        });
        if (token) await revokeGrant(token.grantId);
      }
      // RFC 7009: the same answer whether or not the token was known.
      return reply.code(200).header("cache-control", "no-store").send({});
    },
  );

  app.get("/settings/connected-apps", { preHandler: app.authenticate }, async (request) => {
    const grants = await prisma.oAuthGrant.findMany({
      where: { userId: request.user!.userId, revokedAt: null },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        createdAt: true,
        lastUsedAt: true,
        client: { select: { name: true, clientUri: true } },
      },
    });
    return {
      apps: grants.map((g) => ({
        id: g.id,
        name: g.client.name,
        uri: g.client.clientUri,
        connectedAt: g.createdAt,
        lastUsedAt: g.lastUsedAt,
      })),
    };
  });

  app.delete("/settings/connected-apps/:id", { preHandler: app.authenticate }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const grant = await prisma.oAuthGrant.findFirst({
      where: { id, userId: request.user!.userId },
      select: { id: true },
    });
    if (!grant) return reply.code(404).send({ error: "not found" });
    await revokeGrant(grant.id);
    return { id: grant.id };
  });
}
