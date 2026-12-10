import { authHeaders } from "./session";

/**
 * The API client. Every call carries the session cookie (credentials: "include"): the API sets it
 * on sign-in and reads it on every request, and this page lives on a different origin from it.
 * Browsers that drop that cookie as third-party send the token as a header instead (session.ts).
 */

/**
 * Dashboard sites with an API on their own subdomain. A page on one of these (apex, www or any
 * other subdomain) calls that API instead of VITE_API_URL: same site, so the session cookie is a
 * first-party SameSite=Lax cookie that Safari, Brave and Edge's tracking prevention leave alone.
 * Every other host (trenchscanner-web.onrender.com, localhost) keeps VITE_API_URL. index.html's
 * boot prefetch repeats this table; keep the two in step.
 */
export const SAME_SITE_APIS: Readonly<Record<string, string>> = {
  "trenchscanner.app": "https://api.trenchscanner.app",
};

/** The API base for a page served from `hostname`, falling back to `configured`. */
export function apiUrlFor(hostname: string, configured: string | undefined): string {
  const host = hostname.toLowerCase();
  for (const [site, url] of Object.entries(SAME_SITE_APIS)) {
    if (host === site || host.endsWith(`.${site}`)) return url;
  }
  return configured?.replace(/\/$/, "") || "http://localhost:4000";
}

export const API_URL = apiUrlFor(
  typeof location === "undefined" ? "" : location.hostname,
  import.meta.env.VITE_API_URL as string | undefined,
);

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
  }
}

/**
 * The API's answer for a coin or wallet TrenchScanner doesn't track: the reader's own paid lookup
 * (the Utilities tab) opens it. Its message says so, with the price.
 */
export function lookupRequired(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    err.status === 402 &&
    (err.body as { code?: unknown } | null)?.code === "lookup_required"
  );
}

/**
 * Fired on `window` when a gated route answers 402 subscription_required: the reader's access has
 * ended (a lapsed subscription, a Free Access period run out or switched off). AccessGate re-checks
 * /subscription on it instead of waiting for its own slow poll.
 */
export const ACCESS_ENDED_EVENT = "ts:access-ended";

/** A 402 from the access gate, not a paid lookup's (lookupRequired). */
export function accessEnded(status: number, body: unknown): boolean {
  return status === 402 && (body as { error?: unknown } | null)?.error === "subscription_required";
}

/**
 * Fired on `window` when a call outside /auth answers 401 unauthenticated: the session ended
 * elsewhere (signed out on another device, or another tab signed in as someone else). App re-reads
 * its session on it instead of leaving the page signed in until its next timed re-read.
 */
export const SESSION_ENDED_EVENT = "ts:session-ended";

/** A 401 that means "no session", not a wrong two-factor code or a sign-in step refused. */
export function sessionEnded(path: string, status: number, body: unknown): boolean {
  return (
    status === 401 &&
    !path.startsWith("/auth/") &&
    (body as { error?: unknown } | null)?.error === "unauthenticated"
  );
}

/**
 * How long a read (GET) may take before it is given up as failed (user ask 2026-10-19: the charts
 * can't have downtime). A request that never settles (a half-open connection after a laptop
 * sleeps, a stuck proxy) otherwise left its poll waiting on it for good. Generous, for the reads
 * that go to the chain (a wallet never seen before); the chart's own feeds ask for less
 * (FEED_TIMEOUT_MS). Writes have none: a trade's answer is never given up on while it may still land.
 */
export const READ_TIMEOUT_MS = 45_000;
/** The live chart feeds' reads: the API holds a live ask (wait=1) for 8 seconds at most. */
export const FEED_TIMEOUT_MS = 20_000;

/** `signal`, also aborted after `ms`; the cleanup clears the timer. */
export function withTimeout(
  signal: AbortSignal | null | undefined,
  ms: number,
): {
  signal: AbortSignal;
  done: () => void;
} {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new DOMException("The request timed out", "TimeoutError")), ms);
  const onAbort = () => ctl.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: ctl.signal,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

export async function api<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs, ...rest } = init;
  const headers = authHeaders(new Headers(rest.headers));
  if (rest.body !== undefined && !headers.has("content-type"))
    headers.set("content-type", "application/json");
  const read = (rest.method ?? "GET").toUpperCase() === "GET";
  const limit = timeoutMs ?? (read ? READ_TIMEOUT_MS : 0);
  const timed = limit > 0 ? withTimeout(rest.signal, limit) : null;
  try {
    return await parse<T>(
      await fetch(`${API_URL}${path}`, {
        ...rest,
        signal: timed?.signal ?? rest.signal,
        headers,
        credentials: "include",
      }),
    );
  } catch (e) {
    if (e instanceof ApiError && sessionEnded(path, e.status, e.body) && typeof window !== "undefined")
      window.dispatchEvent(new Event(SESSION_ENDED_EVENT));
    throw e;
  } finally {
    timed?.done();
  }
}

/** Reads an API response: the JSON body, or an ApiError for a non-2xx status. */
export async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const message =
      typeof body === "object" && body !== null && "error" in body
        ? String((body as { error: unknown }).error)
        : res.statusText || `HTTP ${res.status}`;
    if (accessEnded(res.status, body) && typeof window !== "undefined") {
      window.dispatchEvent(new Event(ACCESS_ENDED_EVENT));
    }
    throw new ApiError(res.status, message, body);
  }
  return body as T;
}

export const post = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
export const patch = <T>(path: string, body: unknown) =>
  api<T>(path, { method: "PATCH", body: JSON.stringify(body) });
export const put = <T>(path: string, body: unknown) =>
  api<T>(path, { method: "PUT", body: JSON.stringify(body) });
export const del = <T>(path: string) => api<T>(path, { method: "DELETE" });

/** Fetches a file the API serves (signed in like any call) and hands it to the browser to save. */
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  const headers = authHeaders(new Headers());
  const res = await fetch(`${API_URL}${path}`, { headers, credentials: "include" });
  if (!res.ok) await parse(res);
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- Shapes the API returns (only the fields this UI reads) ----

export interface User {
  id: string;
  walletAddress: string;
  isAdmin: boolean;
  /** "privy": signed in with email or Google/X, a wallet Privy holds. Older APIs leave it out. */
  signInMethod?: "privy" | "wallet";
  /** Two-factor: on or off, and the actions that ask for it (twoFactor.ts). */
  twoFactor?: { enabled: boolean; actions: string[]; buyOverLamports: string | null };
  /** Pro Mode (admins, an admin's grant, or the top 250 $ASDFASDFA holders): the token modal's Trade panel. */
  isPro?: boolean;
  proMode?: {
    source: "admin" | "grant" | "holder" | "grace" | null;
    /** May sell what it holds: the same as isPro now (no sell-only access). */
    canClose: boolean;
    rank?: number;
    /** Out of the top 250 holders: when Pro Mode ends (ISO), unless it's back in by then. */
    graceEndsAt?: string;
    /** dropped: left the top 250. unconfirmed: the holder scans stopped and can't confirm it. */
    graceReason?: "dropped" | "unconfirmed";
  };
}

export interface Subscription {
  hasAccess: boolean;
  reason: "admin" | "whitelist" | "subscription" | "free_access" | "none" | null;
  expiresAt: string | null;
  /** What access costs, in $ASDFASDFA. */
  price?: {
    mint: string;
    decimals: number;
    tokensPerMonth: number;
    daysPerMonth: number;
    /** $ASDFASDFA per burn credit (absent from older API builds). */
    tokensPerCredit?: number;
  };
}

export interface Token {
  id: string;
  mintAddress: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  graduated?: boolean | null;
  /** The last measured top-10 wallet shares, from any scan - for when the snapshots lack one. */
  lastEmptyTop10WalletPct?: number | null;
  lastFreshTop10WalletPct?: number | null;
  /**
   * Where the coin's creator fee goes, from its TokenSage read; null when the read doesn't say.
   * `deskLine` is OTC Desks' reward routing when their roster names it. `deskRewards` is each
   * reward coin in that sentence (ticker or shortened mint, and the mint when known).
   * `charityName` is the organization a Pump.fun charity coin names. `bps` is the holder-reward
   * tax in basis points (5 is 0.05%, 100 is 1%, 300 is 3%). Destination stays null when only the
   * desk has spoken (user ask 2026-10-21).
   */
  creatorFee?: {
    destination: string | null;
    summary: string | null;
    deskLine?: string | null;
    deskRewards?:
      | {
          label: string;
          mint: string | null;
          name?: string | null;
          symbol?: string | null;
          imageUrl?: string | null;
        }[]
      | null;
    charityName?: string | null;
    /**
     * Each fee recipient: a name, or the address shortened when it has none, and its share in
     * basis points when the read gave one (9900 is 99%). `charity` is true on a charity's share,
     * named from its donate.gg config when that loaded.
     */
    recipients?:
      | {
          label: string;
          bps: number | null;
          charity?: boolean;
          /** TrenchScanner's own name for the wallet (a KOL, an exchange, a known identity). */
          name?: string;
          /** A KOL's picture, as a path on this API. */
          avatar?: string;
          kol?: boolean;
        }[]
      | null;
    bps?: number | null;
    /** Who pays the holder rewards when it is not OTC Desks: "Stonk" on a Stonks reward launch. */
    rewardHost?: string | null;
  } | null;
  /** The coin's own X, Telegram and website links (https only); null when no source has had one. */
  twitterUrl?: string | null;
  telegramUrl?: string | null;
  websiteUrl?: string | null;
  /** The DexScreener pair the coin is priced from; null until a reading names it. */
  pairAddress?: string | null;
  /**
   * The launchpad the coin came from (core's launchpads.ts: "pumpfun", "stonks", "float", "bonk",
   * "launchlab"...); null when no source has said. Absent from API builds before 2026-11-11.
   */
  launchpad?: string | null;
  /** The coin the token's pair trades against (wrapped SOL for most); null until a reading names it. */
  quoteMint?: string | null;
  quoteSymbol?: string | null;
  /** The quote coin's image, from its own Token row (https); null or absent when it has none. */
  quoteImageUrl?: string | null;
  /**
   * DexScreener enhanced token info (profile, links, images). True once a pair info block or a
   * token-info payment was seen. Absent on API builds from before 2026-10-21.
   */
  dexInfo?: boolean;
  /** ISO payment time from DexScreener orders. Null when the profile is known but the time is not. */
  dexInfoPaidAt?: string | null;
  /** The newest payment is an update (a later token-info order), not the first one. */
  dexInfoUpdated?: boolean;
}

export interface Snapshot {
  /** The scan's row id (TokenSnapshot). */
  id?: string;
  takenAt: string;
  /**
   * On a card's latest snapshot whose holder list rode from an earlier row (the API's
   * withCarriedHolderList): when that list was written. Absent when the row carries its own.
   */
  holdersAt?: string;
  /**
   * When the holder shares were current (the chain read, or the last holder-stream update folded
   * into them). Absent on scans from before it, which the view reads as `holdersAt` or `takenAt`.
   */
  holderBalancesAt?: string | null;
  /**
   * When the set of wallets on the holder list was last read from the chain. A wallet that bought
   * in after this isn't on the list until the next read. Absent on scans from before it.
   */
  holderChainReadAt?: string | null;
  /**
   * When the next chain enumeration is due. The holders countdown counts to this. A balance tick
   * does not move it. Absent on rows from before it existed.
   */
  holderNextReadAt?: string | null;
  priceUsd: number;
  marketCapUsd: number;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  volumeToMcapRatio: number | null;
  buys24h: number | null;
  sells24h: number | null;
  holderCount: number | null;
  /**
   * When holderCount was read: the RugCheck report's own time, which top 10 and dev % come from
   * too. Can be up to the report cache's age before takenAt. Absent or null when unknown.
   */
  holderCountAt?: string | null;
  /** Jupiter's holder count seconds before the decision (the "Min holders (live)" filter's); null without a quote. */
  liveHolderCount?: number | null;
  holderGrowthPct: number | null;
  top10HolderPct: number | null;
  /** One wallet's share of supply, pools aside; null when unknown and on scans before 2026-10-13. */
  largestHolderPct?: number | null;
  /** How many holders the top-10 list held (pool and LP aside); null on older snapshots. */
  top10WalletsChecked?: number | null;
  devWalletPct: number | null;
  riskScore: number | null;
  freshTop10WalletPct: number | null;
  /** Share of the top 10 holders with under $25 of other tokens; null when not checked. */
  emptyTop10WalletPct?: number | null;
  /** Share of the top 10 holders (pool and LP aside) that were among the first 25 buyers; null when not checked. */
  sniperTop10WalletPct?: number | null;
  /** How many of the top 25 holders (pools aside) were among the first 25 buyers, of how many read; null when not checked. */
  sniperTopHolderCount?: number | null;
  sniperTopHoldersChecked?: number | null;
  /** % of supply the block-zero wallets (bought in the create's own slot) hold now, how many there were, and what they bought; null when not read. */
  blockZeroHeldPct?: number | null;
  blockZeroBuyers?: number | null;
  blockZeroBoughtPct?: number | null;
  /**
   * The same for block one, the slot after the create's (user ask 2026-12-08), block zero's wallets
   * aside: the second half of the "Block 0/1" tile. Null when not read, and on scans before then.
   */
  blockOneHeldPct?: number | null;
  blockOneBuyers?: number | null;
  blockOneBoughtPct?: number | null;
  /**
   * The washed bundle (user ask 2026-12-05): in the launch's first ~5 seconds, % of supply sold and
   * bought back in the same block by other wallets, how many wallets bought it back, and % of supply
   * they hold now. Null when not read, and on scans before 2026-12-06.
   */
  washSoldPct?: number | null;
  washRebuyers?: number | null;
  washHeldPct?: number | null;
  /**
   * The live-tape group readings (2026-11-01, the Cohort tile): the largest group of single-buy
   * wallets that paid the same SOL in one second among the newest trades and its share of the
   * recent buy SOL (0-1); the same at launch; the newest buyers' mean hold time in seconds; and the
   * recurring-cohort reading: % of the newest buyers in a cohort, the largest cohort's size, and
   * whether a cohort includes a coin's creator. Null or absent where not read, and on scans before.
   */
  sameSizeGroupWallets?: number | null;
  sameSizeGroupSolShare?: number | null;
  launchSameSizeWallets?: number | null;
  recentBuyersHoldMean?: number | null;
  cohortRecentBuyersPct?: number | null;
  cohortRecentMaxSize?: number | null;
  cohortCreatorLinked?: boolean | null;
  /** How many of the top 25 holders (pools and the creator aside) are on fresh wallets, of how many read; null when not checked. */
  freshTopHolderCount?: number | null;
  freshTopHoldersChecked?: number | null;
  /**
   * Flagged wallets (risky or known dumpers) in the coin's newest trades, read before the call:
   * distinct buyers and sellers, the SOL each way, and the trades themselves, newest first. Null
   * or absent when not read.
   */
  flaggedBuyers?: number | null;
  flaggedSellers?: number | null;
  flaggedBuySol?: number | null;
  flaggedSellSol?: number | null;
  flaggedTrades?:
    | { wallet: string; side: "buy" | "sell"; sol: number; atMs: number; score: number; dumps: number }[]
    | null;
  /** % of supply held by linked top-25 holders (one funder paid for them); null when not checked. */
  linkedWalletPct?: number | null;
  /** How many top holders are linked, of how many were read; null on scans before it was kept. */
  linkedWalletCount?: number | null;
  linkedWalletsChecked?: number | null;
  /** The clusters behind it, largest first; null or absent with none. */
  linkedClusters?:
    | {
        funder: string;
        wallets: { wallet: string; pct: number }[];
        pct: number;
        creatorLinked: boolean;
        /** How many holder-to-holder transfers tie it together; absent when none. */
        transfers?: number;
      }[]
    | null;
  /**
   * Every holder behind the linked reading and its %, largest first; stored with the clusters only.
   * sniper, fresh, empty: what the scan read of the wallet, on scans since 2026-10-15 (the map's icons).
   */
  linkedHolders?:
    | {
        wallet: string;
        pct: number;
        cexFunder?: string;
        rank?: number;
        sniper?: boolean;
        /** Bought in block zero, the launch's own slot: the "0" label. */
        blockZero?: boolean;
        /** Bought back a washed bundle in the launch's first seconds: the "Washed" mark. */
        washed?: boolean;
        fresh?: boolean;
        empty?: boolean;
        /** Counted in linkedCreatorPct: tied to the creator, on scans since 2026-10-17. */
        creatorTied?: boolean;
        /** Who paid for the wallet's first SOL, and when. Absent when the lookup had neither. */
        funder?: string;
        fundedAtMs?: number;
        /**
         * Priced non-SOL, non-stablecoin holdings in USD. Absent when that check did not run.
         * Never filled with 0 to mean "not calculated".
         */
        portfolioUsd?: number;
        /**
         * Native SOL in lamports from the holder chain read. Absent when that batch failed or
         * this wallet was not in it. Zero is a real empty account.
         */
        solLamports?: number;
      }[]
    | null;
  /**
   * On a signed-in feed card: the scan kept a holder list, which the feed left out (the API's
   * withoutHolderLists). The token view fetches it on opening (feedHolders.ts).
   */
  linkedHoldersOmitted?: boolean;
  /**
   * % of supply held by top holders tied to the creator: the creator or its funder paid for them,
   * or the SOL or the coin reached them from a holder that was (since 2026-10-17). Null when not read.
   */
  linkedCreatorPct?: number | null;
  /** Of the largest holders (up to 20), the % an exchange or a busy service paid for; null when not read. */
  cexFundedPct?: number | null;
  /** KOL Bundled %: supply held by KOLs and the top holders tied to them; null when not read. */
  kolBundledPct?: number | null;
  /**
   * Bundled %: supply held by top holders that are linked or in a KOL's bundle, each once, and
   * how many of linkedWalletsChecked that is (the Linked tile); null when not read.
   */
  bundledSupplyPct?: number | null;
  bundledSupplyCount?: number | null;
  /**
   * Holder-to-holder transfers (user ask 2026-10-16): Transferred Supply %, the coin moved between
   * top holders (SOL and other coins ignored); how many of transferHoldersChecked sent or got one;
   * and each sender-receiver pair for the bubble map. A pair past dust and clear of exchanges links
   * its two holders in Linked (user decision 2026-10-16). Null when not read.
   */
  transferredSupplyPct?: number | null;
  transferWalletCount?: number | null;
  transferHoldersChecked?: number | null;
  holderTransfers?: { from: string; to: string; pct: number; count: number; lastAtMs?: number }[] | null;
  /**
   * Linked, KOL Bundled and Bundled without transfers (user ask 2026-10-16): what the bubble map
   * shows with its transfers hidden. linkedClustersExTransfers only when transfers changed the
   * clusters. Null on scans before they were kept.
   */
  linkedWalletPctExTransfers?: number | null;
  linkedWalletCountExTransfers?: number | null;
  kolBundledPctExTransfers?: number | null;
  bundledSupplyPctExTransfers?: number | null;
  bundledSupplyCountExTransfers?: number | null;
  linkedClustersExTransfers?: Snapshot["linkedClusters"];
  /** % of supply held by top holders funded within a minute of each other (any funders); null when not checked. */
  sameTimeFundedPct?: number | null;
  sameTimeClusterCount?: number | null;
  /** How many top holders are in a same-minute group; null on scans before it was kept. */
  sameTimeFundedCount?: number | null;
  /** How many top holders share a funder or a funding minute with another (each counted once); null on scans before it was kept. */
  bundledWalletCount?: number | null;
  /** The same-minute groups, largest first; null or absent with none. */
  sameTimeClusters?:
    | {
        atMs: number;
        spanMs: number;
        wallets: { wallet: string; pct: number; fundedAtMs: number; funder: string | null }[];
        pct: number;
      }[]
    | null;
  cexFundedCount?: number | null;
  cexFundedHolders?: number | null;
  /** Of the launch's first 25 buyers (firstBuyersSeen while fewer), how many still hold it. */
  firstBuyersHolding?: number | null;
  firstBuyersSeen?: number | null;
  /**
   * Of those first buyers, how many hold 0.1% of the supply or more: the "First buyers holding"
   * shown on the card, the token view and the share images (user decision 2026-10-16). Null on
   * scans before then.
   */
  firstBuyersHoldingCut?: number | null;
  /** Whether the dev still holds the token; null when unknown. */
  devHolding?: boolean | null;
  ageMinutes: number | null;
  graduated: boolean | null;
  /** The token's composite score (0-100) at this scan; null on a model card's stand-in snapshot. */
  score: number | null;
  /** Trading volume over the last 5 minutes and hour, as the scan saw it. */
  volume5mUsd?: number | null;
  volume1hUsd?: number | null;
  /**
   * The safety screen's verdict on this scan and, when it failed, why (core's rugScreen.ts). Absent
   * from a lookup's stand-in reading before its first scan lands.
   */
  rugScreenPassed?: boolean;
  rugScreenReasons?: string[];
  /** What the screen read off the contract: null when not read. */
  mintAuthorityActive?: boolean | null;
  freezeAuthorityActive?: boolean | null;
  lpBurned?: boolean | null;
  isMayhemMode?: boolean | null;
}

/** A scan's safety verdict and its time: all GET /tokens/:mint?reading=1 sends of most scans. */
export type ScanVerdict = Pick<Snapshot, "takenAt" | "rugScreenPassed">;

export type OutcomeStatus = "watching" | "won" | "missed" | "disqualified" | "unknown";

export interface Outcome {
  status: OutcomeStatus;
  hit2x: boolean;
  hitGoal: boolean | null;
  /** Reached 10x within an hour, before the stop; null until known (absent from older API builds). */
  hitTenX?: boolean | null;
  peak1hReturnPct: number | null;
  maxDrawdown1hPct: number | null;
  /** The run peak: winners stay watched for a day to see how high they go. */
  peak24hReturnPct: number | null;
  /** Minutes from the alert to the run peak (older API builds omit it). */
  runPeakMinutes?: number | null;
  finalized: boolean;
  minutesLeft: number | null;
  /**
   * Present when the verdict is graded on the fill target (the API's WIN_TARGET_RULE=fill30): the
   * window the card counts down, the stop, the fill the 2x is measured from and, once the trade
   * is out, its return after costs. Absent on the classic rule and from older API builds.
   */
  target?: {
    rule: string;
    windowMinutes: number;
    stopPct: number;
    fillPriceUsd: number | null;
    returnPct: number | null;
  };
}

export interface AdminAiReview {
  mode: string;
  decision: string | null;
  probability2x: number | null;
  probability4x: number | null;
  reasoning: string | null;
  risks: string[];
  error: string | null;
}

export interface CuratedMeta {
  alertId: string;
  source: string;
  /** The contestant whose call this is, and its display name (null on pre-contest rows). */
  model?: string | null;
  modelName?: string | null;
  confidence: number;
  /** "high" when the model's recent alerts ranked like this one 2x'd at least 35% of the time, "standard" otherwise; null on rules calls and older rows. */
  tier?: string | null;
  /** The 2x rate of recent out-of-sample calls ranked like this one, in percent, at emission (the FDSA desk's input). */
  calibratedPct?: number | null;
  /** The rate the card quotes: calibratedPct from 35% up, else the model's pooled rate over its recent alerts; null when unmeasured (absent from older API builds). */
  shownPct?: number | null;
  reasons: string[];
  alertedAt: string;
  /** Null when the call has no grading row (pruned, or not written yet). */
  outcome: Outcome | null;
  /** The call's Peak, which only rises: its run peak or its market-cap high since (absent from older API builds). */
  peakPct?: number | null;
  /** That Peak as a market cap, null until it traded above the call (absent from older API builds). */
  peakMcapUsd?: number | null;
  /** When that Peak came; null when unknown (absent from older API builds). */
  peakAt?: string | null;
  /** The Narrative seat's later view of the call, once the deep read decided; null until then. */
  narrative?: { verdict: "agrees" | "warns"; at: string } | null;
  aiReview?: AdminAiReview;
  /** On the combined feed: every model that called this token, first call first. */
  calledBy?: ModelCall[];
}

export interface ModelCall {
  model: string | null;
  modelName: string | null;
  confidence: number;
  tier?: string | null;
  calibratedPct?: number | null;
  shownPct?: number | null;
  alertedAt: string;
  /** The call's stored anchor cap. Absent from older API builds. */
  mcapUsd?: number | null;
}

/** GET /live/market: current market data for the tokens on screen, seconds old. */
export interface LiveMarket {
  at: string;
  /** source "curve": priced from the coin's Pump.fun bonding curve, to the block (else DexScreener). */
  tokens: { id: string; marketCapUsd: number; priceUsd: number | null; at: string; source?: "curve" }[];
}

/** One tracked token the feed's search window found (GET /tokens/search). */
export interface TokenSearchHit {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  marketCapUsd: number | null;
  marketCapAt: string | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  holderCount: number | null;
  graduated: boolean | null;
  /** When the coin launched, else when the scanner first saw it. */
  launchedAt: string;
  /** This reader's filters' newest alert on it. */
  yourAlertAt: string | null;
  modelCalls: number;
  lastCallAt: string | null;
  /** The best 1h run, in percent, any model's call on it saw. */
  bestCallPeakPct: number | null;
  /** The coin its pair trades against: wrapped SOL for nearly every launch. */
  quoteMint: string | null;
  quoteSymbol: string | null;
  /** Where its creator fee goes (TokenSage's read); null when unread. */
  feeDestination: string | null;
}

export interface TokenSearchAnswer {
  hits: TokenSearchHit[];
  /** More tokens held the text than came back: a longer search narrows it. */
  truncated: boolean;
}

/** A token TrenchScanner doesn't track, from the search window's outside search (GET /utilities/search). */
export interface ExternalSearchHit extends TokenSearchHit {
  /** Why opening it costs nothing for this reader, or null when it is a paid coin lookup. */
  free: "tracked" | "traded" | "own" | "open" | null;
}

export interface ExternalSearchAnswer {
  hits: ExternalSearchHit[];
  /** A coin lookup's price in Burn Credits. */
  cost: number;
  balance: number | null;
  /** A subscriber's free daily credits left; null without a subscription. */
  freeLeft: number | null;
}

/** One feed card - a filter match or a curated alert, which the API serializes alike. */
export interface Card {
  id: string;
  /** "stream": a token on the Stream (GET /launches) - no filter caught it and no model called it. */
  kind: "match" | "curated" | "stream";
  /**
   * A Stream card from the Graduated list: its time and market cap are its first pass after
   * graduating, and `firstPass` is when it first passed the screen in the band (absent from API
   * builds before 2026-10-19).
   */
  streamEntry?: "graduated";
  firstPass?: { at: string; mcapUsd: number | null } | null;
  tokenId: string;
  matchedAt: string;
  score: number;
  peakReturnPct: number | null;
  /**
   * A filter alert priced from a fresh quote: the market cap it was priced at, which `snapshot`
   * already shows and its Peak counts from. Null (or absent) on one priced from the snapshot.
   */
  alertMcapUsd?: number | null;
  token: Token;
  snapshot: Snapshot;
  latestSnapshot: Snapshot | null;
  currentMarketCapUsd: number | null;
  /** When currentMarketCapUsd was read (absent from API builds before the live tick). */
  currentMarketCapAt?: string | null;
  /**
   * Set by the live tick (hooks.ts useLiveMarketCaps) when "Now" was priced from the coin's bonding
   * curve, to the block, rather than DexScreener's 45-60 s late figure. Never sent by the feed.
   */
  currentMarketCapSource?: "curve";
  /** color and icon: the filter's own card style (absent from older API builds; null: Customize's). */
  filter: { id: string; name: string; color?: string | null; icon?: FilterIconId | null } | null;
  curated: CuratedMeta | null;
  /**
   * A filter alert's outcome from its open grading row, so a 2x shows the moment it lands (API
   * builds before it only send the columns below, written when the window closes).
   */
  outcome?: Outcome | null;
  // Match-only outcome columns.
  hit2xIn1h?: boolean | null;
  hit4xIn1h?: boolean | null;
  hit10xIn1h?: boolean | null;
  disqualified?: boolean | null;
}

/** GET /launches: the Stream - new tokens that passed the safety screen inside the band, newest first. */
export interface LaunchPage {
  launches: Card[];
  /** The page answered (older APIs: none, and one page only). */
  page?: number;
  /** Whether an older page has anything on it. */
  hasMore?: boolean;
}

export interface CuratedPage {
  alerts: Card[];
  page: number;
  pageSize: number;
  totalCount: number;
  /** Whose calls these are. */
  model: { id: string; name: string; isDefault: boolean };
}

/** GET /matches/stats: how the coins this reader's own feed alerted on did over the window. */
export interface FeedStats {
  hours: number;
  alerts: number;
  fromFilter: number;
  fromModels: number;
  graded: number;
  pending: number;
  hit2x: number;
  hit2xPct: number | null;
  goalGraded: number;
  hit4x: number;
  hit4xPct: number | null;
  /** The 10x-within-an-hour tier (absent from older API builds). */
  tenXGraded?: number;
  hit10x?: number;
  hit10xPct?: number | null;
  best: { tokenId: string; symbol: string | null; peakPct: number } | null;
  medianPeakPct: number | null;
  showModelAlerts: boolean;
  /** Every card was caught by both a followed model and an active filter (absent from older API builds). */
  bothOnly?: boolean;
  truncated: boolean;
}

/** GET /matches/returns: the average exit-plan return of the reader's feed over 1h, 6h, 24h and 7d. */
export interface FeedReturns {
  windows: {
    hours: number;
    alerts: number;
    /** Alerts with a return: landed, or `open` (the trailing share priced at the latest reading). */
    settled: number;
    /** Of `settled`, the ones still open; absent from older API builds. */
    open?: number;
    avgReturnPct: number | null;
    profitable: number;
    bucketMinutes: number;
    buckets: { at: string; settled: number; open?: number; avgReturnPct: number | null }[];
  }[];
  /** The week's three biggest runs (the cards' Peak), one per token, best first (absent from older API builds). */
  top?: {
    tokenId: string;
    symbol: string | null;
    name: string | null;
    mintAddress: string;
    at: string;
    /** The card's Peak: the highest the token went above its alert price, in percent. */
    peakPct: number;
    /** The call's return under the exit plan, in percent; null before it has one (absent from older API builds). */
    returnPct?: number | null;
    /** returnPct is the still-held share at the latest reading, not the final return. */
    open?: boolean;
    /** What alerted it (absent from older API builds; null when the filter has been deleted). */
    source?: { kind: "filter" | "model"; name: string } | null;
  }[];
  /** The same, from the followed models' calls alone and the reader's own filters' alerts alone (absent from older API builds). */
  topBySource?: { model: NonNullable<FeedReturns["top"]>; filter: NonNullable<FeedReturns["top"]> };
  showModelAlerts: boolean;
  bothOnly?: boolean;
  truncated: boolean;
}

export interface MatchPage {
  matches: Card[];
  page: number;
  pageSize: number;
  totalCount: number;
  /** Whether an older page has anything on it (the combined feed pages on this, not totalCount). */
  hasMore?: boolean;
}

export interface CuratedStats {
  /** When the server computed this answer (SharedCache); absent from older API builds. Shown as "as of". */
  computedAt?: string;
  curator: { active: string; phase: string; modelTrainedAt: string | null };
  training: { finalizedSamples: number; samples7d: number; winners: number; baseWinRatePct: number | null };
  feed: {
    alertsTotal: number;
    alerts7d: number;
    pace: { targetPerHour: number; alerts24h: number; actualPerHour24h: number };
    graded: number;
    wins: number;
    hitRatePct: number | null;
    goalHits: number;
    goalRatePct: number | null;
    tenXHits?: number;
    tenXGraded?: number;
    tenXRatePct?: number | null;
    bestPeak24hReturnPct: number | null;
  };
  /** Absent from older API builds mid-deploy, null when the reading failed. */
  market?: MarketWeather | null;
}

/** How often launches are doubling now against the last week. Informational; gates nothing. */
export interface MarketWeather {
  condition: "hot" | "normal" | "cold" | "unknown";
  recentHours: number;
  recentGraded: number;
  recentWins: number;
  recentRatePct: number | null;
  trailingDays: number;
  trailingGraded: number;
  trailingWins: number;
  trailingRatePct: number | null;
  ratio: number | null;
}

export interface GradedRates {
  calls: number;
  graded: number;
  won2x: number;
  won4x: number;
  doubledAfterStop: number;
  pending: number;
  hitRate2xPct: number | null;
  hitRate4xPct: number | null;
  /** 10x within an hour (absent from older API builds and from sources that don't read it). */
  won10x?: number;
  /** Calls whose 10x tier has settled - the 10x rate's denominator. */
  tenXGraded?: number;
  hitRate10xPct?: number | null;
  /** Average / total simulated return under the fixed exit plan, in percent (absent from older API builds). */
  avgSimReturnPct?: number | null;
  totalSimReturnPct?: number | null;
  simCalls?: number;
  verdict: "meets-targets" | "below-targets" | "insufficient-data";
}

export interface CurvePoint {
  minProbability: number;
  alerts: number;
  winRatePct: number;
  goalRatePct: number;
}

export interface Calibration {
  threshold: number | null;
  meetsTargets?: boolean;
  support: number;
  winRatePct: number | null;
  goalRatePct: number | null;
}

/**
 * A run's exam figures as the tables show them: the held-out exam record (each part graded at a
 * cutoff set on the others) when the run stored one, else the cutoff search's own best slice,
 * which reads high because it was picked on those same calls.
 */
export function runExamRates(run: Pick<ModelRun, "exam" | "precisionCalibration">): {
  calls: number | null;
  winRatePct: number | null;
  goalRatePct: number | null;
  /** False when the figures are the in-sample fallback (no held-out exam stored on the run). */
  heldOut: boolean;
} {
  const exam = run.exam;
  if (exam && exam.graded > 0) {
    return {
      calls: exam.graded,
      winRatePct: (exam.wins / exam.graded) * 100,
      goalRatePct: (exam.goals / exam.graded) * 100,
      heldOut: true,
    };
  }
  const c = run.precisionCalibration;
  return {
    calls: c?.support ?? null,
    winRatePct: c?.winRatePct ?? null,
    goalRatePct: c?.goalRatePct ?? null,
    heldOut: false,
  };
}

/** How a run's exam figure is labelled when it is the in-sample fallback. */
export const IN_SAMPLE_LABEL = "in-sample (no held-out exam)";

export interface ModelRun {
  id: string;
  contestant: string | null;
  contestantName: string | null;
  createdAt: string;
  kind: string;
  learner: "logistic" | "gbdt" | "forest";
  status: string;
  trainingRows: number;
  trainingFrom: string;
  trainingTo: string;
  activatedAt: string | null;
  verdict: { promote: boolean; reason: string } | null;
  familyComparison: {
    learner: "logistic" | "gbdt" | "forest";
    verdict: { promote: boolean; reason: string };
    precisionCalibration: Calibration;
  }[];
  precisionCalibration: Calibration | null;
  /** The exam graded at cutoffs set on other parts of it (absent on older runs). */
  exam?: { graded: number; wins: number; goals: number } | null;
  precisionCurve: CurvePoint[];
  heuristicCalibration: Calibration | null;
  heuristicPrecisionCurve: CurvePoint[];
  folds: {
    testFrom: string;
    testTo: string;
    testRows: number;
    baseWinRatePct: number;
    model: { emitted: number; precisionPct: number | null; goalPrecisionPct: number | null };
    heuristic: { emitted: number; precisionPct: number | null; goalPrecisionPct: number | null };
  }[];
}

/** GET .../models/:id/weights: what one model leans on and where its cutoff sits (modelExplain.ts). */
export interface ModelWeights {
  model: string;
  builtAt: string;
  role: string;
  kind: string | null;
  /** Decision moments per hour over the last 24 hours that this model decides on. */
  momentsPerHour: number;
  cutoff: {
    /** Share of decision moments its cutoff calls, in percent. */
    callsTopPct: number | null;
    fromExam: boolean;
    examWinRatePct: number | null;
    examCalls: number | null;
    meetsTargets: boolean | null;
    highTopPct: number | null;
    sampleCallsPct: number | null;
  };
  callsPerHour24h: number;
  /** True for non-admins: the inputs, members and rule below are left out (admins only). */
  recipeHidden?: boolean;
  /** Learners: their top inputs by share of the score's total push over recent moments. */
  inputs:
    | {
        feature: string;
        label: string;
        sharePct: number;
        direction: 1 | -1 | null;
        /** Mean push (log-odds) on the moments it called; null without any. */
        onCalls: number | null;
      }[]
    | null;
  inputSample: { rows: number; calls: number } | null;
  /** Combiners: each member, its weight (consensus) or how often it backed the call. */
  members:
    | {
        contestant: string;
        name: string;
        callsTopPct: number | null;
        weightPct: number | null;
        direction: 1 | -1 | null;
        backingPct: number | null;
      }[]
    | null;
  otherSignals: { label: string; weightPct: number; direction: 1 | -1 }[] | null;
  rule: string | null;
}

/** GET .../models/:id/runs: one model's training runs, newest first. */
export interface ModelRunHistory {
  contestant: string;
  runs: ModelRun[];
}

export interface AiReviewRow {
  id: string;
  createdAt: string;
  mode: string;
  decision: "buy" | "no_buy" | "error";
  probability2x: number | null;
  probability4x: number | null;
  anchorMcapUsd: number;
  alerted: boolean;
  token: { mintAddress: string; symbol: string | null; name: string | null; imageUrl: string | null };
  outcome: "pending" | "won" | "won4x" | "won10x" | "missed" | "stopped" | "unknown";
  reasoning?: string | null;
  risks?: string[];
  error?: string | null;
}

/** A playbook's (or a replay's) record - curation/aiJudge.ts JudgeRecordSummary. */
export interface JudgeRecordSummary {
  reviewed: number;
  buys: number;
  buyWinRatePct: number | null;
  buyGoalRatePct: number | null;
  baseWinRatePct: number | null;
  baseGoalRatePct: number | null;
  liftPts: number | null;
  missedWinnersPct: number | null;
  brier: number | null;
  curatorBrier: number | null;
  score: number | null;
}

export interface AiJudgeState {
  playbooks: {
    id: string;
    version: number;
    status: "active" | "candidate" | "retired" | "rejected";
    createdAt: string;
    decidedAt: string | null;
    metrics: JudgeRecordSummary | null;
    text?: string;
    rationale?: string | null;
  }[];
  replays: {
    id: string;
    purpose: "baseline" | "evolution";
    status: "submitted" | "scored" | "failed";
    createdAt: string;
    scoredAt: string | null;
    requestCount: number;
    playbookVersions: (number | null)[];
    error?: string | null;
  }[];
  blend: {
    createdAt: string;
    usable: boolean;
    metrics: {
      rows: number;
      brierBlend: number | null;
      brierCurator: number | null;
      brierAi: number | null;
      baseWinRatePct: number | null;
      keptRows: number;
      keptWinRatePct: number | null;
      keptGoalRatePct: number | null;
      reason: string;
    };
  } | null;
}

export interface LearningRates {
  calls: number;
  graded: number;
  won2x: number;
  won4x: number;
  doubledAfterStop: number;
  rate2xPct: number | null;
  rate4xPct: number | null;
  /** 10x within an hour over the calls whose tier has settled (absent from older API builds). */
  won10x?: number;
  tenXGraded?: number;
  rate10xPct?: number | null;
  /** Calls with a simulated return, their sum in percent, and the average (absent from older API builds). */
  simCalls?: number;
  sumSimReturnPct?: number;
  avgReturnPct?: number | null;
  /** The day's runners, how many of them these calls caught, and the share (absent from older API builds). */
  runners?: number;
  caught?: number;
  catchPct?: number | null;
}

export interface LearningDay {
  /** UTC calendar day, YYYY-MM-DD. */
  day: string;
  /** The cycle decision moments the models saw that day (graded "event" training rows; the fast path's "entry" rows are not in it). */
  market: LearningRates;
  /** Every model's calls that day, pooled. */
  feed: LearningRates;
  /** feed 2x rate / market 2x rate; null when either side is too thin. */
  lift2x: number | null;
  lift4x: number | null;
  lift10x?: number | null;
}

export interface LearningRunModel {
  contestant: string;
  name: string | null;
  calls: number;
  wins: number;
  goals: number;
  tenX?: number | null;
  rate2xPct: number | null;
  rate4xPct: number | null;
  rate10xPct?: number | null;
  lift2x: number | null;
  score: number | null;
}

export interface LearningRun {
  at: string;
  trainingRows: number;
  historyDays: number;
  exam: { decisionRows: number; decisionWins: number; baseRate2xPct: number | null };
  models: LearningRunModel[];
  best: LearningRunModel | null;
}

export interface LearningSpan {
  from: string;
  to: string;
  feed: LearningRates;
  market: LearningRates;
  lift2x: number | null;
}

export interface LearningTrend {
  recent: LearningSpan;
  prior: LearningSpan | null;
  verdict: "improving" | "flat" | "worsening" | "too-early";
  reason: string;
}

/** One model's day: its own calls and their lift over that day's market (LearningDay.market). */
export interface LearningModelDay {
  day: string;
  rates: LearningRates;
  lift2x: number | null;
}

/** One model's learning curve against the same market, and its own trend verdict. */
export interface LearningModel {
  /** The contestant id: the seat, as on the leaderboard. */
  model: string;
  name: string | null;
  /** Only the days it called on, oldest first. */
  days: LearningModelDay[];
  trend: LearningTrend | null;
}

/** Day-over-day: the feed's edge over the market, and each training run's exam against its base rate. */
export interface LearningCurve {
  window: { since: string; until: string };
  /** The zone whose calendar days `days` are; absent (UTC) from older API builds. */
  timeZone?: string;
  /** When the server computed it (/insights/learning only). */
  computedAt?: string;
  days: LearningDay[];
  /** Each model's own curve; absent from an API older than the per-model view. */
  models?: LearningModel[];
  runs: LearningRun[];
  trend: LearningTrend | null;
  minGradedForLift: number;
  trendSpanDays: number;
  note: string;
}

export interface ModelInsights {
  /** When the server computed this answer (SharedCache); absent from older API builds. Shown as "as of". */
  computedAt?: string;
  window: { days: number };
  targets: { hitRate2xPct: number; hitRate4xPct: number };
  rules: { win: string; goal: string; fill: string };
  minGradedForVerdict: number;
  curator: {
    active: string;
    phase: "model-live" | "heuristic-live";
    aiReviewMode: "off" | "shadow" | "gate";
    aiReviewMinGradedBuys: number;
    targetPerHour: number;
  };
  importance: {
    modelId: string;
    learner: "logistic" | "gbdt" | "forest";
    threshold: number;
    features: { feature: string; label: string; sharePct: number; direction: 1 | -1 | null }[];
  } | null;
  runs: ModelRun[];
  learning: LearningCurve;
  curatedAlerts: {
    total: GradedRates;
    bySource: (GradedRates & { source: string })[];
    byModel: (GradedRates & { model: string })[];
    byTier?: (GradedRates & { tier: string })[];
    /** The A-grade tier in shadow (core curation/aGrade.ts). */
    aGrade?: GradedRates & { rule: string };
  };
  shadowEmissions: { total: GradedRates; bySource: (GradedRates & { source: string })[] };
  curatorConfidenceBands: (GradedRates & { side: "heuristic" | "model"; band: number })[];
  aiReviewer: {
    /** What the reviewer runs as: AI_REVIEW_MODE under the Admin switch ("off" while it is off). */
    mode: string;
    /** AI_REVIEW_MODE alone. Absent from older API builds. */
    configuredMode?: string;
    /** The Admin AI reviewer switch. Absent from older API builds. */
    switch?: "off" | "admins" | "live";
    buys: GradedRates;
    allReviewed: GradedRates;
    /** Its buys' 2x rate minus its passes' (no-buys), in points, one review per coin. */
    liftPts: number | null;
    /** The lift's 95% interval, in points (absent from older API builds). The gate opens only above 0. */
    liftLowPts?: number | null;
    liftHighPts?: number | null;
    /** Mean squared error of its 2x odds (0.25 = a coin flip), and of the default model's own. */
    brier: number | null;
    curatorBrier: number | null;
    byDecision: (GradedRates & { mode: string; decision: string })[];
    probability2xBands: (GradedRates & { band: number })[];
  };
  aiJudge: AiJudgeState;
  samples: {
    byKind: (GradedRates & { kind: string })[];
    /** When the newest training sample was banked (null = none in a week), and how many landed in the last hour. */
    newestAnchorAt?: string | null;
    lastHourRows?: number;
  };
  /** Per-feature null rates and decile lifts from the newest training run, or null before one. */
  featureHealth?: FeatureHealthReport | null;
  /** How far clean winners ran after the call: the feed's calls ("curated") and the training samples. */
  winnerRuns?: WinnerRuns[];
  /** Inputs the newest run held back as too new (or lately dead) to train on. */
  heldFeatures?: { feature: string; label: string; referencePct: number; recentPct: number }[];
  /** True for non-admins: importance and signal health are withheld, so their panels are left out. */
  recipeHidden?: boolean;
  recentAiReviews: AiReviewRow[];
}

export interface FilterInput {
  name: string;
  mcapMin: number;
  mcapMax: number;
  minVolumeMcapRatio: number | null;
  minHolderGrowthPct: number | null;
  maxTop10HolderPct: number | null;
  maxLargestHolderPct: number | null;
  maxDevWalletPct: number | null;
  maxRiskScore: number | null;
  excludeCriticalRiskFlags: boolean;
  minTokenAgeMinutes: number | null;
  maxTokenAgeMinutes: number | null;
  narrativeKeywords: string[];
  minScore: number | null;
  maxFreshTop10WalletPct: number | null;
  maxEmptyTop10WalletPct: number | null;
  maxSniperTop10WalletPct: number | null;
  maxSniperTopHolderCount: number | null;
  maxBlockZeroHeldPct: number | null;
  maxLinkedWalletPct: number | null;
  maxLinkedWalletCount: number | null;
  maxFlaggedBuySol: number | null;
  minCexFundedCount: number | null;
  maxCexFundedCount: number | null;
  maxSameTimeFundedPct: number | null;
  maxSameTimeFundedCount: number | null;
  maxLinkedCreatorPct: number | null;
  maxKolBundledPct: number | null;
  maxBundledSupplyPct: number | null;
  maxTransferredSupplyPct: number | null;
  minLiveHolderCount: number | null;
  minFirstBuyersHolding: number | null;
  maxFirstBuyersHolding: number | null;
  /** Only coins from these launchpads ("pumpfun", "stonks"); empty means any. */
  launchpads: string[];
  /** TokenSage narrative criteria; every one fails closed until the coin has a read. */
  narrativeCategories: string[];
  excludeNarrativeCategories: string[];
  excludeCopycats: boolean;
  excludeNarrativeRedFlags: boolean;
  excludeUnrelatedX: boolean;
  requireTrendMatch: boolean;
  excludeLateCopies: boolean;
  /** Its feed cards' color (#rrggbb) and icon; null keeps the Customize look. Not criteria. */
  color: string | null;
  icon: FilterIconId | null;
  isActive: boolean;
  /** Listed on the public filter leaderboard (off by default). */
  shareOnLeaderboard: boolean;
}

/** One side of a filter preview (core's filters/preview.ts): each coin once, at its first counted moment. */
export interface FilterPreviewTally {
  tokens: number;
  graded: number;
  won2x: number;
  won4x: number;
  won10x: number;
  tenXGraded: number;
}

/** POST /filters/preview: what a draft would have caught over the last day or week. */
export interface FilterPreview {
  hours: number;
  since: string;
  caught: FilterPreviewTally;
  /** Every coin in the draft's market-cap range over the window. */
  market: FilterPreviewTally;
  /** Criteria the replay can't read from a stored moment, skipped. */
  unchecked: string[];
  truncated: boolean;
}

export interface Filter extends FilterInput {
  id: string;
  createdAt: string;
  /** When the matching criteria last changed: the leaderboard record starts here. */
  criteriaChangedAt: string;
  trackRecord: { graded: number; won2x: number; won4x: number; won10x?: number; tenXGraded?: number } | null;
}

/** The fields that decide what a filter matches: what "Copy" copies. */
export type FilterCriteria = Omit<FilterInput, "name" | "color" | "icon" | "isActive" | "shareOnLeaderboard">;

/** The icons a filter's cards can carry (apps/api/src/routes/filters.ts FILTER_ICONS). */
export type FilterIconId =
  "target" | "flame" | "bolt" | "rocket" | "star" | "gem" | "crown" | "shield" | "trophy" | "radar";

export interface FilterBoardEntry {
  /** The filter's id, or "<filter id>-vN" for an earlier version of its settings. */
  id: string;
  name: string;
  /** Which version of the filter's settings this record is (absent from older API builds). */
  version?: number;
  /** The filter's current version: above `version` on an earlier version's entry. */
  latestVersion?: number;
  /** An earlier version, frozen: its owner has since changed the settings. */
  superseded?: boolean;
  /** Short tag from the filter id, to tell apart filters with the same name. */
  tag: string;
  rank: number | null;
  score: number | null;
  band: ScoreBand | null;
  graded: number;
  won2x: number;
  won4x: number;
  /** 10x within an hour (absent from older API builds). */
  won10x?: number;
  winRatePct: number | null;
  /** The same alerts on the rule the pages report, when that is not the classic one; null with none graded. */
  reported?: { graded: number; wins: number; hitRatePct: number; returnPct: number } | null;
  goalRatePct: number | null;
  tenXRatePct?: number | null;
  proven2xPct: number | null;
  proven4xPct: number | null;
  /** Average run size per graded alert, in doublings: 2 = calls ran to 4x on average. */
  avgRunDoublings: number | null;
  provenRunDoublings: number | null;
  /**
   * Of the runners since its record starts, how many it alerted on at a winning moment (absent
   * from older API builds).
   */
  catch?: LiveCatch;
  recordSince: string;
  isActive: boolean;
  /** Its owner deleted it; kept on the board for its record (absent from older API builds). */
  retired?: boolean;
  criteria: FilterCriteria;
  mine: boolean;
}

export interface FilterBoard {
  generatedAt: string;
  windowDays: number;
  minGradedToRank: number;
  targets: { hitRate2xPct: number; hitRate4xPct: number; runDoublings: number; tenXPct?: number };
  /** Points per scored part, scaled to 100 (absent from older API builds). */
  points?: { winRate: number; goalRate: number; tenXRate: number; runSize: number };
  ranked: FilterBoardEntry[];
  warmingUp: FilterBoardEntry[];
  sharedCount: number;
}

export interface AppConfig {
  mcapFilterMin: number;
  mcapFilterMax: number;
  scanBandMin: number;
  scanBandMax: number;
  /** TokenSage's top-level themes, for the narrative criteria (absent from older API builds). */
  narrativeCategories?: { id: string; label: string }[];
}

export interface WorkerHealth {
  jobs: {
    job: string;
    lastRunAt: string;
    lastSuccessAt: string | null;
    lastError: string | null;
    stale: boolean;
    /** How long after lastRunAt the job reads as stale (absent from older API builds). */
    staleAfterMs?: number;
    /** Running, but no run has succeeded within staleAfterMs (absent from older API builds). */
    failing?: boolean;
    hung: boolean;
  }[];
  /** When each stage of the alert path last produced something (absent from older API builds). */
  pipeline?: {
    lastAlertAt: string | null;
    lastPreCheckPassAt: string | null;
    lastTokenSageAt: string | null;
    lastDecisionAt: string | null;
  };
}

// ---- The curator contest (/curated/models) ----

export interface RecordSummary {
  calls: number;
  graded: number;
  winRatePct: number | null;
  goalRatePct: number | null;
  /** The 2x / 4x rate this record proves (after the score's prior misses), in percent. Absent from older API builds. */
  proven2xPct?: number | null;
  proven4xPct?: number | null;
  /** Share of graded calls that reached 10x within an hour; null when not tracked (absent from older API builds). */
  tenXRatePct?: number | null;
  /** Average doublings per graded call: a 2x is 1, a 4x is 2, a miss 0. */
  avgReturnDoublings: number | null;
  /**
   * Simulated return under the fixed exit plan (Leaderboard.exitPlan): calls with a number, the
   * average per call and the total, in percent of a stake. Absent from older API builds.
   */
  simCalls?: number;
  avgSimReturnPct?: number | null;
  totalSimReturnPct?: number | null;
  /**
   * The same calls on the exit model, each bought at its own alert (#tradingmodels): calls priced
   * and their average net return. What Profit shows (owner decisions 2026-12-09, display only).
   * Absent from older API builds.
   */
  exitPriced?: number;
  avgExitReturnPct?: number | null;
  score: number | null;
}

export type ScoreBandId = "on-target" | "closing-in" | "getting-there" | "far-off";

export interface ScoreBand {
  id: ScoreBandId;
  /** Scores at or above this are in the band. */
  min: number;
  label: string;
  meaning: string;
}

/** How a score was earned: the proven rates, the points they made, and the evidence behind them. */
/** Runners seen live and how many were called at a winning moment. */
export interface LiveCatch {
  runners: number;
  caught: number;
  pct: number | null;
}

/** A reader's models and filters scored together (Leaderboard.feedCatch). */
export interface FeedCatch extends LiveCatch {
  since: string | null;
  models: { count: number; caught: number };
  /** `only`: runners the filters caught that no model did. */
  filters: { count: number; caught: number; only: number };
  /** Only alerts both caught: `caught` counts runners a model AND a filter caught (absent from older API builds). */
  bothOnly?: boolean;
}

/** A mix of models scored together: a runner counts as caught when any of them called it. */
export interface MixCoverage extends LiveCatch {
  /** The models in the mix, as selectedModels. */
  models: string[];
  /** The earliest start among them: the runners counted are those since. Null with none. */
  since: string | null;
  /** Per model in the mix: the runners it caught, and how many of those no other model in the mix did. */
  members: { id: string; caught: number; only: number }[];
  /**
   * Models worth adding, best first: seasoned, beating the market's 2x rate and making money on
   * average, that would raise the share; ranked by runners added per call. Each with the share
   * and catches with it added and the record behind the pick.
   */
  additions: {
    id: string;
    caught: number;
    runners: number;
    pct: number;
    /** Runners it catches that the mix doesn't (absent from older API builds). */
    adds?: number;
    addsPerCall?: number;
    calls?: number;
    winRatePct?: number | null;
    lift?: number | null;
    avgReturnPct?: number | null;
  }[];
}

export interface ScoreBasis {
  points2x: number;
  points4x: number;
  /** Points from the 10x-within-an-hour rate (absent from older API builds). */
  points10x?: number;
  proven10xPct?: number;
  /** Points from run size (absent from an API that predates it). */
  pointsRun?: number;
  proven2xPct: number;
  proven4xPct: number;
  /** The run size proven, in doublings per call. */
  provenRunDoublings?: number;
  /** Points from catching runners; null when the record doesn't track them (absent from older API builds). */
  pointsCatch?: number | null;
  provenCatchPct?: number | null;
  /** Points from the average return under the exit plan; null when the record doesn't track it (absent from older API builds). */
  pointsReturn?: number | null;
  provenReturnPct?: number | null;
  /** Calls' worth of evidence: graded live calls plus the backtest's share. */
  evidenceCalls: number;
  backtestCalls: number;
  liveCalls: number;
}

export type ContestantRole =
  "rules" | "learner" | "stacked" | "blend" | "agreement" | "topslice" | "narrative";

export interface WinnerRuns {
  population: "curated" | "samples" | string;
  winners: number;
  /** Winners whose run watch has ended (the rest are still being watched). */
  finished: number;
  medianPeakMultiple: number | null;
  bestPeakMultiple: number | null;
  reached4xPct: number | null;
  reached10xPct: number | null;
  medianMinutesToPeak: number | null;
}

export interface FeatureHealthReport {
  rows: number;
  /** Rows of the newest day the recent null rates were measured on. Absent on older runs. */
  recentRows?: number;
  baseWinRatePct: number;
  features: {
    feature: string;
    label: string;
    /** Missing over the whole exam span (the training window). */
    nullRatePct: number;
    /** Missing over its newest day; null with too few rows, absent on older runs. */
    recentNullRatePct?: number | null;
    /** Recorded but read by no model (a dead feed, a repeat, no signal). Absent on older runs. */
    retired?: boolean;
    topDecileLift: number | null;
    bottomDecileLift: number | null;
    present: number;
  }[];
}

/** A model in plain words (core modelProfile): what the model window draws. */
export interface ModelProfile {
  goal: "2x" | "4x" | "10x" | "return" | "safe" | "moonshot" | "catch" | "team" | "rules";
  goalText: string;
  reads: string;
  decides: string;
  method:
    | "formula"
    | "trees"
    | "deep-trees"
    | "forest"
    | "two-step"
    | "regression"
    | "scales"
    | "team"
    | "rules"
    | "story";
  waitsFor: string | null;
  /** The share of decision moments its cutoff aims to call, in percent. */
  aimsToCallPct: number | null;
  /** Older rows count half after this many days; null for seats that don't train on rows. */
  memoryDays: number | null;
}

export interface LeaderboardEntry {
  rank: number;
  id: string;
  name: string;
  description: string;
  /** The same in plain words. Absent from older API builds. */
  summary?: string;
  /** What it aims for, reads and does, for the model window's picture. Absent from older API builds. */
  profile?: ModelProfile;
  role: ContestantRole;
  /** In the default feed (one of the top models). */
  isDefault: boolean;
  /** The best average exit-plan return over the last 24h (absent from older API builds). */
  isBest?: boolean;
  /**
   * Its record over the last 24h, the window the top models and "best" are picked on (absent
   * from older API builds). `qualifies`: enough graded calls (and able to call) to be ranked.
   */
  last24h?: {
    graded: number;
    hitRate2xPct: number | null;
    avgReturnPct: number | null;
    /** Per alert on the exit model, what Profit shows; absent from older API builds. */
    exitReturnPct?: number | null;
    qualifies: boolean;
  } | null;
  status: "calling" | "silent" | "untrained";
  composite: {
    score: number | null;
    /** The band the score falls in; null without a score. Absent from older API builds. */
    band?: ScoreBand | null;
    liveWeight: number;
    /** Fewer graded live calls than the board's minLiveCallsToRank: shown, ranked behind the seasoned. */
    warmingUp?: boolean;
    /** How the score was earned; null without a score. Absent from older API builds. */
    basis?: ScoreBasis | null;
    live: RecordSummary;
    exam: RecordSummary;
  };
  /**
   * Its live 2x rate against the market's in the same hours: the board's order among seasoned
   * models. Null with no graded calls; absent from older API builds.
   */
  vsMarket?: { lift: number | null; marketRatePct: number | null; graded: number } | null;
  /**
   * Its live catch rate: of the tokens that ran since its start in the window, how many it called
   * at a winning moment. Null or absent from older API builds.
   */
  liveCatch?: LiveCatch | null;
  /** The score in a sentence. Absent from older API builds. */
  scoreExplained?: string;
  /** Its live record on high-conviction calls alone; null with none graded. */
  highConviction?: RecordSummary | null;
  /**
   * Its live alerts on the rule the pages report when that is not the classic one: graded, won,
   * hit rate and average return per trade after costs. Null with none graded; absent otherwise.
   */
  reported?: { graded: number; wins: number; hitRatePct: number; returnPct: number } | null;
  model: {
    id: string;
    trainedAt: string;
    trainingRows: number;
    cutoffMeetsTargets: boolean | null;
    calibrationCalls?: number;
  } | null;
  /** Evolving seats: the recipe holding the seat now (generation 0 = a founding recipe). */
  lane: { generation: number; parentName: string | null; bornAt: string } | null;
  /** Rules only: the checks it runs now. Absent from older API builds; null before a run recorded it. */
  rules?: {
    source: "hand-tuned" | "learned";
    lines: string[];
    teacherName: string | null;
    derivedAt: string | null;
    agreementPct: number | null;
    /** Checklist seats: the fast path's own table, in plain words. Absent on Rules and older API builds. */
    entryLines?: string[];
    reason: string;
  } | null;
}

export interface EvolutionEvent {
  slot: string;
  name: string;
  description: string;
  generation: number;
  parentName: string | null;
  examScore: number | null;
  bornAt: string;
  retiredAt: string | null;
  retiredReason: string | null;
}

export interface Leaderboard {
  /** When the server computed this answer (SharedCache); absent from older API builds. Shown as "as of". */
  computedAt?: string;
  window: { days: number; since: string };
  targets: { hitRate2xPct: number; hitRate4xPct: number };
  /** The random-pick baseline over the same window ("event" moments; absent from older API builds). */
  baseline?: GradedRates;
  /** Present while the pages report another rule than the classic one: its name, sentence and baseline. */
  reported?: { rule: string; win: string; baseline: GradedRates };
  /** Runners over the window and how many any model caught (absent from older API builds). */
  runners?: LiveCatch;
  /**
   * The Coverage Meter: the share of the window's runners this reader's models (selectedModels)
   * would have caught together. Absent from older API builds.
   */
  coverage?: MixCoverage;
  /**
   * The whole feed's catch: the share of the window's runners this reader's models (while model
   * alerts are on) and switched-on filters caught between them. Absent from older API builds.
   */
  feedCatch?: FeedCatch;
  scoring: {
    weights: {
      winRate: number;
      goalRate: number;
      tenXRate?: number;
      runSize?: number;
      catchRate?: number;
      returnPct?: number;
    };
    /** The 10x-within-an-hour rate target, in percent (absent from older API builds). */
    tenXTargetPct?: number;
    /** The catch-rate target, in percent (absent from older API builds). */
    catchTargetPct?: number;
    /** Average return per call that scores nothing / full points, in percent (absent from older API builds). */
    returnFloorPct?: number;
    returnTargetPct?: number;
    /** Run-size target, in doublings per call (2 = a 4x average). */
    runTargetDoublings?: number;
    /** Calls' worth the backtest counts for at most; live weighs the same at this many graded calls. */
    livePivotCalls: number;
    /** Calls counted as misses on top of every record (absent from older API builds). */
    priorCalls?: number;
    minLiveCallsToRank?: number;
    /** The score's plain-language bands, highest first (absent from older API builds). */
    bands?: ScoreBand[];
    summary: string;
  };
  /** The fixed exit plan the simulated returns follow, in a sentence (absent from older API builds). */
  exitPlan?: string;
  /** The single best performer (the champion). */
  defaultModel: string;
  /**
   * The default feed: the top models by 2x lower bound, best first (absent from
   * older API builds, where the default was defaultModel alone).
   */
  defaultModels?: string[];
  /** The best average exit-plan return over the last 24h; null when none qualify (absent from older API builds). */
  bestModel?: string | null;
  /** How defaultModels is picked (absent from older API builds). */
  /**
   * The default feed's rule. `windowHours`/`minGraded`: the 24h records' window and floor (the
   * dropdown's ranking and "best"). The rank* fields: the top `count` by 2x lower bound (absent
   * from older API builds, which ranked by score).
   */
  defaultRule?: {
    count: number;
    windowHours: number;
    minGraded: number;
    refreshMinutes: number;
    rankedBy?: "2x-lower-bound" | "composite-score";
    rankWindowHours?: number;
    rankMinGraded?: number;
    rankConfidencePct?: number;
    /** The 24h window the current slot's picks and "best" were read on (absent from older API builds). */
    window?: { since: string; until: string };
  };
  /** The first of selectedModels (the single-model feed other clients read). */
  selectedModel: string;
  /** Every model whose calls this user's combined feed shows, in roster order. */
  selectedModels: string[];
  /**
   * selectedModels pooled as one feed over the board's window: each coin once, at the first alert
   * any of them sent on it. The Coverage Meter's combined hit rates (absent from older API builds).
   */
  mix?: FeedMixRecord;
  /** True when the user hasn't picked any (their feed follows the default). */
  followsDefault: boolean;
  /** Whether model calls are mixed into the combined feed at all. */
  showModelAlerts: boolean;
  /**
   * Settings' "Only alerts both caught": the feed keeps only filter alerts a followed model also
   * called. Saved as is; it applies only while showModelAlerts is on (absent from older API builds).
   */
  bothOnly?: boolean;
  /** The user follows the best performer (absent from API builds before Settings). */
  followBest?: boolean;
  /** When and why the default (the best performer) was last chosen; null before the first pick. */
  champion?: {
    id: string;
    name: string;
    score: number | null;
    liveGraded: number;
    reason: string;
    chosenAt: string;
    minLiveGraded: number;
    margin: number;
  } | null;
  entries: LeaderboardEntry[];
  evolution: {
    challengersPerRun: number;
    minAgeHours: number;
    margin: number;
    runEveryHours: number;
    /** Hours a winning challenger waits for fresh calls before it takes the seat (0 = none). */
    probationHours?: number;
    /** The challenger waiting on probation, if any. */
    probation?: { slot: string; name: string; seatName: string; startedAt: string } | null;
    history: EvolutionEvent[];
  };
}

/** Calls and their grades over one window (/curated/models/vs-kols). */
export interface VsTiers {
  days: number;
  calls: number;
  graded: number;
  won2x: number;
  won4x: number;
  /** A share of tenXGraded, not of graded: a clean 2x still inside its hour isn't settled yet. */
  won10x: number;
  tenXGraded: number;
}

/** A top model, with one VsTiers per window. */
export interface VsRow {
  id: string;
  name: string;
  windows: VsTiers[];
}

/** A rate per tier, in percent; null with no KOL to read it from. */
export interface TierRates {
  r2x: number | null;
  r4x: number | null;
  r10x: number | null;
  /** Average simulated return per pick under the exit plan, after costs, in percent (absent from older API builds). */
  ret?: number | null;
}

/** The typical KOL over one window: the median (and mean) of the rates of KOLs with minPicks graded picks. */
export interface KolTypical {
  days: number;
  minPicks: number;
  /** KOLs that counted, and every KOL with a graded pick in the window. */
  kols: number;
  active: number;
  /** Graded picks of the KOLs that counted. */
  picks: number;
  median: TierRates;
  mean: TierRates;
}

/**
 * The Models tab's "Models vs KOLs" (/curated/models/vs-kols, /guest/models/vs-kols): the top-3
 * models' live calls beside the typical KOL's picks, graded by the same label (apps/api modelsVsKols.ts).
 */
export interface ModelsVsKols {
  windows: number[];
  models: VsRow[];
  /** One per window, in the same order. */
  kol: KolTypical[];
  /**
   * The typical KOL over each window a model's own window can show (24h, 3, 5 and 7 days), for the
   * comparison on its player card. Absent from older API builds.
   */
  kolBoard?: KolTypical[];
  rule: { topModels: number };
  computedAt: string;
}

/** One mix of models scored as a single feed, each token once (/curated/models/compare). */
export interface FeedMixRecord {
  models: string[];
  calls: number;
  graded: number;
  hitRate2xPct: number | null;
  hitRate4xPct: number | null;
  hitRate10xPct: number | null;
  /** Average simulated return per graded call under the exit plan, in percent. */
  avgReturnPct: number | null;
  /** The same calls on the exit model, each bought at its alert: average net return (Profit). */
  exitReturnPct?: number | null;
  exitPriced?: number;
  avgRunDoublings: number | null;
  /** The share of the window's runners the mix called at a winning moment. */
  catch: LiveCatch;
}

/** The top models' feed against the reader's own, over the same window (/curated/models/compare). */
export interface FeedComparison {
  days: number;
  since: string;
  best: FeedMixRecord;
  mine: FeedMixRecord;
  /** The reader's feed is the top models. */
  same: boolean;
}

// ---- Settings (/settings) ----

export type AlertSoundId = "chime" | "ping" | "bell" | "coin" | "radar";

export interface AlertPrefs {
  soundEnabled: boolean;
  sound: AlertSoundId;
  /** 0-100. */
  volume: number;
  browserNotifications: boolean;
  notifyOn: { filterMatches: boolean; modelCalls: boolean };
  /** Chaos Mode: open each new Live feed alert in a trading site's tab, desktop only (absent from older API builds: off). */
  chaosMode?: boolean;
  /** The site Chaos Mode opens; null (or absent) follows the first quick link. */
  chaosSite?: ChaosSite | null;
  /** The most tabs Chaos Mode opens in a minute, 1-60 (absent from older API builds: 10). */
  chaosPerMinute?: number;
}

/** Sites Chaos Mode can open (the API's CHAOS_SITES). */
export type ChaosSite = QuickLink | "pumpfun";

/** Card fields a user can hide (the API's CARD_FIELDS). */
export type CardField =
  | "tokenName"
  | "launchpad"
  | "time"
  | "modelPill"
  | "conviction"
  | "calibrated"
  | "result"
  | "alert"
  | "now"
  | "peak"
  | "ath"
  | "vol"
  | "score"
  | "holders"
  | "age"
  | "top10"
  | "fresh"
  | "empty"
  | "snipers"
  | "sniperTop10"
  | "blockZero"
  | "washed"
  | "cohort"
  | "linked"
  | "cexFunded"
  | "kolBundled"
  | "transferred"
  | "largest"
  | "dev"
  | "reasons"
  | "mint"
  | "links"
  | "socials"
  | "sage"
  | "fees";

/** Trading sites a card can link the token to (the API's QUICK_LINKS). */
export type QuickLink = "terminal" | "axiom" | "gmgn";
/** Kinds of labeled wallet the token chart can mark (apps/api/src/feedAppearance.ts CHART_MARK_KINDS). */
export type ChartMarkKind = "kol" | "known" | "funded" | "probable" | "dev" | "risky" | "winner" | "linked";

/** How the Live feed looks for this user (apps/api/src/feedAppearance.ts). */
export interface FeedAppearance {
  theme: "auto" | "dark" | "light";
  /** #rrggbb, or null for the theme's own color. */
  accent: string | null;
  mine: string | null;
  win: string | null;
  loss: string | null;
  density: "compact" | "cozy" | "roomy";
  /** Desktop columns; 0 fits as many as the width allows. */
  columns: number;
  cardWidth: "narrow" | "normal" | "wide";
  phoneColumns: number;
  /** Percent, 85-125. */
  textSize: number;
  corners: "square" | "rounded" | "round";
  avatar: "small" | "normal" | "large";
  /** Retired: the old colored left edge, replaced by the outline. Kept so older API builds accept saves. */
  sourceStripe: boolean;
  learningNote: boolean;
  /** Volume tiles (5m / 1h / 24h) on the cards; off by default, the score tile takes their place. */
  volume: boolean;
  /** Color the Score tile red to green against recent alerts' scores; on by default. */
  scoreColor: boolean;
  /**
   * Shade the stat tiles from tileLow through tileMid to tileHigh at the safety screen's cut; off by
   * default (absent from older API builds: off).
   */
  tileColors: boolean;
  /** Color the whole tile, not only its reading (absent from older API builds: off). */
  tileFill: boolean;
  /** The tile scale's colors, #rrggbb, or null for the theme's win, amber and loss colors. */
  tileLow: string | null;
  tileMid: string | null;
  tileHigh: string | null;
  /** The model's reasons under a model call; off by default. */
  reasons: boolean;
  /** The snipers-in-top-holders tile (field id kept from when it read the top 10); off by default. */
  sniperTop10: boolean;
  /** The Dev holding / sold tile; off by default since CEX-funded took its place (absent from older API builds: off). */
  devTile: boolean;
  /** The Largest holder tile; off by default (absent from older API builds: off). */
  largest: boolean;
  /** The KOL Bundled % tile; off by default (absent from older API builds: off). */
  kolBundled: boolean;
  /** The Transferred tile (holder-to-holder transfers); off by default (absent from older API builds: off). */
  transferred: boolean;
  /** The card footer's FEES badge; on by default (absent from older API builds: on). */
  feesBadge: boolean;
  /** The search control on each card; on by default (absent from older API builds: on). */
  cardSearch: boolean;
  /** Which default feesBadge it was saved against (appearance.ts FEES_BADGE_REV). */
  feesBadgeRev: number;
  /** Which default sniperTop10 it was saved against (appearance.ts SNIPER_TOP10_REV). */
  sniperTop10Rev: number;
  /** Which default card field list `hidden` was saved against (appearance.ts HIDDEN_REV). */
  hiddenRev: number;
  /** Bubble maps open with same-exchange ties drawn; off by default (absent from older API builds: off). */
  bubbleCexLinks: boolean;
  /** Bubble maps name the wallets that fund clusters on a label by their diamond; off by default (absent from older API builds: off). */
  bubbleFunderLabels: boolean;
  /** Bubble maps open with KOLs' probable side wallets tied to them; on by default (absent from older API builds: on). */
  bubbleSideLinks: boolean;
  /** Bubble maps open with arrows between holders that sent the coin to each other; on by default (absent from older API builds: on). */
  bubbleTransferLinks: boolean;
  /** How often an open bubble map redraws, in seconds (appearance.ts BUBBLE_REFRESH_CHOICES); 5 by default. */
  bubbleRefreshSeconds: number;
  /** Bubble maps and wallet webs show Pump.fun, FOMO and Helius names; off by default (absent from older API builds: off). */
  bubbleNameLabels: boolean;
  /** Each kind's own choice, overriding bubbleNameLabels; null follows it. Any set hides the one switch. */
  bubbleNamesPumpfun: boolean | null;
  bubbleNamesFomo: boolean | null;
  bubbleNamesHelius: boolean | null;
  /**
   * The Narrative model's "agrees" / "warns" pill on other models' cards (and the line in Telegram
   * alerts). Null follows the automatic default (GET /config/narrative-note).
   */
  narrativeNote: boolean | null;
  /**
   * The old Stream tab's switch, still saved by the API. Unused since the Stream became Scope's
   * Stream switch on the Live tab (user ask 2026-10-18).
   */
  streamTab: boolean;
  /** Hide the safety pill in the token view's header; the Safety section stays (absent from older API builds: shown). */
  hideSafetyPill: boolean;
  /** The token window's desktop layout: Pro (the terminal) or Classic (absent from older API builds: Pro). */
  tokenView: "pro" | "classic";
  /** The card outline's color before the alert resolves; null keeps the theme's neutral one. */
  outline: string | null;
  /** Graded cards are marked green on a pass and red on a fail (absent from older API builds: off). */
  outlineResult: boolean;
  /**
   * Hide Live feed alerts whose current market cap is below hideBelowMcapUsd. Display only: stats
   * and grading still count them (absent from older API builds: on).
   */
  hideBelowMcap: boolean;
  /** USD, 3k-20k in 1k steps (absent from older API builds: 6k). */
  hideBelowMcapUsd: number;
  /** Which default hideBelowMcap it was saved against (appearance.ts HIDE_BELOW_MCAP_REV). */
  hideBelowMcapRev: number;
  /** Trading sites each card links to; Padre's Trading Terminal by default. */
  quickLinks: QuickLink[];
  /**
   * The token chart marks labeled wallets' trades (walletMarks.ts; absent from older API builds: on),
   * of these kinds, of at least chartMarkMinSol SOL (never under 0.25).
   */
  chartMarks: boolean;
  chartMarkKinds: ChartMarkKind[];
  /** Which default chartMarkKinds it was saved against (appearance.ts CHART_MARKS_REV). */
  chartMarksRev: number;
  chartMarkMinSol: number;
  /** KOLs' trades marked with their X pictures rather than a letter (absent from older API builds: on). */
  chartMarkPics: boolean;
  /** How big those marks draw: small, medium or large (absent from older API builds: medium). */
  chartMarkScale: "s" | "m" | "l";
  /**
   * Lettered wallet marks: a circle, a square or a diamond (absent from older API builds: circle).
   * KOL pictures stay round, and the trader's own buys and sells stay arrows.
   */
  chartMarkShape: "circle" | "square" | "diamond";
  /** A line from the mark to the candle (absent from older API builds: off). */
  chartMarkStem: boolean;
  /**
   * How far marks sit from the candle: small, medium or large (absent from older API builds: medium).
   * Medium is today's pitch. This is not the mark's size.
   */
  chartMarkGap: "s" | "m" | "l";
  /** The token chart's default: a line or candles (absent from older API builds: line). */
  chartStyle: "line" | "candles";
  /** The view the token chart opens on: Trading or All (absent from older API builds: Trading). */
  chartView: "trading" | "all";
  /** Experimental: draw the predicted price path on the token chart (absent from older API builds: off). */
  chartPathing: boolean;
  /**
   * Which event flags the token chart draws (chartEvents.ts). Passed screen is off unless listed.
   * Absent from older API builds: every kind but the screen pass.
   */
  chartEventKinds: ("alert" | "screen" | "filter" | "model" | "graduation" | "scanned")[];
  /**
   * Of these kinds, only the earliest flag is drawn. Filter and model by default, not alert.
   * Absent from older API builds: filter and model.
   */
  chartEventFirst: ("alert" | "filter" | "model")[];
  /**
   * Master switch for those flags, vertical and horizontal (absent from older API builds: on).
   * Off hides every event flag; the kind list is kept.
   */
  chartEvents: boolean;
  /** Words on the flag and on its horizontal price line (absent from older API builds: on). */
  chartEventLabels: boolean;
  /** How big those flags draw (absent from older API builds: medium). */
  chartEventScale: "s" | "m" | "l";
  /**
   * The earliest flag's colour from the chart palette (absent from older API builds: brand).
   * Off draws every flag the same.
   */
  chartEventEmphasis: "off" | "brand" | "win" | "loss" | "mine";
  /**
   * Candle width in ms, or null for Auto (absent from older API builds: Auto). No longer read: the
   * chart's candle size is picked per view (charts audit CH-2). Kept so saved looks still parse.
   */
  chartTimeframeMs: number | null;
  /** Log scale (absent from older API builds: off). */
  chartLogScale: boolean;
  /** Indicators drawn on the token chart (absent from older API builds: volume). */
  chartIndicators: ("vol" | "ma20" | "ema50" | "bb" | "rsi")[];
  /** Draw the coin's saved drawings (absent from older API builds: on). */
  chartShowDrawings: boolean;
  /** Fibonacci levels left on (absent from older API builds: all of them). */
  chartFibLevels: number[];
  /** A trendline runs past both points (absent from older API builds: off). */
  chartTrendExtend: boolean;
  hidden: CardField[];
}

/** Whether the Narrative note shows by default, and the record behind it (GET /config/narrative-note). */
export interface NarrativeNoteReadiness {
  ready: boolean;
  /** The Narrative model's live 2x hit rate over the window, in percent; null with nothing graded. */
  winRatePct: number | null;
  /** Its 90% Wilson interval: on once the lower bound clears minRatePct, off once the upper falls under it (absent from older API builds). */
  lowerPct?: number | null;
  upperPct?: number | null;
  graded: number;
  minRatePct: number;
  minGraded: number;
  windowDays: number;
}

/**
 * The fixed exit plan every simulated return is graded on (GET /config/exit-plan, from EXIT_PLAN in
 * packages/core/src/curation/profitSim.ts). Percents are whole: sellPct 35 is 35% of the position.
 */
export interface ExitPlanView {
  summary: string;
  takeProfits: { multiple: number; sellPct: number }[];
  trail: { fromMultiple: number; offHighPct: number }[];
  trailMaxHoldMinutes: number;
  stopPct: number;
  maxHoldMinutes: number;
}

/** The win rule the site's hit rates and outcomes are reported on (GET /config/win-target). */
export interface WinTargetView {
  rule: "classic" | "fill30";
  /** Minutes from the alert the 2x has to land in. */
  windowMinutes: number;
  multiple: number;
  /** How far below the base price stops the trade, in percent. */
  stopPct: number;
  /** What the 2x and the stop are measured from: the alert price, or the price a buyer could get. */
  base: "alert" | "fill";
}

/** The composite score's current weights (GET /config/score). */
export interface ScoreWeightsInfo {
  weights: { momentum: number; freshness: number; holderQuality: number; narrative: number };
  adoptedAt: string | null;
  /** Recent alerts' score spread the Score tile colors against (red at p10, green at p90). */
  scale?: { p10: number; p90: number; sample: number };
  history: {
    at: string;
    momentum: number;
    freshness: number;
    holderQuality: number;
    narrative: number;
    reason: string;
  }[];
}

/** One Model Alert key as Settings lists it. The secret is not included. */
export interface ModelAlertKey {
  id: string;
  /** The start of the secret, so a key can be recognized after the secret is gone. */
  prefix: string;
  createdAt: string;
}

/** GET /settings/model-alert-keys. */
export interface ModelAlertKeyList {
  keys: ModelAlertKey[];
  limit: number;
}

/** GET /oauth/requests/:id: an app asking to connect to this account's MCP server. */
export interface OAuthConnectRequest {
  client: {
    name: string;
    uri: string | null;
    /** Identified by a client metadata document at an https address (`idHost`), not self-registered. */
    verified: boolean;
    idHost: string | null;
  };
  /** Where the answer is sent: an origin, or a custom scheme ("cursor://"). */
  redirectTo: string;
  scope: string;
  expiresAt: string;
}

/** GET /settings/connected-apps. */
export interface ConnectedApp {
  id: string;
  name: string;
  uri: string | null;
  connectedAt: string;
  lastUsedAt: string | null;
}

/** POST /settings/model-alert-keys. `secret` is shown once, in this response only. */
export interface ModelAlertKeyCreated extends ModelAlertKey {
  secret: string;
}

/** One browser extension key as Settings lists it. The secret is not included. */
export interface ExtensionKey {
  id: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** GET /settings/extension-keys. */
export interface ExtensionKeyList {
  keys: ExtensionKey[];
  limit: number;
}

/** POST /settings/extension-keys. `secret` is shown once, in this response only. */
export interface ExtensionKeyCreated extends ExtensionKey {
  secret: string;
}

export interface Settings {
  alerts: AlertPrefs;
  /** Push notifications' VAPID key, null while push is off. Absent from API builds before push. */
  push?: { publicKey: string | null };
  /** Absent from API builds before feed appearance. */
  appearance?: FeedAppearance;
  /**
   * Keys present on the stored appearance (absent from older API builds). A parsed appearance
   * fills missing chart prefs with defaults, so this is how a saved default is told from a gap.
   */
  appearanceKeys?: string[];
  /** Tokens hidden from the Live feed (hiddenTokens.ts reads it); absent from API builds before it. */
  hiddenTokens?: unknown;
  /** The Scope view's settings (scopeSettings.ts reads them), null before any; absent from older API builds. */
  scopeSettings?: unknown;
  /**
   * Customize's other synced sections (apps/api/src/userPrefs.ts), each null until first saved;
   * proTrade.ts and layoutPrefs.ts read them. Absent from older API builds.
   */
  prefs?: { trade: unknown; layout: unknown };
  account: {
    walletAddress: string;
    memberSince: string;
    access: {
      hasAccess: boolean;
      level: "admin" | "whitelist" | "subscription" | "free_access" | "none";
      expiresAt: string | null;
      subscription: { since: string; expiresAt: string; source: "BURN" | "ADMIN_GRANT" } | null;
      burns: number;
      /** Set while the access is Free Access: whether its end deletes this account. */
      freeAccess?: { deletesAccount: boolean } | null;
    };
  };
}

// ---- Telegram alerts (/telegram) ----

/** A Telegram chat linked to this account (GET /telegram). Never carries Telegram's own chat id. */
export interface TelegramChat {
  id: string;
  kind: "private" | "group" | "supergroup" | "channel" | string;
  title: string | null;
  linkedByName: string | null;
  filterMatches: boolean;
  modelCalls: boolean;
  enabled: boolean;
  /** The parts of the card this chat switched off (TELEGRAM_ALERT_PARTS keys); [] is the whole card. */
  hidden: TelegramAlertPart[];
  /** "full" is the whole card; "compact" a few lines (the chat's /settings layout). */
  layout?: "full" | "compact";
  /** The trade and chart links each alert carries, in TELEGRAM_ALERT_LINKS order. */
  links?: TelegramAlertLink[];
  /** The chat's /alerts list leaves out alerts under this market cap, in USD; 0 lists them all. */
  alertsMinMcapUsd?: number;
  lastSentAt: string | null;
  /** What Telegram last answered when a send failed; null while all is well. */
  lastError: string | null;
  createdAt: string;
}

/** The links a Telegram alert can carry (core telegram/format.ts ALERT_LINKS), in its order. */
export const TELEGRAM_ALERT_LINKS = [
  { key: "terminal", label: "Terminal" },
  { key: "axiom", label: "Axiom" },
  { key: "gmgn", label: "GMGN" },
  { key: "dexscreener", label: "DexScreener" },
  { key: "birdeye", label: "Birdeye" },
  { key: "solscan", label: "Solscan" },
] as const;
export type TelegramAlertLink = (typeof TELEGRAM_ALERT_LINKS)[number]["key"];

/** The highest /alerts market-cap floor a chat takes (core telegram/settings.ts MAX_MCAP_FLOOR). */
export const TELEGRAM_MAX_MCAP_FLOOR = 100_000_000;

/** The parts of a Telegram alert a chat can switch off, in the order the card shows them. */
export const TELEGRAM_ALERT_PARTS = [
  { key: "image", label: "Token picture" },
  { key: "stats", label: "Market cap" },
  { key: "holders", label: "Holders" },
  { key: "volume", label: "Volume 1h" },
  { key: "age", label: "Token age" },
  { key: "conviction", label: "Model conviction" },
  { key: "calibrated", label: "2x rate of alerts like it" },
  { key: "reasons", label: "Reasons" },
  { key: "filters", label: "Filter and score" },
  { key: "mint", label: "Mint address" },
  { key: "links", label: "Trade links" },
  { key: "sage", label: "TokenSage read link" },
] as const;
export type TelegramAlertPart = (typeof TELEGRAM_ALERT_PARTS)[number]["key"];

export interface TelegramState {
  /** The server has a bot token; false means the feature is off for everyone. */
  configured: boolean;
  /** The bot's @username (without the @), or null while Telegram hasn't answered. */
  botUsername: string | null;
  chats: TelegramChat[];
  linkTtlMs: number;
  /** Which models' calls go to Telegram; absent from older API builds (= same as the feed). */
  models?: TelegramModels;
}

/** GET /telegram's `models`, and PUT /telegram/models' answer. */
export interface TelegramModels {
  /** Telegram carries the Live Feed's models (the default). */
  sameAsFeed: boolean;
  /** Telegram's own picks while sameAsFeed is off; empty = follow the top models. */
  models: string[];
  /** Only the high-conviction tier's calls, from any model, in place of the models above. */
  highConvictionOnly?: boolean;
}

/** POST /telegram/link/code: a one-time code inside the two t.me deep links. */
export interface TelegramLinkCode {
  /** For asking whether the code was used (GET /telegram/link/code/:codeId). */
  codeId: string;
  code: string;
  expiresAt: string;
  ttlMs: number;
  /** Opens a private chat with the bot and sends the code. */
  privateUrl: string;
  /** Telegram asks which group to add the bot to, then sends the code there. */
  groupUrl: string;
}

/**
 * GET /curated/lighthouse/history and /guest/lighthouse/history: the Lighthouse's kept-for-good
 * hourly sums per hour, day or week. Sums and counts only; the tab computes every rate.
 */
export type LighthouseHistoryBucket = "hour" | "day" | "week";
export type LighthouseDimension =
  | "category"
  | "subcategory"
  | "flag"
  | "referentKind"
  | "referentSupport"
  | "xVerdict"
  | "pairKind"
  | "copy"
  | "news";
export interface LighthouseSums {
  screened: {
    calls: number;
    graded: number;
    won2x: number;
    won4x: number;
    won10x: number;
    tenXGraded: number;
    returnN: number;
    returnSum: number;
    /** Of returnN, still open and priced at the latest reading; absent from older API builds. */
    returnOpen?: number;
  };
  reads: {
    total: number;
    described: number;
    deep: number;
    failed: number;
    referentConfidenceSum: number;
    referentConfidenceN: number;
    xFitSum: number;
    xFitN: number;
    copiesRecent: number;
    copiesAnswered: number;
    trendMatched: number;
    trendAnswered: number;
  };
  alerts: {
    total: number;
    described: number;
    graded: number;
    won2x: number;
    won4x: number;
    won10x: number;
    /** Calls whose 10x verdict is in: the 10x rate's denominator. Absent from older API builds. */
    tenXGraded?: number;
    returnN: number;
    returnSum: number;
    returnOpen?: number;
  };
}
export interface LighthouseLabelTally {
  label: string;
  count: number;
  alerts: number;
  graded: number;
  won2x: number;
  won4x: number;
  won10x: number;
  tenXGraded?: number;
}
export interface LighthouseHistory {
  /** When the server computed this answer (SharedCache); absent from older API builds. Shown as "as of". */
  computedAt?: string;
  window: {
    days: number;
    since: string | null;
    bucket: LighthouseHistoryBucket;
    dimension: LighthouseDimension;
  };
  coverage: { oldestHour: string | null; newestHour: string | null; summedAt: string | null };
  exitPlan: string;
  totals: LighthouseSums;
  /** The same span just before the window; null when the window is everything. */
  previous: LighthouseSums | null;
  series: ({ at: string } & LighthouseSums)[];
  labels: {
    dimension: LighthouseDimension;
    bucket: LighthouseHistoryBucket;
    /** The labels drawn as their own series; everything else is "other". */
    top: string[];
    /** `described`: coins read in the bucket, whatever their labels. Absent from older API builds. */
    buckets: { at: string; described?: number; rows: LighthouseLabelTally[] }[];
  };
}

/**
 * GET /curated/lighthouse/screen and /guest/lighthouse/screen: the safety screen and how screened
 * tokens did over 1, 3, 7, 14 or 30 days, without TokenSage's reads.
 */
export interface LighthouseScreen {
  computedAt?: string;
  window: { days: number; since: string };
  screened: Omit<MarketLighthouse["screened"], "byHourOfDay">;
  safetyScreen?: MarketLighthouse["safetyScreen"];
}

/**
 * GET /curated/lighthouse/signals and /guest/lighthouse/signals: the Lighthouse's "Signals at a
 * glance", and how calls did by narrative, over 1, 3, 7, 14 or 30 days.
 */
export interface LighthouseSignals {
  window: { days: number; since: string };
  reads: { described: number; deep: number };
  xVerdicts: LighthouseCount[];
  news: LighthouseCount[];
  copies: LighthouseCount[];
  pairKinds: LighthouseCount[];
  outcomes: Pick<
    MarketLighthouse["outcomes"],
    "alerts" | "described" | "graded" | "won2x" | "byCategory" | "byCopy"
  >;
}

/** GET /curated/lighthouse and /guest/lighthouse: what TokenSage sees across new coins, aggregates only. */
export interface LighthouseCount {
  label: string;
  count: number;
}
export interface LighthouseTally {
  label: string;
  alerts: number;
  graded: number;
  won2x: number;
  won4x: number;
  won10x: number;
  /** Calls whose 10x verdict is in: the 10x rate's denominator. Absent from older API builds. */
  tenXGraded?: number;
  /** Calls with a simulated return under the exit plan, and their sum (percent). */
  returnN: number;
  returnSum: number;
}
export interface MarketLighthouse {
  /** When the server computed this answer (SharedCache); absent from older API builds. Shown as "as of". */
  computedAt?: string;
  window: { days: number; since: string; bucketHours: number };
  tokenSage: { on: boolean; lastCycleAt: string | null };
  reads: {
    total: number;
    described: number;
    deep: number;
    quick: number;
    failed: number;
    newestAt: string | null;
  };
  avgReferentConfidence: number | null;
  avgXFit: number | null;
  tide: { buckets: string[]; series: { label: string; values: number[] }[] };
  topLevelCategories: LighthouseCount[];
  categories: LighthouseCount[];
  referentSupport: LighthouseCount[];
  flags: LighthouseCount[];
  xVerdicts: LighthouseCount[];
  pairKinds: LighthouseCount[];
  copies: LighthouseCount[];
  news: LighthouseCount[];
  /**
   * Coins read by who gets their creator fee: "charity", "holders or wallets", "GitHub" or "dev",
   * biggest first. Absent from older API builds.
   */
  feeRecipients?: LighthouseCount[];
  /** Every token that passed the pre-checks, graded from its decision moment. */
  screened: {
    bucketHours: number;
    calls: number;
    graded: number;
    hit2xPct: number | null;
    hit4xPct: number | null;
    hit10xPct: number | null;
    tenXGraded: number;
    avgReturnPct: number | null;
    returnGraded: number;
    /** Of returnGraded, calls still riding their trailing share, priced now; absent from older API builds. */
    returnOpen?: number;
    exitPlan: string;
    byBucket: {
      at: string;
      graded: number;
      hit2xPct: number | null;
      hit4xPct: number | null;
      hit10xPct: number | null;
      avgReturnPct: number | null;
    }[];
    /**
     * The screened field by hour of the day over all the hourly history kept, always 24
     * entries. Absent from older API builds.
     */
    byHourOfDay?: {
      /**
       * The zone the hours are in: the `tz` asked for (canonical), UTC when none was sent.
       * Absent from older API builds, whose hours are UTC.
       */
      timeZone?: string;
      /**
       * The window asked for in days (/lighthouse/hours), 0 for all the history kept, which the
       * full answer always sums. Absent from older API builds.
       */
      window?: number;
      /** Days of history behind the figures; 0 before the rollup has run. */
      days: number;
      hours: {
        hour: number;
        calls: number;
        graded: number;
        hit2xPct: number | null;
        avgReturnPct: number | null;
        returnGraded: number;
      }[];
    };
    checks: {
      freshWalletMaxPct: number;
      /** Rejected at this share of empty top-10 wallets or more. */
      emptyWalletRejectPct: number;
      /** Rejected when block zero's wallets hold this share of supply or more. */
      blockZeroHeldRejectPct?: number;
      /** Rejected when the top 10 holders own this share of supply or more. */
      top10HolderRejectPct?: number;
      /** Rejected when the largest single holder owns more than this share of supply. */
      largestHolderMaxPct?: number;
      cexFundedRejectCount?: number;
      linkedRejectCount?: number;
      /** A graduated token whose bonding curve filled faster than this is rejected; 0 = off. */
      minPreBondSeconds?: number;
      mcapMinUsd: number;
      mcapMaxUsd: number;
      maxAgeMinutes: number;
      minBuySharePct: number;
      /** From this age the last 5 minutes must be up oldCoinMin5mPct or more. Absent from older API builds. */
      oldCoinMinAgeMinutes?: number;
      oldCoinMin5mPct?: number;
      /**
       * The price test before that age: held while collapsing, down this percent or more within a
       * minute (collapse1mPct) or over five minutes (collapse5mPct). Absent from older API builds.
       */
      collapse1mPct?: number;
      collapse5mPct?: number;
    };
  };
  /**
   * The safety screen's verdict on the tokens first scanned in the window: cleared it at least
   * once (accepted) or never (rejected, shown as Probable Rugs). Absent from older API builds.
   */
  safetyScreen?: {
    accepted: number;
    rejected: number;
    /** Rejected tokens' share of all screened, percent; null before any were screened. */
    rejectedPct: number | null;
    /** The first hour with anything screened: later than the window's start while history is short. */
    oldestHour: string | null;
    summedAt: string | null;
  };
  outcomes: {
    alerts: number;
    described: number;
    graded: number;
    won2x: number;
    won4x: number;
    byCategory: LighthouseTally[];
    byXVerdict: LighthouseTally[];
    byCopy: LighthouseTally[];
    /** Model calls by who gets their coin's creator fee (feeRecipients' groups). Absent from older API builds. */
    byFeeRecipient?: LighthouseTally[];
  };
}
