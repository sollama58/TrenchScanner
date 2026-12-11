/**
 * New Pairs safety cuts: why a scored token is kept off the list, or null. Pure, no
 * I/O. The scoring pass stores the answer as NewPairToken.unlistedReason, which the
 * list, the token page and the holder shortlist all leave out.
 *
 *   authority_enabled  mint or freeze authority still on (Jupiter's audit)
 *   blocked_name       the name is on the admin's blocklist (NewPairSettings.blockedNames)
 *   jupiter_suspicious Jupiter's audit flags the token (audit.isSus)
 *   bundled_launch     a pump.fun curve filled in under SAFETY_MIN_PREBOND_SECONDS
 *   concentrated       the top 10 wallets hold SAFETY_REJECT_TOP10_HOLDER_PCT or more
 *   whale              one wallet holds over SAFETY_MAX_LARGEST_HOLDER_PCT
 *   fake_holders       the top 10 wallets hold almost nothing (FAKE_BOOK)
 *   risky_extensions   Token-2022 extensions that let the issuer take or freeze coins
 *   linked_wallets     SAFETY_REJECT_LINKED_COUNT of the top 25 paid for by one funder or each other
 *   cex_funded         SAFETY_REJECT_CEX_FUNDED_COUNT of the top 25 paid for by an exchange
 *   fresh_wallets      over SAFETY_MAX_FRESH_WALLET_PCT of the top 25 new or woken in the last day
 *
 * The concentration, whale and bundled-launch cuts are the alert screen's own (screenCuts.ts). The
 * holder cuts read
 * the finder's top-50 sample, which leaves out pools, curves, lockers and burn wallets,
 * so a pool's share is never read as a holder's. A token with no sample yet is not
 * judged on them. They read the latest complete sample whatever its age: an unlisted
 * token leaves the holder shortlist and is not sampled again, so an age limit would
 * relist it once its sample aged out, re-check it (credits) and unlist it again, every
 * 36 hours. A token with no sample is held to Jupiter's own top-holder share
 * (audit.topHoldersPercentage, the top 10 less pools, free with every market read) instead.
 *
 * 2026-12-11 (owner report): LIFT (64tHAh...pump) was listed with one wallet holding 76% of the
 * supply, paid for by the dev 40 minutes after a curve that filled in 2 seconds. Only the
 * shortlist (50 coins) is ever sampled, so it was never judged on holders at all, while Jupiter's
 * audit read 86.6% for its top ten the whole time. The whale and bundled-launch cuts came over from
 * the alert screen the same day, and the wallet and extension cuts after it (owner's yes, same day).
 * The wallet cuts read the top 25 of the sample (newPairsWalletChecks.ts) and apply once read,
 * scaled to fewer holders as the screen does (countCutFor).
 *
 * fake_holders, 2026-12-07 (on HolDEX): a farm deploys the same names over and over
 * ("GOTF", "American Crypto Reserve", "United States Oil Fund", ...), each with ~2,000-3,000
 * holders whose top 10 own 0.2-3.2% of the supply in near-identical bags, organic score 0
 * and market caps of $2M-$250M. On that day's list 39 of the 103 sampled tokens had a top
 * 10 under 3.3%, every one from that farm; the lowest real token was at 3.8%.
 */

import {
  countCutFor,
  SAFETY_COUNT_CUT_MIN_HOLDERS,
  SAFETY_MAX_FRESH_WALLET_PCT,
  SAFETY_MAX_LARGEST_HOLDER_PCT,
  SAFETY_MIN_PREBOND_SECONDS,
  SAFETY_REJECT_CEX_FUNDED_COUNT,
  SAFETY_REJECT_LINKED_COUNT,
  SAFETY_REJECT_MINT_EXTENSIONS,
  SAFETY_REJECT_TOP10_HOLDER_PCT,
} from "../screenCuts.js";
import type { SampleWallets, StoredMarket } from "./score.js";

export type UnlistedReason =
  | "authority_enabled"
  | "blocked_name"
  | "jupiter_suspicious"
  | "bundled_launch"
  | "concentrated"
  | "whale"
  | "fake_holders"
  | "risky_extensions"
  | "linked_wallets"
  | "cex_funded"
  | "fresh_wallets";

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
  sample: {
    top1?: number | null;
    top10: number | null;
    equalBags: boolean;
    wallets?: SampleWallets | null;
  } | null;
  /** The graduation (ms), for the bundled-launch cut. */
  graduatedAt?: number | null;
  /** Token-2022 extensions, null until read. */
  mintExtensions?: readonly string[] | null;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function unlistedReason(
  { name, market, sample, graduatedAt, mintExtensions }: SafetyInput,
  blocked: ReadonlySet<string> = new Set(),
): UnlistedReason | null {
  const audit = market?.audit ?? {};
  if (audit.mintAuthorityDisabled === false || audit.freezeAuthorityDisabled === false)
    return "authority_enabled";
  const key = normalizeName(name);
  if (key && blocked.has(key)) return "blocked_name";
  if (audit.isSus === true) return "jupiter_suspicious";
  if (mintExtensions?.some((e) => SAFETY_REJECT_MINT_EXTENSIONS.includes(e))) return "risky_extensions";
  const launchedAt = market?.launchedAt;
  if (isNum(launchedAt) && isNum(graduatedAt) && graduatedAt >= launchedAt)
    if ((graduatedAt - launchedAt) / 1000 < SAFETY_MIN_PREBOND_SECONDS) return "bundled_launch";
  const top10 = sample?.top10;
  if (isNum(top10)) {
    if (top10 >= SAFETY_REJECT_TOP10_HOLDER_PCT) return "concentrated";
    if (isNum(sample?.top1) && sample.top1 > SAFETY_MAX_LARGEST_HOLDER_PCT) return "whale";
    if (top10 < FAKE_BOOK.pct || (sample?.equalBags && top10 < FAKE_BOOK.bundledPct)) return "fake_holders";
  } else if (
    isNum(audit.topHoldersPercentage) &&
    audit.topHoldersPercentage >= SAFETY_REJECT_TOP10_HOLDER_PCT
  )
    return "concentrated";
  return walletReason(sample?.wallets);
}

/** The alert screen's wallet cuts over the sample's top 25, once read (rugScreen.ts). */
export function walletReason(w: SampleWallets | null | undefined): UnlistedReason | null {
  if (!w || !(w.checked > 0)) return null;
  if (isNum(w.linked) && w.linked >= countCutFor(SAFETY_REJECT_LINKED_COUNT, w.checked))
    return "linked_wallets";
  const cexOf = w.cexHolders ?? w.checked;
  if (isNum(w.cexFunded) && w.cexFunded >= countCutFor(SAFETY_REJECT_CEX_FUNDED_COUNT, cexOf))
    return "cex_funded";
  if (
    isNum(w.fresh) &&
    w.checked >= SAFETY_COUNT_CUT_MIN_HOLDERS &&
    (w.fresh / w.checked) * 100 > SAFETY_MAX_FRESH_WALLET_PCT
  )
    return "fresh_wallets";
  return null;
}
