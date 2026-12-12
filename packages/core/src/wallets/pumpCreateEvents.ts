import bs58 from "bs58";
import { PUMP_FUN_PROGRAM } from "../venueAccounts.js";

/**
 * Pump.fun launches read straight off a transaction's logs (PumpPortal stream investigation
 * 2026-12-05, user decision "Add Helius launch feed"). PumpPortal's free create feed sent 154 of the
 * 914 launches Jupiter listed in a 29-minute probe, so the chain is the source that sees them all.
 *
 * Every `create` and `create_v2` is signed by Pump.fun's mint-authority PDA
 * (seeds ["mint-authority"]) and no trade is, so a logsSubscribe on that one account delivers each
 * launch and nothing else (~1,960 an hour on 2026-12-05, 8-9 KB of logs each). Its logs carry
 * Pump.fun's CreateEvent, a "Program data: <base64>" Anchor event: the name, symbol and metadata
 * URI, the mint, its curve, the signer and the creator, and the event's own clock. Layout decoded
 * from mainnet CreateV2 transactions of 2026-12-05 (the test file holds their lines) and checked
 * against each one's token balances and signer. As in pumpTradeEvents.ts, an event is only taken
 * from Pump.fun's own frame of the log.
 */

/** Pump.fun's mint authority, PDA of ["mint-authority"] under the Pump.fun program. */
export const PUMP_FUN_MINT_AUTHORITY = "TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM";

/** sha256("event:CreateEvent")[0..8]. */
const CREATE_DISCRIMINATOR = [0x1b, 0x72, 0xa9, 0x4d, 0xde, 0xeb, 0x63, 0x76];
const DATA_PREFIX = "Program data: ";
/** Names, symbols and URIs longer than this are not Pump.fun's (it caps them far lower). */
const MAX_STRING_BYTES = 1_000;

export interface DecodedLaunch {
  mint: string;
  name: string;
  symbol: string;
  /** The token's metadata URI (description, image, socials). */
  uri: string;
  bondingCurve: string;
  /** The create transaction's signer (PumpPortal's `traderPublicKey`): what Token.creator records. */
  user: string;
  /** The coin's creator as Pump.fun records it (its fee recipient); usually the signer. */
  creator: string;
  /** The event's own clock (unix seconds, as ms). */
  atMs: number;
  /**
   * Pump.fun's Mayhem Mode flag, as the event carries it after the clock: four u64 reserves and
   * supply, the token program, then `is_mayhem_mode` (decoded from the 2026-12-05 test lines, one
   * of each; layout as sol-parser-sdk's parse_create_event, read 2026-12-12). Undefined on an event
   * too short to carry it (the layout before create_v2): the chain's PDA read answers those.
   */
  isMayhemMode?: boolean;
}

/**
 * The launches in one transaction's logs, in log order. Never throws: a line that doesn't decode
 * (garbage, a truncated log, a layout this doesn't know) is skipped.
 */
export function launchesFromLogs(logs: readonly string[]): DecodedLaunch[] {
  const out: DecodedLaunch[] = [];
  if (!Array.isArray(logs)) return out;
  const frames: string[] = [];
  for (const line of logs) {
    if (typeof line !== "string") continue;
    const invoke = /^Program (\S+) invoke \[\d+\]$/.exec(line);
    if (invoke) {
      frames.push(invoke[1]!);
      continue;
    }
    const exit = /^Program (\S+) (?:success|failed)/.exec(line);
    if (exit) {
      if (frames[frames.length - 1] === exit[1]) frames.pop();
      continue;
    }
    if (!line.startsWith(DATA_PREFIX) || frames[frames.length - 1] !== PUMP_FUN_PROGRAM) continue;
    try {
      const launch = createEvent(Buffer.from(line.slice(DATA_PREFIX.length), "base64"));
      if (launch) out.push(launch);
    } catch {
      // Not an event this reads.
    }
  }
  return out;
}

function createEvent(data: Buffer): DecodedLaunch | null {
  if (data.length < 8 || !CREATE_DISCRIMINATOR.every((b, i) => data[i] === b)) return null;
  let at = 8;
  const str = (): string | null => {
    if (at + 4 > data.length) return null;
    const n = data.readUInt32LE(at);
    at += 4;
    if (n > MAX_STRING_BYTES || at + n > data.length) return null;
    const s = data.subarray(at, at + n).toString("utf8");
    at += n;
    return s;
  };
  const name = str();
  const symbol = str();
  const uri = str();
  if (name === null || symbol === null || uri === null) return null;
  if (at + 4 * 32 + 8 > data.length) return null;
  const key = () => {
    const k = bs58.encode(data.subarray(at, at + 32));
    at += 32;
    return k;
  };
  const mint = key();
  const bondingCurve = key();
  const user = key();
  const creator = key();
  const timestampSec = Number(data.readBigInt64LE(at));
  if (!(timestampSec > 0)) return null;
  at += 8;
  // virtual_token_reserves, virtual_sol_reserves, real_token_reserves, token_total_supply, then
  // token_program: the Mayhem byte follows them. Anything but 0 or 1 there is a layout this
  // doesn't know, and no flag is better than a wrong one.
  const mayhemAt = at + 4 * 8 + 32;
  const flag = mayhemAt < data.length ? data[mayhemAt] : undefined;
  return {
    mint,
    name,
    symbol,
    uri,
    bondingCurve,
    user,
    creator,
    atMs: timestampSec * 1000,
    ...(flag === 0 || flag === 1 ? { isMayhemMode: flag === 1 } : {}),
  };
}
