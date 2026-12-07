/**
 * New Pairs safety cuts: why a scored token is kept off the list, or null. Pure, no
 * I/O. The scoring pass stores the answer as NewPairToken.unlistedReason, which the
 * list, the token page and the holder shortlist all leave out.
 *
 *   authority_enabled  mint or freeze authority still on (Jupiter's audit)
 *   blocked_name       the name is on the admin's blocklist (NewPairSettings.blockedNames)
 *   jupiter_suspicious Jupiter's audit flags the token (audit.isSus)
 *   concentrated       the top 10 wallets hold SAFETY_REJECT_TOP10_HOLDER_PCT or more
 *   fake_holders       the top 10 wallets hold almost nothing (FAKE_BOOK)
 *
 * The concentration cut is the alert screen's own (screenCuts.ts). Both holder cuts read
 * the finder's top-50 sample, which leaves out pools, curves, lockers and burn wallets,
 * so a pool's share is never read as a holder's. A token with no sample yet is not
 * judged on them. They read the latest complete sample whatever its age: an unlisted
 * token leaves the holder shortlist and is not sampled again, so an age limit would
 * relist it once its sample aged out, re-check it (credits) and unlist it again, every
 * 36 hours.
 *
 * fake_holders, 2026-12-07 (on HolDEX): a farm deploys the same names over and over
 * ("GOTF", "American Crypto Reserve", "United States Oil Fund", ...), each with ~2,000-3,000
 * holders whose top 10 own 0.2-3.2% of the supply in near-identical bags, organic score 0
 * and market caps of $2M-$250M. On that day's list 39 of the 103 sampled tokens had a top
 * 10 under 3.3%, every one from that farm; the lowest real token was at 3.8%.
 */

import { SAFETY_REJECT_TOP10_HOLDER_PCT } from "../screenCuts.js";
import type { StoredMarket } from "./score.js";

export type UnlistedReason =
  "authority_enabled" | "blocked_name" | "jupiter_suspicious" | "concentrated" | "fake_holders";

/** Under `pct` always; under `bundledPct` when the top ten hold equal bags. */
export const FAKE_BOOK = { pct: 2, bundledPct: 5 } as const;

/**
 * The spam names the owner asked to exclude on 2026-12-07, spelled as given, plus the
 * spelling the live tokens use ("Ventures"). Editable in the admin panel; this is what an
 * unset setting reads as.
 */
export const DEFAULT_BLOCKED_NAMES: readonly string[] = Object.freeze([
  "American Crypto Reserve",
  "UOX",
  "National Oil Fund",
  "United States Oil Index",
  "United States Oil Venutres",
  "United States Oil Ventures",
  "GOTF",
  "United States Oil Fund",
  "UBF",
]);

/**
 * The form names are compared in: the whole name, case and surrounding or repeated spaces
 * ignored ("NATIONAL OIL FUND " is "National Oil Fund"). Only a complete match counts.
 */
export function normalizeName(name: unknown): string {
  return typeof name === "string" ? name.trim().replace(/\s+/g, " ").toLowerCase() : "";
}

export interface SafetyInput {
  name: string | null;
  market: StoredMarket | null;
  sample: { top10: number | null; equalBags: boolean } | null;
}

export function unlistedReason(
  { name, market, sample }: SafetyInput,
  blocked: ReadonlySet<string> = new Set(),
): UnlistedReason | null {
  const audit = market?.audit ?? {};
  if (audit.mintAuthorityDisabled === false || audit.freezeAuthorityDisabled === false)
    return "authority_enabled";
  const key = normalizeName(name);
  if (key && blocked.has(key)) return "blocked_name";
  if (audit.isSus === true) return "jupiter_suspicious";
  const top10 = sample?.top10;
  if (typeof top10 === "number" && Number.isFinite(top10)) {
    if (top10 >= SAFETY_REJECT_TOP10_HOLDER_PCT) return "concentrated";
    if (top10 < FAKE_BOOK.pct || (sample?.equalBags && top10 < FAKE_BOOK.bundledPct)) return "fake_holders";
  }
  return null;
}
