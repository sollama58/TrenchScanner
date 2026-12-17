import bs58 from "bs58";

/**
 * A wallet address out of whatever an admin pasted on Settings → Trade Buddy wallets (user decision
 * 2026-12-16: admins link by pasting; everyone else signs). The extension cleans a paste the same
 * way (apps/extension/src/shared/walletPaste.ts): spaces, invisible characters and explorer links
 * are taken off, only one valid address is taken, and anything like a private key is refused
 * before it is sent.
 */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
/** A base58 run too long for an address: a 64-byte secret key is 87 or 88 characters. */
const SECRET_RUN = /[1-9A-HJ-NP-Za-km-z]{64,}/;
/** A secret key as a byte array, as Solana's CLI keeps it: [12, 34, ...]. */
const SECRET_ARRAY = /\[\s*\d{1,3}(\s*,\s*\d{1,3}){31,}\s*\]?/;
/** A whole base58 run of address length, not a piece of a longer one. */
const CANDIDATE = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;
const MAX_PASTE = 512;

export type PastedWallet = { wallet: string } | { problem: string };

function isAddress(value: string): boolean {
  try {
    return bs58.decode(value).length === 32;
  } catch {
    return false;
  }
}

export function walletFromPaste(text: string): PastedWallet {
  const clean = text.normalize("NFKC").replace(INVISIBLE, "").trim();
  if (clean === "") return { problem: "Paste a wallet address." };
  if (clean.length > MAX_PASTE) return { problem: "That's too long to be a wallet address." };
  if (SECRET_RUN.test(clean) || SECRET_ARRAY.test(clean))
    return {
      problem: "That looks like a private key. Never paste a key anywhere: paste the wallet's address.",
    };
  const found = [...new Set([...clean.matchAll(CANDIDATE)].map((m) => m[0]))].filter(isAddress);
  if (found.length === 0) return { problem: "There's no Solana address in that." };
  if (found.length > 1) return { problem: "That holds more than one address. Paste just the wallet's." };
  return { wallet: found[0]! };
}
