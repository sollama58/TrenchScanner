import { describe, expect, it, vi } from "vitest";
import {
  adminWalletSet,
  appDomainForOrigin,
  appDomainList,
  corsOriginList,
  disabledGuards,
  loadEnv,
  resetEnvCacheForTests,
} from "./env.js";
import type { Env } from "./env.js";

function baseEnv(overrides: Partial<Env> = {}): Env {
  return {
    ADMIN_WALLET_ADDRESSES: "",
    CORS_ORIGINS: "",
    ...overrides,
  } as Env;
}

describe("adminWalletSet", () => {
  it("returns an empty set when unset - the Admin Panel is unreachable by default", () => {
    expect(adminWalletSet(baseEnv()).size).toBe(0);
  });

  it("parses a single address", () => {
    const set = adminWalletSet(
      baseEnv({ ADMIN_WALLET_ADDRESSES: "5BsFsz73yqe15X59thZnFEwPyE7NH3xP9ZvyZwNwf3Bz" }),
    );
    expect(set.has("5BsFsz73yqe15X59thZnFEwPyE7NH3xP9ZvyZwNwf3Bz")).toBe(true);
  });

  it("parses multiple comma-separated addresses and trims whitespace", () => {
    const set = adminWalletSet(baseEnv({ ADMIN_WALLET_ADDRESSES: " walletA , walletB ,walletC" }));
    expect(set).toEqual(new Set(["walletA", "walletB", "walletC"]));
  });

  it("drops empty entries from stray commas so they don't turn into a wildcard-like match", () => {
    const set = adminWalletSet(baseEnv({ ADMIN_WALLET_ADDRESSES: "walletA,,walletB," }));
    expect(set).toEqual(new Set(["walletA", "walletB"]));
    expect(set.has("")).toBe(false);
  });
});

// Same parsing shape as adminWalletSet - one shared regression guard for both list-style env vars.
describe("corsOriginList", () => {
  it("parses and trims a comma-separated list", () => {
    expect(corsOriginList(baseEnv({ CORS_ORIGINS: "https://a.example, https://b.example" }))).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
  });
});

describe("appDomainForOrigin", () => {
  const env = baseEnv({ PUBLIC_APP_DOMAIN: "holdex.live, trenchscanner-web.onrender.com" });

  it("lists every configured dashboard, first one first", () => {
    expect(appDomainList(env)).toEqual(["holdex.live", "trenchscanner-web.onrender.com"]);
  });

  it("binds a sign-in to the listed dashboard it came from", () => {
    expect(appDomainForOrigin(env, "https://trenchscanner-web.onrender.com")).toBe(
      "trenchscanner-web.onrender.com",
    );
    expect(appDomainForOrigin(env, "https://holdex.live")).toBe("holdex.live");
  });

  it("binds trenchscanner.app and its www host to themselves", () => {
    const prod = baseEnv({
      PUBLIC_APP_DOMAIN: "trenchscanner.app,www.trenchscanner.app,holdex.live,trenchscanner-web.onrender.com",
    });
    expect(appDomainForOrigin(prod, "https://trenchscanner.app")).toBe("trenchscanner.app");
    expect(appDomainForOrigin(prod, "https://www.trenchscanner.app")).toBe("www.trenchscanner.app");
    expect(appDomainForOrigin(prod, "https://holdex.live")).toBe("holdex.live");
  });

  it("falls back to the first listed domain for an unlisted, missing or malformed origin", () => {
    expect(appDomainForOrigin(env, "https://evil.example")).toBe("holdex.live");
    expect(appDomainForOrigin(env, undefined)).toBe("holdex.live");
    expect(appDomainForOrigin(env, "not a url")).toBe("holdex.live");
  });

  it("keeps the port, which is part of the SIWS domain", () => {
    const local = baseEnv({ PUBLIC_APP_DOMAIN: "localhost:5173" });
    expect(appDomainForOrigin(local, "http://localhost:5173")).toBe("localhost:5173");
    expect(appDomainForOrigin(local, "http://localhost:4000")).toBe("localhost:5173");
  });
});

describe("loadEnv", () => {
  it("buys every shortlisted FDSA alert on Opus's exit plan by default (owner, 2026-12-08)", () => {
    resetEnvCacheForTests();
    expect(loadEnv({ DATABASE_URL: "postgres://x" }).FDSA_ENTRY_SOURCE).toBe("screen-plan");
    resetEnvCacheForTests();
    expect(loadEnv({ DATABASE_URL: "postgres://x", FDSA_ENTRY_SOURCE: "decide" }).FDSA_ENTRY_SOURCE).toBe(
      "decide",
    );
    resetEnvCacheForTests();
  });

  it("waits for a full call of unnamed wallets unless WALLET_NAMES_ASK_NOW_AT says fewer (Helius audit 2026-12-15)", () => {
    resetEnvCacheForTests();
    expect(loadEnv({ DATABASE_URL: "postgres://x" }).WALLET_NAMES_ASK_NOW_AT).toBe(100);
    resetEnvCacheForTests();
    expect(
      loadEnv({ DATABASE_URL: "postgres://x", WALLET_NAMES_ASK_NOW_AT: "100" }).WALLET_NAMES_ASK_NOW_AT,
    ).toBe(100);
    // Past one call's 100 wallets would mean never reading a list at once.
    resetEnvCacheForTests();
    expect(() => loadEnv({ DATABASE_URL: "postgres://x", WALLET_NAMES_ASK_NOW_AT: "101" })).toThrow();
    resetEnvCacheForTests();
  });

  it("keeps the worker's supply readings 15 minutes unless WORKER_MINT_SUPPLY_TTL_SECONDS says (Helius audit 2026-12-15)", () => {
    resetEnvCacheForTests();
    expect(loadEnv({ DATABASE_URL: "postgres://x" }).WORKER_MINT_SUPPLY_TTL_SECONDS).toBe(900);
    resetEnvCacheForTests();
    expect(
      loadEnv({ DATABASE_URL: "postgres://x", WORKER_MINT_SUPPLY_TTL_SECONDS: "900" })
        .WORKER_MINT_SUPPLY_TTL_SECONDS,
    ).toBe(900);
    resetEnvCacheForTests();
    expect(() => loadEnv({ DATABASE_URL: "postgres://x", WORKER_MINT_SUPPLY_TTL_SECONDS: "0" })).toThrow();
    resetEnvCacheForTests();
  });

  it("re-reads the 12-12 outage's give-ups by default, and none when told off (Helius audit 2026-12-15)", () => {
    resetEnvCacheForTests();
    expect(loadEnv({ DATABASE_URL: "postgres://x" }).TRADE_TAPE_RETRY_GAVE_UP_WINDOW).toEqual({
      fromMs: Date.parse("2026-12-12T04:00:00Z"),
      toMs: Date.parse("2026-12-12T16:00:00Z"),
    });
    resetEnvCacheForTests();
    expect(
      loadEnv({ DATABASE_URL: "postgres://x", TRADE_TAPE_RETRY_GAVE_UP_WINDOW: "off" })
        .TRADE_TAPE_RETRY_GAVE_UP_WINDOW,
    ).toBeNull();
    resetEnvCacheForTests();
    expect(() =>
      loadEnv({ DATABASE_URL: "postgres://x", TRADE_TAPE_RETRY_GAVE_UP_WINDOW: "later/sooner" }),
    ).toThrow();
    resetEnvCacheForTests();
  });

  it("takes HELIUS_SENDER_URL only on a Helius host (the api key goes with it)", () => {
    resetEnvCacheForTests();
    expect(loadEnv({ DATABASE_URL: "postgres://x" }).HELIUS_SENDER_URL).toBe("");
    resetEnvCacheForTests();
    const ok = "https://fra-sender.helius-rpc.com/fast";
    expect(loadEnv({ DATABASE_URL: "postgres://x", HELIUS_SENDER_URL: ok }).HELIUS_SENDER_URL).toBe(ok);
    for (const bad of ["http://sender.helius-rpc.com/fast", "https://evil.example/fast", "not a url"]) {
      resetEnvCacheForTests();
      expect(() => loadEnv({ DATABASE_URL: "postgres://x", HELIUS_SENDER_URL: bad })).toThrow();
    }
    resetEnvCacheForTests();
  });

  it("cleans an API key pasted with spaces, quotes or a Bearer prefix", () => {
    for (const raw of ["  abc123 ", '"abc123"', "'abc123'", "Bearer abc123", " bearer  abc123\n"]) {
      resetEnvCacheForTests();
      const env = loadEnv({
        DATABASE_URL: "postgres://x",
        TOKENSAGE_API_KEY: raw,
        COINGECKO_API_KEY: raw,
        HELIUS_API_KEY: raw,
      });
      expect(env.TOKENSAGE_API_KEY).toBe("abc123");
      expect(env.COINGECKO_API_KEY).toBe("abc123");
      expect(env.HELIUS_API_KEY).toBe("abc123");
    }
    resetEnvCacheForTests();
  });

  it("reads TOKENSAGE_XREUSE_RESTORED_AT as a time, the measured default while unset, and refuses one it can't read", () => {
    resetEnvCacheForTests();
    expect(loadEnv({ DATABASE_URL: "postgres://x" }).TOKENSAGE_XREUSE_RESTORED_AT).toEqual(
      new Date("2026-10-25T00:00:00Z"),
    );
    resetEnvCacheForTests();
    // Empty is unset, as for every other key.
    expect(
      loadEnv({ DATABASE_URL: "postgres://x", TOKENSAGE_XREUSE_RESTORED_AT: " " })
        .TOKENSAGE_XREUSE_RESTORED_AT,
    ).toEqual(new Date("2026-10-25T00:00:00Z"));
    resetEnvCacheForTests();
    expect(
      loadEnv({ DATABASE_URL: "postgres://x", TOKENSAGE_XREUSE_RESTORED_AT: " 2026-10-24T12:00:00Z " })
        .TOKENSAGE_XREUSE_RESTORED_AT,
    ).toEqual(new Date("2026-10-24T12:00:00Z"));
    resetEnvCacheForTests();
    expect(() => loadEnv({ DATABASE_URL: "postgres://x", TOKENSAGE_XREUSE_RESTORED_AT: "tomorrow" })).toThrow(
      /TOKENSAGE_XREUSE_RESTORED_AT/,
    );
    resetEnvCacheForTests();
  });

  it("seats the Narrative model on the TokenSage flag alone, so the trainer and the scanner agree", () => {
    resetEnvCacheForTests();
    const off = loadEnv({ DATABASE_URL: "postgres://x" }).CURATOR_CONTESTANTS;
    expect(off).not.toContain("narrative");
    expect(off).not.toContain("narrative-blend");
    resetEnvCacheForTests();
    // The trainer has the flag but no key (render.yaml): it still trains the seat.
    expect(
      loadEnv({ DATABASE_URL: "postgres://x", TOKENSAGE_ENABLED: "true" }).CURATOR_CONTESTANTS,
    ).toContain("narrative");
    resetEnvCacheForTests();
    const on = loadEnv({
      DATABASE_URL: "postgres://x",
      TOKENSAGE_ENABLED: "true",
      TOKENSAGE_API_URL: "https://tokensage.example",
      TOKENSAGE_API_KEY: "k",
    });
    expect(on.CURATOR_CONTESTANTS).toContain("narrative");
    expect(on.CURATOR_CONTESTANTS).toContain("narrative-blend");
    expect(on.CURATOR_CONTESTANTS).toContain("linear");
    resetEnvCacheForTests();
  });

  it("drops a retired seat from the roster, by default or when a configured list still names it", () => {
    resetEnvCacheForTests();
    expect(loadEnv({ DATABASE_URL: "postgres://x" }).CURATOR_CONTESTANTS).not.toContain("ranker");
    resetEnvCacheForTests();
    expect(
      loadEnv({ DATABASE_URL: "postgres://x", CURATOR_CONTESTANTS: "linear,ranker,trees" })
        .CURATOR_CONTESTANTS,
    ).toEqual(["linear", "trees"]);
    resetEnvCacheForTests();
  });

  it("accepts 0 on the training guards, naming each one as off", () => {
    resetEnvCacheForTests();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const env = loadEnv({
        DATABASE_URL: "postgres://x",
        CURATOR_EVOLUTION_MIN_AGE_HOURS: "0",
        CURATOR_CHAMPION_MIN_LIVE_GRADED: "0",
      });
      expect(env.CURATOR_EVOLUTION_MIN_AGE_HOURS).toBe(0);
      expect(env.CURATOR_CHAMPION_MIN_LIVE_GRADED).toBe(0);
      expect(disabledGuards(env)).toEqual([
        "CURATOR_EVOLUTION_MIN_AGE_HOURS",
        "CURATOR_CHAMPION_MIN_LIVE_GRADED",
      ]);
      const warned = warn.mock.calls.map((c) => String(c[0]));
      expect(warned.filter((line) => line.includes("CURATOR_EVOLUTION_MIN_AGE_HOURS is 0"))).toHaveLength(1);
      expect(warned.filter((line) => line.includes("CURATOR_CHAMPION_MIN_LIVE_GRADED is 0"))).toHaveLength(1);
      expect(warned.some((line) => line.includes("CURATOR_GUARD_MAX_HOLD_HOURS"))).toBe(false);
    } finally {
      warn.mockRestore();
      resetEnvCacheForTests();
    }
  });

  it("refuses a JWT secret under 32 characters, the HS256 floor", () => {
    expect(() => loadEnv({ DATABASE_URL: "postgres://x", JWT_SECRET: "a".repeat(31) })).toThrow(
      /32 characters/,
    );
    expect(loadEnv({ DATABASE_URL: "postgres://x", JWT_SECRET: "a".repeat(32) }).JWT_SECRET).toHaveLength(32);
  });

  it("treats a blank numeric var as unset, not 0", () => {
    resetEnvCacheForTests();
    const env = loadEnv({
      DATABASE_URL: "postgres://x",
      CURATED_CONTENDER_RETRY_MINUTES: "",
      MCAP_FILTER_MIN: "  ",
    });
    expect(env.CURATED_CONTENDER_RETRY_MINUTES).toBeGreaterThan(0);
    expect(env.MCAP_FILTER_MIN).toBeGreaterThan(0);
    resetEnvCacheForTests();
  });
});
