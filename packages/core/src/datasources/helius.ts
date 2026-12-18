import { CURVE_READ_BYTES, decodeCurve, type CurveState } from "../curation/curveTape.js";
import type { RawTransaction } from "../newPairs/detectors.js";
import { fetchJson } from "./httpClient.js";
import {
  LAUNCHLAB_LIKELY_QUOTES,
  LAUNCHLAB_BASE_MINT_OFFSET,
  LAUNCHLAB_POOL_SIZE,
  LAUNCHLAB_PROGRAM,
  LAUNCHLAB_READ_BYTES,
  CPMM_MINT0_OFFSET,
  CPMM_MINT1_OFFSET,
  CPMM_POOL_SIZE,
  CPMM_VAULTS_OFFSET,
  CPMM_VAULTS_READ_BYTES,
  CPMM_LP_READ_BYTES,
  RAYDIUM_CPMM_PROGRAM,
  cpmmLpFor,
  cpmmVaultsFor,
  lockedLpShare,
  decodeLaunchLab,
  launchLabPoolOf,
} from "./launchLab.js";
import {
  POOL_READ_BYTES,
  TOKEN_AMOUNT_READ_BYTES,
  decodePoolVaults,
  decodeTokenAmount,
  type PoolVaults,
} from "./pumpSwapPool.js";
import { RateGate } from "./rateGate.js";
import { createLogger } from "../logger.js";
import { forEachWithConcurrency } from "../concurrency.js";
import { withApiFeature } from "../apiUsage.js";
import bs58 from "bs58";
import { decodeMetaplexUri, mayhemStateAddress, metaplexMetadataAddress } from "../solana.js";
import { FEE_HOLDERS, withheldFeeAuthorityOf } from "../stonksFees.js";
import {
  pumpCurveAddressOf,
  readPumpLaunch,
  type ParsedAccount,
  type PumpLaunchResult,
} from "./pumpLaunch.js";
import { parseLaunchBuyers, type LaunchBuyersReading, type RawLaunchTx } from "./launchBuyers.js";
import { rememberLaunchTapeSeed } from "./launchTapeSeed.js";
import type { ChainTx } from "../wallets/tradeTape.js";
import { deployerFromTransactions } from "../wallets/deployer.js";
import {
  funderFromEarliestTransactions,
  FUNDER_TXS_WALKED,
  FUNDER_TXS_WALKED_MAX,
} from "../wallets/linkedWallets.js";
import {
  holdersFromLargestAccounts,
  topWalletsFromAccounts,
  type LargestAccount,
  type OnChainHolders,
} from "./onChainHolders.js";

const logger = createLogger("helius");

/**
 * Thin Solana JSON-RPC client. Uses Helius's RPC endpoint when an API key is
 * configured (recommended for production - higher rate limits, reliability,
 * and access to Helius-only methods like getTransactionsForAddress below),
 * and transparently falls back to a public RPC endpoint otherwise so local
 * dev works without signing up for anything.
 *
 * This exists as a fallback/secondary source alongside RugCheckClient: if
 * RugCheck is unavailable or hasn't indexed a very new mint yet, we can still
 * get mint/freeze authority status directly from chain.
 *
 * Every lookup here is batched: Solana's JSON-RPC accepts an array of calls in
 * a single HTTP POST and returns an array of responses (verified live against
 * both the public endpoint and Helius). One round trip for 50 addresses beats
 * 50 round trips, which is what the per-address concurrency pool used to do.
 *
 * IMPORTANT, because it is easy to misread the line above: batching saves LATENCY and HTTP
 * overhead, not quota. Providers bill per RPC method invocation, and a batch of 50 calls is
 * still 50 billable calls. The only things that reduce spend are caching and not making the
 * call - which is why the callers in apps/worker/src/jobs cache aggressively, why the Mayhem
 * check is now gated behind the free screen conditions, and why callCounts below exists: on a
 * fixed plan tier, method-invocation count is the number that matters, so it is measured.
 */

interface RpcCall {
  /** Echoed back on the matching response - we use the address itself, since a batch is deduped. */
  id: string;
  method: string;
  params: unknown[];
}

interface RpcResponse<T> {
  /** Echoed back as sent; typed loosely because a provider may normalize it - see sendBatch. */
  id?: string | number;
  result?: T;
  error?: { code: number; message: string };
}

interface MintAccountValue {
  data?: { parsed?: { info?: { mintAuthority: string | null; freezeAuthority: string | null } } };
}

/** A mint account read jsonParsed, for its extension list (getMintExtensionsBatch). */
interface MintExtensionsValue {
  owner?: string;
  data?: { parsed?: { type?: string; info?: { extensions?: { extension?: unknown }[] } } };
}

/** getSignaturesForAddress - the standard Solana RPC method, newest-first, available everywhere. */
type SignaturesResult = WalletSignaturesPage;

/** getTransactionsForAddress - Helius-only, supports sortOrder so the FIRST row is the earliest. */
interface TransactionsForAddressResult {
  data?: { signature?: string; blockTime: number | null }[];
  paginationToken?: string | null;
}

/**
 * A wallet's earliest known activity. The cases are deliberately distinct because callers cache
 * this: "indeterminate" is a real, final answer worth remembering, while "failed" means we never
 * actually got an answer and must retry later rather than caching a wrong one.
 *
 * "older-than" is the middle ground the page-limited fallback produces: the wallet has more
 * history than one page, so the exact first transaction is out of reach, but everything on that
 * page is already known - so `boundAt` (the oldest signature seen) is a proven UPPER BOUND on
 * the true earliest activity. For the only question this feeds - "was this wallet funded
 * recently?" - a bound that already sits outside the freshness window answers it completely,
 * and keeps answering it as the window slides forward.
 *
 * `activeSince` and `lastActivityAt` come from the signatures page, when it was read: the first
 * transaction after the wallet's last idle stretch of WALLET_DORMANT_GAP_MS or more (its first
 * transaction ever when it has none), and its newest. A wallet bought months ago, left empty and
 * paid again an hour before a launch has an old first transaction but a fresh `activeSince` - the
 * aged-wallet farm that read 0% fresh on mdj29p8m...pump (2026-10-13). On an "older-than" page it
 * is set only when the page itself holds such a gap; otherwise the stretch reaches past the page.
 */
export type EarliestActivityResult =
  | { status: "found"; earliestActivityAt: Date; activeSince?: Date; lastActivityAt?: Date }
  | { status: "older-than"; boundAt: Date; activeSince?: Date; lastActivityAt?: Date }
  | { status: "indeterminate" }
  | { status: "failed" };

/**
 * An idle stretch at least this long ends a wallet's previous life: activity after it counts as a
 * fresh start. Real traders rarely sit a week without a single transaction and then put a top-ten
 * stake into a launch; the farm wallets on 2026-10-13 had sat empty for 10 to 290 days.
 */
export const WALLET_DORMANT_GAP_MS = 7 * 86_400_000;

/**
 * The current stretch of a newest-first list of block times (seconds): when it began (the first
 * transaction after the newest gap of WALLET_DORMANT_GAP_MS or more) and the newest transaction.
 * `activeSince` is undefined when no gap is in the list - the stretch then begins at or before
 * its oldest entry. Exported for tests.
 */
export function activityStretch(newestFirst: readonly number[]): {
  activeSince?: Date;
  lastActivityAt?: Date;
} {
  if (newestFirst.length === 0) return {};
  const gapS = WALLET_DORMANT_GAP_MS / 1000;
  const lastActivityAt = new Date(newestFirst[0]! * 1000);
  for (let i = 0; i + 1 < newestFirst.length; i++) {
    if (newestFirst[i]! - newestFirst[i + 1]! >= gapS) {
      return { activeSince: new Date(newestFirst[i]! * 1000), lastActivityAt };
    }
  }
  return { lastActivityAt };
}

/**
 * A launch's first buyers, read from the mint's earliest transactions (see launchBuyers.ts).
 * "complete" means reading again won't change the list: it reached the count asked for, or the
 * page cap ran out first (hundreds of transactions with few distinct buyers - bots looping).
 * Short of both, the token's history simply ends there for now, and a later read can add buyers.
 * "unsupported": this endpoint can't serve the read at all.
 */
export type LaunchBuyersResult =
  | ({ status: "found"; complete: boolean } & LaunchBuyersReading)
  | { status: "unsupported" }
  | { status: "failed" };

/**
 * A wallet's funder (getFundersBatch). "none": its earliest transactions show nobody else paying
 * in; "empty": no history at all (no transaction was read); "busy": more history than one
 * signatures page and no sorted lookup to reach its first transactions. `sorted`: read with the
 * 10-credit sorted lookup (a busy wallet); else `reads` is how many 1-credit getTransaction calls
 * the walk took. `revived`: the wallet sat idle WALLET_DORMANT_GAP_MS or more and began again
 * within REVIVED_FUNDING_WITHIN_MS of the read, so the answer is who paid it at that new start,
 * not at its first transaction ever. `lastActivityAt`: its newest transaction, when the page was
 * read; the answer holds until that plus WALLET_DORMANT_GAP_MS, the earliest it could revive.
 */
/** A coin's deployer, read off its first transaction (wallets/deployer.ts). */
export type MintDeployerResult =
  | { status: "found"; deployer: string; at: Date | null; signature: string | null }
  /** Its first transactions name no wallet as signer. */
  | { status: "none" }
  | { status: "failed" }
  /** Not Helius, or getTransactionsForAddress stood down: nothing was asked. */
  | { status: "unsupported" };

/** Transactions a deployer read asks for: the create is the first; a few cover failed attempts. */
const DEPLOYER_TXS = 5;

export type FunderResult =
  | {
      status: "found";
      funder: string;
      amountSol: number;
      fundedAt: Date | null;
      sorted?: boolean;
      reads?: number;
      revived?: boolean;
      lastActivityAt?: Date;
    }
  | { status: "none"; sorted?: boolean; reads?: number; revived?: boolean; lastActivityAt?: Date }
  | { status: "empty" }
  | { status: "busy"; lastActivityAt?: Date }
  | { status: "failed" };

/**
 * A wallet whose current stretch of activity (activityStretch) began this recently is read for
 * who paid it at that start: an aged wallet left empty and paid again before a launch, the farm on
 * mdj29p8m...pump (2026-10-13), whose wallets were re-funded within two minutes of each other by
 * different payers. Their first-ever funders, months back, say nothing about today.
 */
export const REVIVED_FUNDING_WITHIN_MS = 24 * 3_600_000;

/**
 * A wallet's stored funder, handed back to getFundersBatch when the wallet comes up for its
 * re-read (the caller's answer aged past WALLET_DORMANT_GAP_MS). A wallet's first transactions
 * never change, so unless its page shows it revived, the stored answer stands and only the
 * 1-credit page is paid - not the walk, and not the 10-credit sorted lookup of a busy wallet.
 */
export interface KnownFunder {
  funder: string | null;
  amountSol: number | null;
  fundedAt: Date | null;
}

/** A stored answer as part of an in-flight key: two reads share only when they hand in the same one. */
function knownFunderKey(known: KnownFunder | undefined): string {
  return known ? JSON.stringify([known.funder, known.amountSol, known.fundedAt?.getTime() ?? null]) : "";
}

/**
 * One wallet as the chain has it now, for the wallet modal (getWalletOverview): its SOL balance and
 * its newest page of signatures. `txCount` is exact when `complete` (the page is its whole history,
 * so `firstAt` is its first transaction); otherwise it is the page size, a floor.
 */
export type WalletOverviewResult =
  | {
      status: "found";
      balanceSol: number | null;
      txCount: number;
      complete: boolean;
      lastAt: Date | null;
      firstAt: Date | null;
      /** The page itself, for getFundersBatch's `pagesOf`: the funder read reuses it, not re-reads it. */
      signatures: WalletSignaturesPage;
    }
  | { status: "failed" };

/** One newest-first getSignaturesForAddress page of a wallet, as getWalletOverview read it. */
export type WalletSignaturesPage = { signature: string; blockTime: number | null; err?: unknown }[];

/** A funder's newest page of signatures, for the hot-funder check (getFunderActivityBatch). */
export type FunderActivityResult = { status: "found"; fullPageSpanMs: number | null } | { status: "failed" };

/** An address's signatures, newest first (getAccountSignaturesBatch); `ok`: the transaction succeeded. */
export type AccountSignaturesResult =
  | { status: "found"; signatures: { signature: string; ok: boolean; atMs: number | null }[]; full: boolean }
  | { status: "failed" };

export type MintAuthorityResult =
  { status: "found"; mintAuthorityActive: boolean; freezeAuthorityActive: boolean } | { status: "failed" };

/** A mint's largest holders read from the chain (see holdersFromLargestAccounts); "failed" when any read had no usable answer. */
export type LargestHoldersResult = { status: "found"; holders: OnChainHolders } | { status: "failed" };

/** A mint's largest wallets, pools aside, with each one's % of supply; "failed" without a full read. */
export type TopHoldersResult =
  | {
      status: "found";
      /** Largest first; `accounts`: each wallet's token accounts of the coin, when the read listed them. */
      holders: { owner: string; pct: number; accounts?: string[] }[];
      /** The coin's raw supply (base units), as a decimal string. */
      supply?: string;
      /** The mint's token program (its account's owner): every token account of the coin is under it. */
      program?: string;
    }
  /** `reason`: which step failed, for the heartbeat's error (the Pro holder scan). */
  | { status: "failed"; reason?: string };

/** Whether a mint was launched in Pump.fun's Mayhem Mode. "failed" is kept distinct from a
 *  definitive false for the same reason as EarliestActivityResult: the rug screen treats an
 *  unverified answer as a rejection, which is only correct if we can tell the two apart. */
export type MayhemModeResult =
  | { status: "found"; isMayhemMode: boolean }
  /** `mintPending`: the RPC answered but doesn't see the mint account yet (a seconds-old token). */
  | { status: "failed"; mintPending?: boolean };

/**
 * A mint's Token-2022 extensions as the RPC's jsonParsed mint account lists them (an SPL Token mint
 * has none: an empty list). "failed" is kept apart from an empty list for the same reason as
 * MayhemModeResult: the safety screen rejects a mint whose extensions were not read.
 */
export type MintExtensionsResult =
  | { status: "found"; extensions: string[] }
  /** `mintPending`: the RPC answered but doesn't see the mint account yet (a seconds-old token). */
  | { status: "failed"; mintPending?: boolean };

export interface HeliusClientOptions {
  apiKey?: string;
  /** Overrides the derived RPC URL entirely - mainly for tests. */
  rpcUrl?: string;
  /**
   * Whether that URL is a Helius endpoint, when it can't be told from the URL itself - a proxy
   * or a vanity domain in front of Helius would otherwise silently lose the Helius-only path.
   */
  isHelius?: boolean;
  /**
   * Its own 429 pause under this name, instead of the one every client of the endpoint shares
   * (rpcPauseFor). For the token chart's live tail (audit 2026-10-19, item 10): its small price
   * reads queued behind a pause the wallet modal, fee reads and supplies had run into.
   */
  pauseLane?: string;
  /**
   * How long a wallet's newest signatures page is reused by the readers of that page (default
   * SIGNATURES_PAGE_REUSE_MS). The scanner asks for SCAN_SIGNATURES_PAGE_REUSE_MS: its freshness
   * and funder reads of one wallet now run cycles apart.
   */
  signaturePageReuseMs?: number;
}

const PUBLIC_FALLBACK_RPC = "https://solana-rpc.publicnode.com";

/**
 * One pause per RPC endpoint, shared by every HeliusClient in the process (the scan, trade tape,
 * burn scan and the API's wallet reader each build their own): a 429 holds every request to that
 * endpoint until the backoff passes, so the other batches in flight stop firing into the same
 * limit and a retry waits out the pause instead of hitting the wall again half a second later
 * (audit 2026-10-14, L6 R4). The rate is set far above any plan's so the gate only ever pauses;
 * pacing stays with each job's own per-cycle budgets. Exported for the RPC readers that are not a
 * HeliusClient (SolanaRpc), so their 429s pause the same endpoint and they wait out its pauses.
 */
const rpcPauses = new Map<string, RateGate>();
/**
 * The shortest pause a Helius 429 sets. Without a Retry-After it was fetchJson's first backoff,
 * 250-750 ms, and every queued batch went straight back into the limit (audit 2026-10-22, M1 / F6;
 * DexScreener and Jupiter got theirs in #873).
 */
export const HELIUS_MIN_PAUSE_MS = 5_000;
/**
 * Five 429s within a minute and the endpoint's ordinary requests are refused locally for 30 s (a
 * priority one - the burn scan's - still goes once the pause ends). The credits-out stand-down
 * (apiUsage.ts) covers an exhausted plan; this covers a rate-limit wall, which it lets through.
 */
export const HELIUS_BREAKER = { after: 5, withinMs: 60_000, openMs: 30_000 };
let pauseFloorMs = HELIUS_MIN_PAUSE_MS;

export function rpcPauseFor(rpcUrl: string, lane?: string): RateGate {
  const key = lane ? `${rpcUrl}#${lane}` : rpcUrl;
  let gate = rpcPauses.get(key);
  if (!gate) {
    gate = new RateGate({
      name: lane ? `helius/${lane}` : "helius",
      perMinute: 600_000,
      burst: 10_000,
      minPauseMs: pauseFloorMs,
      breaker: HELIUS_BREAKER,
    });
    rpcPauses.set(key, gate);
  }
  return gate;
}

/**
 * Test hook: forgets every endpoint's pause; `minPauseMs` sets the floor of the gates built after it
 * (a test against a real server can't sit out HELIUS_MIN_PAUSE_MS on every 429).
 */
export function resetRpcPauses({ minPauseMs = HELIUS_MIN_PAUSE_MS }: { minPauseMs?: number } = {}): void {
  rpcPauses.clear();
  pauseFloorMs = minPauseMs;
}

/**
 * Methods whose batch is retried once after a timeout: 1-credit reads of a few accounts each, cheap
 * to ask twice. Heavy pages (getTransactionsForAddress, getTransaction, getProgramAccounts, the
 * signature lists) are not: by the time we stop waiting Helius has most likely served and billed
 * them (worker-core audit 2026-10-22, F7).
 */
const RETRY_ON_TIMEOUT_METHODS = new Set([
  "getMultipleAccounts",
  "getAccountInfo",
  "getBalance",
  "getTokenSupply",
  "getTokenLargestAccounts",
  "getTokenAccountsByOwner",
]);

/** How many JSON-RPC calls to put in one HTTP POST. Conservative enough that no provider rejects
 *  the payload, large enough that a full cycle's wallet lookups collapse into a handful of trips. */
const RPC_BATCH_SIZE = 50;
/** getMultipleAccounts' per-call key limit. */
const GMA_MAX_KEYS = 100;
/** How many of those batched POSTs to have in flight at once. */
const BATCH_CONCURRENCY = 3;

/**
 * Transactions per getTransactionsForAddress page on the launch-buyers read. Full transactions
 * bill 10 credits per 100 returned, so a page of 100 is the most one 10-credit call can carry.
 */
const LAUNCH_TX_PAGE = 100;
/** Signatures per getTransactionsForAddress page, the most one 10-credit call returns. */
export const WALLET_SIGNATURES_PAGE = 1000;
/** Launch-buyer reads in flight at once, each its own request (see getLaunchBuyersBatch). */
const LAUNCH_READ_CONCURRENCY = 5;
/** Pages read before giving up on reaching the full buyer count - caps a launch at 30 credits. */
const LAUNCH_MAX_PAGES = 3;
/** Matches packages/core/src/subscription/solanaRpc.ts: v1 transactions exist on mainnet. */
const MAX_TRANSACTION_VERSION = 1;

/** JSON-RPC's standard "Method not found" - what a non-Helius endpoint returns for a Helius-only method. */
/** JSON-RPC's "invalid params": a node that doesn't know an optional filter. */
const RPC_INVALID_PARAMS = -32602;
const RPC_METHOD_NOT_FOUND = -32601;

/** One token account row of getProgramAccounts(V2), sliced to TOKEN_ACCOUNT_OWNER_AMOUNT_SLICE. */
type GpaRow = { pubkey?: string; account?: { data?: unknown } };
/** The owner (bytes 32-63) and amount (64-71) of a token account; both token programs lay out the first 165 bytes alike. */
const TOKEN_ACCOUNT_OWNER_AMOUNT_SLICE = { offset: 32, length: 40 };
/** A classic SPL Token account's size in bytes. */
const SPL_TOKEN_ACCOUNT_SIZE = 165;
/** getProgramAccountsV2's page: Helius allows up to 10,000, and a page is 1 credit whatever it holds. */
const GPA_V2_PAGE_LIMIT = 10_000;
/** Pages read per mint before its holder list is given up as too long (a mint in the band holds far fewer). */
const GPA_V2_MAX_PAGES = 5;

/**
 * Page size for the getSignaturesForAddress fallback. The method allows 1000, and asking for
 * 1000 is what this used to do - but the answer being extracted is only ever "is this wallet's
 * first transaction recent?", and a signature costs ~120 bytes on the wire, so a full page ran
 * ~120KB per wallet and a 50-wallet batch approached 6MB of response for two fields.
 *
 * 200 keeps the exact answer for every wallet this check actually cares about (a wallet funded
 * within the last day has a short history by definition) at a fifth of the payload, and a
 * fuller page still yields a usable upper bound rather than a shrug - see EarliestActivityResult
 * and the "older-than" case. The residual blind spot is a wallet with 200+ transactions inside
 * the freshness window, which was equally unresolvable at 1000 for a busier wallet.
 *
 * Since the Helius audit of 2026-10-23 (N-1) the request itself is the funder reads' 1000 page,
 * shared with them, and only its first 200 rows are read here: the funders read most of these
 * wallets in the same cycle, so one 1000 page is fewer bytes than a 200 page plus a 1000 page, and
 * one credit instead of two. The answer is still the 200 page's.
 */
const SIGNATURES_PAGE_LIMIT = 200;
/** getSignaturesForAddress's largest page - still one credit - for the funder reads. */
const FUNDER_SIGNATURES_LIMIT = 1000;
/**
 * How long one wallet's newest signatures page (FUNDER_SIGNATURES_LIMIT, finalized) is reused by
 * the other readers of the same page: freshness, funders and the hot-funder check run side by side
 * in a cycle over the same top holders, and each used to pay its own credit for it (Helius audit
 * 2026-10-23, N-1). Well under a cycle, so a reused page is never older than the stages that share it.
 */
const SIGNATURES_PAGE_REUSE_MS = 30_000;
/**
 * The scanner's reuse window (HeliusClientOptions.signaturePageReuseMs). The 30 seconds above
 * shared a page between readers running in the same cycle. Since the budgets of 2026-11-21
 * (freshness 15 wallets a cycle, funders 5 and the contenders' 30) the two reads of a new holder
 * mostly fall in different cycles, and each paid its own credit for the same page again: 27,078
 * freshness pages beside 61,449 funder pages on 2026-11-24 (Helius deep dive 2026-11-25).
 *
 * What each reader takes from the page does not move in ten minutes: freshness and the funder walk
 * read its oldest rows (a wallet's first transactions are what they were), the hot-funder check a
 * full page's span. Only the newest transaction's time is up to ten minutes old, and it sets when
 * an answer is read again, a week later. An empty page is the exception: it is a brand-new wallet
 * the index has not caught up with, read again shortly, so it keeps the short window.
 */
export const SCAN_SIGNATURES_PAGE_REUSE_MS = 10 * 60_000;
/**
 * Most signature rows kept for reuse, across pages: a page runs to 1,000 rows of ~150 bytes, so
 * the page cap alone could hold 150 MB over the longer window. Oldest pages go first.
 */
const MAX_REUSED_SIGNATURE_ROWS = 200_000;
/** Pages kept at once; the oldest goes first. Each is up to 1,000 trimmed rows. */
const MAX_REUSED_SIGNATURE_PAGES = 1_000;

/**
 * How many consecutive rounds where the Helius-only path returns NOTHING usable before we stop
 * trying it. One bad round is an outage; several in a row is a method this endpoint does not
 * serve. Deliberately not "latch on the first failure": a total Helius outage would otherwise
 * permanently downgrade a healthy deployment to the weaker fallback until the process restarts.
 */
const GTFA_FAILURE_LATCH_ROUNDS = 3;

/**
 * The mints that do NOT count as "other holdings": wrapped SOL and the two dollar stablecoins.
 * A wallet holding only these is holding cash and its own gas - it tells us nothing about
 * whether the owner actually trades this market, which is the whole question.
 *
 * Native (unwrapped) SOL needs no entry here: it lives in the account's lamports, not in a token
 * account, so it never appears in a fungible-asset listing in the first place.
 */
export const CASH_EQUIVALENT_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // wrapped SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

/**
 * How many searchAssets calls to have in flight at once. DAS carries its OWN rate limit,
 * separate from and far tighter than the standard RPC one (10 req/s against 50 on the tier this
 * runs on), so this is deliberately below the batch concurrency used elsewhere in this client:
 * at a few hundred milliseconds per call, three in flight sits under that ceiling with room for
 * the occasional slow response.
 */
const DAS_CONCURRENCY = 3;

/**
 * The most priced holdings a reading lists in full (see WalletHoldingsResult.complete). Top-10
 * holders of a fresh launch rarely hold more than a few dozen priced tokens; the cap keeps a
 * whale's portfolio from bloating its cache row, which then just falls back to per-launch entries.
 */
export const COMPLETE_BREAKDOWN_MAX = 100;

/** searchAssets page size. 1000 is the documented maximum; see getOtherHoldingsUsdBatch. */
const DAS_PAGE_LIMIT = 1000;

/** Consecutive barren rounds before searchAssets is stood down - see the note on dasBarrenRounds. */
const DAS_FAILURE_LATCH_ROUNDS = 3;

/**
 * How long a barren latch stands searchAssets down before it is retried.
 *
 * The barren latch used to be permanent, which made a network blip indistinguishable from a plan
 * that does not serve DAS: three consecutive unreachable rounds - seconds apart, on a batch that
 * can be a single wallet - disabled holdings lookups for the entire life of the worker process.
 * Every token then reported its empty-wallet share as unknown until someone redeployed, with one
 * line in the log to say why.
 *
 * Only an explicit "method not found" is now permanent, because only that is actually a fact
 * about the endpoint. Everything else stands down for this long and then re-probes.
 */
const DAS_STANDDOWN_MS = 10 * 60_000;

/**
 * The same, for getTransactionsForAddress. Its barren latch was permanent too - and it had more
 * riding on it: the latch also switches off the launch-buyers read behind the snipers figure, so
 * three barren rounds (two can happen per scan cycle: the wallet stage and its backfill) during
 * one Helius slowdown left every token's snipers unknown until the next deploy.
 */
const GTFA_STANDDOWN_MS = 10 * 60_000;

/**
 * Hard ceiling on searchAssets pages per wallet.
 *
 * One page is 1000 fungible holdings, which is far beyond any wallet this signal cares about -
 * but stopping at exactly one page silently truncated the few that exceed it, undervaluing them
 * and so overstating how empty they look. Paging past the first is rare enough to be free and
 * removes the cliff; the cap stops a pathological account from spending an unbounded number of
 * calls.
 */
const DAS_MAX_PAGES = 5;

/** One item of a searchAssets fungible-token response. */
interface DasFungibleItem {
  id?: string;
  token_info?: {
    balance?: number;
    decimals?: number;
    price_info?: { total_price?: number; price_per_token?: number };
  };
}

/**
 * The USD value a wallet holds in tokens that are neither cash nor gas. Cases are distinct for
 * the same reason EarliestActivityResult's are: only a real answer may be cached.
 *
 *  - "found": the wallet was listed successfully. `otherHoldingsUsd` is a FLOOR, not an exact
 *    net worth - holdings the indexer has no price for contribute nothing (see the note in
 *    getOtherHoldingsUsdBatch), so the number can only understate.
 *  - "unsupported": this endpoint doesn't serve DAS at all (the public fallback, notably).
 *  - "failed": transport error, rate limit, or RPC error - no answer, try again later.
 */
export type WalletHoldingsResult =
  | {
      status: "found";
      /** Non-cash, non-gas holdings. Still INCLUDES any mint of interest - see perMintUsd. */
      otherHoldingsUsd: number;
      /**
       * What this wallet holds of each mint the caller named as "of interest", in USD.
       *
       * Every requested mint gets an entry, zero included, so a reader can tell "we checked and
       * the wallet holds none of it" from "we never asked about that mint" - which is what makes
       * a cached row safe to reuse for one candidate and not another.
       *
       * This exists because the empty-wallet signal asks whether a top-10 holder owns anything
       * BESIDES the launch it is holding, and a top-10 holder owns that launch by definition. The
       * caller subtracts the relevant mint; the total is kept whole so one cached reading serves
       * every candidate the wallet holds.
       */
      perMintUsd: Record<string, number>;
      /**
       * True when perMintUsd also lists EVERY priced holding (not only the mints of interest), so
       * a mint absent from it was worth nothing in otherHoldingsUsd. That lets a cached reading
       * answer for a launch the wallet turns up on later without a fresh 10-credit lookup. False
       * for a wallet past the page cap or holding more than COMPLETE_BREAKDOWN_MAX priced tokens,
       * whose breakdown would be partial or too big to cache.
       */
      complete: boolean;
      /**
       * True when a holding could not be priced because no source was asked about it (the
       * balances route: a mint Jupiter's search doesn't list is not sent on to DexScreener - see
       * TokenLookupOptions.unasked). The total is then a floor that cannot call the wallet empty:
       * computeEmptyPct reads such a wallet under the bar as unknown. Absent on the DAS route,
       * which prices from the indexer's own figures.
       */
      unpriced?: boolean;
    }
  | { status: "unsupported" }
  | { status: "failed" };

/**
 * How many non-cash holdings a batch must have seen before "not one of them had a price" is
 * treated as a broken pipe rather than a genuinely worthless set of wallets. Low, because the
 * batch spans many unrelated wallets - but not 1, so a single shell wallet holding one unpriced
 * memecoin still reports honestly as $0.
 */
const MIN_ITEMS_FOR_PRICE_SANITY = 15;

/**
 * The USD value of one holding. Prefers the indexer's own total_price and falls back to
 * balance x price_per_token, so a response that carries a unit price but no precomputed total
 * still values correctly. Returns null when the asset simply has no price - an illiquid
 * memecoin the indexer doesn't quote - which the caller counts as zero.
 */
function itemPriceUsd(item: DasFungibleItem): number | null {
  const info = item.token_info;
  const total = info?.price_info?.total_price;
  if (typeof total === "number" && Number.isFinite(total) && total > 0) return total;

  const unit = info?.price_info?.price_per_token;
  const balance = info?.balance;
  const decimals = info?.decimals;
  if (
    typeof unit === "number" &&
    Number.isFinite(unit) &&
    unit > 0 &&
    typeof balance === "number" &&
    Number.isFinite(balance) &&
    balance > 0
  ) {
    const whole = typeof decimals === "number" && decimals > 0 ? balance / 10 ** decimals : balance;
    const value = whole * unit;
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  return null;
}

/** The two SPL token programs a holding can live under. */
const TOKEN_PROGRAM_IDS = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
] as const;

/**
 * How long getTopHoldersBatch reuses one mint's program and raw supply. The program does not
 * change. Supply does, on a burn, and a holder-list re-read inside this window can miss that burn:
 * burns of significant size are uncommon (user decision 2026-10-22). One getMultipleAccounts is 1
 * credit when the coin is read alone. The token-account enumeration still runs every call.
 */
const MINT_ACCOUNT_REUSE_MS = 5 * 60_000;
/** Mint accounts kept at once. The oldest read goes first. */
const MAX_MINT_ACCOUNTS = 5_000;

/** Wallets per getTokenAccountsByOwner POST - see getTokenBalancesBatch. */
const BALANCE_WALLETS_PER_POST = 5;

/**
 * Token accounts read per wallet and program on Helius's paged getTokenAccountsByOwnerV2 - the
 * first page only. An exchange or aggregator wallet holds millions (one listed 141MB unpaged on
 * 2026-10-07), and on the unpaged call those never finished: the wallet failed every time, took
 * the four wallets sharing its request down with it, and every token it was a top-10 holder of
 * never got an empty-wallet figure (nearly half of the long-lived passing tokens still missing one
 * that day). A full first page is read as a floor, flagged `truncated`, like any wallet holding
 * more mints than the valuation prices.
 */
export const TOKEN_ACCOUNTS_PAGE_LIMIT = 1000;

/** How long the unpaged balances call stands in after a round of paged calls all erred. */
const TABO_V2_STANDDOWN_MS = 30 * 60_000;

/**
 * One wallet's token balances: raw amounts by mint, zeroes dropped. `truncated` when the wallet
 * holds more token accounts than one page read. See getTokenBalancesBatch.
 */
export type TokenBalancesResult =
  { status: "found"; balances: Map<string, bigint>; truncated?: boolean } | { status: "failed" };

/** getTokenAccountsByOwner's value (an array), or V2's, which can also come wrapped with context. */
export function tokenAccountsPage(
  result: unknown,
): { accounts: TokenAccountSlice[]; more: boolean; key: string | null } | null {
  if (!result || typeof result !== "object") return null;
  const r = result as { value?: unknown; paginationKey?: unknown };
  const inner = r.value && !Array.isArray(r.value) && typeof r.value === "object" ? r.value : null;
  const accounts = Array.isArray(r.value)
    ? (r.value as TokenAccountSlice[])
    : inner && Array.isArray((inner as { accounts?: unknown }).accounts)
      ? (inner as { accounts: TokenAccountSlice[] }).accounts
      : null;
  if (!accounts) return null;
  const key = r.paginationKey ?? (inner as { paginationKey?: unknown } | null)?.paginationKey;
  // V2 can hand back a key on the last page too (its end is an empty page), so a key only means
  // more when the page came back full.
  const more = typeof key === "string" && key.length > 0 && accounts.length >= TOKEN_ACCOUNTS_PAGE_LIMIT;
  return { accounts, more, key: more ? (key as string) : null };
}

/** One getTokenAccountsByOwner entry under a base64 dataSlice. */
interface TokenAccountSlice {
  account?: { data?: unknown };
}

/** `[base64, "base64"]` account data to bytes, or null for any other shape. */
function decodeBase64Data(data: unknown): Buffer | null {
  if (!Array.isArray(data) || typeof data[0] !== "string") return null;
  return Buffer.from(data[0], "base64");
}

/** Mint and raw amount from a token account's first 72 bytes; null when the slice is short. */
export function parseTokenAccountSlice(entry: TokenAccountSlice): { mint: string; amount: bigint } | null {
  const bytes = decodeBase64Data(entry.account?.data);
  if (!bytes || bytes.length < 72) return null;
  return { mint: bs58.encode(bytes.subarray(0, 32)), amount: bytes.readBigUInt64LE(64) };
}

/**
 * What a wallet's whole signatures page (FUNDER_SIGNATURES_LIMIT rows, newest first) says about its
 * first transaction, for a wallet whose first SIGNATURES_PAGE_LIMIT rows all sit inside the
 * freshness window, or null when the page cannot say:
 *  - a page short of the limit is the wallet's whole history, so its oldest row is the first
 *    transaction: the answer the sorted lookup gives ("found", with no stretch, as that lookup
 *    answers);
 *  - a full page whose oldest row is before `sufficientMs` bounds the first transaction outside
 *    the window ("older-than"), which settles freshness as the exact time would;
 *  - a full page inside the window is a wallet with 1,000 transactions since the cutoff: only the
 *    sorted lookup knows.
 * Until the Helius deep dive of 2026-11-25 every such wallet went to getTransactionsForAddress, 10
 * credits (about 1,600 a day in the wallet stage on 2026-11-24), with these rows already in hand.
 * Exported for tests.
 */
export function wholePageEarliest(
  page: SignaturesResult | undefined,
  sufficientMs: number,
): EarliestActivityResult | null {
  if (!Array.isArray(page) || page.length === 0) return null;
  const oldest = page[page.length - 1]?.blockTime;
  const newest = page.find((s) => typeof s.blockTime === "number")?.blockTime;
  if (typeof oldest !== "number") return null;
  const lastActivityAt = typeof newest === "number" ? new Date(newest * 1000) : undefined;
  const oldestAt = new Date(oldest * 1000);
  if (page.length < FUNDER_SIGNATURES_LIMIT)
    return { status: "found", earliestActivityAt: oldestAt, lastActivityAt };
  if (oldestAt.getTime() < sufficientMs) return { status: "older-than", boundAt: oldestAt, lastActivityAt };
  return null;
}

export class HeliusClient {
  private readonly rpcUrl: string;
  readonly usingHelius: boolean;
  /** Each mint's last token-account read error, for getTopHoldersBatch's failure reason. */
  private readonly gpaErrors = new Map<string, string>();
  /**
   * Program id and raw supply from a successful mint-account read, kept for MINT_ACCOUNT_REUSE_MS.
   * The timestamp is that read, not the last reuse, so a coin re-read every minute pays for the
   * mint account again once five minutes have passed. A failed read is not stored. Kept in read
   * order: an expired entry is dropped when looked up or when it reaches the front, and the map
   * holds at most MAX_MINT_ACCOUNTS.
   */
  private readonly mintAccounts = new Map<string, { program: string; supply: bigint; atMs: number }>();
  /** The endpoint's shared 429 pause - see rpcPauseFor. */
  private readonly pause: RateGate;

  /**
   * Set once getTransactionsForAddress is established as unusable - true for any non-Helius
   * endpoint, and for a Helius plan tier that doesn't serve it. Latches so we stop paying a
   * wasted round trip per batch to rediscover the same thing, and fall straight to
   * getSignaturesForAddress for the rest of the process's life.
   */
  private gtfaUnavailable = false;
  /**
   * Set instead when getTransactionsForAddress merely stopped answering usefully - see
   * GTFA_STANDDOWN_MS. Temporary: both the earliest-activity and launch-buyers reads skip the
   * method until this passes, then try it again.
   */
  private gtfaStoodDownUntil = 0;
  /**
   * Consecutive rounds the Helius-only path was REACHED and still produced nothing usable - see
   * GTFA_FAILURE_LATCH_ROUNDS. A round nobody answered (a timeout, a 5xx on the whole batch) is
   * not counted: an unreachable endpoint says nothing about what it serves.
   */
  private gtfaBarrenRounds = 0;
  /**
   * Set once searchAssets is established as unusable - true for any non-Helius endpoint, and for
   * a plan tier that answers "method not found". Permanent, because both are facts about the
   * endpoint rather than about today's network.
   */
  private dasUnavailable = false;
  /**
   * Set instead when searchAssets merely stopped answering - an outage, a rate-limit wall, a
   * DNS hiccup. Temporary by design: see DAS_STANDDOWN_MS for why a permanent latch here was
   * the wrong shape.
   */
  private dasStoodDownUntil = 0;
  /**
   * Consecutive rounds in which searchAssets was REACHED and still yielded nothing usable.
   *
   * Rounds we never got an answer from at all no longer count. Treating an unreachable endpoint
   * as evidence that it does not serve DAS is what let three seconds of packet loss switch the
   * signal off indefinitely.
   */
  private dasBarrenRounds = 0;
  /** Set once the endpoint answers "method not found" to getTokenAccountsByOwnerV2 - permanent. */
  private taboV2Unavailable = false;
  /** Set once the endpoint answers "method not found" to getProgramAccountsV2 - permanent. */
  private gpaV2Unavailable = false;
  /**
   * Set when a whole round of getTokenAccountsByOwnerV2 calls was answered with nothing but
   * errors - a plan tier that refuses it some other way, say. The unpaged method stands in until
   * then (TABO_V2_STANDDOWN_MS), so the empty-wallet check never stops on the paged one's account.
   */
  private taboV2StoodDownUntil = 0;
  /** RPC method invocations issued since the last takeCallStats() - the number a plan bills on. */
  private readonly callCounts = new Map<string, number>();
  /**
   * Newest signatures pages read within the reuse window (signaturePageReuseFor), by wallet, in read order,
   * and the reads still in flight (signaturePages). A failed read is not kept.
   */
  private readonly signaturePagesRead = new Map<string, { page: WalletSignaturesPage; atMs: number }>();
  /** Rows held in signaturePagesRead (MAX_REUSED_SIGNATURE_ROWS). */
  private signatureRowsKept = 0;
  private readonly signaturePageReuseMs: number;
  private readonly signaturePagesInFlight = new Map<
    string,
    Promise<RpcResponse<SignaturesResult> | undefined>
  >();
  /**
   * Reads in flight by key, so an entry fast scan and the cycle asking the same thing at once share
   * one request (Helius audit 2026-10-23, N-3): the fast scan's stages run outside the cycle's
   * whole-stage guards. See shareInFlight.
   */
  private readonly fundersInFlight = new Map<string, Promise<FunderResult | undefined>>();
  private readonly launchReadsInFlight = new Map<string, Promise<LaunchBuyersResult | undefined>>();
  private readonly exactEarliestInFlight = new Map<string, Promise<EarliestActivityResult | undefined>>();

  constructor(options: HeliusClientOptions = {}) {
    if (options.rpcUrl) {
      this.rpcUrl = options.rpcUrl;
      this.usingHelius = options.isHelius ?? options.rpcUrl.includes("helius");
    } else if (options.apiKey) {
      this.rpcUrl = `https://mainnet.helius-rpc.com/?api-key=${options.apiKey}`;
      this.usingHelius = true;
    } else {
      this.rpcUrl = PUBLIC_FALLBACK_RPC;
      this.usingHelius = false;
    }
    this.pause = rpcPauseFor(this.rpcUrl, options.pauseLane);
    this.signaturePageReuseMs = Math.max(0, options.signaturePageReuseMs ?? SIGNATURES_PAGE_REUSE_MS);
    // Only Helius serves getTransactionsForAddress - don't even try it elsewhere.
    this.gtfaUnavailable = !this.usingHelius;
    // Same for the DAS API, which is a Helius extension rather than standard Solana RPC.
    this.dasUnavailable = !this.usingHelius;
  }

  /**
   * RPC calls issued per method since the last read, then reset. Batching hides the real number
   * behind a much smaller count of HTTP requests, so on a metered plan this is the figure worth
   * logging each cycle - see the note at the top of this file.
   */
  takeCallStats(): Record<string, number> {
    const stats = Object.fromEntries(this.callCounts);
    this.callCounts.clear();
    return stats;
  }

  /**
   * Whether getTransactionsForAddress is currently worth calling: not on a non-Helius endpoint or
   * a plan that answered "method not found" (permanent), and not while stood down after barren
   * rounds (expires on its own).
   */
  get gtfaUsable(): boolean {
    return !this.gtfaUnavailable && Date.now() >= this.gtfaStoodDownUntil;
  }

  /** Which method is currently answering earliest-activity lookups, for health/diagnostics. */
  get earliestActivityMethod(): "getTransactionsForAddress" | "getSignaturesForAddress" {
    return this.gtfaUsable ? "getTransactionsForAddress" : "getSignaturesForAddress";
  }

  /**
   * Sends one JSON-RPC batch as a single POST and returns responses keyed by call id. Batch
   * responses may come back in any order per the JSON-RPC spec, so they're matched by id, never
   * by position. An empty map means the whole request failed - callers treat that as "no answer
   * for any of these", not "no data for any of these".
   */
  private async sendBatch<T>(calls: RpcCall[], timeoutMs: number): Promise<Map<string, RpcResponse<T>>> {
    const byId = new Map<string, RpcResponse<T>>();
    if (calls.length === 0) return byId;

    // Counted before the request, not after: a batch that fails in transit still consumed the
    // attempt, and undercounting spend on exactly the unhealthy path would be the wrong bias.
    const count = () => {
      for (const call of calls) {
        this.callCounts.set(call.method, (this.callCounts.get(call.method) ?? 0) + 1);
      }
    };
    count();

    try {
      const body = calls.map((c) => ({ jsonrpc: "2.0", id: c.id, method: c.method, params: c.params }));
      const responses = await fetchJson<RpcResponse<T>[]>(this.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        timeoutMs,
        retries: 1,
        // A retry is another billed request: counted like the first.
        onRetry: count,
        // One token a call, not a request: a batch of 50 is 50 of the plan's calls.
        gate: {
          acquire: () => this.pause.acquire(Infinity, false, calls.length),
          throttled: (ms) => this.pause.throttled(ms),
        },
        // A timeout is billed whether or not the answer arrives. Retrying a heavy page pays twice
        // (user decision 2026-10-22), but a batch of small 1-credit reads is retried once: the
        // fail-closed screen's Mayhem read is one, and losing it rejected every coin in it.
        // A 429 still retries: that request was refused.
        retryOnTimeout: calls.every((c) => RETRY_ON_TIMEOUT_METHODS.has(c.method)),
      });

      // A malformed batch can come back as a single error object rather than an array.
      if (!Array.isArray(responses)) {
        logger.warn("rpc batch returned a non-array response", { calls: calls.length });
        return byId;
      }
      // Ids are echoed back as sent, but coerced rather than type-checked: a provider that
      // normalizes them (to a number, say) would otherwise drop every response in the batch on
      // the floor and report the whole thing as failed.
      for (const res of responses) {
        if (res?.id !== undefined && res.id !== null) byId.set(String(res.id), res);
      }
    } catch (err) {
      logger.warn("rpc batch request failed", { calls: calls.length, error: String(err) });
    }
    return byId;
  }

  /**
   * Splits into RPC_BATCH_SIZE chunks (or opts.batchSize) and runs them with bounded concurrency
   * (BATCH_CONCURRENCY, or opts.concurrency), merging the results.
   */
  private async sendBatched<T>(
    calls: RpcCall[],
    timeoutMs: number,
    opts: {
      batchSize?: number;
      concurrency?: number;
      /** A meter label nested under the caller's for a chunk's POST (withApiFeature); none: the caller's. */
      labelOf?: (chunk: RpcCall[]) => string | undefined;
    } = {},
  ): Promise<Map<string, RpcResponse<T>>> {
    const size = opts.batchSize ?? RPC_BATCH_SIZE;
    const chunks: RpcCall[][] = [];
    for (let i = 0; i < calls.length; i += size) {
      chunks.push(calls.slice(i, i + size));
    }

    const merged = new Map<string, RpcResponse<T>>();
    await forEachWithConcurrency(chunks, opts.concurrency ?? BATCH_CONCURRENCY, async (chunk) => {
      const label = opts.labelOf?.(chunk);
      const result = await (label
        ? withApiFeature(label, () => this.sendBatch<T>(chunk, timeoutMs))
        : this.sendBatch<T>(chunk, timeoutMs));
      for (const [id, res] of result) merged.set(id, res);
    });
    return merged;
  }

  /**
   * Runs `read` for the items no other call is already reading, and waits on the reads in flight
   * for the rest: an item whose key (keyOf) is being read joins that read and takes its answer.
   * Null from keyOf: the item's answer depends on more than the key, so it is read on its own.
   * The answer is the one the joining call would have got by asking at the same moment; nothing
   * is kept once the read ends. An item the shared read had no answer for is left out, which every
   * caller reads as "failed", as it would its own unanswered call.
   */
  private async shareInFlight<V>(
    inFlight: Map<string, Promise<V | undefined>>,
    items: readonly string[],
    keyOf: (item: string) => string | null,
    read: (items: string[]) => Promise<Map<string, V>>,
  ): Promise<Map<string, V>> {
    const joined: [string, Promise<V | undefined>][] = [];
    const own: string[] = [];
    for (const item of items) {
      const key = keyOf(item);
      const pending = key === null ? undefined : inFlight.get(key);
      if (pending) joined.push([item, pending]);
      else own.push(item);
    }
    const out = new Map<string, V>();
    if (own.length > 0) {
      const mine = read(own);
      const registered: [string, Promise<V | undefined>][] = [];
      for (const item of own) {
        const key = keyOf(item);
        if (key === null) continue;
        const answer = mine.then(
          (m) => m.get(item),
          () => undefined,
        );
        inFlight.set(key, answer);
        registered.push([key, answer]);
      }
      try {
        for (const [item, v] of await mine) out.set(item, v);
      } finally {
        for (const [key, answer] of registered) if (inFlight.get(key) === answer) inFlight.delete(key);
      }
    }
    for (const [item, answer] of joined) {
      const v = await answer;
      if (v !== undefined) out.set(item, v);
    }
    return out;
  }

  /**
   * Each address's newest FUNDER_SIGNATURES_LIMIT signatures (finalized, the default), as
   * sendBatched answers them: from a page read within the reuse window (signaturePageReuseFor), from a read
   * of it already in flight, or read now. One page answers every reader (Helius audit 2026-10-23,
   * N-1): freshness takes its first SIGNATURES_PAGE_LIMIT rows, which are exactly the page a
   * request for that many returns - the list is newest first from the same tip, failed
   * transactions included either way - and funders and the hot-funder check read it whole.
   * Rows keep only what those readers use (signature, block time, error).
   */
  private async signaturePages(addresses: string[]): Promise<Map<string, RpcResponse<SignaturesResult>>> {
    const now = Date.now();
    const out = new Map<string, RpcResponse<SignaturesResult>>();
    const toRead: string[] = [];
    for (const address of addresses) {
      const hit = this.signaturePagesRead.get(address);
      if (hit && now - hit.atMs <= this.signaturePageReuseFor(hit.page))
        out.set(address, { result: hit.page });
      else toRead.push(address);
    }
    const read = await this.shareInFlight(
      this.signaturePagesInFlight,
      toRead,
      (address) => address,
      async (own) => {
        const responses = await this.sendBatched<SignaturesResult>(
          own.map((address) => ({
            id: address,
            method: "getSignaturesForAddress",
            params: [address, { limit: FUNDER_SIGNATURES_LIMIT }],
          })),
          15_000,
        );
        const atMs = Date.now();
        for (const [address, res] of responses) {
          if (res.error || !Array.isArray(res.result)) continue;
          const page = res.result.map((s) => ({
            signature: s.signature,
            blockTime: s.blockTime,
            err: s.err,
          }));
          this.keepSignaturePage(address, page, atMs);
          responses.set(address, { result: page });
        }
        return responses;
      },
    );
    for (const [address, res] of read) out.set(address, res);
    return out;
  }

  /**
   * How long `page` is reused: the client's window, but never past SIGNATURES_PAGE_REUSE_MS for an
   * empty page (see SCAN_SIGNATURES_PAGE_REUSE_MS).
   */
  private signaturePageReuseFor(page: WalletSignaturesPage): number {
    return page.length === 0
      ? Math.min(this.signaturePageReuseMs, SIGNATURES_PAGE_REUSE_MS)
      : this.signaturePageReuseMs;
  }

  private keepSignaturePage(address: string, page: WalletSignaturesPage, atMs: number): void {
    this.dropSignaturePage(address);
    this.signaturePagesRead.set(address, { page, atMs });
    this.signatureRowsKept += page.length;
    // In read order: the expired go from the front, then the oldest past either cap. An empty
    // page past its own shorter window is left for the lookup to skip: it holds no rows.
    for (const [key, entry] of this.signaturePagesRead) {
      const expired = atMs - entry.atMs > this.signaturePageReuseMs;
      const over =
        this.signaturePagesRead.size > MAX_REUSED_SIGNATURE_PAGES ||
        this.signatureRowsKept > MAX_REUSED_SIGNATURE_ROWS;
      if (!expired && !over) break;
      // The page just kept is the last one standing, however large.
      if (key === address) break;
      this.dropSignaturePage(key);
    }
  }

  private dropSignaturePage(address: string): void {
    const entry = this.signaturePagesRead.get(address);
    if (!entry) return;
    this.signatureRowsKept -= entry.page.length;
    this.signaturePagesRead.delete(address);
  }

  /**
   * Fetches many accounts with getMultipleAccounts - one billed call per GMA_MAX_KEYS addresses,
   * where a getAccountInfo per address billed one each (batching those only saved latency, see
   * the note at the top of this file). Reads at "confirmed": the default "finalized" lags ~13s,
   * and a mint seconds old can be missing there, which the Mayhem check would otherwise read -
   * and cache for good - as "no Mayhem state account".
   *
   * Per address: the account value (null when nothing exists there), or "failed" when its chunk
   * got no usable answer.
   */
  private async getMultipleAccounts<T>(
    addresses: string[],
    config: Record<string, unknown>,
  ): Promise<Map<string, { value: T | null } | "failed">> {
    const chunks: string[][] = [];
    for (let i = 0; i < addresses.length; i += GMA_MAX_KEYS)
      chunks.push(addresses.slice(i, i + GMA_MAX_KEYS));
    const calls: RpcCall[] = chunks.map((chunk, i) => ({
      id: `gma-${i}`,
      method: "getMultipleAccounts",
      params: [chunk, { commitment: "confirmed", ...config }],
    }));
    const responses = await this.sendBatched<{ value?: (T | null)[] }>(calls, 10_000);

    const out = new Map<string, { value: T | null } | "failed">();
    chunks.forEach((chunk, i) => {
      const res = responses.get(`gma-${i}`);
      const values = res?.result?.value;
      if (!res || res.error || !Array.isArray(values) || values.length !== chunk.length) {
        if (res?.error)
          logger.warn("rpc error on getMultipleAccounts", { keys: chunk.length, error: res.error });
        for (const address of chunk) out.set(address, "failed");
        return;
      }
      chunk.forEach((address, j) => out.set(address, { value: values[j] ?? null }));
    });
    return out;
  }

  /**
   * Reads mint/freeze authority straight from the mint accounts (jsonParsed), batched. A mint the
   * RPC doesn't recognise at all comes back as "failed" rather than a bogus all-clear - callers
   * must not treat a missing answer as "authorities are revoked".
   */
  async getMintAuthorityStatusBatch(mintAddresses: string[]): Promise<Map<string, MintAuthorityResult>> {
    const unique = [...new Set(mintAddresses)];
    const out = new Map<string, MintAuthorityResult>();
    if (unique.length === 0) return out;

    const accounts = await this.getMultipleAccounts<MintAccountValue>(unique, { encoding: "jsonParsed" });
    for (const mint of unique) {
      const account = accounts.get(mint);
      const info = account && account !== "failed" ? account.value?.data?.parsed?.info : undefined;
      if (!info) {
        out.set(mint, { status: "failed" });
        continue;
      }
      out.set(mint, {
        status: "found",
        mintAuthorityActive: Boolean(info.mintAuthority),
        freezeAuthorityActive: Boolean(info.freezeAuthority),
      });
    }
    return out;
  }

  /**
   * Each mint's Token-2022 extensions (permanentDelegate, transferHook, ...), batched, off its mint
   * account read jsonParsed: what the safety screen's extension cut reads (rugScreen.ts). A mint's
   * extensions are set before it is initialised and can't be added later, so an answer is final.
   * A mint the RPC doesn't see yet, or an account that isn't a mint, is "failed", never an empty list.
   */
  async getMintExtensionsBatch(mintAddresses: string[]): Promise<Map<string, MintExtensionsResult>> {
    const unique = [...new Set(mintAddresses)];
    const out = new Map<string, MintExtensionsResult>();
    if (unique.length === 0) return out;
    const accounts = await this.getMultipleAccounts<MintExtensionsValue>(unique, { encoding: "jsonParsed" });
    for (const mint of unique) {
      const account = accounts.get(mint);
      if (!account || account === "failed") {
        out.set(mint, { status: "failed" });
        continue;
      }
      if (account.value === null) {
        out.set(mint, { status: "failed", mintPending: true });
        continue;
      }
      const parsed = account.value?.data?.parsed;
      if (parsed?.type !== "mint") {
        out.set(mint, { status: "failed" });
        continue;
      }
      const extensions = (parsed.info?.extensions ?? [])
        .map((e) => e?.extension)
        .filter((e): e is string => typeof e === "string");
      out.set(mint, { status: "found", extensions });
    }
    return out;
  }

  /**
   * Each mint's supply now, in whole tokens, off its mint account (jsonParsed, batched): what a
   * burn has taken out is gone from it. A mint without a usable answer is left out (mintSupply.ts).
   */
  async getMintSupplies(mintAddresses: string[]): Promise<Map<string, number>> {
    const unique = [...new Set(mintAddresses)];
    const out = new Map<string, number>();
    if (unique.length === 0) return out;
    const accounts = await this.getMultipleAccounts<{
      data?: { parsed?: { type?: string; info?: { supply?: unknown; decimals?: unknown } } };
    }>(unique, { encoding: "jsonParsed" });
    for (const mint of unique) {
      const account = accounts.get(mint);
      const parsed = account && account !== "failed" ? account.value?.data?.parsed : undefined;
      const info = parsed?.type === "mint" ? parsed.info : undefined;
      const raw = info?.supply;
      const decimals = info?.decimals;
      if (typeof raw !== "string" || !/^\d+$/.test(raw) || typeof decimals !== "number") continue;
      const supply = Number(raw) / 10 ** decimals;
      if (Number.isFinite(supply) && supply > 0) out.set(mint, supply);
    }
    return out;
  }

  /**
   * The ten largest wallets of each mint and their share of supply, straight from the chain: the
   * backup for a mint RugCheck has no report for. Per mint, getTokenLargestAccounts (its 20
   * largest token accounts), then one getMultipleAccounts over every account found for the wallets
   * that own them. Any read without a usable answer makes that mint "failed", never a partial
   * list read as complete.
   *
   * The supply rides that getMultipleAccounts: the mint's own account is one more key in it, and
   * its parsed supply is the figure getTokenSupply answers. Until the Helius deep dive of
   * 2026-11-25 each mint paid a getTokenSupply of its own (7,816 credits on 2026-11-24, as many as
   * the largest-accounts reads). A mint whose account the endpoint does not parse is asked the
   * old way.
   */
  async getLargestHoldersBatch(mintAddresses: string[]): Promise<Map<string, LargestHoldersResult>> {
    const unique = [...new Set(mintAddresses)];
    const out = new Map<string, LargestHoldersResult>();
    if (unique.length === 0) return out;

    const calls: RpcCall[] = unique.map((mint) => ({
      id: `lta-${mint}`,
      method: "getTokenLargestAccounts",
      params: [mint, { commitment: "confirmed" }],
    }));
    const responses = await this.sendBatched<{ value?: unknown }>(calls, 10_000);

    const accountsByMint = new Map<string, { address: string; amount: bigint }[]>();
    for (const mint of unique) {
      const largest = responses.get(`lta-${mint}`)?.result?.value;
      if (!Array.isArray(largest)) {
        out.set(mint, { status: "failed" });
        continue;
      }
      const accounts: { address: string; amount: bigint }[] = [];
      for (const entry of largest as { address?: unknown; amount?: unknown }[]) {
        if (
          typeof entry?.address === "string" &&
          typeof entry.amount === "string" &&
          /^\d+$/.test(entry.amount)
        )
          accounts.push({ address: entry.address, amount: BigInt(entry.amount) });
      }
      accountsByMint.set(mint, accounts);
    }
    if (accountsByMint.size === 0) return out;

    // The token accounts (for their owners) and the mints themselves (for their supply), one read.
    const tokenAccounts = [...new Set([...accountsByMint.values()].flat().map((a) => a.address))];
    const parsed = await this.getMultipleAccounts<{
      data?: { parsed?: { type?: unknown; info?: { owner?: unknown; supply?: unknown } } };
    }>([...new Set([...tokenAccounts, ...accountsByMint.keys()])], { encoding: "jsonParsed" });
    const supplyByMint = new Map<string, bigint>();
    for (const mint of accountsByMint.keys()) {
      const account = parsed.get(mint);
      const data = account && account !== "failed" ? account.value?.data?.parsed : undefined;
      const supply = data?.type === "mint" ? data.info?.supply : undefined;
      if (typeof supply === "string" && /^\d+$/.test(supply)) supplyByMint.set(mint, BigInt(supply));
    }
    const unread = [...accountsByMint.keys()].filter((mint) => !supplyByMint.has(mint));
    if (unread.length > 0) {
      const supplies = await this.sendBatched<{ value?: { amount?: unknown } }>(
        unread.map((mint) => ({
          id: `sup-${mint}`,
          method: "getTokenSupply",
          params: [mint, { commitment: "confirmed" }],
        })),
        10_000,
      );
      for (const mint of unread) {
        const supply = supplies.get(`sup-${mint}`)?.result?.value?.amount;
        if (typeof supply === "string" && /^\d+$/.test(supply)) supplyByMint.set(mint, BigInt(supply));
      }
    }

    for (const [mint, accounts] of accountsByMint) {
      const supply = supplyByMint.get(mint);
      if (supply === undefined) {
        out.set(mint, { status: "failed" });
        continue;
      }
      const withOwners: LargestAccount[] = [];
      let complete = true;
      for (const a of accounts) {
        const account = parsed.get(a.address);
        const owner = account && account !== "failed" ? account.value?.data?.parsed?.info?.owner : undefined;
        if (typeof owner !== "string") {
          complete = false;
          break;
        }
        withOwners.push({ owner, amount: a.amount });
      }
      const holders = complete ? holdersFromLargestAccounts(withOwners, supply, FEE_HOLDERS) : null;
      out.set(mint, holders ? { status: "found", holders } : { status: "failed" });
    }
    return out;
  }

  /** Drops expired mint accounts from the front (the oldest reads), then the oldest past the cap. */
  private pruneMintAccounts(now: number) {
    for (const [mint, entry] of this.mintAccounts) {
      if (now - entry.atMs < MINT_ACCOUNT_REUSE_MS && this.mintAccounts.size <= MAX_MINT_ACCOUNTS) break;
      this.mintAccounts.delete(mint);
    }
  }

  /**
   * The `n` largest wallets of each mint, pools aside, and their % of supply: past the 20 token
   * accounts RugCheck and getTokenLargestAccounts stop at, of which the pool takes one to three
   * (user ask 2026-10-13: linked wallets over the top 25 without the LP). Per mint, its token
   * accounts under its program, filtered to the mint and sliced to each account's owner and amount
   * (tokenAccountsOfMints: getProgramAccountsV2 on Helius, 1 credit a page of up to 10,000; the
   * unpaged getProgramAccounts elsewhere). The mint account (program and supply) is one
   * getMultipleAccounts for the mints not already read in the last MINT_ACCOUNT_REUSE_MS (1 credit
   * per 100, or 1 when a coin is read alone). A re-read inside that window skips it and keeps the
   * cached program and supply together. The token-account enumeration still runs every call.
   *
   * `nowMs` is the clock. Unset, it is Date.now().
   */
  async getTopHoldersBatch(
    mintAddresses: string[],
    n: number,
    opts: { nowMs?: number } = {},
  ): Promise<Map<string, TopHoldersResult>> {
    const unique = [...new Set(mintAddresses)];
    const out = new Map<string, TopHoldersResult>();
    if (unique.length === 0) return out;
    const now = opts.nowMs ?? Date.now();
    const programOf = new Map<string, string>();
    const supplyOf = new Map<string, bigint>();
    const unread: string[] = [];
    for (const mint of unique) {
      const cached = this.mintAccounts.get(mint);
      if (cached && now - cached.atMs < MINT_ACCOUNT_REUSE_MS) {
        programOf.set(mint, cached.program);
        supplyOf.set(mint, cached.supply);
      } else {
        if (cached) this.mintAccounts.delete(mint);
        unread.push(mint);
      }
    }
    if (unread.length > 0) {
      const mints = await this.getMultipleAccounts<{
        owner?: unknown;
        data?: { parsed?: { info?: { supply?: unknown } } };
      }>(unread, { encoding: "jsonParsed" });
      for (const mint of unread) {
        const account = mints.get(mint);
        const value = account && account !== "failed" ? account.value : null;
        const supply = value?.data?.parsed?.info?.supply;
        if (
          typeof value?.owner !== "string" ||
          !(TOKEN_PROGRAM_IDS as readonly string[]).includes(value.owner) ||
          typeof supply !== "string" ||
          !/^\d+$/.test(supply)
        ) {
          out.set(mint, {
            status: "failed",
            reason: account === "failed" ? "mint read failed" : "not a token mint",
          });
          continue;
        }
        const raw = BigInt(supply);
        programOf.set(mint, value.owner);
        supplyOf.set(mint, raw);
        this.mintAccounts.delete(mint);
        this.mintAccounts.set(mint, { program: value.owner, supply: raw, atMs: now });
      }
      this.pruneMintAccounts(now);
    }
    for (const mint of programOf.keys()) this.gpaErrors.delete(mint);
    const rowsByMint = await this.tokenAccountsOfMints(programOf);
    for (const mint of programOf.keys()) {
      const rows = rowsByMint.get(mint);
      if (!rows) {
        const why = this.gpaErrors.get(mint);
        out.set(mint, { status: "failed", reason: `token accounts unreadable${why ? ` (${why})` : ""}` });
        continue;
      }
      const accounts: LargestAccount[] = [];
      for (const row of rows) {
        const data = row?.account?.data;
        const b64 = Array.isArray(data) && typeof data[0] === "string" ? data[0] : null;
        if (!b64) continue;
        const bytes = Buffer.from(b64, "base64");
        if (bytes.length < 40) continue;
        accounts.push({
          owner: bs58.encode(bytes.subarray(0, 32)),
          amount: bytes.readBigUInt64LE(32),
          ...(typeof row.pubkey === "string" ? { address: row.pubkey } : {}),
        });
      }
      const supply = supplyOf.get(mint)!;
      const holders = topWalletsFromAccounts(accounts, supply, n, FEE_HOLDERS);
      out.set(
        mint,
        holders
          ? { status: "found", holders, supply: supply.toString(), program: programOf.get(mint)! }
          : { status: "failed", reason: "zero supply" },
      );
    }
    for (const mint of programOf.keys()) this.gpaErrors.delete(mint);
    return out;
  }

  /**
   * One wallet's % of a mint's supply, with the mint's withheld-fee authority: the token modal's
   * Stonk fee card (stonksFees.ts). getAccountInfo on the mint and getTokenAccountsByOwner filtered
   * to it, in one batch. Null when either read has no usable answer.
   */
  async getWalletShareOfMint(
    wallet: string,
    mint: string,
  ): Promise<{ pct: number; withheldFeeAuthority?: string } | null> {
    const responses = await this.sendBatched<{ value?: unknown }>(
      [
        {
          id: "mint",
          method: "getAccountInfo",
          params: [mint, { commitment: "confirmed", encoding: "jsonParsed" }],
        },
        {
          id: "held",
          method: "getTokenAccountsByOwner",
          params: [wallet, { mint }, { commitment: "confirmed", encoding: "jsonParsed" }],
        },
      ],
      10_000,
    );
    const info = (
      responses.get("mint")?.result?.value as
        { data?: { parsed?: { info?: { supply?: unknown; extensions?: unknown } } } } | null | undefined
    )?.data?.parsed?.info;
    const held = responses.get("held")?.result?.value;
    const supply = info?.supply;
    if (typeof supply !== "string" || !/^\d+$/.test(supply) || !Array.isArray(held)) return null;
    let amount = 0n;
    for (const entry of held as {
      account?: { data?: { parsed?: { info?: { tokenAmount?: { amount?: unknown } } } } };
    }[]) {
      const raw = entry?.account?.data?.parsed?.info?.tokenAmount?.amount;
      if (typeof raw === "string" && /^\d+$/.test(raw)) amount += BigInt(raw);
    }
    const total = BigInt(supply);
    const authority = withheldFeeAuthorityOf(info?.extensions);
    return {
      pct: total > 0n ? Number((amount * 1_000_000n) / total) / 10_000 : 0,
      ...(authority ? { withheldFeeAuthority: authority } : {}),
    };
  }

  /**
   * Every token account of each mint under its program, sliced to owner and amount
   * (TOKEN_ACCOUNT_OWNER_AMOUNT_SLICE). On Helius this pages through getProgramAccountsV2, 1 credit
   * a page of up to GPA_V2_PAGE_LIMIT accounts, so a mint in the band (a few thousand holders at
   * most) is one or two credits where getProgramAccounts was ten. Helius ends pagination only with
   * a null key or an empty page, and a page may be shorter than the limit, so the walk follows the
   * key until either, capped at GPA_V2_MAX_PAGES. An endpoint that doesn't serve V2 (the public
   * fallback, or "method not found") latches to the unpaged method for good. Per mint: its rows,
   * or undefined when any page of it got no usable answer, never a partial list read as complete.
   */
  private async tokenAccountsOfMints(programOf: ReadonlyMap<string, string>): Promise<Map<string, GpaRow[]>> {
    const out = new Map<string, GpaRow[]>();
    if (programOf.size === 0) return out;
    // A classic SPL Token account is always 165 bytes (Token-2022's grow with extensions), and some
    // endpoints refuse an SPL Token program scan without that size filter.
    const config = (mint: string) => ({
      commitment: "confirmed",
      encoding: "base64",
      dataSlice: TOKEN_ACCOUNT_OWNER_AMOUNT_SLICE,
      filters: [
        ...(programOf.get(mint) === TOKEN_PROGRAM_IDS[0] ? [{ dataSize: SPL_TOKEN_ACCOUNT_SIZE }] : []),
        { memcmp: { offset: 0, bytes: mint } },
      ],
    });

    if (this.usingHelius && !this.gpaV2Unavailable) {
      const rows = new Map<string, GpaRow[]>([...programOf.keys()].map((mint) => [mint, []]));
      const cursor = new Map<string, string>();
      let pending = [...programOf.keys()];
      let methodMissing = false;
      // Mints V2 refused (an RPC error rather than a page): read again unpaged below.
      const refused = new Set<string>();
      for (let page = 1; page <= GPA_V2_MAX_PAGES && pending.length > 0; page += 1) {
        const calls: RpcCall[] = pending.map((mint) => ({
          id: `gpa-${mint}`,
          method: "getProgramAccountsV2",
          params: [
            programOf.get(mint)!,
            {
              ...config(mint),
              limit: GPA_V2_PAGE_LIMIT,
              ...(cursor.has(mint) ? { paginationKey: cursor.get(mint) } : {}),
            },
          ],
        }));
        const responses = await this.sendBatched<{ accounts?: GpaRow[]; paginationKey?: string | null }>(
          calls,
          30_000,
          { batchSize: 1 },
        );
        const next: string[] = [];
        for (const mint of pending) {
          const res = responses.get(`gpa-${mint}`);
          if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
            methodMissing = true;
            continue;
          }
          const accounts = res?.result?.accounts;
          if (!res || res.error || !Array.isArray(accounts)) {
            if (res?.error) {
              logger.warn("rpc error on getProgramAccountsV2", { mint, error: res.error });
              this.gpaErrors.set(mint, `getProgramAccountsV2: ${res.error.message}`);
            }
            rows.delete(mint);
            if (res?.error && page === 1) refused.add(mint);
            continue;
          }
          rows.get(mint)!.push(...accounts);
          const key = res.result?.paginationKey;
          if (accounts.length === 0 || typeof key !== "string" || key.length === 0) continue;
          if (page === GPA_V2_MAX_PAGES) {
            logger.warn("getProgramAccountsV2 hit the page cap - holder list incomplete", { mint });
            rows.delete(mint);
            continue;
          }
          cursor.set(mint, key);
          next.push(mint);
        }
        if (methodMissing) break;
        pending = next;
      }
      if (!methodMissing) {
        // A mint with tokens has token accounts, so a walk that found none read nothing: V2 has
        // answered an empty first page for an older classic SPL Token mint ($ASDFASDFA, whose
        // holder scan read empty every time). Those mints are read again unpaged.
        // A mint V2 refused outright gets the same second read.
        const empty = new Map(
          [...programOf].filter(([mint]) => rows.get(mint)?.length === 0 || refused.has(mint)),
        );
        if (empty.size === 0) return rows;
        logger.warn("getProgramAccountsV2 found no accounts or refused - reading unpaged", {
          mints: [...empty.keys()],
        });
        const unpaged = await this.unpagedTokenAccounts(empty, config);
        for (const mint of empty.keys()) {
          const again = unpaged.get(mint);
          if (again) rows.set(mint, again);
          else rows.delete(mint);
        }
        return rows;
      }
      this.gpaV2Unavailable = true;
      logger.info("getProgramAccountsV2 not served by this endpoint - reading holder lists unpaged");
    }
    return this.unpagedTokenAccounts(programOf, config);
  }

  /** tokenAccountsOfMints' unpaged read: one getProgramAccounts per mint. */
  private async unpagedTokenAccounts(
    programOf: ReadonlyMap<string, string>,
    config: (mint: string) => object,
  ): Promise<Map<string, GpaRow[]>> {
    const out = new Map<string, GpaRow[]>();
    const calls: RpcCall[] = [...programOf].map(([mint, program]) => ({
      id: `gpa-${mint}`,
      method: "getProgramAccounts",
      params: [program, config(mint)],
    }));
    const responses = await this.sendBatched<GpaRow[]>(calls, 30_000, { batchSize: 1 });
    for (const mint of programOf.keys()) {
      const res = responses.get(`gpa-${mint}`);
      const rows = res?.result;
      if (!res || res.error || !Array.isArray(rows)) {
        if (res?.error) {
          logger.warn("rpc error on getProgramAccounts", { mint, error: res.error });
          this.gpaErrors.set(mint, `getProgramAccounts: ${res.error.message}`);
        } else if (!res) this.gpaErrors.set(mint, "getProgramAccounts: no answer");
        continue;
      }
      out.set(mint, rows);
    }
    return out;
  }

  /**
   * Earliest-ever activity timestamp per wallet address, batched.
   *
   * On Helius this uses getTransactionsForAddress with `sortOrder: "asc"` and `limit: 1`, so the
   * single row we get back IS the address's first-ever transaction - exact, tiny payload, and
   * free of the blind spot the fallback below has. Everywhere else (and on a Helius plan without
   * that method) it falls back to getSignaturesForAddress, which only returns the newest 1000 and
   * therefore can't see past that: an address with more history than one page reports
   * "indeterminate" rather than a confidently wrong timestamp.
   */
  async getEarliestActivityBatch(
    addresses: string[],
    opts: {
      /**
       * An "older-than" bound before this date is answer enough - the caller only needs to know
       * the wallet is older than that. When set, every address is first asked the cheap way
       * (getSignaturesForAddress, 1 credit) and only those it can't settle go on to
       * getTransactionsForAddress (10 credits): a wallet whose whole history fits one page, or
       * whose page already reaches back past this date, never needs it - which covers the fresh
       * sniper wallets and long-lived wallets alike. A busy wallet whose first rows all sit inside
       * the window is then read from the rest of its page (wholePageEarliest), and only one with
       * a full page of 1,000 transactions inside the window pays for the exact answer.
       */
      boundSufficientBefore?: Date;
    } = {},
  ): Promise<Map<string, EarliestActivityResult>> {
    const unique = [...new Set(addresses)];
    if (unique.length === 0) return new Map();

    if (opts.boundSufficientBefore && this.gtfaUsable) {
      const sufficientMs = opts.boundSufficientBefore.getTime();
      const pages = await this.signaturePages(unique);
      const cheap = this.earliestFromPages(unique, pages);
      // Only a bound inside the window goes on to the exact method. A cheap lookup that failed
      // stays failed (the caller backs it off and asks again): escalating it sent every wallet of
      // a timed-out signatures batch to the 10-credit method on the same slow provider.
      // A page that holds an idle gap already says when the current stretch began.
      const unsettled = unique.filter((address) => {
        const r = cheap.get(address);
        return r?.status === "older-than" && r.boundAt.getTime() >= sufficientMs && !r.activeSince;
      });
      if (unsettled.length === 0) return cheap;
      // The rest of the page first: it is the funder reads' 1,000 rows, already paid for, and the
      // answer above read only its first SIGNATURES_PAGE_LIMIT (wholePageEarliest).
      const busy: string[] = [];
      for (const address of unsettled) {
        const deep = wholePageEarliest(pages.get(address)?.result, sufficientMs);
        if (deep) cheap.set(address, deep);
        else busy.push(address);
      }
      if (busy.length === 0) return cheap;
      // A wallet another call is already looking up (a fast scan beside the cycle) takes that
      // answer: the sorted lookup doesn't depend on the cutoff (Helius audit 2026-10-23, N-3).
      const exact = await this.shareInFlight(
        this.exactEarliestInFlight,
        busy,
        (address) => address,
        async (own) => (await this.earliestViaGetTransactionsForAddress(own)) ?? new Map(),
      );
      // An unsettled address takes the exact answer or none. Its cheap result is a bound INSIDE
      // the window, which says only "busy", and handing it on when the exact lookup failed had
      // the caller cache a recently funded busy wallet as "not fresh" for good, off one 429.
      // Failed, it is retried on a later cycle instead. The page's newest transaction rides along.
      for (const address of busy) {
        const r = exact.get(address);
        const before = cheap.get(address);
        const lastActivityAt = before?.status === "older-than" ? before.lastActivityAt : undefined;
        cheap.set(address, r?.status === "found" ? { ...r, lastActivityAt } : (r ?? { status: "failed" }));
      }
      return cheap;
    }

    if (this.gtfaUsable) {
      // null means "this round produced nothing usable" - fall through and redo the batch the
      // standard way rather than reporting every address as failed. That distinction is the
      // whole point: the previous version only fell through on an explicit -32601 JSON-RPC
      // error, so an endpoint that rejects an unknown method at the HTTP level instead (a 400,
      // say) returned an all-failed map forever, never reaching this fallback and re-paying the
      // wasted batch every cycle, while looking like a transient outage.
      const viaGtfa = await this.earliestViaGetTransactionsForAddress(unique);
      if (viaGtfa) return viaGtfa;
      logger.info("getTransactionsForAddress unusable this round, falling back", {
        addresses: unique.length,
        barrenRounds: this.gtfaBarrenRounds,
        latched: !this.gtfaUsable,
      });
    }

    return this.earliestViaSignatures(unique);
  }

  /**
   * getSignaturesForAddress path for getEarliestActivityBatch: one page of the newest
   * SIGNATURES_PAGE_LIMIT signatures per address. A partial page is the wallet's whole history,
   * so its oldest entry is exact; a full page only bounds it ("older-than").
   *
   * Read as the first SIGNATURES_PAGE_LIMIT rows of the funder reads' larger page (signaturePages):
   * the same credit, shared with them instead of paid twice (Helius audit 2026-10-23, N-1). The
   * answer is the one the smaller request gave.
   */
  private async earliestViaSignatures(addresses: string[]): Promise<Map<string, EarliestActivityResult>> {
    return this.earliestFromPages(addresses, await this.signaturePages(addresses));
  }

  /** earliestViaSignatures' answers from pages already read (signaturePages). */
  private earliestFromPages(
    addresses: string[],
    responses: ReadonlyMap<string, RpcResponse<SignaturesResult>>,
  ): Map<string, EarliestActivityResult> {
    const out = new Map<string, EarliestActivityResult>();

    for (const address of addresses) {
      const res = responses.get(address);
      if (!res || res.error) {
        if (res?.error) logger.warn("rpc error on getSignaturesForAddress", { address, error: res.error });
        out.set(address, { status: "failed" });
        continue;
      }
      const sigs = Array.isArray(res.result) ? res.result.slice(0, SIGNATURES_PAGE_LIMIT) : res.result;
      if (!sigs || sigs.length === 0) {
        out.set(address, { status: "indeterminate" });
        continue;
      }
      // Newest-first, so the last entry is the oldest this page reaches back to.
      const oldest = sigs[sigs.length - 1];
      if (!oldest?.blockTime) {
        out.set(address, { status: "indeterminate" });
        continue;
      }
      const oldestAt = new Date(oldest.blockTime * 1000);
      const times = sigs.map((s) => s.blockTime).filter((t): t is number => typeof t === "number");
      const stretch = activityStretch(times);
      // A full page means older history exists beyond it, so this is a bound rather than the
      // true first transaction; a partial page IS the wallet's whole history, so with no idle gap
      // in it the current stretch began at its first transaction.
      out.set(
        address,
        sigs.length >= SIGNATURES_PAGE_LIMIT
          ? { status: "older-than", boundAt: oldestAt, ...stretch }
          : {
              status: "found",
              earliestActivityAt: oldestAt,
              activeSince: stretch.activeSince ?? oldestAt,
              lastActivityAt: stretch.lastActivityAt,
            },
      );
    }
    return out;
  }

  /**
   * Who paid for each wallet: the first transaction among its oldest that paid SOL into it
   * (funderFromEarliestTransactions), for the linked-wallets reading
   * (packages/core/src/wallets/linkedWallets.ts). One 1-credit page of its newest signatures, then,
   * when that page is its whole history, its oldest transactions one at a time (1 credit each, up to
   * FUNDER_TXS_WALKED) until the funding shows: the first is often a token account someone opened
   * for it, with the SOL a transaction later. A wallet with more history than a page (an active
   * trader, a bot, a dev's long-used wallet) has its oldest transactions read with the sorted lookup
   * instead, 10 credits for all of them (user decision 2026-10-13: busy wallets count too). Every
   * answer but "failed" and "busy" is final and cached by the caller.
   *
   * The page is shared with the freshness read of the same wallet (signaturePages), and a wallet
   * another call is already reading with the same stored answer joins that read (Helius audit
   * 2026-10-23, N-1 and N-3).
   */
  async getFundersBatch(
    wallets: string[],
    opts: {
      nowMs?: number;
      knownOf?: ReadonlyMap<string, KnownFunder>;
      /** Pages already read (getWalletOverview's `signatures`): not read again, saving the credit. */
      pagesOf?: ReadonlyMap<string, WalletSignaturesPage>;
      /**
       * Oldest transactions walked before giving up (default FUNDER_TXS_WALKED): a reader asking
       * for one wallet's funder outright (Asyl) can afford to walk past more token-account opens
       * and airdrops than the scan's bulk read does.
       */
      walk?: number;
    } = {},
  ): Promise<Map<string, FunderResult>> {
    const unique = [...new Set(wallets)];
    if (unique.length === 0) return new Map();
    return this.shareInFlight(
      this.fundersInFlight,
      unique,
      // A page handed in is the caller's own (read at "confirmed"): that wallet is read alone.
      (wallet) =>
        opts.pagesOf?.has(wallet)
          ? null
          : `${wallet}|${knownFunderKey(opts.knownOf?.get(wallet))}|${opts.walk ?? FUNDER_TXS_WALKED}`,
      (own) => this.readFunders(own, opts),
    );
  }

  private async readFunders(
    unique: string[],
    opts: {
      nowMs?: number;
      knownOf?: ReadonlyMap<string, KnownFunder>;
      pagesOf?: ReadonlyMap<string, WalletSignaturesPage>;
      walk?: number;
    },
  ): Promise<Map<string, FunderResult>> {
    const nowMs = opts.nowMs ?? Date.now();
    const walkMax = Math.max(1, Math.min(opts.walk ?? FUNDER_TXS_WALKED, FUNDER_TXS_WALKED_MAX));
    const knownOf = opts.knownOf ?? new Map<string, KnownFunder>();
    const out = new Map<string, FunderResult>();
    const toRead = unique.filter((address) => !opts.pagesOf?.has(address));
    const pages =
      toRead.length > 0
        ? await this.signaturePages(toRead)
        : new Map<string, RpcResponse<SignaturesResult>>();
    for (const [address, page] of opts.pagesOf ?? [])
      if (unique.includes(address)) pages.set(address, { result: page });
    // Each wallet's oldest successful signatures, oldest first (a failed transaction moved no SOL),
    // or, for a wallet revived within REVIVED_FUNDING_WITHIN_MS, the oldest of its current stretch.
    const oldest = new Map<string, string[]>();
    const revived = new Set<string>();
    const lastActivity = new Map<string, Date>();
    const busy: string[] = [];
    for (const wallet of unique) {
      const res = pages.get(wallet);
      if (!res || res.error || !Array.isArray(res.result)) {
        out.set(wallet, { status: "failed" });
        continue;
      }
      const sigs = res.result;
      if (sigs.length === 0) {
        out.set(wallet, { status: "empty" });
        continue;
      }
      const times = sigs.map((s) => s.blockTime).filter((t): t is number => typeof t === "number");
      const stretch = activityStretch(times);
      if (stretch.lastActivityAt) lastActivity.set(wallet, stretch.lastActivityAt);
      // The stretch starts at the newest gap, which the page holds whether or not it is full: the
      // last signature at or after activeSince, newest first.
      const since = stretch.activeSince?.getTime();
      let start = -1;
      if (since !== undefined && nowMs - since <= REVIVED_FUNDING_WITHIN_MS) {
        sigs.forEach((s, i) => {
          if (typeof s.blockTime === "number" && s.blockTime * 1000 >= since) start = i;
        });
      }
      // Not revived, and read before: its first transactions are what they were. The stored answer
      // stands, with this page's newest transaction, for 1 credit instead of the walk or the sorted
      // lookup.
      const known = start < 0 ? knownOf.get(wallet) : undefined;
      if (known) {
        out.set(wallet, {
          ...(known.funder
            ? {
                status: "found",
                funder: known.funder,
                amountSol: known.amountSol ?? 0,
                fundedAt: known.fundedAt,
              }
            : { status: "none" }),
          reads: 0,
          ...this.stretchOf(wallet, revived, lastActivity),
        });
        continue;
      }
      const walk =
        start >= 0 ? sigs.slice(0, start + 1) : sigs.length >= FUNDER_SIGNATURES_LIMIT ? null : sigs;
      if (!walk) {
        busy.push(wallet);
        continue;
      }
      if (start >= 0) revived.add(wallet);
      const ok = walk
        .filter((s) => s.err == null)
        .slice(-walkMax)
        .reverse()
        .map((s) => s.signature);
      if (ok.length === 0)
        out.set(wallet, { status: "none", reads: 0, ...this.stretchOf(wallet, revived, lastActivity) });
      else oldest.set(wallet, ok);
    }
    for (const [wallet, result] of await this.fundersOfBusyWallets(busy, walkMax)) {
      out.set(
        wallet,
        result.status === "failed" ? result : { ...result, ...this.stretchOf(wallet, revived, lastActivity) },
      );
    }

    // One transaction per wallet per round, oldest first, until each wallet's walk is decided.
    const walked = new Map<string, ChainTx[]>();
    let pending = [...oldest.keys()];
    for (let round = 0; pending.length > 0; round += 1) {
      const txs = await this.sendBatched<ChainTx | null>(
        pending.map((wallet) => ({
          id: wallet,
          method: "getTransaction",
          params: [
            oldest.get(wallet)![round]!,
            // Version 1 too: asking for 0 failed every wallet whose transaction was a v1 one.
            {
              encoding: "json",
              maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
              commitment: "confirmed",
            },
          ],
        })),
        15_000,
      );
      const next: string[] = [];
      for (const wallet of pending) {
        const res = txs.get(wallet);
        if (!res || res.error || !res.result) {
          out.set(wallet, { status: "failed" });
          continue;
        }
        const seen = [...(walked.get(wallet) ?? []), res.result];
        walked.set(wallet, seen);
        const { found, decided } = funderFromEarliestTransactions(wallet, seen);
        if (!decided && round + 1 < oldest.get(wallet)!.length) {
          next.push(wallet);
          continue;
        }
        out.set(wallet, {
          ...funderResultOf(found, { reads: round + 1 }),
          ...this.stretchOf(wallet, revived, lastActivity),
        });
      }
      pending = next;
    }
    return out;
  }

  private stretchOf(
    wallet: string,
    revived: ReadonlySet<string>,
    lastActivity: ReadonlyMap<string, Date>,
  ): { revived?: true; lastActivityAt?: Date } {
    const at = lastActivity.get(wallet);
    return {
      ...(revived.has(wallet) ? { revived: true as const } : {}),
      ...(at ? { lastActivityAt: at } : {}),
    };
  }

  /**
   * The funder of each wallet with more history than one signatures page: its oldest transactions
   * in full, from getTransactionsForAddress sorted oldest first (10 credits each). "busy" without
   * that method (another provider, or Helius standing it down), so the caller can read it again
   * later.
   */
  private async fundersOfBusyWallets(
    wallets: string[],
    walk = FUNDER_TXS_WALKED,
  ): Promise<Map<string, FunderResult>> {
    const out = new Map<string, FunderResult>();
    if (wallets.length === 0) return out;
    if (!this.gtfaUsable) {
      for (const wallet of wallets) out.set(wallet, { status: "busy" });
      return out;
    }
    const responses = await this.sendBatched<{ data?: ChainTx[] }>(
      wallets.map((address) => ({
        id: address,
        method: "getTransactionsForAddress",
        params: [
          address,
          {
            transactionDetails: "full",
            sortOrder: "asc",
            limit: walk,
            encoding: "json",
            maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
            filters: { status: "succeeded" },
          },
        ],
      })),
      20_000,
    );
    for (const wallet of wallets) {
      const res = responses.get(wallet);
      if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
        this.gtfaUnavailable = true;
        out.set(wallet, { status: "busy" });
        continue;
      }
      if (!res || res.error || !Array.isArray(res.result?.data)) {
        out.set(wallet, { status: "failed" });
        continue;
      }
      const { found } = funderFromEarliestTransactions(wallet, res.result.data);
      out.set(wallet, funderResultOf(found, { sorted: true }));
    }
    return out;
  }

  /**
   * For each funder, how long its newest FUNDER_SIGNATURES_LIMIT signatures span, in ms - null when
   * that page is its whole history. A full page inside a day marks an exchange or service
   * (isHotFunder). One 1-credit call each.
   */
  async getFunderActivityBatch(funders: string[]): Promise<Map<string, FunderActivityResult>> {
    const unique = [...new Set(funders)];
    const out = new Map<string, FunderActivityResult>();
    if (unique.length === 0) return out;
    // The same page as the wallet reads' (signaturePages): a funder that is also a holder pays once.
    const pages = await this.signaturePages(unique);
    for (const funder of unique) {
      const res = pages.get(funder);
      if (!res || res.error || !Array.isArray(res.result)) {
        out.set(funder, { status: "failed" });
        continue;
      }
      const sigs = res.result;
      const newest = sigs[0]?.blockTime;
      const oldest = sigs[sigs.length - 1]?.blockTime;
      out.set(funder, {
        status: "found",
        fullPageSpanMs:
          sigs.length >= FUNDER_SIGNATURES_LIMIT && newest && oldest ? (newest - oldest) * 1000 : null,
      });
    }
    return out;
  }

  /**
   * Each address's signatures, newest first, up to FUNDER_SIGNATURES_LIMIT (1000), or only those newer than
   * `until` when given (a re-read of an account read before). One 1-credit call each. For the
   * holder-transfer read: a holder's token account of a coin lists every transaction that moved it.
   * `full`: the page came back full, so older signatures may be missing.
   */
  async getAccountSignaturesBatch(
    reads: readonly { address: string; until?: string | null }[],
  ): Promise<Map<string, AccountSignaturesResult>> {
    const out = new Map<string, AccountSignaturesResult>();
    if (reads.length === 0) return out;
    const pages = await this.sendBatched<SignaturesResult>(
      reads.map((r) => ({
        id: r.address,
        method: "getSignaturesForAddress",
        params: [
          r.address,
          { limit: FUNDER_SIGNATURES_LIMIT, commitment: "confirmed", ...(r.until ? { until: r.until } : {}) },
        ],
      })),
      15_000,
    );
    for (const r of reads) {
      const res = pages.get(r.address);
      if (!res || res.error || !Array.isArray(res.result)) {
        out.set(r.address, { status: "failed" });
        continue;
      }
      out.set(r.address, {
        status: "found",
        signatures: res.result.map((s) => ({
          signature: s.signature,
          ok: s.err == null,
          atMs: typeof s.blockTime === "number" ? s.blockTime * 1000 : null,
        })),
        full: res.result.length >= FUNDER_SIGNATURES_LIMIT,
      });
    }
    return out;
  }

  /**
   * Transactions by signature, in full (getTransaction, 1 credit each): per signature the
   * transaction, null when the node has none, or "failed" when it got no usable answer.
   */
  async getTransactionsBatch(signatures: readonly string[]): Promise<Map<string, ChainTx | null | "failed">> {
    const unique = [...new Set(signatures)];
    const out = new Map<string, ChainTx | null | "failed">();
    if (unique.length === 0) return out;
    const txs = await this.sendBatched<ChainTx | null>(
      unique.map((signature) => ({
        id: signature,
        method: "getTransaction",
        params: [
          signature,
          {
            encoding: "json",
            maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
            commitment: "confirmed",
          },
        ],
      })),
      15_000,
    );
    for (const signature of unique) {
      const res = txs.get(signature);
      out.set(signature, !res || res.error ? "failed" : (res.result ?? null));
    }
    return out;
  }

  /**
   * A wallet's SOL balance and newest page of signatures, in one POST of two 1-credit calls. For
   * the wallet modal, which reads one wallet at a time when someone opens it.
   */
  async getWalletOverview(wallet: string): Promise<WalletOverviewResult> {
    const res = await this.sendBatch<unknown>(
      [
        { id: "balance", method: "getBalance", params: [wallet, { commitment: "confirmed" }] },
        {
          id: "sigs",
          method: "getSignaturesForAddress",
          params: [wallet, { limit: FUNDER_SIGNATURES_LIMIT, commitment: "confirmed" }],
        },
      ],
      10_000,
    );
    const sigs = res.get("sigs");
    if (!sigs || sigs.error || !Array.isArray(sigs.result)) return { status: "failed" };
    const page = sigs.result as SignaturesResult;
    const balance = res.get("balance");
    const lamports = (balance?.result as { value?: unknown } | undefined)?.value;
    const at = (t: number | null | undefined) => (typeof t === "number" ? new Date(t * 1000) : null);
    const complete = page.length < FUNDER_SIGNATURES_LIMIT;
    return {
      status: "found",
      balanceSol: typeof lamports === "number" ? lamports / 1_000_000_000 : null,
      txCount: page.length,
      complete,
      lastAt: at(page[0]?.blockTime),
      firstAt: complete ? at(page[page.length - 1]?.blockTime) : null,
      signatures: page,
    };
  }

  /**
   * Native SOL, in lamports, for many wallets at once. One getMultipleAccounts per 100 system
   * accounts (1 credit), the same RPC the rest of the holder reads use. dataSlice length 0: the
   * account's lamports are the balance, and no account bytes come back.
   *
   * A number is that balance, including 0. Null means the wallet was not in the response (no
   * account there, or its chunk failed). Callers omit a null. They do not show it as 0.
   */
  async getNativeSolLamports(addresses: string[]): Promise<Map<string, number | null>> {
    const unique = [...new Set(addresses)];
    const out = new Map<string, number | null>();
    if (unique.length === 0) return out;
    const accounts = await this.getMultipleAccounts<{ lamports?: unknown }>(unique, {
      encoding: "base64",
      dataSlice: { offset: 0, length: 0 },
    });
    for (const address of unique) {
      const account = accounts.get(address);
      if (!account || account === "failed" || !account.value) {
        out.set(address, null);
        continue;
      }
      const lamports = account.value.lamports;
      out.set(
        address,
        typeof lamports === "number" && Number.isFinite(lamports) && lamports >= 0 ? lamports : null,
      );
    }
    return out;
  }

  /**
   * On-chain proof of which mints are Pump.fun launches (see pumpLaunch.ts): each mint and its
   * bonding-curve PDA in one jsonParsed getMultipleAccounts. A read without an answer is "failed",
   * never a definitive "not a Pump.fun launch".
   */
  async getPumpLaunchBatch(mintAddresses: string[]): Promise<Map<string, PumpLaunchResult>> {
    const unique = [...new Set(mintAddresses)];
    const out = new Map<string, PumpLaunchResult>();
    const curveByMint = new Map<string, string>();
    for (const mint of unique) {
      const curve = pumpCurveAddressOf(mint);
      if (curve) curveByMint.set(mint, curve);
      else out.set(mint, { status: "found", launch: null });
    }
    if (curveByMint.size === 0) return out;

    const accounts = await this.getMultipleAccounts<ParsedAccount>(
      [...curveByMint.keys(), ...curveByMint.values()],
      { encoding: "jsonParsed" },
    );
    for (const [mint, curve] of curveByMint) {
      const mintAccount = accounts.get(mint);
      const curveAccount = accounts.get(curve);
      if (!mintAccount || mintAccount === "failed" || !curveAccount || curveAccount === "failed") {
        out.set(mint, { status: "failed" });
        continue;
      }
      out.set(mint, readPumpLaunch(mint, mintAccount.value, curveAccount.value));
    }
    return out;
  }

  /**
   * Pump.fun bonding curves' state, batched: one 1-credit getMultipleAccounts per 100 curves, sliced
   * to the bytes the curve tape reads (curveTape.ts). Per curve: its state, null when there is no
   * curve there (not a Pump.fun launch), or "failed".
   */
  async getCurveStatesBatch(curves: string[]): Promise<Map<string, CurveState | null | "failed">> {
    const unique = [...new Set(curves)];
    const out = new Map<string, CurveState | null | "failed">();
    if (unique.length === 0) return out;
    // A Raydium LaunchLab pool (launchLab.ts) reads as a curve too, from a longer slice.
    const accounts = await this.getMultipleAccounts<{ data?: unknown }>(unique, {
      encoding: "base64",
      dataSlice: { offset: 0, length: Math.max(CURVE_READ_BYTES, LAUNCHLAB_READ_BYTES) },
    });
    for (const curve of unique) {
      const account = accounts.get(curve);
      if (!account || account === "failed") {
        out.set(curve, "failed");
        continue;
      }
      const data = account.value?.data;
      out.set(
        curve,
        Array.isArray(data) && typeof data[0] === "string"
          ? (decodeCurve(data[0]) ?? decodeLaunchLab(data[0]))
          : null,
      );
    }
    return out;
  }

  /**
   * A Stonks coin's Raydium LaunchLab pool (launchLab.ts). Its address depends on the quote the
   * creator picked, so the pools on the likely quotes (LAUNCHLAB_LIKELY_QUOTES, then `quoteHints`)
   * are read first, one getMultipleAccounts (1 credit); only when none exists is the program
   * scanned for the pool whose base mint is `mint` (getProgramAccounts, ~10 credits). The pool,
   * null when there is none, or "failed".
   */
  async findLaunchLabPool(
    mint: string,
    quoteHints: readonly string[] = [],
  ): Promise<string | null | "failed"> {
    const guesses = [
      ...new Set(
        [...LAUNCHLAB_LIKELY_QUOTES, ...quoteHints]
          .map((quote) => launchLabPoolOf(mint, quote))
          .filter((p): p is string => !!p),
      ),
    ];
    if (guesses.length > 0) {
      const accounts = await this.getMultipleAccounts<{ owner?: unknown }>(guesses, {
        encoding: "base64",
        dataSlice: { offset: 0, length: 0 },
      });
      for (const pool of guesses) {
        const account = accounts.get(pool);
        if (account && account !== "failed" && account.value?.owner === LAUNCHLAB_PROGRAM) return pool;
      }
    }
    const responses = await this.sendBatched<{ pubkey?: unknown }[]>(
      [
        {
          id: "launchlab",
          method: "getProgramAccounts",
          params: [
            LAUNCHLAB_PROGRAM,
            {
              commitment: "confirmed",
              encoding: "base64",
              dataSlice: { offset: 0, length: 0 },
              filters: [
                { dataSize: LAUNCHLAB_POOL_SIZE },
                { memcmp: { offset: LAUNCHLAB_BASE_MINT_OFFSET, bytes: mint } },
              ],
            },
          ],
        },
      ],
      10_000,
    );
    const res = responses.get("launchlab");
    if (!res || res.error || !Array.isArray(res.result)) return "failed";
    const pool = res.result[0]?.pubkey;
    return typeof pool === "string" ? pool : null;
  }

  /**
   * The Raydium CPMM pool a graduated LaunchLab coin trades in, against `quoteMint`: two program
   * scans (the coin as token 0, then as token 1). Its vaults, null when there is none, or "failed".
   */
  async findCpmmPoolVaults(mint: string, quoteMint: string): Promise<PoolVaults | null | "failed"> {
    const calls: RpcCall[] = [CPMM_MINT0_OFFSET, CPMM_MINT1_OFFSET].map((offset) => ({
      id: `cpmm-${offset}`,
      method: "getProgramAccounts",
      params: [
        RAYDIUM_CPMM_PROGRAM,
        {
          commitment: "confirmed",
          encoding: "base64",
          dataSlice: { offset: CPMM_VAULTS_OFFSET, length: CPMM_VAULTS_READ_BYTES },
          filters: [{ dataSize: CPMM_POOL_SIZE }, { memcmp: { offset, bytes: mint } }],
        },
      ],
    }));
    const responses = await this.sendBatched<{ account?: { data?: unknown } }[]>(calls, 10_000, {
      batchSize: 1,
    });
    let failed = false;
    for (const call of calls) {
      const res = responses.get(call.id);
      if (!res || res.error || !Array.isArray(res.result)) {
        failed = true;
        continue;
      }
      for (const row of res.result) {
        const data = row.account?.data;
        const vaults =
          Array.isArray(data) && typeof data[0] === "string" ? cpmmVaultsFor(data[0], mint, quoteMint) : null;
        if (vaults) return vaults;
      }
    }
    return failed ? "failed" : null;
  }

  /**
   * Graduated coins' PumpSwap pools (pumpSwapPool.ts), batched like the curves: per pool, its two
   * vaults, null when there is no pool of that mint and quote there, or "failed". `pools` maps each
   * pool address to its coin's mint and the quote mint it pairs with.
   */
  async getPoolVaultsBatch(
    pools: ReadonlyMap<string, { mint: string; quoteMint: string }>,
  ): Promise<Map<string, PoolVaults | null | "failed">> {
    const out = new Map<string, PoolVaults | null | "failed">();
    if (pools.size === 0) return out;
    const accounts = await this.getMultipleAccounts<{ data?: unknown }>([...pools.keys()], {
      encoding: "base64",
      dataSlice: { offset: 0, length: POOL_READ_BYTES },
    });
    for (const [pool, { mint, quoteMint }] of pools) {
      const account = accounts.get(pool);
      if (!account || account === "failed") {
        out.set(pool, "failed");
        continue;
      }
      const data = account.value?.data;
      out.set(
        pool,
        Array.isArray(data) && typeof data[0] === "string"
          ? decodePoolVaults(data[0], mint, quoteMint)
          : null,
      );
    }
    return out;
  }

  /**
   * The share (0-1) of each Raydium CPMM pool's LP that is burned or in Raydium's LP lock
   * (launchLab.ts lockedLpShare), for a Stonks coin graduated into a pool RugCheck doesn't list:
   * it lists only SOL-quoted markets, and a coin paired with a tokenized stock read as its side
   * pools alone. `pools` maps each pool to its coin's mint. Per pool: its share, null when it is
   * not a CPMM pool of that mint, or "failed". One getMultipleAccounts for the pools, a batch of
   * getTokenSupply and getTokenLargestAccounts per LP mint, one getMultipleAccounts for owners.
   */
  async getCpmmLpLockedBatch(
    pools: ReadonlyMap<string, string>,
  ): Promise<Map<string, number | null | "failed">> {
    const out = new Map<string, number | null | "failed">();
    if (pools.size === 0) return out;
    const accounts = await this.getMultipleAccounts<{ owner?: unknown; data?: unknown }>([...pools.keys()], {
      encoding: "base64",
      dataSlice: { offset: 0, length: CPMM_LP_READ_BYTES },
    });
    const lpByPool = new Map<string, { lpMint: string; lpSupply: bigint }>();
    for (const [pool, mint] of pools) {
      const account = accounts.get(pool);
      if (!account || account === "failed") {
        out.set(pool, "failed");
        continue;
      }
      const data = account.value?.data;
      const lp =
        account.value?.owner === RAYDIUM_CPMM_PROGRAM && Array.isArray(data) && typeof data[0] === "string"
          ? cpmmLpFor(data[0], mint)
          : null;
      if (lp) lpByPool.set(pool, lp);
      else out.set(pool, null);
    }
    if (lpByPool.size === 0) return out;

    const lpMints = [...new Set([...lpByPool.values()].map((lp) => lp.lpMint))];
    const responses = await this.sendBatched<{ value?: unknown }>(
      lpMints.flatMap((lpMint) => [
        {
          id: `lta-${lpMint}`,
          method: "getTokenLargestAccounts",
          params: [lpMint, { commitment: "confirmed" }],
        },
        { id: `sup-${lpMint}`, method: "getTokenSupply", params: [lpMint, { commitment: "confirmed" }] },
      ]),
      10_000,
    );
    const largestByMint = new Map<string, { address: string; amount: bigint }[]>();
    const supplyByMint = new Map<string, bigint>();
    for (const lpMint of lpMints) {
      const largest = responses.get(`lta-${lpMint}`)?.result?.value;
      const supply = (responses.get(`sup-${lpMint}`)?.result?.value as { amount?: unknown } | undefined)
        ?.amount;
      if (!Array.isArray(largest) || typeof supply !== "string" || !/^\d+$/.test(supply)) continue;
      largestByMint.set(
        lpMint,
        (largest as { address?: unknown; amount?: unknown }[]).flatMap((e) =>
          typeof e?.address === "string" && typeof e.amount === "string" && /^\d+$/.test(e.amount)
            ? [{ address: e.address, amount: BigInt(e.amount) }]
            : [],
        ),
      );
      supplyByMint.set(lpMint, BigInt(supply));
    }
    const tokenAccounts = [...new Set([...largestByMint.values()].flat().map((a) => a.address))];
    const owners =
      tokenAccounts.length > 0
        ? await this.getMultipleAccounts<{ data?: { parsed?: { info?: { owner?: unknown } } } }>(
            tokenAccounts,
            {
              encoding: "jsonParsed",
            },
          )
        : new Map();
    for (const [pool, { lpMint, lpSupply }] of lpByPool) {
      const largest = largestByMint.get(lpMint);
      const supply = supplyByMint.get(lpMint);
      if (!largest || supply === undefined) {
        out.set(pool, "failed");
        continue;
      }
      const holdings: { owner: string; amount: bigint }[] = [];
      for (const a of largest) {
        const account = owners.get(a.address);
        const owner = account && account !== "failed" ? account.value?.data?.parsed?.info?.owner : undefined;
        if (typeof owner === "string") holdings.push({ owner, amount: a.amount });
      }
      // An owner left unread only makes the share smaller: it never reads LP as locked that isn't.
      out.set(pool, lockedLpShare(lpSupply, supply, holdings));
    }
    return out;
  }

  /** Token accounts' balances in base units, batched: null where there is no token account. */
  async getTokenAmountsBatch(accounts: string[]): Promise<Map<string, number | null | "failed">> {
    const unique = [...new Set(accounts)];
    const out = new Map<string, number | null | "failed">();
    if (unique.length === 0) return out;
    const read = await this.getMultipleAccounts<{ data?: unknown }>(unique, {
      encoding: "base64",
      dataSlice: { offset: 0, length: TOKEN_AMOUNT_READ_BYTES },
    });
    for (const address of unique) {
      const account = read.get(address);
      if (!account || account === "failed") {
        out.set(address, "failed");
        continue;
      }
      const data = account.value?.data;
      out.set(
        address,
        Array.isArray(data) && typeof data[0] === "string" ? decodeTokenAmount(data[0]) : null,
      );
    }
    return out;
  }

  /**
   * Token accounts' balances (as getTokenAmountsBatch) and curves' state (as getCurveStatesBatch) in
   * one getMultipleAccounts: the balances first, the curves after them, so curves that fit the last
   * chunk's spare keys cost no call of their own (Helius credit audit 2026-12-16, streams 2.2). The
   * slice is the longest of the two reads'; each decoder checks only a minimum length, so a balance
   * and a curve decode as they do from their own calls.
   */
  async getTokenAmountsAndCurvesBatch(
    accounts: string[],
    curves: string[],
  ): Promise<{
    amounts: Map<string, number | null | "failed">;
    curves: Map<string, CurveState | null | "failed">;
  }> {
    const amountKeys = [...new Set(accounts)];
    const amountSet = new Set(amountKeys);
    const curveKeys = [...new Set(curves)].filter((c) => !amountSet.has(c));
    const out = {
      amounts: new Map<string, number | null | "failed">(),
      curves: new Map<string, CurveState | null | "failed">(),
    };
    if (amountKeys.length === 0 && curveKeys.length === 0) return out;
    const read = await this.getMultipleAccounts<{ data?: unknown }>([...amountKeys, ...curveKeys], {
      encoding: "base64",
      dataSlice: {
        offset: 0,
        length: Math.max(TOKEN_AMOUNT_READ_BYTES, CURVE_READ_BYTES, LAUNCHLAB_READ_BYTES),
      },
    });
    const dataOf = (key: string): string | null | "failed" => {
      const account = read.get(key);
      if (!account || account === "failed") return "failed";
      const data = account.value?.data;
      return Array.isArray(data) && typeof data[0] === "string" ? data[0] : null;
    };
    for (const key of amountKeys) {
      const data = dataOf(key);
      out.amounts.set(key, data === "failed" || data === null ? data : decodeTokenAmount(data));
    }
    for (const curve of new Set(curves)) {
      const data = dataOf(curve);
      out.curves.set(
        curve,
        data === "failed" || data === null ? data : (decodeCurve(data) ?? decodeLaunchLab(data)),
      );
    }
    return out;
  }

  /**
   * Whether each mint was launched in Pump.fun's Mayhem Mode, batched. Detected purely by whether
   * the mint's `["mayhem-state", mint]` PDA exists on chain - see mayhemStateAddress() for why
   * that is the only workable signal, and why it holds for bonding-curve and graduated tokens
   * alike. The account's contents are irrelevant, so this asks for base64 and ignores the data.
   *
   * A mint whose lookup errors out reports "failed" rather than `isMayhemMode: false` - the
   * difference matters, because the rug screen rejects unverified tokens rather than admitting
   * them (see runRugScreen).
   */
  async getMayhemModeBatch(mintAddresses: string[]): Promise<Map<string, MayhemModeResult>> {
    const unique = [...new Set(mintAddresses)];
    const out = new Map<string, MayhemModeResult>();
    if (unique.length === 0) return out;

    // PDA derivation is local hashing, but it is not free - one derivation per mint, each looping
    // over bumps until it finds an off-curve point. Done once here and kept alongside the mint so
    // the response can be mapped back without re-deriving.
    const pdaByMint = new Map(unique.map((mint) => [mint, mayhemStateAddress(mint)]));

    // The mint itself rides along in the same call: the Mayhem state account is created with the
    // mint, so if the mint is visible and the PDA isn't, the mint really wasn't launched in Mayhem
    // Mode - but if the mint isn't visible yet either, "no PDA" proves nothing and must not be
    // cached as a definitive false. Zero-length dataSlice: only existence matters.
    const accounts = await this.getMultipleAccounts<unknown>([...unique, ...pdaByMint.values()], {
      encoding: "base64",
      dataSlice: { offset: 0, length: 0 },
    });

    for (const mint of unique) {
      const mintAccount = accounts.get(mint);
      const pdaAccount = accounts.get(pdaByMint.get(mint)!);
      if (!mintAccount || mintAccount === "failed" || !pdaAccount || pdaAccount === "failed") {
        out.set(mint, { status: "failed" });
        continue;
      }
      if (mintAccount.value === null) {
        out.set(mint, { status: "failed", mintPending: true });
        continue;
      }
      out.set(mint, { status: "found", isMayhemMode: pdaAccount.value !== null });
    }
    return out;
  }

  /**
   * Each mint's deployer: the wallet that signed its first transaction that went through, from
   * getTransactionsForAddress sorted oldest first (10 credits a mint). Unlike Pump.fun's
   * `creator`, which a community takeover moves, this never changes. Helius-only: elsewhere every
   * mint reports "unsupported".
   */
  async getMintDeployersBatch(mintAddresses: string[]): Promise<Map<string, MintDeployerResult>> {
    const out = new Map<string, MintDeployerResult>();
    const mints = [...new Set(mintAddresses)];
    if (mints.length === 0) return out;
    if (!this.gtfaUsable) {
      for (const mint of mints) out.set(mint, { status: "unsupported" });
      return out;
    }
    const responses = await this.sendBatched<{ data?: ChainTx[] }>(
      mints.map((mint) => ({
        id: mint,
        method: "getTransactionsForAddress",
        params: [
          mint,
          {
            transactionDetails: "full",
            sortOrder: "asc",
            limit: DEPLOYER_TXS,
            encoding: "json",
            maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
            filters: { status: "succeeded" },
          },
        ],
      })),
      20_000,
    );
    for (const mint of mints) {
      const res = responses.get(mint);
      if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
        this.gtfaUnavailable = true;
        out.set(mint, { status: "unsupported" });
        continue;
      }
      if (!res || res.error || !Array.isArray(res.result?.data)) {
        out.set(mint, { status: "failed" });
        continue;
      }
      const found = deployerFromTransactions(mint, res.result.data);
      out.set(mint, found ? { status: "found", ...found } : { status: "none" });
    }
    return out;
  }

  /**
   * The first `maxBuyers` buyers of each mint, from its earliest transactions: one
   * getTransactionsForAddress call per mint (sortOrder asc, full transactions, failed ones
   * filtered out server-side), 10 credits for up to 100 transactions. A launch whose first page
   * holds fewer buyers than asked - a create buried under failed sniper attempts and bot noise -
   * reads a further page, up to LAUNCH_MAX_PAGES. Helius-only: elsewhere every mint reports
   * "unsupported".
   *
   * The pages of the mints in `tapeSeeds` are kept for the trade tape (launchTapeSeed.ts). Only
   * coins close to a call are worth it: the tape reads a coin 30+ minutes after its call, and
   * seeds for every launch read turned the cache over in 10-25 minutes, so nearly every seed was
   * evicted unused while up to 150 pages of raw transactions sat in memory (Helius audit
   * 2026-10-22, H-7).
   *
   * A mint in `deep` keeps paging past the buyer count, up to LAUNCH_MAX_PAGES, until the read has
   * seen past the washed-bundle window (WASH_WINDOW_SLOTS after the create): the stage-two read of
   * a contender whose wash came back unknown (launchSnipers.ts, user decision 2026-12-10).
   *
   * A mint another call is already reading for the same count and seed joins that read: a fast
   * scan and the cycle reaching the same launch at once pay for it once (Helius audit 2026-10-23,
   * N-3).
   */
  async getLaunchBuyersBatch(
    mintAddresses: string[],
    maxBuyers: number,
    opts: {
      tapeSeeds?: ReadonlySet<string>;
      deep?: ReadonlySet<string>;
      /**
       * A mint's reads metered under `<caller's label>/<labelOf(mint)>` (one mint a POST). Meter
       * only: the reads are the same. A mint joining another call's read in flight is metered
       * under that call's label.
       */
      labelOf?: (mint: string) => string | undefined;
    } = {},
  ): Promise<Map<string, LaunchBuyersResult>> {
    const unique = [...new Set(mintAddresses)];
    if (unique.length === 0) return new Map();
    return this.shareInFlight(
      this.launchReadsInFlight,
      unique,
      (mint) =>
        `${mint}|${maxBuyers}|${opts.tapeSeeds?.has(mint) ? "seed" : ""}|${opts.deep?.has(mint) ? "deep" : ""}`,
      (own) => this.readLaunchBuyers(own, maxBuyers, opts),
    );
  }

  private async readLaunchBuyers(
    unique: string[],
    maxBuyers: number,
    opts: {
      tapeSeeds?: ReadonlySet<string>;
      deep?: ReadonlySet<string>;
      labelOf?: (mint: string) => string | undefined;
    },
  ): Promise<Map<string, LaunchBuyersResult>> {
    const out = new Map<string, LaunchBuyersResult>();
    const { labelOf } = opts;
    if (!this.gtfaUsable) {
      for (const mint of unique) out.set(mint, { status: "unsupported" });
      return out;
    }

    const txsByMint = new Map<string, RawLaunchTx[]>(unique.map((m) => [m, []]));
    const cursor = new Map<string, string | undefined>();
    // Pages already paid for, so the trade tape can start after them (launchTapeSeed.ts).
    const pageEnds = new Map<string, number[]>();
    const seedToken = new Map<string, string | null>();
    const notePage = (mint: string, data: RawLaunchTx[], nextToken: string | null) => {
      const times = data.map((tx) => tx.blockTime).filter((t): t is number => typeof t === "number");
      const ends = pageEnds.get(mint) ?? [];
      ends.push(times.length > 0 ? Math.max(...times) * 1000 : 0);
      pageEnds.set(mint, ends);
      seedToken.set(mint, nextToken);
    };
    const publishSeed = (mint: string) => {
      if (!opts.tapeSeeds?.has(mint)) return;
      const ends = pageEnds.get(mint);
      const txs = txsByMint.get(mint) ?? [];
      if (!ends || ends.length === 0 || txs.length === 0) return;
      rememberLaunchTapeSeed(mint, {
        txs: txs as ChainTx[],
        pages: ends.length,
        pageEnds: ends,
        paginationToken: seedToken.get(mint) ?? null,
      });
    };
    let pending = unique;
    for (let page = 1; page <= LAUNCH_MAX_PAGES && pending.length > 0; page += 1) {
      const calls: RpcCall[] = pending.map((mint) => ({
        id: mint,
        method: "getTransactionsForAddress",
        params: [
          mint,
          {
            transactionDetails: "full",
            sortOrder: "asc",
            limit: LAUNCH_TX_PAGE,
            encoding: "json",
            maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
            filters: { status: "succeeded" },
            ...(cursor.get(mint) ? { paginationToken: cursor.get(mint) } : {}),
          },
        ],
      }));
      // One mint per POST, a few at a time: a page is up to 100 full transactions, and twenty of
      // them in one batch (#276's contender budget) is a response so large it timed out or was
      // refused whole, failing every mint in it - after that deploy almost no launch was read.
      const responses = await this.sendBatched<{ data?: RawLaunchTx[]; paginationToken?: string | null }>(
        calls,
        15_000,
        // A page of 100 full transactions that timed out was most likely served and billed
        // anyway. Timeouts are not retried (sendBatch). The mint is re-read on a later cycle.
        {
          batchSize: 1,
          concurrency: LAUNCH_READ_CONCURRENCY,
          ...(labelOf ? { labelOf: (chunk: RpcCall[]) => labelOf(chunk[0]!.id) } : {}),
        },
      );

      const next: string[] = [];
      for (const mint of pending) {
        const res = responses.get(mint);
        if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
          this.gtfaUnavailable = true;
          logger.info("getTransactionsForAddress not served by this endpoint - launch buyers unavailable");
          out.set(mint, { status: "unsupported" });
          continue;
        }
        const txs = txsByMint.get(mint)!;
        if (!res || res.error || !Array.isArray(res.result?.data)) {
          if (res?.error) logger.warn("rpc error on launch buyers read", { mint, error: res.error });
          // A later page failing doesn't lose the pages already paid for: what they hold is the
          // reading so far, incomplete, and the retry adds to it rather than starting over.
          const partial = txs.length > 0 ? parseLaunchBuyers(mint, txs, maxBuyers) : null;
          if (partial) publishSeed(mint);
          out.set(mint, partial ? { status: "found", complete: false, ...partial } : { status: "failed" });
          continue;
        }
        txs.push(...res.result.data);
        const token = res.result.paginationToken ?? undefined;
        const historyEnds = res.result.data.length < LAUNCH_TX_PAGE || !token;
        // The seed keeps the token even after a short page: a young coin's history has only ended
        // so far, and the trade tape reads it after the window closed, so it continues from here.
        notePage(mint, res.result.data, token ?? null);
        const reading = parseLaunchBuyers(mint, txs, maxBuyers);
        if (!reading) {
          if (txs.length === 0 || txs.some((tx) => !tx || !tx.meta)) {
            // An empty history is a mint too new for the index yet - worth a retry, not an answer.
            // So is a page with an entry that carries no meta at all (not a failed transaction, an
            // unreadable one): the parser skips it, the next entry stands in as the "launch" and
            // reads as not one, and the answer below would be cached for the process lifetime.
            out.set(mint, { status: "failed" });
          } else {
            // A history that doesn't start at a launch (a mint created and minted to in separate
            // transactions, a token that didn't launch on a curve) never will: its first
            // transaction is fixed. Reported as a complete reading with no buyers - which stays
            // "unknown" downstream - so the caller caches it instead of re-paying 10-30 credits
            // for the same answer every five minutes the token spends in band.
            publishSeed(mint);
            out.set(mint, {
              status: "found",
              complete: true,
              buyers: [],
              launchAt: null,
              supply: 0,
              devBought: 0,
              createSlot: null,
            });
          }
          continue;
        }
        // A deep read goes on past the buyer count while the wash window is unread (washRule unset).
        const washUnread =
          opts.deep?.has(mint) === true && reading.createSlot !== null && reading.washRule === undefined;
        if ((reading.buyers.length >= maxBuyers && !washUnread) || historyEnds || page === LAUNCH_MAX_PAGES) {
          publishSeed(mint);
          out.set(mint, {
            status: "found",
            complete: reading.buyers.length >= maxBuyers || !historyEnds,
            ...reading,
          });
          continue;
        }
        cursor.set(mint, token);
        next.push(mint);
      }
      pending = next;
    }
    return out;
  }

  /**
   * One page of a mint's transactions, oldest first, with full details - the trade tape's read
   * (apps/worker/src/jobs/tradeTapeJob.ts). getTransactionsForAddress on the mint, failed ones
   * filtered out server-side, up to 100 a page for 10 credits, from `paginationToken` when given.
   * `untilBlockTime` (unix seconds) asks the server to stop there; the caller still filters by time,
   * so a server that ignores it costs pages, not correctness. `fromBlockTime` (unix seconds) starts
   * the read there instead of at the launch (the chart's chain fill, candleChainFill.ts). `newest`:
   * the newest page instead, newest first (the live tape before a call,
   * apps/worker/src/jobs/liveTape.ts). Helius-only: "unsupported" elsewhere.
   */
  async getMintTransactionsPage(
    mint: string,
    opts: {
      paginationToken?: string;
      untilBlockTime?: number;
      fromBlockTime?: number;
      newest?: boolean;
    } = {},
  ): Promise<
    | { status: "ok"; txs: ChainTx[]; paginationToken: string | null }
    | { status: "unsupported" }
    | { status: "failed" }
  > {
    if (!this.gtfaUsable) return { status: "unsupported" };
    const responses = await this.sendBatch<{ data?: ChainTx[]; paginationToken?: string | null }>(
      [
        {
          id: mint,
          method: "getTransactionsForAddress",
          params: [
            mint,
            {
              transactionDetails: "full",
              sortOrder: opts.newest ? "desc" : "asc",
              limit: LAUNCH_TX_PAGE,
              encoding: "json",
              maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
              filters: {
                status: "succeeded",
                ...(opts.untilBlockTime !== undefined || opts.fromBlockTime !== undefined
                  ? {
                      blockTime: {
                        ...(opts.fromBlockTime !== undefined ? { gte: opts.fromBlockTime } : {}),
                        ...(opts.untilBlockTime !== undefined ? { lte: opts.untilBlockTime } : {}),
                      },
                    }
                  : {}),
              },
              ...(opts.paginationToken ? { paginationToken: opts.paginationToken } : {}),
            },
          ],
        },
      ],
      20_000,
    );
    const res = responses.get(mint);
    if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
      this.gtfaUnavailable = true;
      return { status: "unsupported" };
    }
    if (!res || res.error || !Array.isArray(res.result?.data)) {
      if (res?.error) logger.warn("rpc error on mint transactions page", { mint, error: res.error });
      return { status: "failed" };
    }
    const data = res.result.data;
    const token = res.result.paginationToken ?? null;
    return { status: "ok", txs: data, paginationToken: data.length < LAUNCH_TX_PAGE ? null : token };
  }

  /**
   * The block times (ms) of a mint's first WALLET_SIGNATURES_PAGE (1,000) succeeded transactions,
   * oldest first, up to `untilBlockTime` (unix seconds): one 10-credit getTransactionsForAddress
   * signatures page holding the same transactions, in the same order, as the first ten pages of
   * getMintTransactionsPage. `more` when there are more before `untilBlockTime`. The trade tape's
   * busy probe for uncalled samples (tradeTapeJob.ts probeLooksBusy). Helius-only: "unsupported"
   * elsewhere.
   */
  async getMintSignatureTimes(
    mint: string,
    opts: { untilBlockTime?: number } = {},
  ): Promise<
    { status: "ok"; timesMs: number[]; more: boolean } | { status: "unsupported" } | { status: "failed" }
  > {
    if (!this.gtfaUsable) return { status: "unsupported" };
    const responses = await this.sendBatch<TransactionsForAddressResult>(
      [
        {
          id: mint,
          method: "getTransactionsForAddress",
          params: [
            mint,
            {
              transactionDetails: "signatures",
              sortOrder: "asc",
              limit: WALLET_SIGNATURES_PAGE,
              filters: {
                status: "succeeded",
                ...(opts.untilBlockTime !== undefined ? { blockTime: { lte: opts.untilBlockTime } } : {}),
              },
            },
          ],
        },
      ],
      20_000,
    );
    const res = responses.get(mint);
    if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
      this.gtfaUnavailable = true;
      return { status: "unsupported" };
    }
    if (!res || res.error || !Array.isArray(res.result?.data)) {
      if (res?.error) logger.warn("rpc error on mint signatures page", { mint, error: res.error });
      return { status: "failed" };
    }
    const data = res.result.data;
    const timesMs = data.map((d) => (typeof d.blockTime === "number" ? d.blockTime * 1000 : 0));
    return {
      status: "ok",
      timesMs,
      more: data.length >= WALLET_SIGNATURES_PAGE && Boolean(res.result.paginationToken),
    };
  }

  /**
   * One page of any address's transactions, oldest first, with full details: New Pairs'
   * graduation detectors read a launchpad's migration marker account this way
   * (newPairs/discover.ts). getTransactionsForAddress, failed ones filtered out, up to 100 a page
   * for 10 credits, from `fromSlot` (inclusive) or `fromBlockTime` (unix seconds). Helius-only:
   * "unsupported" elsewhere.
   */
  async getAddressTransactionsPage(
    address: string,
    opts: { fromSlot?: number; fromBlockTime?: number; paginationToken?: string } = {},
  ): Promise<
    | { status: "ok"; txs: RawTransaction[]; paginationToken: string | null }
    | { status: "unsupported" }
    | { status: "failed" }
  > {
    if (!this.gtfaUsable) return { status: "unsupported" };
    const responses = await this.sendBatch<{ data?: RawTransaction[]; paginationToken?: string | null }>(
      [
        {
          id: address,
          method: "getTransactionsForAddress",
          params: [
            address,
            {
              transactionDetails: "full",
              sortOrder: "asc",
              limit: LAUNCH_TX_PAGE,
              encoding: "json",
              maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
              filters: {
                status: "succeeded",
                ...(opts.fromSlot !== undefined ? { slot: { gte: opts.fromSlot } } : {}),
                ...(opts.fromSlot === undefined && opts.fromBlockTime !== undefined
                  ? { blockTime: { gte: opts.fromBlockTime } }
                  : {}),
              },
              ...(opts.paginationToken ? { paginationToken: opts.paginationToken } : {}),
            },
          ],
        },
      ],
      20_000,
    );
    const res = responses.get(address);
    if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
      this.gtfaUnavailable = true;
      return { status: "unsupported" };
    }
    if (!res || res.error || !Array.isArray(res.result?.data)) {
      if (res?.error) logger.warn("rpc error on address transactions page", { address, error: res.error });
      return { status: "failed" };
    }
    const data = res.result.data;
    const token = res.result.paginationToken ?? null;
    return { status: "ok", txs: data, paginationToken: data.length < LAUNCH_TX_PAGE ? null : token };
  }

  /**
   * Every token account of one mint, as owner and raw amount, with the mint's supply and
   * decimals: New Pairs' top-50 holder check (newPairs/holderJob.ts). The mint account is one
   * getMultipleAccounts (1 credit), the accounts tokenAccountsOfMints' getProgramAccountsV2 walk
   * (1 credit a page of up to 10,000). `pages` is how many accounts pages that took, for the
   * caller's credit count.
   */
  async getMintTokenAccounts(mint: string): Promise<
    | {
        status: "ok";
        supply: bigint;
        decimals: number | null;
        accounts: { owner: string; amount: bigint }[];
        pages: number;
      }
    | { status: "failed"; reason: string }
  > {
    const mints = await this.getMultipleAccounts<{
      owner?: unknown;
      data?: { parsed?: { info?: { supply?: unknown; decimals?: unknown } } };
    }>([mint], { encoding: "jsonParsed" });
    const account = mints.get(mint);
    const value = account && account !== "failed" ? account.value : null;
    const info = value?.data?.parsed?.info;
    if (
      typeof value?.owner !== "string" ||
      !(TOKEN_PROGRAM_IDS as readonly string[]).includes(value.owner) ||
      typeof info?.supply !== "string" ||
      !/^\d+$/.test(info.supply)
    ) {
      return { status: "failed", reason: account === "failed" ? "mint read failed" : "not a token mint" };
    }
    this.gpaErrors.delete(mint);
    const rows = (await this.tokenAccountsOfMints(new Map([[mint, value.owner]]))).get(mint);
    if (!rows) {
      const why = this.gpaErrors.get(mint);
      this.gpaErrors.delete(mint);
      return { status: "failed", reason: `token accounts unreadable${why ? ` (${why})` : ""}` };
    }
    const accounts: { owner: string; amount: bigint }[] = [];
    for (const row of rows) {
      const data = row?.account?.data;
      const b64 = Array.isArray(data) && typeof data[0] === "string" ? data[0] : null;
      if (!b64) continue;
      const bytes = Buffer.from(b64, "base64");
      if (bytes.length < 40) continue;
      accounts.push({ owner: bs58.encode(bytes.subarray(0, 32)), amount: bytes.readBigUInt64LE(32) });
    }
    return {
      status: "ok",
      supply: BigInt(info.supply),
      decimals: typeof info.decimals === "number" ? info.decimals : null,
      accounts,
      pages: Math.max(1, Math.ceil(rows.length / GPA_V2_PAGE_LIMIT)),
    };
  }

  /**
   * Which of these addresses exist and the program that owns each: New Pairs drops a top wallet
   * that is a program's account (a pool, curve, locker or vesting vault). One getMultipleAccounts
   * per 100. Null for an address with no account.
   */
  async getAccountOwners(addresses: string[]): Promise<Map<string, string | null> | "failed"> {
    const out = new Map<string, string | null>();
    if (addresses.length === 0) return out;
    const read = await this.getMultipleAccounts<{ owner?: unknown }>(addresses, {
      encoding: "base64",
      dataSlice: { offset: 0, length: 0 },
    });
    for (const a of addresses) {
      const r = read.get(a);
      if (r === "failed" || r === undefined) return "failed";
      out.set(a, typeof r.value?.owner === "string" ? r.value.owner : null);
    }
    return out;
  }

  /**
   * One page of a wallet's own transactions, newest first, with full details, its token accounts'
   * included (filters.tokenAccounts "balanceChanged"): Asyl's flow read (apps/api/src/asyl/chain.ts,
   * core's wallets/walletFlows.ts). getTransactionsForAddress, failed ones filtered out, up to 100
   * a page for 10 credits. Helius-only: "unsupported" elsewhere.
   */
  async getWalletTransactionsPage(
    wallet: string,
    opts: { paginationToken?: string } = {},
  ): Promise<
    | { status: "ok"; txs: ChainTx[]; paginationToken: string | null }
    | { status: "unsupported" }
    | { status: "failed" }
  > {
    if (!this.gtfaUsable) return { status: "unsupported" };
    const ask = (tokenAccounts: boolean) =>
      this.sendBatch<{ data?: ChainTx[]; paginationToken?: string | null }>(
        [
          {
            id: wallet,
            method: "getTransactionsForAddress",
            params: [
              wallet,
              {
                transactionDetails: "full",
                sortOrder: "desc",
                limit: LAUNCH_TX_PAGE,
                encoding: "json",
                maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
                filters: {
                  status: "succeeded",
                  ...(tokenAccounts ? { tokenAccounts: "balanceChanged" } : {}),
                },
                ...(opts.paginationToken ? { paginationToken: opts.paginationToken } : {}),
              },
            ],
          },
        ],
        20_000,
      );
    let res = (await ask(true)).get(wallet);
    // A node that doesn't know the token-account filter refuses the params: ask without it, and
    // read the wallet's own transactions only (SOL moves and the trades it signed).
    if (res?.error?.code === RPC_INVALID_PARAMS) res = (await ask(false)).get(wallet);
    if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
      this.gtfaUnavailable = true;
      return { status: "unsupported" };
    }
    if (!res || res.error || !Array.isArray(res.result?.data)) {
      if (res?.error) logger.warn("rpc error on wallet transactions page", { error: res.error });
      return { status: "failed" };
    }
    const data = res.result.data;
    const token = res.result.paginationToken ?? null;
    return { status: "ok", txs: data, paginationToken: data.length < LAUNCH_TX_PAGE ? null : token };
  }

  /**
   * One page of a wallet's signatures, newest first, its token accounts' included
   * (filters.tokenAccounts "balanceChanged", so a coin sent to the wallet counts though only its
   * token account is in the transaction): Asyl's transfers between wallets
   * (apps/api/src/asyl/between.ts) matches these across wallets. getTransactionsForAddress,
   * failed ones filtered out, up to WALLET_SIGNATURES_PAGE a page for 10 credits. Helius-only:
   * "unsupported" elsewhere.
   */
  async getWalletSignaturesPage(
    wallet: string,
    opts: { paginationToken?: string } = {},
  ): Promise<
    | { status: "ok"; sigs: { signature: string; at: number | null }[]; paginationToken: string | null }
    | { status: "unsupported" }
    | { status: "failed" }
  > {
    if (!this.gtfaUsable) return { status: "unsupported" };
    const ask = (tokenAccounts: boolean) =>
      this.sendBatch<TransactionsForAddressResult>(
        [
          {
            id: wallet,
            method: "getTransactionsForAddress",
            params: [
              wallet,
              {
                transactionDetails: "signatures",
                sortOrder: "desc",
                limit: WALLET_SIGNATURES_PAGE,
                filters: {
                  status: "succeeded",
                  ...(tokenAccounts ? { tokenAccounts: "balanceChanged" } : {}),
                },
                ...(opts.paginationToken ? { paginationToken: opts.paginationToken } : {}),
              },
            ],
          },
        ],
        20_000,
      );
    let res = (await ask(true)).get(wallet);
    // As getWalletTransactionsPage: a node that doesn't know the filter reads the wallet's own only.
    if (res?.error?.code === RPC_INVALID_PARAMS) res = (await ask(false)).get(wallet);
    if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
      this.gtfaUnavailable = true;
      return { status: "unsupported" };
    }
    if (!res || res.error || !Array.isArray(res.result?.data)) {
      if (res?.error) logger.warn("rpc error on wallet signatures page", { error: res.error });
      return { status: "failed" };
    }
    const data = res.result.data;
    const sigs = data
      .filter((d): d is { signature: string; blockTime: number | null } => typeof d.signature === "string")
      .map((d) => ({
        signature: d.signature,
        at: typeof d.blockTime === "number" ? d.blockTime * 1000 : null,
      }));
    const token = res.result.paginationToken ?? null;
    return { status: "ok", sigs, paginationToken: data.length < WALLET_SIGNATURES_PAGE ? null : token };
  }

  /**
   * Current balances (base units) of SPL token accounts, via getMultipleAccounts - one billed
   * call per 100 accounts. A closed or never-created account is 0; an account whose chunk got no
   * answer is left out, so the caller can tell "sold" from "unknown".
   */
  async getTokenAccountBalances(accounts: string[]): Promise<Map<string, number>> {
    const unique = [...new Set(accounts)];
    const out = new Map<string, number>();
    if (unique.length === 0) return out;
    const values = await this.getMultipleAccounts<{
      data?: { parsed?: { info?: { tokenAmount?: { amount?: string } } } };
    }>(unique, { encoding: "jsonParsed" });
    for (const account of unique) {
      const v = values.get(account);
      if (!v || v === "failed") continue;
      if (v.value === null) {
        out.set(account, 0);
        continue;
      }
      const amount = Number(v.value.data?.parsed?.info?.tokenAmount?.amount);
      if (Number.isFinite(amount)) out.set(account, amount);
    }
    return out;
  }

  /**
   * Helius-only path for getEarliestActivityBatch.
   *
   * Returns null to mean "this round produced nothing usable, use the standard method instead",
   * which covers both an explicit "method not found" (latches immediately - that answer will
   * never change) and a round where every single address came back empty or failed. The latter
   * is ambiguous - an unsupported method rejected at the HTTP level looks exactly like a total
   * outage - so it only latches after GTFA_FAILURE_LATCH_ROUNDS consecutive barren rounds,
   * which an outage recovers from and an unsupported method does not.
   */
  private async earliestViaGetTransactionsForAddress(
    addresses: string[],
  ): Promise<Map<string, EarliestActivityResult> | null> {
    const out = new Map<string, EarliestActivityResult>();
    const calls: RpcCall[] = addresses.map((address) => ({
      id: address,
      method: "getTransactionsForAddress",
      params: [address, { sortOrder: "asc", limit: 1, transactionDetails: "signatures" }],
    }));
    // Not retried on a timeout (sendBatch): 10 credits an address, billed even when the answer is late.
    const responses = await this.sendBatched<TransactionsForAddressResult>(calls, 15_000);

    let usable = 0;
    let answered = 0;
    for (const address of addresses) {
      const res = responses.get(address);
      if (res?.error?.code === RPC_METHOD_NOT_FOUND) {
        this.gtfaUnavailable = true;
        logger.info("getTransactionsForAddress not served by this endpoint - using signatures path");
        return null;
      }
      if (res) answered += 1;
      if (!res || res.error) {
        if (res?.error) logger.warn("rpc error on getTransactionsForAddress", { address, error: res.error });
        out.set(address, { status: "failed" });
        continue;
      }
      usable += 1;
      // Sorted ascending with limit 1, so this single row is the address's first-ever transaction.
      const first = res.result?.data?.[0];
      out.set(
        address,
        first?.blockTime
          ? { status: "found", earliestActivityAt: new Date(first.blockTime * 1000) }
          : { status: "indeterminate" },
      );
    }

    if (usable === 0 && addresses.length > 0) {
      // Stood down, never switched off: a barren round looks the same from here whether the plan
      // lacks the method or Helius is having a bad minute, and only -32601 above is the former.
      // A round with no answer at all is not counted - it says nothing about the method.
      if (answered === 0) {
        logger.warn("getTransactionsForAddress unreachable this round - not counted against the latch", {
          addresses: addresses.length,
        });
      } else {
        this.gtfaBarrenRounds += 1;
        if (this.gtfaBarrenRounds >= GTFA_FAILURE_LATCH_ROUNDS) {
          this.gtfaStoodDownUntil = Date.now() + GTFA_STANDDOWN_MS;
          this.gtfaBarrenRounds = 0;
          logger.warn("getTransactionsForAddress barren for too many rounds - standing down, will retry", {
            standDownMinutes: Math.round(GTFA_STANDDOWN_MS / 60_000),
          });
        }
      }
      return null;
    }

    this.gtfaBarrenRounds = 0;
    return out;
  }

  /**
   * Every token a wallet holds, as raw amounts by mint - the cheap half of the empty-wallet check
   * (see apps/worker/src/jobs/walletValuation.ts, which prices them).
   *
   * Two getTokenAccountsByOwner calls per wallet, one per token program (Pump.fun launches now
   * mint under Token-2022, older tokens and most majors under the original program), each a
   * 1-credit standard call: a fifth of one 10-credit searchAssets. dataSlice keeps only the
   * account's first 72 bytes - the mint (0..32) and the amount (64..72), laid out the same in both
   * programs - so a wallet with thousands of token accounts stays a small response, which was the
   * reason this route was once passed over. On Helius the paged V2 method reads one page of
   * TOKEN_ACCOUNTS_PAGE_LIMIT, so a wallet with millions doesn't fail the lookup.
   *
   * Zero balances are dropped. A wallet is "failed" unless BOTH programs answered: half a list
   * would read a real trader as empty.
   */
  async getTokenBalancesBatch(addresses: string[]): Promise<Map<string, TokenBalancesResult>> {
    const unique = [...new Set(addresses)];
    const out = new Map<string, TokenBalancesResult>();
    if (unique.length === 0) return out;
    const paged = this.usingHelius && !this.taboV2Unavailable && Date.now() >= this.taboV2StoodDownUntil;
    const callsFor = (address: string): RpcCall[] =>
      TOKEN_PROGRAM_IDS.map((programId, p) => ({
        id: `tabo-${p}-${address}`,
        method: paged ? "getTokenAccountsByOwnerV2" : "getTokenAccountsByOwner",
        params: [
          address,
          { programId },
          {
            encoding: "base64",
            commitment: "confirmed",
            dataSlice: { offset: 0, length: 72 },
            ...(paged ? { limit: TOKEN_ACCOUNTS_PAGE_LIMIT } : {}),
          },
        ],
      }));
    // A few wallets per POST rather than RPC_BATCH_SIZE calls: an active trader's list runs to
    // thousands of accounts (~1MB measured for 2,800), so a full batch of them could be tens of
    // megabytes in one response. Paged, a wallet is at most one page per program.
    const chunks: string[][] = [];
    for (let i = 0; i < unique.length; i += BALANCE_WALLETS_PER_POST) {
      chunks.push(unique.slice(i, i + BALANCE_WALLETS_PER_POST));
    }
    const responses = new Map<string, RpcResponse<unknown>>();
    await forEachWithConcurrency(chunks, BATCH_CONCURRENCY, async (chunk) => {
      const result = await this.sendBatch<unknown>(chunk.flatMap(callsFor), 15_000);
      for (const [id, res] of result) responses.set(id, res);
    });
    // An endpoint that doesn't serve the paged method says so per call; it never will, so the
    // rest of this process uses the unpaged one - starting with this batch.
    // Answered, yet not one call succeeded, stands it down for a while instead.
    if (paged) {
      const answers = [...responses.values()];
      if (answers.some((res) => res.error?.code === RPC_METHOD_NOT_FOUND)) {
        this.taboV2Unavailable = true;
        logger.warn("getTokenAccountsByOwnerV2 not served - reading token balances unpaged");
        return this.getTokenBalancesBatch(unique);
      }
      if (answers.length > 0 && answers.every((res) => res.error)) {
        this.taboV2StoodDownUntil = Date.now() + TABO_V2_STANDDOWN_MS;
        logger.warn(
          "getTokenAccountsByOwnerV2 answered only errors - reading token balances unpaged for now",
          {
            error: answers[0]?.error,
          },
        );
        return this.getTokenBalancesBatch(unique);
      }
    }
    for (const address of unique) {
      const balances = new Map<string, bigint>();
      let ok = true;
      let truncated = false;
      for (let p = 0; p < TOKEN_PROGRAM_IDS.length && ok; p += 1) {
        const res = responses.get(`tabo-${p}-${address}`);
        const page = res && !res.error ? tokenAccountsPage(res.result) : null;
        if (!page) {
          ok = false;
          break;
        }
        if (page.more) truncated = true;
        for (const entry of page.accounts) {
          const parsed = parseTokenAccountSlice(entry);
          if (!parsed || parsed.amount === 0n) continue;
          balances.set(parsed.mint, (balances.get(parsed.mint) ?? 0n) + parsed.amount);
        }
      }
      out.set(
        address,
        ok ? { status: "found", balances, ...(truncated ? { truncated } : {}) } : { status: "failed" },
      );
    }
    return out;
  }

  /**
   * Each mint's decimals, read from the mint account's one decimals byte (offset 44, the same in
   * both token programs) - 1 credit per 100 mints. A mint missing from the result was not read
   * (failed chunk, or no such account).
   */
  async getMintDecimals(mints: string[]): Promise<Map<string, number>> {
    const unique = [...new Set(mints)];
    const out = new Map<string, number>();
    if (unique.length === 0) return out;
    const accounts = await this.getMultipleAccounts<{ data?: unknown }>(unique, {
      encoding: "base64",
      dataSlice: { offset: 44, length: 1 },
    });
    for (const [mint, account] of accounts) {
      if (account === "failed" || !account.value) continue;
      const bytes = decodeBase64Data(account.value.data);
      if (bytes && bytes.length >= 1) out.set(mint, bytes[0]!);
    }
    return out;
  }

  /**
   * Each wallet's SOL in lamports, 100 wallets a 1-credit getMultipleAccounts with no data - the
   * empty-wallet change check (apps/worker/src/jobs/walletHoldings.ts). A wallet with no account
   * holds 0; one missing from the result was not read (a failed chunk).
   */
  async getLamportsBatch(addresses: string[]): Promise<Map<string, bigint>> {
    const unique = [...new Set(addresses)];
    const out = new Map<string, bigint>();
    if (unique.length === 0) return out;
    const accounts = await this.getMultipleAccounts<{ lamports?: unknown }>(unique, {
      encoding: "base64",
      dataSlice: { offset: 0, length: 0 },
    });
    for (const [address, account] of accounts) {
      if (account === "failed") continue;
      const lamports = account.value?.lamports;
      if (account.value === null) out.set(address, 0n);
      else if (typeof lamports === "number" && Number.isSafeInteger(lamports) && lamports >= 0)
        out.set(address, BigInt(lamports));
    }
    return out;
  }

  /**
   * Each mint's ticker and name from its token metadata (DAS getAssetBatch), for the cards' quote
   * pill: a coin can trade against any mint, and DexScreener's pair names it only when the reading
   * came from DexScreener. A mint with no metadata is in the map with neither; "failed" when the
   * call didn't answer. At most 1,000 ids per call, which is far more than a cycle's quotes.
   */
  async getTokenSymbolsBatch(
    mints: string[],
  ): Promise<Map<string, { symbol: string | null; name: string | null }> | "failed"> {
    const unique = [...new Set(mints)].slice(0, 1_000);
    const out = new Map<string, { symbol: string | null; name: string | null }>();
    if (unique.length === 0) return out;
    type Asset = {
      id?: string;
      content?: { metadata?: { symbol?: string; name?: string } };
      token_info?: { symbol?: string };
    } | null;
    const res = await this.sendSingle<Asset[]>("getAssetBatch", { ids: unique }, 15_000);
    if (!res || res.error || !Array.isArray(res.result)) return "failed";
    const clean = (v: string | undefined) => v?.replaceAll("\u0000", "").trim() || null;
    for (const asset of res.result) {
      if (!asset?.id) continue;
      out.set(asset.id, {
        symbol: clean(asset.token_info?.symbol) ?? clean(asset.content?.metadata?.symbol),
        name: clean(asset.content?.metadata?.name),
      });
    }
    for (const mint of unique) if (!out.has(mint)) out.set(mint, { symbol: null, name: null });
    return out;
  }

  /**
   * Whether DAS-backed holdings lookups are currently believed usable, for health/diagnostics.
   *
   * False while stood down after an outage as well as when permanently unavailable - callers
   * skip the pass either way - but the stand-down expires on its own, so this returns true again
   * without a redeploy.
   */
  get holdingsLookupAvailable(): boolean {
    return !this.dasUnavailable && Date.now() >= this.dasStoodDownUntil;
  }

  /**
   * Sends ONE JSON-RPC call as its own POST. DAS methods take a single object parameter rather
   * than the positional array standard RPC uses, and array-form batching is not part of their
   * documented contract - so these go one request at a time rather than riding sendBatched.
   */
  private async sendSingle<T>(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<RpcResponse<T> | null> {
    const count = () => this.callCounts.set(method, (this.callCounts.get(method) ?? 0) + 1);
    count();
    try {
      return await fetchJson<RpcResponse<T>>(this.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: "1", method, params }),
        timeoutMs,
        retries: 1,
        onRetry: count,
        gate: this.pause,
      });
    } catch (err) {
      logger.warn("rpc single request failed", { method, error: String(err) });
      return null;
    }
  }

  /**
   * Each mint's metadata URI (the launch's IPFS JSON) read straight off the chain: the Metaplex
   * Token Metadata account (a PDA of the mint) for a classic SPL mint, the mint's own tokenMetadata
   * extension for a Token-2022 launch. Both accounts of every mint go in one getMultipleAccounts,
   * 1 credit per GMA_MAX_KEYS addresses, where DAS getAsset billed 10 a mint for the same URI (full
   * audit 2026-10-27, DA-4: ~98k credits a day). For launches found through Jupiter's lists, which
   * carry no URI, while Pump.fun's own endpoints refuse (user decision 2026-10-23: in-band coins
   * only; see the worker's launchDetails.ts).
   *
   * Per mint: the URI; null when the mint exists and neither account names one; "failed" when the
   * read got no answer or the mint isn't there yet at "confirmed" (asked again another cycle).
   */
  async getMetadataUris(mints: readonly string[]): Promise<Map<string, string | null | "failed">> {
    const unique = [...new Set(mints)];
    const out = new Map<string, string | null | "failed">();
    if (unique.length === 0) return out;
    const pdaOf = new Map<string, string>();
    for (const mint of unique) {
      try {
        pdaOf.set(mint, metaplexMetadataAddress(mint));
      } catch {
        out.set(mint, null);
      }
    }
    const asked = [...pdaOf.keys()];
    if (asked.length === 0) return out;
    // jsonParsed: the mints come back parsed (extensions included); the metadata accounts, owned
    // by a program the RPC doesn't parse, come back as base64.
    const accounts = await this.getMultipleAccounts<MetadataAccountValue>(
      [...asked, ...asked.map((m) => pdaOf.get(m)!)],
      { encoding: "jsonParsed" },
    );
    for (const mint of asked) {
      const mintAccount = accounts.get(mint);
      const metadataAccount = accounts.get(pdaOf.get(mint)!);
      if (!mintAccount || mintAccount === "failed" || !mintAccount.value) {
        out.set(mint, "failed");
        continue;
      }
      const fromExtension = tokenMetadataExtensionUri(mintAccount.value);
      if (fromExtension) {
        out.set(mint, fromExtension);
        continue;
      }
      if (!metadataAccount || metadataAccount === "failed") {
        out.set(mint, "failed");
        continue;
      }
      out.set(mint, metadataAccount.value ? metaplexUriOf(metadataAccount.value) : null);
    }
    return out;
  }

  /**
   * The USD value each wallet holds in tokens that are neither cash nor gas - the "is this a real
   * trader or a freshly-funded shell?" signal behind the empty-top-10-wallet filter.
   *
   * Uses the DAS searchAssets method, which returns a wallet's fungible holdings WITH per-asset
   * USD valuations in a single call. The alternative, getTokenAccountsByOwner, returns balances
   * but no prices, which would leave us pricing every distinct mint separately - far more calls,
   * and a much heavier response (measured at ~535 bytes per token account, and wallets with
   * thousands of accounts exist).
   *
   * The returned figure is a FLOOR. Assets the indexer carries no price for contribute zero,
   * which is the conservative direction for this signal: an unpriced bag reads as "no holdings",
   * so the filter errs toward calling a wallet empty rather than vouching for one it can't
   * value. Illiquid brand-new memecoins are exactly the assets most likely to be unpriced, so
   * this is a real effect, not a corner case - and it is why the threshold is a floor test
   * ("holds at least $X of something") rather than an estimate of anyone's net worth.
   */
  async getOtherHoldingsUsdBatch(
    addresses: string[],
    mintsOfInterest: Iterable<string> = [],
  ): Promise<Map<string, WalletHoldingsResult>> {
    const unique = [...new Set(addresses)];
    const interesting = new Set(mintsOfInterest);
    const out = new Map<string, WalletHoldingsResult>();
    if (unique.length === 0) return out;

    if (!this.holdingsLookupAvailable) {
      for (const address of unique) out.set(address, { status: "unsupported" });
      return out;
    }

    let methodMissing = false;
    let usable = 0;
    /** Rounds where the endpoint answered at all - the barren latch only judges these. */
    let answered = 0;
    // Batch-wide price coverage, for the guard below.
    let itemsSeen = 0;
    let pricedItems = 0;

    await forEachWithConcurrency(unique, DAS_CONCURRENCY, async (address) => {
      // Paged rather than one shot: a wallet holding more than DAS_PAGE_LIMIT fungibles used to
      // be silently cut off at the first page, which undervalues it and so overstates how empty
      // it looks. Almost every wallet finishes on page one, so the loop costs nothing in practice.
      const items: DasFungibleItem[] = [];
      let truncated = false;
      for (let page = 1; page <= DAS_MAX_PAGES; page += 1) {
        const res = await this.sendSingle<{ items?: DasFungibleItem[] }>(
          "searchAssets",
          {
            ownerAddress: address,
            tokenType: "fungible",
            page,
            limit: DAS_PAGE_LIMIT,
            // params.options, NOT displayOptions - that spelling belongs to getAssetsByOwner, and
            // searchAssets nests these under `options`. It is also already the default; sent
            // explicitly so the intent (never pay for dust accounts) survives a reader.
            options: { showZeroBalance: false },
          },
          15_000,
        );

        // No response at all: unreachable, timed out, or a transport error. A failure for this
        // wallet, but deliberately NOT evidence about whether the endpoint serves DAS.
        if (!res) {
          out.set(address, { status: "failed" });
          return;
        }
        if (page === 1) answered += 1;
        if (res.error) {
          if (res.error.code === RPC_METHOD_NOT_FOUND) methodMissing = true;
          out.set(address, { status: "failed" });
          return;
        }

        const pageItems = res.result?.items ?? [];
        items.push(...pageItems);
        // A short page is the last page. A full one means there may be more.
        if (pageItems.length < DAS_PAGE_LIMIT) break;
        if (page === DAS_MAX_PAGES) truncated = true;
      }

      // Past the page cap the total is a floor of a floor. Said out loud rather than left to look
      // like a complete reading, since it can only make a wallet look emptier than it is.
      if (truncated) {
        logger.warn("searchAssets hit the page cap - wallet valued on a partial holding list", {
          address,
          pages: DAS_MAX_PAGES,
        });
      }

      // A successful call with no items is a real answer: this wallet holds nothing fungible.
      let total = 0;
      // Seeded with a zero for every requested mint, so "holds none of it" is recorded as a fact
      // rather than as a gap - see perMintUsd on WalletHoldingsResult.
      const perMintUsd: Record<string, number> = {};
      for (const mint of interesting) perMintUsd[mint] = 0;

      // Every priced holding, kept apart so the full list is only used when it is small enough.
      const pricedByMint: Record<string, number> = {};
      for (const item of items) {
        if (!item.id || CASH_EQUIVALENT_MINTS.has(item.id)) continue;
        itemsSeen += 1;
        const price = itemPriceUsd(item);
        if (price !== null) {
          pricedItems += 1;
          total += price;
          pricedByMint[item.id] = (pricedByMint[item.id] ?? 0) + price;
        }
      }
      const complete = !truncated && Object.keys(pricedByMint).length <= COMPLETE_BREAKDOWN_MAX;
      for (const [mint, usd] of Object.entries(pricedByMint)) {
        if (complete || interesting.has(mint)) perMintUsd[mint] = usd;
      }
      usable += 1;
      out.set(address, { status: "found", otherHoldingsUsd: total, perMintUsd, complete });
    });

    // A whole batch of holdings with not one usable price is not a finding, it is a broken
    // pipe: the response shape changed under us, or the price feed is down. Left alone it would
    // be the worst kind of wrong - every wallet silently valued at $0, every top-10 list scored
    // as 100% empty, and the filter rejecting every token it is applied to, with nothing in the
    // logs to say why. So the round is discarded and retried instead of cached.
    //
    // The tradeoff is deliberate: a batch that genuinely holds only unpriced tokens gets thrown
    // away too. That costs a retry (bounded by the caller's failure backoff) and leaves the
    // signal unknown, which skips the filter - the safe direction. Across a batch drawn from
    // several different tokens' holder lists, zero priced assets anywhere is far more likely to
    // be the broken pipe than the coincidence.
    if (itemsSeen >= MIN_ITEMS_FOR_PRICE_SANITY && pricedItems === 0) {
      logger.warn("searchAssets returned no usable prices for an entire batch - discarding round", {
        wallets: unique.length,
        itemsSeen,
      });
      for (const address of unique) out.set(address, { status: "failed" });
      return out;
    }

    // An explicit "method not found" is a fact about the endpoint and is final. A barren round is
    // not: an outage looks exactly the same from here, which is why it now only stands the lookup
    // down for a while instead of switching it off for the life of the process.
    //
    // A round nobody answered is not judged at all. Counting unreachable rounds toward the latch
    // is what let a few seconds of packet loss disable holdings lookups until the next deploy.
    if (methodMissing) {
      this.dasUnavailable = true;
      logger.warn("searchAssets not served by this endpoint - holdings lookups disabled");
    } else if (answered === 0) {
      logger.warn("searchAssets unreachable this round - not counted against the latch", {
        wallets: unique.length,
      });
    } else if (usable === 0) {
      this.dasBarrenRounds += 1;
      if (this.dasBarrenRounds >= DAS_FAILURE_LATCH_ROUNDS) {
        this.dasStoodDownUntil = Date.now() + DAS_STANDDOWN_MS;
        this.dasBarrenRounds = 0;
        logger.warn("searchAssets barren for too many rounds - standing down, will retry", {
          standDownMinutes: Math.round(DAS_STANDDOWN_MS / 60_000),
        });
      }
    } else {
      this.dasBarrenRounds = 0;
    }

    return out;
  }
}

function funderResultOf(
  found: { funder: string; amountSol: number; atMs: number | null } | null,
  how: { sorted?: true; reads?: number },
): FunderResult {
  return found
    ? {
        status: "found",
        funder: found.funder,
        amountSol: found.amountSol,
        fundedAt: found.atMs !== null ? new Date(found.atMs) : null,
        ...how,
      }
    : { status: "none", ...how };
}

/** An account as getMultipleAccounts' jsonParsed answers it: parsed when the RPC knows the owner. */
interface MetadataAccountValue {
  data?: unknown;
}

/** A Token-2022 mint's own tokenMetadata extension URI, from its jsonParsed account. */
export function tokenMetadataExtensionUri(account: MetadataAccountValue): string | null {
  const data = account.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const info = (data as { parsed?: { info?: { extensions?: unknown } } }).parsed?.info;
  if (!Array.isArray(info?.extensions)) return null;
  for (const ext of info.extensions as { extension?: unknown; state?: { uri?: unknown } }[]) {
    if (ext?.extension !== "tokenMetadata") continue;
    const uri = ext.state?.uri;
    if (typeof uri === "string" && uri.trim()) return uri.trim();
  }
  return null;
}

/** The URI in a Metaplex metadata account answered as `[base64, "base64"]`. */
function metaplexUriOf(account: MetadataAccountValue): string | null {
  const data = account.data;
  if (!Array.isArray(data) || typeof data[0] !== "string" || data[1] !== "base64") return null;
  try {
    return decodeMetaplexUri(Buffer.from(data[0], "base64"));
  } catch {
    return null;
  }
}
