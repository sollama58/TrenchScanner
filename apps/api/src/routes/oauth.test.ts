// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { createHash, randomBytes } from "node:crypto";
import { AccessSource } from "@prisma/client";
import { loadEnv, prisma, type Env } from "@trenchscanner/core";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSessionSigner, SESSION_COOKIE_NAME } from "../auth/session.js";
import { buildServer } from "../server.js";

// OAuth for the MCP server (Agentic Trading phase 2, 2026-12-09): discovery, registration, the
// consent page's API, PKCE, refresh rotation with reuse detection, and the tokens on /mcp.

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `oauth${Date.now().toString(36)}`;
const REDIRECT = "https://agent.example.com/callback";
const CIMD_ID = "https://client.example.com/oauth/client.json";

const b64url = (buf: Buffer) => buf.toString("base64url");
const newPkce = () => {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
};
const form = (body: Record<string, string>) => new URLSearchParams(body).toString();

describe.skipIf(!dbAvailable)("OAuth for the MCP server", () => {
  let app: FastifyInstance;
  const env: Env = loadEnv();
  const clientIds: string[] = [CIMD_ID];
  let paidCookie = "";
  let freeCookie = "";
  let paidUserId = "";
  let metadataFetches = 0;

  async function sessionFor(suffix: string, paid: boolean) {
    const user = await prisma.user.create({ data: { walletAddress: `${TAG}-${suffix}` } });
    if (paid) {
      await prisma.subscription.create({
        data: { userId: user.id, expiresAt: new Date(Date.now() + 86_400_000), source: AccessSource.BURN },
      });
    }
    const cookie = await createSessionSigner(env.JWT_SECRET, env.SESSION_TTL_HOURS).sign({
      userId: user.id,
      walletAddress: user.walletAddress,
    });
    return { cookie: `${SESSION_COOKIE_NAME}=${cookie}`, userId: user.id };
  }

  async function register(redirectUris: string[] = [REDIRECT]) {
    const res = await app.inject({
      method: "POST",
      url: "/oauth/register",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ client_name: "Test Agent", redirect_uris: redirectUris }),
    });
    expect(res.statusCode).toBe(201);
    const id = (res.json() as { client_id: string }).client_id;
    clientIds.push(id);
    return id;
  }

  /** The authorize step: the request id the dashboard's #connect page is sent with. */
  async function authorize(clientId: string, challenge: string, extra: Record<string, string> = {}) {
    const q = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st-123",
      scope: "mcp:read",
      ...extra,
    });
    const res = await app.inject({ method: "GET", url: `/oauth/authorize?${q}` });
    return res;
  }

  async function requestIdFor(clientId: string, challenge: string) {
    const res = await authorize(clientId, challenge);
    expect(res.statusCode).toBe(302);
    const match = /#connect\?request=([A-Za-z0-9_-]{32})$/.exec(String(res.headers.location));
    expect(match).not.toBeNull();
    return match![1]!;
  }

  async function decide(id: string, cookie: string, allow: boolean) {
    return app.inject({
      method: "POST",
      url: `/oauth/requests/${id}/decision`,
      headers: { cookie, "content-type": "application/json" },
      payload: JSON.stringify({ allow }),
    });
  }

  async function codeFor(clientId: string, challenge: string) {
    const id = await requestIdFor(clientId, challenge);
    const res = await decide(id, paidCookie, true);
    expect(res.statusCode).toBe(200);
    const back = new URL((res.json() as { redirectTo: string }).redirectTo);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("st-123");
    expect(back.searchParams.get("iss")).toBe("http://localhost:80");
    return back.searchParams.get("code")!;
  }

  const token = (body: Record<string, string>) =>
    app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: form(body),
    });

  const listTools = (accessToken: string) =>
    app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${accessToken}`,
        "mcp-protocol-version": "2025-11-25",
      },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  beforeAll(async () => {
    app = await buildServer(env, {
      fetchClientMetadata: (url) => {
        metadataFetches += 1;
        return Promise.resolve({
          client_id: url,
          client_name: "Metadata Agent",
          client_uri: "https://client.example.com",
          redirect_uris: [REDIRECT],
        });
      },
    });
    await app.ready();
    const paid = await sessionFor("paid", true);
    paidCookie = paid.cookie;
    paidUserId = paid.userId;
    freeCookie = (await sessionFor("free", false)).cookie;
  });

  afterAll(async () => {
    await app?.close();
    if (!dbAvailable) return;
    const grants = await prisma.oAuthGrant.findMany({
      where: { clientId: { in: clientIds } },
      select: { id: true },
    });
    await prisma.oAuthToken.deleteMany({ where: { grantId: { in: grants.map((g) => g.id) } } });
    await prisma.oAuthAuthRequest.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.oAuthGrant.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.oAuthClient.deleteMany({ where: { id: { in: clientIds } } });
    await prisma.user.deleteMany({ where: { walletAddress: { startsWith: TAG } } });
  }, 30_000);

  it("points an unauthenticated MCP client at the resource metadata", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toContain(
      'resource_metadata="http://localhost:80/.well-known/oauth-protected-resource/mcp"',
    );
    const prm = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource/mcp" });
    expect(prm.json()).toMatchObject({
      resource: "http://localhost:80/mcp",
      authorization_servers: ["http://localhost:80"],
      scopes_supported: ["mcp:read"],
    });
    const as = await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
    expect(as.json()).toMatchObject({
      issuer: "http://localhost:80",
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      token_endpoint_auth_methods_supported: ["none"],
    });
  });

  it("refuses a registration with a plain-http redirect off this machine", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/oauth/register",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ client_name: "Bad", redirect_uris: ["http://evil.example.com/cb"] }),
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe("invalid_redirect_uri");
  });

  it("shows errors before the redirect checks out, and redirects them after", async () => {
    const clientId = await register();
    const { challenge } = newPkce();
    const wrong = await authorize(clientId, challenge, { redirect_uri: "https://elsewhere.example.com/cb" });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.headers.location).toBeUndefined();
    const noPkce = await authorize(clientId, challenge, { code_challenge_method: "plain" });
    expect(noPkce.statusCode).toBe(302);
    const back = new URL(String(noPkce.headers.location));
    expect(back.searchParams.get("error")).toBe("invalid_request");
    expect(back.searchParams.get("state")).toBe("st-123");
  });

  it("connects an app end to end: consent, code, tokens, MCP, refresh, disconnect", async () => {
    const clientId = await register();
    const { verifier, challenge } = newPkce();
    const id = await requestIdFor(clientId, challenge);

    const page = await app.inject({
      method: "GET",
      url: `/oauth/requests/${id}`,
      headers: { cookie: paidCookie },
    });
    expect(page.statusCode).toBe(200);
    expect(page.json()).toMatchObject({
      client: { name: "Test Agent", verified: false },
      redirectTo: "https://agent.example.com",
      scope: "mcp:read",
    });
    const signedOut = await app.inject({ method: "GET", url: `/oauth/requests/${id}` });
    expect(signedOut.statusCode).toBe(401);

    const res = await decide(id, paidCookie, true);
    const code = new URL((res.json() as { redirectTo: string }).redirectTo).searchParams.get("code")!;
    expect(code.startsWith("tsac_")).toBe(true);
    // The request is spent once decided.
    expect((await decide(id, paidCookie, true)).statusCode).toBe(410);

    const badVerifier = await token({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: newPkce().verifier,
    });
    expect(badVerifier.statusCode).toBe(400);
    expect((badVerifier.json() as { error: string }).error).toBe("invalid_grant");

    const issued = await token({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      resource: "http://localhost:80/mcp",
    });
    expect(issued.statusCode).toBe(200);
    const tokens = issued.json() as { access_token: string; refresh_token: string; token_type: string };
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.access_token.startsWith("tsat_")).toBe(true);

    const tools = await listTools(tokens.access_token);
    expect(tools.statusCode).toBe(200);
    expect((tools.json() as { result: { tools: unknown[] } }).result.tools.length).toBeGreaterThan(0);

    const refreshed = await token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: tokens.refresh_token,
    });
    expect(refreshed.statusCode).toBe(200);
    const next = refreshed.json() as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect((await listTools(next.access_token)).statusCode).toBe(200);

    const listed = await app.inject({
      method: "GET",
      url: "/settings/connected-apps",
      headers: { cookie: paidCookie },
    });
    const apps = (listed.json() as { apps: { id: string; name: string }[] }).apps;
    const mine = apps.find((a) => a.name === "Test Agent");
    expect(mine).toBeDefined();

    const gone = await app.inject({
      method: "DELETE",
      url: `/settings/connected-apps/${mine!.id}`,
      headers: { cookie: paidCookie },
    });
    expect(gone.statusCode).toBe(200);
    const after = await listTools(next.access_token);
    expect(after.statusCode).toBe(401);
    expect(after.headers["www-authenticate"]).toContain('error="invalid_token"');
  });

  it("withdraws the connection when a code or a refresh token is used twice", async () => {
    const clientId = await register();
    const { verifier, challenge } = newPkce();
    const code = await codeFor(clientId, challenge);
    const exchange = {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    };
    const first = await token(exchange);
    expect(first.statusCode).toBe(200);
    const { access_token, refresh_token } = first.json() as { access_token: string; refresh_token: string };
    expect((await token(exchange)).statusCode).toBe(400);
    expect((await listTools(access_token)).statusCode).toBe(401);

    // A second connection: refresh once, then replay the old refresh token.
    const again = newPkce();
    const code2 = await codeFor(clientId, again.challenge);
    const t2 = (
      await token({
        grant_type: "authorization_code",
        client_id: clientId,
        code: code2,
        redirect_uri: REDIRECT,
        code_verifier: again.verifier,
      })
    ).json() as { refresh_token: string };
    const rotated = await token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: t2.refresh_token,
    });
    expect(rotated.statusCode).toBe(200);
    const live = rotated.json() as { access_token: string };
    const replay = await token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: t2.refresh_token,
    });
    expect(replay.statusCode).toBe(400);
    expect((await listTools(live.access_token)).statusCode).toBe(401);
    expect(refresh_token).not.toBe(t2.refresh_token);
  });

  it("sends a denial back to the app, and refuses an account without a subscription", async () => {
    const clientId = await register();
    const denied = await decide(await requestIdFor(clientId, newPkce().challenge), paidCookie, false);
    expect(new URL((denied.json() as { redirectTo: string }).redirectTo).searchParams.get("error")).toBe(
      "access_denied",
    );

    const id = await requestIdFor(clientId, newPkce().challenge);
    const free = await decide(id, freeCookie, true);
    expect(free.statusCode).toBe(403);
    // Refused before it was spent: the paid owner of the same browser can still answer.
    expect((await decide(id, paidCookie, false)).statusCode).toBe(200);
  });

  it("identifies a client by its metadata document URL", async () => {
    const { verifier, challenge } = newPkce();
    const id = await requestIdFor(CIMD_ID, challenge);
    expect(metadataFetches).toBe(1);
    const page = await app.inject({
      method: "GET",
      url: `/oauth/requests/${id}`,
      headers: { cookie: paidCookie },
    });
    expect(page.json()).toMatchObject({
      client: { name: "Metadata Agent", verified: true, idHost: "client.example.com" },
    });
    const res = await decide(id, paidCookie, true);
    const code = new URL((res.json() as { redirectTo: string }).redirectTo).searchParams.get("code")!;
    const issued = await token({
      grant_type: "authorization_code",
      client_id: CIMD_ID,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(issued.statusCode).toBe(200);
    // Cached: a second sign-in doesn't fetch the document again.
    await requestIdFor(CIMD_ID, newPkce().challenge);
    expect(metadataFetches).toBe(1);
    const grant = await prisma.oAuthGrant.findFirst({ where: { clientId: CIMD_ID, userId: paidUserId } });
    expect(grant?.revokedAt).toBeNull();
  });
});
