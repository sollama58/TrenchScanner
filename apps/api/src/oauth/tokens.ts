import { createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";

/**
 * OAuth secrets for the MCP server (routes/oauth.ts). Every one is 32 random bytes behind a
 * prefix that says what it is, and only its HMAC is stored, peppered from JWT_SECRET and
 * domain-separated from the Model Alert keys' pepper.
 */
export const ACCESS_TOKEN_PREFIX = "tsat_";
export const REFRESH_TOKEN_PREFIX = "tsrt_";
export const AUTH_CODE_PREFIX = "tsac_";
export const CLIENT_ID_PREFIX = "tsc_";

/** One hour: short enough that a revoked grant's last token dies soon after. */
export const ACCESS_TOKEN_TTL_MS = 60 * 60_000;
/** Thirty days, rotated on every use. */
export const REFRESH_TOKEN_TTL_MS = 30 * 86_400_000;
/** The code is redeemed seconds after the redirect; five minutes covers a slow client. */
export const AUTH_CODE_TTL_MS = 5 * 60_000;
/** How long the consent page may stay open: sign-in, maybe a wallet popup, then Allow. */
export const AUTH_REQUEST_TTL_MS = 15 * 60_000;

/** The one scope: read the MCP server's tools and resources. */
export const MCP_SCOPE = "mcp:read";

const SECRET_SHAPE = /^ts(at|rt|ac)_[A-Za-z0-9_-]{43}$/;

export function newSecret(prefix: string): string {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

export function isAccessTokenShape(value: string): boolean {
  return value.startsWith(ACCESS_TOKEN_PREFIX) && SECRET_SHAPE.test(value);
}

export function isSecretShape(value: string, prefix: string): boolean {
  return value.startsWith(prefix) && SECRET_SHAPE.test(value);
}

function pepper(serverSecret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", serverSecret, "trenchscanner-oauth-token", "hmac", 32));
}

/** HMAC-SHA256 hex of a token or code. The secret itself is never stored. */
export function hashSecret(secret: string, serverSecret: string): string {
  return createHmac("sha256", pepper(serverSecret)).update(secret).digest("hex");
}

/** A random id for an authorization request: the consent page's link carries it. */
export function newRequestId(): string {
  return randomBytes(24).toString("base64url");
}

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge (RFC 7636). */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return createHash("sha256").update(verifier).digest("base64url") === challenge;
}
