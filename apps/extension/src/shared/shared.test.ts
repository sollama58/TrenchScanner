import { namedRate, quotedRateLong, quotedRateShort } from "./rate";
import { describe, expect, it, vi } from "vitest";
import { alertNotice, panelAlerts } from "./alerts";
import { api, CALL_TIMEOUT_MS } from "./api";
import bs58 from "bs58";
import { base58Length, isMintAddress, mintsIn } from "./mint";
import { DEFAULT_SETTINGS } from "./settings";
import { token } from "./testToken";
import type { OverlaySettings } from "./types";
import { alertCall, devReading, firstAlert, trendOf, verdictFor } from "./verdict";

const MINT = "So11111111111111111111111111111111111111112";
const PUMP = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";

const call = {
  model: "rules",
  name: "Runner A",
  tier: "high",
  confidence: 74,
  calibratedPct: 74.4,
  at: new Date().toISOString(),
  mcapUsd: 6_100,
};
const match = { filterId: "f1", filterName: "Clean launch", at: new Date().toISOString(), mcapUsd: 6_100 };

describe("mint addresses", () => {
  it("accepts only base58 that decodes to 32 bytes", () => {
    expect(base58Length(MINT)).toBe(32);
    expect(isMintAddress(MINT)).toBe(true);
    expect(isMintAddress(PUMP)).toBe(true);
    expect(isMintAddress("GPs…pump")).toBe(false);
    expect(isMintAddress("0OIl".repeat(10))).toBe(false);
    // A transaction signature is base58 too, but 64 bytes and too long.
    expect(isMintAddress("5".repeat(88))).toBe(false);
  });
});

describe("row verdicts", () => {
  it("rings model, filter and both, with the model's odds on the badge", () => {
    expect(verdictFor(token({ modelCalls: [call] }), DEFAULT_SETTINGS)).toMatchObject({
      ring: "model",
      badge: "Runner A · 74% like it 2x",
    });
    expect(verdictFor(token({ filterMatches: [match] }), DEFAULT_SETTINGS)).toMatchObject({
      ring: "filter",
      badge: "Clean launch",
    });
    expect(verdictFor(token({ modelCalls: [call], filterMatches: [match] }), DEFAULT_SETTINGS).ring).toBe(
      "both",
    );
    expect(verdictFor(token(), DEFAULT_SETTINGS).ring).toBeNull();
  });

  it("keeps model rings to AI buys when asked, and honours the ring switches", () => {
    const aiOnly: OverlaySettings = {
      ...DEFAULT_SETTINGS,
      rings: { ...DEFAULT_SETTINGS.rings, aiBuyOnly: true },
    };
    expect(verdictFor(token({ modelCalls: [call] }), aiOnly).ring).toBeNull();
    const buy = { decision: "buy", probability2x: 0.6, reasoning: null, at: call.at };
    expect(verdictFor(token({ modelCalls: [call], ai: buy }), aiOnly).ring).toBe("model");
    const noFilters: OverlaySettings = {
      ...DEFAULT_SETTINGS,
      rings: { ...DEFAULT_SETTINGS.rings, filterMatches: false },
    };
    expect(verdictFor(token({ filterMatches: [match] }), noFilters).ring).toBeNull();
  });

  it("grades flags against their limits and rings red only when nothing alerted", () => {
    const risky = token({ stats: { ...token().stats!, bundledSupplyPct: 38, linkedWalletPct: 20 } });
    const v = verdictFor(risky, DEFAULT_SETTINGS);
    expect(v.ring).toBe("risk");
    expect(v.badge).toBe("BNDL 38%");
    expect(v.flags.find((f) => f.id === "bundledSupplyPct")?.level).toBe("hi");
    expect(v.flags.find((f) => f.id === "linkedWalletPct")?.level).toBe("mid");
    // Off by default, so not read.
    expect(v.flags.some((f) => f.id === "devWalletPct")).toBe(false);
    const alerted = verdictFor({ ...risky, modelCalls: [call] }, DEFAULT_SETTINGS);
    expect(alerted).toMatchObject({ ring: "model", risky: true });
    const noRisk: OverlaySettings = {
      ...DEFAULT_SETTINGS,
      rings: { ...DEFAULT_SETTINGS.rings, riskRing: false },
    };
    expect(verdictFor(risky, noRisk).ring).toBeNull();
  });
});

describe("the alerting call", () => {
  it("is the earliest, whatever order the API sends them in", () => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const later = {
      model: "b",
      name: "Late model",
      tier: "high",
      confidence: 90,
      calibratedPct: 60,
      at: at(1),
      mcapUsd: 30_000,
    };
    const first = {
      model: "a",
      name: "First model",
      tier: "high",
      confidence: 70,
      calibratedPct: 40,
      at: at(10),
      mcapUsd: 6_000,
    };
    const t = token({ modelCalls: [later, first] });
    const v = verdictFor(t, DEFAULT_SETTINGS);
    expect(v.badge).toBe("First model · 40% like it 2x");
    expect(alertCall(t)).toBe(first);
    expect(firstAlert(t)?.mcapUsd).toBe(6_000);
  });
});

describe("the panel's alerts (user ask 2026-10-25)", () => {
  it("leaves out coins failing the safety screen only with the option on, and says why in a notice", () => {
    const match = [{ filterId: "f", filterName: "Fresh", at: new Date().toISOString(), mcapUsd: 4_000 }];
    const failing = token({
      mint: "F".repeat(44),
      filterMatches: match,
      safety: { passed: false, reasons: ["mint authority active"], at: "" },
    });
    const passing = token({ filterMatches: match, safety: { passed: true, reasons: [], at: "" } });
    const unalerted = token({ mint: "U".repeat(44) });
    const mints = (hideUnsafe: boolean) =>
      panelAlerts([failing, passing, unalerted], DEFAULT_SETTINGS, { hideUnsafe }).map((a) => a.token.mint);
    expect(mints(false)).toEqual([failing.mint, passing.mint]);
    expect(mints(true)).toEqual([passing.mint]);
    expect(alertNotice(failing)).toEqual({
      title: "RING · Fresh",
      message: "Market cap $5.1K · fails the safety screen",
    });
  });
});

describe("five-minute trends and the dev's record", () => {
  it("arrows a flag that moved by two points (or one wallet) since the earlier scan", () => {
    const t = (bundled: number, snipers: number) =>
      token({
        stats: {
          ...token().stats!,
          bundledSupplyPct: 9,
          sniperTopHolderCount: 3,
          earlier: {
            takenAt: new Date().toISOString(),
            bundledSupplyPct: bundled,
            sniperTopHolderCount: snipers,
          },
        },
      });
    expect(trendOf("bundledSupplyPct", t(5, 3))).toBe("↑");
    expect(trendOf("bundledSupplyPct", t(8, 3))).toBe("");
    expect(trendOf("bundledSupplyPct", t(12, 3))).toBe("↓");
    expect(trendOf("sniperTopHolderCount", t(9, 2))).toBe("↑");
    // No earlier scan (or an older API): no arrow.
    expect(trendOf("bundledSupplyPct", token())).toBe("");
  });

  it("reads the creator's launches, its level from the launch score, and its funder's family", () => {
    expect(devReading(token())).toBeNull();
    expect(devReading(token({ dev: { wallet: MINT, record: null, family: null } }))).toMatchObject({
      short: "DEV new",
      level: "ok",
      family: null,
    });
    const risky = devReading(
      token({
        dev: {
          wallet: MINT,
          record: { score: 82, launches: 6, inBand: 2, wins: 0, stops: 4 },
          family: { creators: 5, score: 75, launches: 19, inBand: 4, wins: 1, stops: 9 },
        },
      }),
    );
    expect(risky).toEqual({
      short: "DEV 6L 0W",
      text: "6 launches, 0 won, 4 stopped out",
      level: "hi",
      family: "Funder paid for 5 creators: 19 launches, 1 won",
    });
  });
});

/**
 * Program audit 2026-11-28, EX-21: the badge said "Gems 20%" and the tooltip "20% to 2x", which
 * reads as this coin's chance. Under 35% the number is the model's rate over all its recent
 * alerts, and the words have to say so (the site's rates.ts calibratedRateLabel).
 */
describe("the quoted 2x rate's words", () => {
  it("says a rate under the band line is the model's recent record", () => {
    expect(quotedRateShort(20.4)).toBe("20% recent 2x");
    expect(quotedRateLong(20.4)).toBe("20% of its recent alerts 2x'd");
    expect(namedRate("Gems", 20.4)).toBe("Gems · 20% recent 2x");
  });

  it("says a rate from the band line up is alerts ranked like this one", () => {
    expect(quotedRateShort(35)).toBe("35% like it 2x");
    expect(quotedRateLong(41.2)).toBe("41% of alerts like it 2x'd");
  });

  it("prints the name alone when the call carries no rate", () => {
    expect(namedRate("Gems", null)).toBe("Gems");
  });
});

describe("API calls (audit 2026-11-28, EX-25)", () => {
  it("gives a call that brings no deadline of its own a 15 s one", async () => {
    const signals: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Response(JSON.stringify({ tokens: [] }), { status: 200 });
    });
    try {
      await api.feed("tsx_key");
      await api.me("tsx_key");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(CALL_TIMEOUT_MS).toBe(15_000);
    expect(signals).toHaveLength(2);
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
  });
});

describe("a secret key on a page is never read as a mint (security audit 2026-12-16)", () => {
  // Deterministic 64-byte "secret keys" in the 87-88 character base58 a wallet exports.
  const secrets = Array.from({ length: 200 }, (_, n) =>
    bs58.encode(Uint8Array.from({ length: 64 }, (_, i) => (i * 37 + n * 101 + 13) % 256)),
  );

  it("finds no mint inside a longer base58 run", () => {
    for (const secret of secrets) {
      expect(mintsIn(secret)).toEqual([]);
      expect(mintsIn(`https://x.example/k/${secret}?a=1`)).toEqual([]);
      expect(mintsIn(`${MINT}${secret}`)).toEqual([]);
    }
  });

  it("still finds a whole address beside other text", () => {
    expect(mintsIn(`SOLANA:${PUMP}-NEW`)).toEqual([PUMP]);
    expect(mintsIn(`/sol/token/ab12_${MINT}`)).toEqual([MINT]);
    expect(mintsIn(`https://pump.fun/coin/${PUMP}?x=1 ${MINT}`)).toEqual([PUMP, MINT]);
  });
});

describe("usdShort", async () => {
  const { usdShort } = await import("./format");
  it("picks the unit after rounding", () => {
    expect(usdShort(840)).toBe("$840");
    expect(usdShort(999.6)).toBe("$1.0K");
    expect(usdShort(12_400)).toBe("$12.4K");
    expect(usdShort(999_960)).toBe("$1.0M");
    expect(usdShort(999_600, 0)).toBe("$1.0M");
    expect(usdShort(999_400, 0)).toBe("$999K");
    expect(usdShort(3_140_000)).toBe("$3.1M");
    expect(usdShort(999_960_000)).toBe("$1.0B");
  });
});
