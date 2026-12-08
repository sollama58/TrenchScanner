import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import bs58 from "bs58";

/**
 * The pools a coin trades in that its address alone names: its Pump.fun bonding curve and the
 * canonical PumpSwap pool it graduates into (quoted in SOL). Axiom's and Terminal's coin pages are
 * named by such a pool, so a coin whose pool is the page's address is the page's coin, whatever
 * else the page links to (user report 2026-12-08: the coin window showed another coin than the
 * Terminal page did). The same seeds as packages/core/src/venueAccounts.ts.
 */
const PUMP_FUN = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const PUMP_SWAP = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const WRAPPED_SOL = "So11111111111111111111111111111111111111112";

const text = (s: string) => new TextEncoder().encode(s);
const PDA_MARKER = text("ProgramDerivedAddress");

function onCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.ExtendedPoint.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}

function programAddress(seeds: Uint8Array[], program: string): string {
  const programId = bs58.decode(program);
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, Uint8Array.of(bump), programId, PDA_MARKER];
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    const candidate = sha256(all);
    if (!onCurve(candidate)) return bs58.encode(candidate);
  }
  return "";
}

/** Each mint's pools, worked out once: a page is looked over often and names the same coins. */
const known = new Map<string, readonly string[]>();
const MAX_KNOWN = 2_000;

export function poolsOf(mintAddress: string): readonly string[] {
  const cached = known.get(mintAddress);
  if (cached) return cached;
  let pools: string[] = [];
  try {
    const mint = bs58.decode(mintAddress);
    if (mint.length === 32) {
      const creator = programAddress([text("pool-authority"), mint], PUMP_FUN);
      pools = [
        programAddress([text("bonding-curve"), mint], PUMP_FUN),
        programAddress(
          [text("pool"), new Uint8Array([0, 0]), bs58.decode(creator), mint, bs58.decode(WRAPPED_SOL)],
          PUMP_SWAP,
        ),
      ];
    }
  } catch {
    pools = [];
  }
  if (known.size >= MAX_KNOWN) known.clear();
  known.set(mintAddress, pools);
  return pools;
}
