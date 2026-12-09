import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { isPublicAddress, webhookUrlProblem } from "@trenchscanner/core";

/**
 * Who may ask a user to connect: an app registered here (dynamic registration, RFC 7591) or one
 * named by a Client ID Metadata Document (an https URL as its client_id, which the 2026-07-28 MCP
 * authorization spec prefers). Both end up as an OAuthClient row with a name and the exact
 * redirect URIs the consent may send a code to.
 */

/** Schemes a redirect may never use, whatever an app registers. */
const BLOCKED_SCHEMES = new Set([
  "javascript",
  "data",
  "file",
  "vbscript",
  "blob",
  "about",
  "ftp",
  "ws",
  "wss",
]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export const MAX_REDIRECT_URIS = 10;
const MAX_NAME_LENGTH = 100;

/**
 * Null when `raw` may be registered as a redirect URI, else why not: https anywhere, http only to
 * this machine's loopback (a desktop client's local listener, RFC 8252), or an app's own scheme
 * (cursor://, vscode://). No fragment and no credentials.
 */
export function redirectUriProblem(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return "not a string";
  if (raw.length > 2048) return "longer than 2048 characters";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not a URL";
  }
  if (url.hash) return "must not have a fragment";
  if (url.username || url.password) return "must not carry credentials";
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === "https") return url.hostname ? null : "needs a host";
  if (scheme === "http")
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) ? null : "http only to localhost";
  if (BLOCKED_SCHEMES.has(scheme) || !/^[a-z][a-z0-9+.-]*$/.test(scheme)) return "scheme not allowed";
  return null;
}

/**
 * Whether a redirect URI in a request is one the client registered: an exact match, except that
 * a loopback http redirect may use any port (RFC 8252 section 7.3: the port is chosen at run time).
 */
export function redirectUriAllowed(requested: string, registered: readonly string[]): boolean {
  if (registered.includes(requested)) return true;
  let asked: URL;
  try {
    asked = new URL(requested);
  } catch {
    return false;
  }
  if (asked.protocol !== "http:" || !LOOPBACK_HOSTS.has(asked.hostname.toLowerCase())) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return (
        reg.protocol === "http:" &&
        reg.hostname.toLowerCase() === asked.hostname.toLowerCase() &&
        reg.pathname === asked.pathname &&
        reg.search === asked.search
      );
    } catch {
      return false;
    }
  });
}

/** A display name with control characters and surrounding space removed, capped. */
export function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return name ? name.slice(0, MAX_NAME_LENGTH) : fallback;
}

/** An https URL to show beside the name, or null. */
export function cleanClientUri(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 512) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export interface ClientRegistration {
  name: string;
  clientUri: string | null;
  redirectUris: string[];
}

/**
 * Reads a dynamic registration body (RFC 7591) or a metadata document. Only public clients with
 * the authorization code grant and PKCE are accepted: no client secrets are issued or stored.
 */
export function parseRegistration(
  body: unknown,
  fallbackName: string,
): { ok: true; client: ClientRegistration } | { ok: false; error: string; description: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "invalid_client_metadata", description: "body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
    return {
      ok: false,
      error: "invalid_redirect_uri",
      description: `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} URIs`,
    };
  }
  for (const uri of uris) {
    const problem = redirectUriProblem(uri);
    if (problem)
      return {
        ok: false,
        error: "invalid_redirect_uri",
        description: `${String(uri).slice(0, 200)}: ${problem}`,
      };
  }
  const method = b.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") {
    return {
      ok: false,
      error: "invalid_client_metadata",
      description: "only public clients (token_endpoint_auth_method none, with PKCE) are supported",
    };
  }
  const grants = b.grant_types;
  if (
    grants !== undefined &&
    (!Array.isArray(grants) || grants.some((g) => g !== "authorization_code" && g !== "refresh_token"))
  ) {
    return {
      ok: false,
      error: "invalid_client_metadata",
      description: "grant_types may be authorization_code and refresh_token",
    };
  }
  return {
    ok: true,
    client: {
      name: cleanName(b.client_name, fallbackName),
      clientUri: cleanClientUri(b.client_uri),
      redirectUris: [...new Set(uris as string[])],
    },
  };
}

/**
 * Whether a client_id is a Client ID Metadata Document URL: https on 443, a public-looking host,
 * and a path (the draft requires one), no fragment.
 */
export function isMetadataClientId(clientId: string): boolean {
  if (!clientId.startsWith("https://")) return false;
  if (webhookUrlProblem(clientId) !== null) return false;
  try {
    const url = new URL(clientId);
    return url.pathname.length > 1 && !url.hash;
  } catch {
    return false;
  }
}

const METADATA_MAX_BYTES = 8_192;
const METADATA_TIMEOUT_MS = 5_000;

/** Answers only with public addresses, so the connect is pinned to what was checked. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses: LookupAddress[]) => {
    if (err) return callback(err, "", 0);
    if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) {
      return callback(
        Object.assign(new Error(`${hostname} is not public`), { code: "EADDRNOTPUBLIC" }),
        "",
        0,
      );
    }
    if ((options as { all?: boolean }).all) {
      return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
    }
    return callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export type MetadataFetcher = (url: string) => Promise<unknown>;

/**
 * GETs a Client ID Metadata Document: https only, public addresses only (checked at connect),
 * no redirects, at most 8 KB, 5 seconds. The document is an outsider's JSON: only the fields
 * parseRegistration reads are kept.
 */
export const fetchClientMetadata: MetadataFetcher = (raw) =>
  new Promise((resolve, reject) => {
    const url = new URL(raw);
    let settled = false;
    const done = (err: Error | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => done(new Error("metadata document timed out")), METADATA_TIMEOUT_MS);
    const req = httpsRequest(
      url,
      {
        method: "GET",
        headers: { accept: "application/json" },
        lookup: publicLookup,
        timeout: METADATA_TIMEOUT_MS,
      },
      (res) => {
        if (res.statusCode !== 200)
          return done(new Error(`metadata document answered ${res.statusCode ?? "?"}`));
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > METADATA_MAX_BYTES) return done(new Error("metadata document too large"));
          chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            done(null, JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            done(new Error("metadata document is not JSON"));
          }
        });
        res.on("error", (err) => done(err));
      },
    );
    req.on("timeout", () => done(new Error("metadata document timed out")));
    req.on("error", (err) => done(err));
    req.end();
  });
