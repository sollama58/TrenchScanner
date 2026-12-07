/**
 * The three graduation detectors against real mainnet transactions (trimmed to the fields
 * matchGraduation reads; fetched 2026-11-12 with encoding "json", on HolDEX).
 */
import { readFileSync } from "node:fs";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { matchGraduation, type Graduation, type RawTransaction } from "./detectors.js";
import { DETECTORS, WSOL, discriminator, enabledDetectors } from "./launchpads.js";

type Tx = RawTransaction & {
  meta: {
    preTokenBalances?: { mint: string }[];
    postTokenBalances?: { mint: string }[];
    loadedAddresses: { writable?: string[]; readonly?: string[] };
  };
};
const fx = JSON.parse(readFileSync(new URL("./graduations.fixture.json", import.meta.url), "utf8")) as Record<
  string,
  Tx
>;
const tx = (name: string): Tx => {
  const t = fx[name];
  if (!t) throw new Error(`no fixture ${name}`);
  return t;
};

const mintsOf = (t: Tx, list: "preTokenBalances" | "postTokenBalances") =>
  new Set((t.meta[list] ?? []).map((b) => b.mint));
// The graduating token is the one the curve already held: in both balance lists, and not
// the SOL side. Independent of the instruction layout the detector relies on.
function expectedMints(t: Tx): string[] {
  const pre = mintsOf(t, "preTokenBalances");
  return [...mintsOf(t, "postTokenBalances")].filter((m) => pre.has(m) && m !== WSOL);
}
const grad = (g: ReturnType<typeof matchGraduation>): Graduation => {
  if (!g || "unhandled" in g) throw new Error("not a graduation");
  return g;
};

describe("matchGraduation", () => {
  it("reads a Pump.fun migrate_v2 that created the pool", () => {
    const t = tx("pumpV2Real");
    const g = grad(matchGraduation(DETECTORS.pumpfun, t));
    expect(expectedMints(t)).toEqual([g.mint]);
    expect(g.quoteMint).toBe(WSOL);
    expect(g.instruction).toBe("migrate_v2");
    expect(g.signature).toBe(t.transaction?.signatures?.[0]);
    expect(g.slot).toBe(t.slot);
    expect(g.graduatedAt).toBe((t.blockTime as number) * 1000);
  });

  it("ignores the duplicate migrate that did nothing", () => {
    expect(matchGraduation(DETECTORS.pumpfun, tx("pumpV2NoOp"))).toBeNull();
    expect(matchGraduation(DETECTORS.pumpfun, tx("pumpVersion1"))).toBeNull();
  });

  it("reads the older Pump.fun migrate instruction too", () => {
    const t = tx("pumpLegacyMigrate");
    const g = grad(matchGraduation(DETECTORS.pumpfun, t));
    expect(expectedMints(t)).toEqual([g.mint]);
    expect(g.instruction).toBe("migrate");
    expect(g.quoteMint).toBe(WSOL);
  });

  it("names a coin quoted in another coin as itself, not its quote", () => {
    const t = tx("pumpCoinQuoted");
    const g = grad(matchGraduation(DETECTORS.pumpfun, t));
    const both = expectedMints(t);
    expect(both).toHaveLength(2);
    expect(both).toContain(g.mint);
    expect(both).toContain(g.quoteMint);
    expect(g.mint).not.toBe(g.quoteMint);
  });

  it("reads Meteora DBC migration_damm_v2, top level and inside a wrapper program", () => {
    for (const t of [tx("dbcTopLevel"), tx("dbcInner")]) {
      const g = grad(matchGraduation(DETECTORS["meteora-dbc"], t));
      expect(expectedMints(t)).toEqual([g.mint]);
      expect(g.quoteMint).toBe(WSOL);
      expect(g.instruction).toBe("migration_damm_v2");
    }
  });

  it("names a DBC token created and migrated in one transaction", () => {
    const t = tx("dbcCreateAndMigrate");
    const g = grad(matchGraduation(DETECTORS["meteora-dbc"], t));
    expect(mintsOf(t, "postTokenBalances").has(g.mint)).toBe(true);
    expect(g.mint).not.toBe(WSOL);
    expect(g.quoteMint).toBe(WSOL);
  });

  it("reads LaunchLab migrate_to_cpswap, SOL-quoted and coin-quoted", () => {
    const sol = grad(matchGraduation(DETECTORS.launchlab, tx("launchlabReal")));
    expect(expectedMints(tx("launchlabReal"))).toEqual([sol.mint]);
    expect(sol.quoteMint).toBe(WSOL);
    const coin = grad(matchGraduation(DETECTORS.launchlab, tx("launchlabCoinQuoted")));
    const both = expectedMints(tx("launchlabCoinQuoted"));
    expect(both).toContain(coin.mint);
    expect(both).toContain(coin.quoteMint);
    expect(coin.mint).not.toBe(coin.quoteMint);
  });

  it("ignores failed transactions and other instructions of the watched account", () => {
    expect(matchGraduation(DETECTORS.launchlab, tx("launchlabFailed"))).toBeNull();
    expect(matchGraduation(DETECTORS.launchlab, tx("launchlabConfig"))).toBeNull();
    expect(matchGraduation(DETECTORS.pumpfun, null)).toBeNull();
    expect(matchGraduation(DETECTORS.pumpfun, { meta: null })).toBeNull();
  });

  it("reads only its own program", () => {
    expect(matchGraduation(DETECTORS.launchlab, tx("pumpV2Real"))).toBeNull();
    expect(matchGraduation(DETECTORS.pumpfun, tx("dbcTopLevel"))).toBeNull();
    expect(matchGraduation(DETECTORS["meteora-dbc"], tx("launchlabReal"))).toBeNull();
  });

  it("reports a migration instruction with an unknown layout instead of guessing", () => {
    const t = JSON.parse(JSON.stringify(tx("launchlabReal"))) as Tx;
    const message = t.transaction?.message;
    const keys = [
      ...((message?.accountKeys ?? []) as string[]),
      ...(t.meta.loadedAddresses.writable ?? []),
      ...(t.meta.loadedAddresses.readonly ?? []),
    ];
    const ix = message?.instructions?.find(
      (i) => i.programIdIndex !== undefined && keys[i.programIdIndex] === DETECTORS.launchlab.program,
    );
    if (!ix) throw new Error("no LaunchLab instruction in the fixture");
    ix.data = bs58.encode(Buffer.from(discriminator("migrate_to_amm"), "hex"));
    expect(matchGraduation(DETECTORS.launchlab, t)).toEqual({ unhandled: "migrate_to_amm" });
  });

  it("refuses a mint position that names an account the transaction did not move", () => {
    const wrong = {
      ...DETECTORS.pumpfun,
      instructions: Object.fromEntries(
        Object.entries(DETECTORS.pumpfun.instructions).map(([d, l]) => [d, { ...l, mint: 0 }]),
      ),
    };
    expect(matchGraduation(wrong, tx("pumpV2Real"))).toBeNull();
  });
});

describe("enabledDetectors", () => {
  it("picks the named detectors; empty means all", () => {
    expect(enabledDetectors("").map((d) => d.id)).toEqual(["pumpfun", "meteora-dbc", "launchlab"]);
    expect(enabledDetectors("launchlab, pumpfun,nope").map((d) => d.id)).toEqual(["launchlab", "pumpfun"]);
  });
});
