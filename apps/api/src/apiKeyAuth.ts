import { prisma, resolveAccess } from "@trenchscanner/core";
import type { ModelAlertClient } from "./modelAlertHub.js";
import {
  hashModelAlertKey,
  isModelAlertKeyShape,
  modelAlertKeyAccess,
  modelAlertKeyDeniedMessage,
  modelAlertKeyMatches,
} from "./modelAlertKey.js";
import { hashSecret, isAccessTokenShape } from "./oauth/tokens.js";

/** Stand-in HMAC so a missing row still pays for a constant-time compare. */
const DUMMY_HASH = "0".repeat(64);

export type ApiKeyCaller = Omit<ModelAlertClient, "openedAt">;

export type ApiKeyAuthResult =
  { ok: true; client: ApiKeyCaller } | { ok: false; status: 401 | 403; error: string };

/**
 * Checks a user API key (`tsma_`, minted in Settings) for the Model Alert websocket and the MCP
 * endpoint: a live, unrevoked key whose user still has admin, whitelist or paid subscription
 * access (modelAlertKeyAccess). Unknown and revoked keys get the same 401, so a revoked key
 * learns nothing more than a guessed one.
 */
export async function authenticateApiKey(
  secret: string,
  admins: ReadonlySet<string>,
  serverSecret: string,
): Promise<ApiKeyAuthResult> {
  if (!isModelAlertKeyShape(secret)) return { ok: false, status: 401, error: "invalid_api_key" };
  const row = await prisma.userApiKey.findUnique({
    where: { secretHash: hashModelAlertKey(secret, serverSecret) },
    select: {
      id: true,
      revokedAt: true,
      secretHash: true,
      user: { select: { id: true, walletAddress: true } },
    },
  });
  const matches = modelAlertKeyMatches(secret, row?.secretHash ?? DUMMY_HASH, serverSecret);
  // Unknown and revoked are the same answer, so a revoked key does not connect.
  if (!row || !matches || row.revokedAt) return { ok: false, status: 401, error: "invalid_api_key" };

  const access = await resolveAccess(row.user.walletAddress, admins);
  if (!modelAlertKeyAccess(access)) {
    return { ok: false, status: 403, error: modelAlertKeyDeniedMessage(access.reason) };
  }
  return { ok: true, client: { userId: row.user.id, keyId: row.id, walletAddress: row.user.walletAddress } };
}

/** A grant's lastUsedAt is written at most this often, so a busy agent doesn't write on every call. */
const GRANT_TOUCH_MS = 60_000;
const grantTouchedAt = new Map<string, number>();

/**
 * Checks an OAuth access token (`tsat_`, routes/oauth.ts) for the MCP endpoint: live, not
 * revoked, its connection not revoked, issued for this very server URL (RFC 8707: a token minted
 * for another host or resource is refused), and its user still with paid access.
 */
export async function authenticateAccessToken(
  token: string,
  admins: ReadonlySet<string>,
  serverSecret: string,
  resource: string,
): Promise<ApiKeyAuthResult> {
  if (!isAccessTokenShape(token)) return { ok: false, status: 401, error: "invalid_token" };
  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashSecret(token, serverSecret) },
    select: {
      kind: true,
      expiresAt: true,
      revokedAt: true,
      grant: {
        select: {
          id: true,
          revokedAt: true,
          resource: true,
          user: { select: { id: true, walletAddress: true } },
        },
      },
    },
  });
  if (
    !row ||
    row.kind !== "access" ||
    row.revokedAt ||
    row.grant.revokedAt ||
    row.expiresAt.getTime() <= Date.now() ||
    row.grant.resource !== resource
  ) {
    return { ok: false, status: 401, error: "invalid_token" };
  }
  const access = await resolveAccess(row.grant.user.walletAddress, admins);
  if (!modelAlertKeyAccess(access)) {
    return { ok: false, status: 403, error: modelAlertKeyDeniedMessage(access.reason) };
  }
  const now = Date.now();
  if ((grantTouchedAt.get(row.grant.id) ?? 0) < now - GRANT_TOUCH_MS) {
    grantTouchedAt.set(row.grant.id, now);
    if (grantTouchedAt.size > 10_000) grantTouchedAt.clear();
    await prisma.oAuthGrant.update({ where: { id: row.grant.id }, data: { lastUsedAt: new Date(now) } });
  }
  return {
    ok: true,
    client: {
      userId: row.grant.user.id,
      keyId: `oauth:${row.grant.id}`,
      walletAddress: row.grant.user.walletAddress,
    },
  };
}
