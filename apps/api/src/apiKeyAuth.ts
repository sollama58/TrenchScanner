import { prisma, resolveAccess } from "@trenchscanner/core";
import type { ModelAlertClient } from "./modelAlertHub.js";
import {
  hashModelAlertKey,
  isModelAlertKeyShape,
  modelAlertKeyAccess,
  modelAlertKeyDeniedMessage,
  modelAlertKeyMatches,
} from "./modelAlertKey.js";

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
