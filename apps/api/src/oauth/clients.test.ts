import { describe, expect, it } from "vitest";
import {
  cleanName,
  isMetadataClientId,
  parseRegistration,
  redirectUriAllowed,
  redirectUriProblem,
} from "./clients.js";

describe("OAuth redirect URIs", () => {
  it("takes https anywhere, http only on this machine, and app schemes", () => {
    expect(redirectUriProblem("https://claude.ai/api/mcp/auth_callback")).toBeNull();
    expect(redirectUriProblem("http://127.0.0.1:33418/callback")).toBeNull();
    expect(redirectUriProblem("http://localhost/callback")).toBeNull();
    expect(redirectUriProblem("cursor://anysphere.cursor-mcp/oauth/callback")).toBeNull();
    expect(redirectUriProblem("http://evil.example.com/cb")).not.toBeNull();
    expect(redirectUriProblem("javascript:alert(1)")).not.toBeNull();
    expect(redirectUriProblem("https://example.com/cb#frag")).not.toBeNull();
    expect(redirectUriProblem(42)).not.toBeNull();
  });

  it("matches exactly, except a loopback port", () => {
    expect(redirectUriAllowed("https://a.example/cb", ["https://a.example/cb"])).toBe(true);
    expect(redirectUriAllowed("https://a.example/cb2", ["https://a.example/cb"])).toBe(false);
    expect(redirectUriAllowed("http://127.0.0.1:5555/cb", ["http://127.0.0.1/cb"])).toBe(true);
    expect(redirectUriAllowed("http://127.0.0.1:5555/other", ["http://127.0.0.1/cb"])).toBe(false);
  });
});

describe("client registration", () => {
  it("takes public clients only", () => {
    const ok = parseRegistration({ client_name: "Agent", redirect_uris: ["https://a.example/cb"] }, "x");
    expect(ok.ok).toBe(true);
    const secret = parseRegistration(
      { redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "client_secret_basic" },
      "x",
    );
    expect(secret.ok).toBe(false);
    expect(parseRegistration({ redirect_uris: [] }, "x").ok).toBe(false);
  });

  it("strips control and bidi characters from a self-chosen name", () => {
    expect(cleanName("Claude\u202e\u200bevil\n", "x")).toBe("Claudeevil");
    expect(cleanName(undefined, "fallback")).toBe("fallback");
  });

  it("knows a metadata document client id from a registered one", () => {
    expect(isMetadataClientId("https://client.example.com/oauth/client.json")).toBe(true);
    expect(isMetadataClientId("https://client.example.com")).toBe(false);
    expect(isMetadataClientId("http://client.example.com/x.json")).toBe(false);
    expect(isMetadataClientId("https://127.0.0.1/x.json")).toBe(false);
    expect(isMetadataClientId("tsc_abc")).toBe(false);
  });
});
