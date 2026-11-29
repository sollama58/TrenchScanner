import { SettledAnswers } from "./settledAnswers.js";
import { createLogger, type HeliusClient, type MintExtensionsResult } from "@trenchscanner/core";
import { FailureBackoff } from "./failureBackoff.js";
import type { ScreenBackup } from "./screenBackup.js";

const logger = createLogger("mint-extensions");

/**
 * Each mint's Token-2022 extensions, for the safety screen's extension cut (core's
 * SAFETY_REJECT_MINT_EXTENSIONS: permanent delegate, transfer hook, pause, non-transferable; owner
 * decision 2026-11-29). A mint's extensions are set before it is initialised and can never be
 * added afterwards, so an answer is final and held for the life of the process: after a restart
 * each mint costs one more read, batched 100 to a getMultipleAccounts call.
 *
 * Asked, like Mayhem, only for candidates passing the local checks and not known Mayhem (scanJob's
 * two-pass assembly): the rest are rejected whatever their extensions are. A mint Helius gives no
 * answer for is asked of the screen's backups (screenBackup.ts); one nobody answers is left out of
 * the result, which the screen rejects ("token extensions not read"), and backed off like the
 * Mayhem lookup - briefly for a mint the RPC doesn't see yet.
 */
const settled = new SettledAnswers<string[]>(50_000);
const failureBackoff = new FailureBackoff(2, 20, { helius: true });
const MINT_PENDING_BACKOFF_MINUTES = 1;

/** Test hook: a fresh process's state. */
export function resetMintExtensions(): void {
  settled.clear();
  failureBackoff.clear();
}

/** The extension lists of the mints that could be read; a mint left out is unread. */
export async function resolveMintExtensions(
  mintAddresses: string[],
  helius: Pick<HeliusClient, "getMintExtensionsBatch">,
  backup?: Pick<ScreenBackup, "extensions">,
  now = Date.now(),
): Promise<Map<string, string[]>> {
  const unique = [...new Set(mintAddresses)];
  const result = settled.take(unique);
  failureBackoff.prune(now);
  const backedOff = unique.filter((m) => !result.has(m) && failureBackoff.blocked(m, now));
  const backedOffSet = new Set(backedOff);
  const ask = unique.filter((m) => !result.has(m) && !backedOffSet.has(m));
  if (ask.length === 0 && (backedOff.length === 0 || !backup)) return result;

  let fetched = new Map<string, MintExtensionsResult>();
  if (ask.length > 0) {
    try {
      fetched = await helius.getMintExtensionsBatch(ask);
    } catch (err) {
      logger.warn("mint extensions read failed", { count: ask.length, error: String(err) });
    }
  }
  for (const [mint, r] of fetched) {
    if (r.status !== "found") continue;
    result.set(mint, r.extensions);
    settled.remember(mint, r.extensions);
    failureBackoff.succeed(mint);
  }
  // Helius gave no answer (refusing, out of credits, a timeout) or is backed off: the backups. A
  // mint the RPC doesn't see yet isn't asked: the backups lag the same way.
  const unanswered = [...backedOff, ...ask.filter((m) => !result.has(m) && !pendingOf(fetched.get(m)))];
  if (backup && unanswered.length > 0) {
    try {
      for (const [mint, extensions] of await backup.extensions(unanswered)) {
        result.set(mint, extensions);
        settled.remember(mint, extensions);
        failureBackoff.succeed(mint);
      }
    } catch (err) {
      logger.warn("mint extensions backup read failed", { count: unanswered.length, error: String(err) });
    }
  }
  for (const mint of ask) {
    if (result.has(mint)) continue;
    failureBackoff.fail(mint, now, pendingOf(fetched.get(mint)) ? MINT_PENDING_BACKOFF_MINUTES : undefined);
  }
  return result;
}

function pendingOf(r: MintExtensionsResult | undefined): boolean {
  return r?.status === "failed" && r.mintPending === true;
}
