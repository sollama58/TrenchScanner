import { PUMP_TOTAL_SUPPLY } from "../curation/tradeFlow.js";
import type { TapeTrade } from "./tradeTape.js";

/**
 * Wallet webs, wallet behaviour types and the buyer mix they make at a decision (coin simulator
 * study 2026-12-03, notes/coin-simulator-2026-12/README.md sections 1, 2 and 4; owner pick
 * "Store stream and record buyer mix", part 2).
 *
 * Built hourly by the trainer (worker's walletWebJob.ts) from the trade tape already stored
 * (TokenWalletActivity): no outside call. Read at each decision off the live tape's page of
 * newest trades (worker's liveTape.ts liveBuyerMixOn), recorded only (curation/features.ts
 * BUYER_MIX_FEATURES): offline the mix added +0.017 AUC over the models' inputs (+0.009 to +0.024)
 * and nothing at the top 5% of the ranking, so it earns its way in on live rows or not at all.
 *
 * - A link is two wallets whose first buys of the same coin (or first sells) are within
 *   WEB_PAIR_GAP_SEC, at any point of the tape, on WEB_MIN_PAIR_COINS+ coins that are at least
 *   WEB_MIN_JACCARD of all the coins either bought (or sold). Wider than the cohort rule
 *   (cohorts.ts: first buys inside the launch's first two minutes): any phase, and sells too.
 * - A web is a connected group of links; one over WEB_MAX_SIZE wallets is split into communities
 *   (weighted label propagation here; the study used Leiden).
 * - A follower shares WEB_FOLLOW_MIN_COINS+ first buys and WEB_FOLLOW_MIN_OVERLAP+ of its own coins
 *   with a busier wallet without meeting the Jaccard bar. Counted apart, outside the webs.
 * - A web is creator-tied when one of its wallets created a coin in the window.
 * - A wallet outside the webs with WEB_TYPE_MIN_COINS+ coins gets one of eight behaviour types.
 */
export const WEB_PAIR_GAP_SEC = 3;
export const WEB_MIN_PAIR_COINS = 3;
export const WEB_MIN_JACCARD = 0.25;
export const WEB_FOLLOW_MIN_COINS = 4;
export const WEB_FOLLOW_MIN_OVERLAP = 0.5;
export const WEB_MAX_SIZE = 200;
/** Wallets need this many coins in the window to be paired at all (the study's 3+). */
export const WEB_MIN_WALLET_COINS = 3;
/** And this many to be given a behaviour type; fewer is "thin". */
export const WEB_TYPE_MIN_COINS = 5;

/** The eight behaviour types, in the study's table order. */
export const BEHAVIOUR_TYPES = [
  "launchSniper",
  "fastBot",
  "regular",
  "quickFlipper",
  "singleShot",
  "latecomer",
  "slowHolder",
  "exitLiquidity",
] as const;
export type BehaviourType = (typeof BEHAVIOUR_TYPES)[number];

/** The twelve groups a buyer falls in: a type, thin (1-4 coins), new (not on the tape), or a web. */
export const BUYER_GROUPS = [...BEHAVIOUR_TYPES, "thin", "newWallet", "web", "webCreatorTied"] as const;
export type BuyerGroup = (typeof BUYER_GROUPS)[number];

/** One wallet's trading over the window, as the hourly rebuild reads it (medians over its coins). */
export interface WalletProfile {
  coins: number;
  /** Median seconds from the launch to its first buy, capped at an hour; null with no launch read. */
  sinceLaunchSec: number | null;
  /** Share of its coins first bought before the tape's anchor (the call). */
  preShare: number;
  /** Median SOL a buy. */
  buySol: number;
  /** Median seconds from its first buy to its first sell, on coins it sold; null when it never sold. */
  holdSec: number | null;
  /** Median average sell price over average buy price, on coins it sold; null when it never sold. */
  exitMult: number | null;
  /** Share of the coins it closed (sold 90%+) that it closed in profit; null with none closed. */
  closedProfitShare: number | null;
  /** Share of its coins with exactly one buy and one sell. */
  oneShotShare: number;
}

/**
 * Each type's centre: the medians the study published for it (README section 2, "Eight behaviour
 * types"), on the scales below. The study's own k-means centres were not saved, so this is a
 * nearest-centre reading of its table, not its fit: the live types approximate the study's, and
 * the recorded mix is judged on live rows for that reason too.
 */
const CENTRES: Record<BehaviourType, Omit<WalletProfile, "oneShotShare">> = {
  launchSniper: {
    coins: 10,
    sinceLaunchSec: 4,
    preShare: 0.94,
    buySol: 0.81,
    holdSec: 10,
    exitMult: 1.06,
    closedProfitShare: 0.6,
  },
  fastBot: {
    coins: 33,
    sinceLaunchSec: 41,
    preShare: 0.62,
    buySol: 0.53,
    holdSec: 43,
    exitMult: 0.93,
    closedProfitShare: 0.39,
  },
  regular: {
    coins: 22,
    sinceLaunchSec: 243,
    preShare: 0.29,
    buySol: 0.2,
    holdSec: 97,
    exitMult: 0.85,
    closedProfitShare: 0.31,
  },
  quickFlipper: {
    coins: 9,
    sinceLaunchSec: 172,
    preShare: 0.35,
    buySol: 0.2,
    holdSec: 60,
    exitMult: 0.91,
    closedProfitShare: 0.35,
  },
  singleShot: {
    coins: 8,
    sinceLaunchSec: 181,
    preShare: 0.35,
    buySol: 0.17,
    holdSec: 88,
    exitMult: 0.84,
    closedProfitShare: 0.37,
  },
  latecomer: {
    coins: 7,
    sinceLaunchSec: 626,
    preShare: 0,
    buySol: 0.17,
    holdSec: 148,
    exitMult: 0.83,
    closedProfitShare: 0.34,
  },
  slowHolder: {
    coins: 9,
    sinceLaunchSec: 436,
    preShare: 0.2,
    buySol: 0.18,
    holdSec: 400,
    exitMult: 0.65,
    closedProfitShare: 0.26,
  },
  exitLiquidity: {
    coins: 7,
    sinceLaunchSec: 445,
    preShare: 0.16,
    buySol: 0.17,
    holdSec: 279,
    exitMult: 0.51,
    closedProfitShare: 0.01,
  },
};

/** A wallet with this share or more of one-buy, one-sell coins is single-shot rather than a quick flipper. */
export const SINGLE_SHOT_MIN_SHARE = 0.8;

/** The axes the distance is taken on, each over a spread about the gap between neighbouring centres. */
const AXES: { of: (p: Omit<WalletProfile, "oneShotShare">) => number | null; spread: number }[] = [
  { of: (p) => Math.log10(Math.max(p.coins, 1)), spread: 0.25 },
  {
    of: (p) =>
      p.sinceLaunchSec === null ? null : Math.log10(Math.min(Math.max(p.sinceLaunchSec, 0), 3600) + 1),
    spread: 0.4,
  },
  { of: (p) => p.preShare, spread: 0.2 },
  { of: (p) => Math.log10(Math.min(Math.max(p.buySol, 0.001), 100)), spread: 0.15 },
  {
    of: (p) => (p.holdSec === null ? null : Math.log10(Math.min(Math.max(p.holdSec, 1), 3600))),
    spread: 0.25,
  },
  {
    of: (p) => (p.exitMult === null ? null : Math.log2(Math.min(Math.max(p.exitMult, 0.05), 20))),
    spread: 0.15,
  },
  { of: (p) => p.closedProfitShare, spread: 0.12 },
];

/**
 * A wallet's behaviour type: the nearest centre over the axes it has (a wallet that never sold has
 * no hold, exit or profit reading, and is placed on the rest). Quick flipper and single-shot sit
 * almost on top of each other in the table, so between the two the one-buy, one-sell share decides.
 * Null under WEB_TYPE_MIN_COINS coins.
 */
export function behaviourTypeOf(profile: WalletProfile): BehaviourType | null {
  if (profile.coins < WEB_TYPE_MIN_COINS) return null;
  let best: BehaviourType = "regular";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const type of BEHAVIOUR_TYPES) {
    const centre = CENTRES[type];
    let dist = 0;
    for (const axis of AXES) {
      const v = axis.of(profile);
      const c = axis.of(centre);
      if (v === null || c === null || !Number.isFinite(v)) continue;
      dist += ((v - c) / axis.spread) ** 2;
    }
    if (dist < bestDist) {
      bestDist = dist;
      best = type;
    }
  }
  if (best === "quickFlipper" || best === "singleShot")
    return profile.oneShotShare >= SINGLE_SHOT_MIN_SHARE ? "singleShot" : "quickFlipper";
  return best;
}

/** The Jaccard overlap of two wallets' coins given how many they share. */
export function webJaccard(together: number, coinsA: number, coinsB: number): number {
  const union = coinsA + coinsB - together;
  return union > 0 ? together / union : 0;
}

/**
 * One side's first trades (first buys, or first sells), grouped by coin: `coin[i]` is the coin's
 * index, `wallet[i]` a dense wallet index, `atDs[i]` the time in tenths of a second. Rows of one
 * coin are contiguous (any order inside the coin).
 */
export interface SideEvents {
  coin: Int32Array;
  wallet: Int32Array;
  atDs: Int32Array;
  length: number;
}

/** Wallet indexes must stay under this, so a pair packs into one safe integer key. */
const PAIR_KEY_BASE = 2 ** 22;
const HASH_BITS = 26;
const PAIR_SHARDS = 4;

function slotOf(a: number, b: number): number {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 13;
  return h >>> (32 - HASH_BITS);
}

/**
 * Every pair of wallets whose first trades of the same coin are within `gapDs` (tenths of a second),
 * counted over the coins, keeping the pairs met on `minCoins`+ coins: {a, b, coins} with a < b.
 *
 * Bounded memory, as the study's script was (pairs.py): a first pass counts every pair into a
 * saturating byte table of 2^26 slots (64 MB), and a second pass counts exactly only the pairs whose
 * slot reached `minCoins`, a quarter of the key space at a time. Most pairs meet once, and holding
 * every one of them in a map would take gigabytes.
 */
export function countCoPairs(
  events: SideEvents,
  gapDs: number,
  minCoins: number,
): { a: Int32Array; b: Int32Array; coins: Int32Array } {
  const n = events.length;
  // Each coin's rows sorted by time, as index lists.
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (x, y) => events.coin[x]! - events.coin[y]! || events.atDs[x]! - events.atDs[y]!,
  );
  const visit = (fn: (a: number, b: number) => void) => {
    for (let i = 0; i < n; i++) {
      const ri = order[i]!;
      const c = events.coin[ri]!;
      const t = events.atDs[ri]!;
      const wi = events.wallet[ri]!;
      for (let j = i + 1; j < n; j++) {
        const rj = order[j]!;
        if (events.coin[rj] !== c || events.atDs[rj]! - t > gapDs) break;
        const wj = events.wallet[rj]!;
        if (wi === wj) continue;
        if (wi < wj) fn(wi, wj);
        else fn(wj, wi);
      }
    }
  };
  for (let i = 0; i < n; i++)
    if (events.wallet[i]! >= PAIR_KEY_BASE) throw new Error("countCoPairs: too many wallets");
  const slots = new Uint8Array(2 ** HASH_BITS);
  visit((a, b) => {
    const s = slotOf(a, b);
    if (slots[s]! < 255) slots[s] = slots[s]! + 1;
  });
  const outA: number[] = [];
  const outB: number[] = [];
  const outC: number[] = [];
  for (let shard = 0; shard < PAIR_SHARDS; shard++) {
    const counts = new Map<number, number>();
    visit((a, b) => {
      if ((a + b) % PAIR_SHARDS !== shard) return;
      if (slots[slotOf(a, b)]! < minCoins) return;
      const key = a * PAIR_KEY_BASE + b;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    for (const [key, coins] of counts) {
      if (coins < minCoins) continue;
      outA.push(Math.floor(key / PAIR_KEY_BASE));
      outB.push(key % PAIR_KEY_BASE);
      outC.push(coins);
    }
  }
  return { a: Int32Array.from(outA), b: Int32Array.from(outB), coins: Int32Array.from(outC) };
}

/** A pair of wallets met on `coins` coins, on one side. Indexes are dense wallet indexes. */
export interface CoPair {
  a: number;
  b: number;
  coins: number;
}

/** One wallet's row in the web book (WalletWeb): a web member, or a follower outside the webs. */
export interface WebRow {
  wallet: string;
  /** The web: its smallest wallet address, the same from one rebuild to the next. Null for a follower. */
  webId: string | null;
  /** Wallets in the web; 0 for a follower. */
  size: number;
  /** A wallet of the web created a coin in the window. False for a follower. */
  creatorTied: boolean;
  /** The busier wallet a follower shadows; null for a member. */
  leader: string | null;
  /** Coins it first-bought in the window. */
  coins: number;
}

/**
 * The web book from one window's pairs. `wallets[i]` is wallet index i's address, `buyCoins[i]` and
 * `sellCoins[i]` the coins it first-bought and first-sold, `creators` the wallet indexes that
 * created a coin in the window.
 */
export function buildWebs(input: {
  wallets: readonly string[];
  buyCoins: ArrayLike<number>;
  sellCoins: ArrayLike<number>;
  buyPairs: readonly CoPair[];
  sellPairs: readonly CoPair[];
  creators: ReadonlySet<number>;
}): WebRow[] {
  const { wallets, buyCoins, sellCoins, creators } = input;
  // Tight links from either side, weighted by the coins met on (both sides summed).
  const weight = new Map<number, number>();
  const key = (a: number, b: number) => a * PAIR_KEY_BASE + b;
  const link = (pairs: readonly CoPair[], coinsOf: ArrayLike<number>) => {
    for (const p of pairs) {
      if (p.coins < WEB_MIN_PAIR_COINS) continue;
      if (webJaccard(p.coins, coinsOf[p.a]!, coinsOf[p.b]!) < WEB_MIN_JACCARD) continue;
      const k = key(Math.min(p.a, p.b), Math.max(p.a, p.b));
      weight.set(k, (weight.get(k) ?? 0) + p.coins);
    }
  };
  link(input.buyPairs, buyCoins);
  link(input.sellPairs, sellCoins);

  const adj = new Map<number, Map<number, number>>();
  const edge = (x: number, y: number, w: number) => {
    let m = adj.get(x);
    if (!m) adj.set(x, (m = new Map()));
    m.set(y, w);
  };
  for (const [k, w] of weight) {
    const a = Math.floor(k / PAIR_KEY_BASE);
    const b = k % PAIR_KEY_BASE;
    edge(a, b, w);
    edge(b, a, w);
  }

  // Connected components, then label propagation inside any over WEB_MAX_SIZE.
  const nodes = [...adj.keys()].sort((x, y) => x - y);
  const comp = new Map<number, number>();
  for (const start of nodes) {
    if (comp.has(start)) continue;
    const members: number[] = [];
    const stack = [start];
    comp.set(start, start);
    while (stack.length > 0) {
      const x = stack.pop()!;
      members.push(x);
      for (const y of adj.get(x)!.keys())
        if (!comp.has(y)) {
          comp.set(y, start);
          stack.push(y);
        }
    }
    if (members.length > WEB_MAX_SIZE) {
      for (const [x, label] of propagateLabels(members, adj)) comp.set(x, label);
    }
  }
  const groups = new Map<number, number[]>();
  for (const [x, label] of comp) {
    const list = groups.get(label);
    if (list) list.push(x);
    else groups.set(label, [x]);
  }

  const rows: WebRow[] = [];
  const inWeb = new Set<number>();
  for (const members of groups.values()) {
    const addresses = members.map((x) => wallets[x]!).sort();
    const webId = addresses[0]!;
    const tied = members.some((x) => creators.has(x));
    for (const x of members) {
      inWeb.add(x);
      rows.push({
        wallet: wallets[x]!,
        webId,
        size: members.length,
        creatorTied: tied,
        leader: null,
        coins: buyCoins[x]!,
      });
    }
  }

  // Followers: a small wallet shadowing a busier one on the buy side, outside the webs.
  const leaderOf = new Map<number, { leader: number; coins: number }>();
  for (const p of input.buyPairs) {
    if (p.coins < WEB_FOLLOW_MIN_COINS) continue;
    const ca = buyCoins[p.a]!;
    const cb = buyCoins[p.b]!;
    if (p.coins / Math.max(Math.min(ca, cb), 1) < WEB_FOLLOW_MIN_OVERLAP) continue;
    if (webJaccard(p.coins, ca, cb) >= WEB_MIN_JACCARD) continue;
    const follower = ca <= cb ? p.a : p.b;
    const leader = follower === p.a ? p.b : p.a;
    if (inWeb.has(follower)) continue;
    const prev = leaderOf.get(follower);
    if (!prev || p.coins > prev.coins || (p.coins === prev.coins && wallets[leader]! < wallets[prev.leader]!))
      leaderOf.set(follower, { leader, coins: p.coins });
  }
  for (const [follower, { leader }] of leaderOf)
    rows.push({
      wallet: wallets[follower]!,
      webId: null,
      size: 0,
      creatorTied: false,
      leader: wallets[leader]!,
      coins: buyCoins[follower]!,
    });
  rows.sort((x, y) => (x.wallet < y.wallet ? -1 : x.wallet > y.wallet ? 1 : 0));
  return rows;
}

/**
 * Weighted label propagation over one component, deterministic: nodes in index order, each takes
 * the label its links weigh most (the smallest on a tie), until nothing moves or 30 rounds. The
 * study split its few components over 200 wallets with Leiden; this keeps the same intent (one
 * swarm of loosely joined webs is several webs) without a graph library.
 */
function propagateLabels(
  members: readonly number[],
  adj: ReadonlyMap<number, ReadonlyMap<number, number>>,
): Map<number, number> {
  const sorted = [...members].sort((x, y) => x - y);
  const label = new Map<number, number>(sorted.map((x) => [x, x]));
  for (let round = 0; round < 30; round++) {
    let moved = false;
    for (const x of sorted) {
      const tally = new Map<number, number>();
      for (const [y, w] of adj.get(x)!) tally.set(label.get(y)!, (tally.get(label.get(y)!) ?? 0) + w);
      let best = label.get(x)!;
      let bestW = tally.get(best) ?? 0;
      for (const [l, w] of tally)
        if (w > bestW || (w === bestW && l < best)) {
          best = l;
          bestW = w;
        }
      if (best !== label.get(x)) {
        label.set(x, best);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return label;
}

/** What the scanner's book says of one wallet (WalletWeb and WalletBehaviour). */
export interface WebBookEntry {
  /** Its web, when a member. */
  webId?: string;
  creatorTied?: boolean;
  /** A follower of a busier wallet, outside the webs. */
  follower?: boolean;
  /** Its behaviour type, with WEB_TYPE_MIN_COINS+ coins. */
  type?: BehaviourType;
}

/** The buyer mix recorded at a decision (curation/features.ts BUYER_MIX_FEATURES). */
export interface BuyerMixFeatures {
  /** % of supply each group holds off the page: its buys less its sells, never under 0. */
  mixBagLaunchSniperPct: number | null;
  mixBagFastBotPct: number | null;
  mixBagRegularPct: number | null;
  mixBagQuickFlipperPct: number | null;
  mixBagSingleShotPct: number | null;
  mixBagLatecomerPct: number | null;
  mixBagSlowHolderPct: number | null;
  mixBagExitLiquidityPct: number | null;
  mixBagThinPct: number | null;
  mixBagNewWalletPct: number | null;
  mixBagWebPct: number | null;
  mixBagWebCreatorPct: number | null;
  /** Web wallets buying on the page, the SOL they bought and sold, the webs, and one web's most wallets. */
  mixWebBuyers: number | null;
  mixWebSolIn: number | null;
  mixWebSoldSol: number | null;
  mixWebCount: number | null;
  mixWebMaxWallets: number | null;
  /** Followers buying on the page. */
  mixFollowerBuyers: number | null;
  /** 1 when the coin's creator is in a web, 0 when not; null with the creator unknown. */
  mixDevInWeb: number | null;
  /** Wallets buying on the page, and 1 when the page is the coin's whole history (bags since launch). */
  mixPageBuyers: number | null;
  mixPageComplete: number | null;
}

export const BUYER_MIX_BAG_KEYS: Record<BuyerGroup, keyof BuyerMixFeatures> = {
  launchSniper: "mixBagLaunchSniperPct",
  fastBot: "mixBagFastBotPct",
  regular: "mixBagRegularPct",
  quickFlipper: "mixBagQuickFlipperPct",
  singleShot: "mixBagSingleShotPct",
  latecomer: "mixBagLatecomerPct",
  slowHolder: "mixBagSlowHolderPct",
  exitLiquidity: "mixBagExitLiquidityPct",
  thin: "mixBagThinPct",
  newWallet: "mixBagNewWalletPct",
  web: "mixBagWebPct",
  webCreatorTied: "mixBagWebCreatorPct",
};

export const EMPTY_BUYER_MIX: BuyerMixFeatures = {
  mixBagLaunchSniperPct: null,
  mixBagFastBotPct: null,
  mixBagRegularPct: null,
  mixBagQuickFlipperPct: null,
  mixBagSingleShotPct: null,
  mixBagLatecomerPct: null,
  mixBagSlowHolderPct: null,
  mixBagExitLiquidityPct: null,
  mixBagThinPct: null,
  mixBagNewWalletPct: null,
  mixBagWebPct: null,
  mixBagWebCreatorPct: null,
  mixWebBuyers: null,
  mixWebSolIn: null,
  mixWebSoldSol: null,
  mixWebCount: null,
  mixWebMaxWallets: null,
  mixFollowerBuyers: null,
  mixDevInWeb: null,
  mixPageBuyers: null,
  mixPageComplete: null,
};

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** The group a wallet trades as: its web first (a web wallet acts as its web), then its type. */
export function buyerGroupOf(entry: WebBookEntry | undefined, seen: boolean): BuyerGroup {
  if (entry?.webId) return entry.creatorTied ? "webCreatorTied" : "web";
  if (entry?.type) return entry.type;
  return seen ? "thin" : "newWallet";
}

/**
 * The buyer mix of a page of trades (the live tape's newest page). `lookup` is the web book,
 * `seen` whether a wallet is on the tape at all (the scanner passes the wallet book, which keeps
 * wallets from two coins: an untyped wallet on it is thin, one off it is new, so a wallet with one
 * earlier coin reads as new here where the study called it thin), `complete` whether the page is the coin's whole history (then
 * the bags are the coin's since launch, as the study read them at the call; otherwise the page's).
 * A Pump.fun supply is assumed, as the launch bags do (curation/tradeFlow.ts).
 */
export function buyerMixReading(
  trades: readonly TapeTrade[],
  lookup: (wallet: string) => WebBookEntry | undefined,
  seen: (wallet: string) => boolean,
  complete: boolean,
  creator?: string | null,
): BuyerMixFeatures {
  const net = new Map<BuyerGroup, number>(BUYER_GROUPS.map((g) => [g, 0]));
  const buyers = new Set<string>();
  const webBuyers = new Set<string>();
  const followers = new Set<string>();
  const perWeb = new Map<string, Set<string>>();
  let webSolIn = 0;
  let webSoldSol = 0;
  const groupOf = new Map<string, { group: BuyerGroup; entry: WebBookEntry | undefined }>();
  for (const t of trades) {
    let g = groupOf.get(t.wallet);
    if (!g) {
      const entry = lookup(t.wallet);
      g = { group: buyerGroupOf(entry, seen(t.wallet)), entry };
      groupOf.set(t.wallet, g);
    }
    const tokens = Number.isFinite(t.tokens) ? t.tokens : 0;
    const sol = Number.isFinite(t.sol) ? t.sol : 0;
    net.set(g.group, net.get(g.group)! + (t.side === "buy" ? tokens : -tokens));
    const webId = g.entry?.webId;
    if (t.side === "buy") {
      buyers.add(t.wallet);
      if (webId) {
        webBuyers.add(t.wallet);
        webSolIn += sol;
        const set = perWeb.get(webId) ?? new Set<string>();
        set.add(t.wallet);
        perWeb.set(webId, set);
      } else if (g.entry?.follower) followers.add(t.wallet);
    } else if (webId) webSoldSol += sol;
  }
  const out: BuyerMixFeatures = { ...EMPTY_BUYER_MIX };
  for (const g of BUYER_GROUPS)
    out[BUYER_MIX_BAG_KEYS[g]] = round3((Math.max(0, net.get(g)!) / PUMP_TOTAL_SUPPLY) * 100);
  let maxWallets = 0;
  for (const set of perWeb.values()) maxWallets = Math.max(maxWallets, set.size);
  out.mixWebBuyers = webBuyers.size;
  out.mixWebSolIn = round3(webSolIn);
  out.mixWebSoldSol = round3(webSoldSol);
  out.mixWebCount = perWeb.size;
  out.mixWebMaxWallets = maxWallets;
  out.mixFollowerBuyers = followers.size;
  out.mixDevInWeb = creator ? (lookup(creator)?.webId ? 1 : 0) : null;
  out.mixPageBuyers = buyers.size;
  out.mixPageComplete = complete ? 1 : 0;
  return out;
}
