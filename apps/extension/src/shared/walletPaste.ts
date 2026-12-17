import { mintsIn } from "./mint";

/**
 * A wallet address out of whatever an admin pasted (user decision 2026-12-16: admins link Trade
 * Buddy's wallets by pasting; everyone else signs on the site). Pastes carry junk: spaces and line
 * breaks, invisible characters copied from a page, a whole explorer link. Only one valid address is
 * taken, and a paste that looks like a private key is refused outright, before anything is sent.
 */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
/** A base58 run too long for an address: a 64-byte secret key is 87 or 88 characters. */
const SECRET_RUN = /[1-9A-HJ-NP-Za-km-z]{64,}/;
/** A secret key as a byte array, as Solana's CLI keeps it: [12, 34, ...]. */
const SECRET_ARRAY = /\[\s*\d{1,3}(\s*,\s*\d{1,3}){31,}\s*\]?/;
const MAX_PASTE = 512;

export type PastedWallet = { wallet: string } | { problem: string };

export function walletFromPaste(text: string): PastedWallet {
  const clean = text.normalize("NFKC").replace(INVISIBLE, "").trim();
  if (clean === "") return { problem: "Paste a wallet address." };
  if (clean.length > MAX_PASTE) return { problem: "That's too long to be a wallet address." };
  if (SECRET_RUN.test(clean) || SECRET_ARRAY.test(clean))
    return {
      problem: "That looks like a private key. Never paste a key anywhere: paste the wallet's address.",
    };
  const found = mintsIn(clean);
  if (found.length === 0) return { problem: "There's no Solana address in that." };
  if (found.length > 1) return { problem: "That holds more than one address. Paste just the wallet's." };
  return { wallet: found[0]! };
}
