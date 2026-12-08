/**
 * Who bought a launch first, read from the chain rather than from a live trade stream.
 *
 * The first-25-buyers count (TradeFlowFeatures.firstBuyersHolding) used to come only from the
 * PumpPortal trade stream, which had to be connected at the moment of launch - and the stream
 * stopped sending trades altogether without a funded API key, so every token read "launch not
 * seen". The launch is on chain for good, though: the mint's earliest transactions ARE the
 * launch, and one Helius getTransactionsForAddress call (sortOrder asc, full details) returns the
 * first 100 of them with their token-balance changes. This file turns those transactions into the
 * ordered list of first buyers, with the token account each one bought into, so whether they
 * still hold is later one cheap getMultipleAccounts read of those accounts.
 *
 * Pure parsing, no IO - HeliusClient.getLaunchBuyersBatch does the fetching.
 */

export interface LaunchBuyer {
  wallet: string;
  /** The token account the buy landed in - what the still-holding check reads. */
  tokenAccount: string;
  /** Tokens bought across the transactions read, in base units. */
  bought: number;
  /** Slot of this wallet's first buy, when the provider gave one. */
  slot: number | null;
}

export interface LaunchBuyersReading {
  /** The first buyers in order, the dev and the bonding curve aside. At most the requested count. */
  buyers: LaunchBuyer[];
  /** Block time of the create transaction. */
  launchAt: Date | null;
  /**
   * The supply the create transaction minted, in base units (every balance it credited, the
   * curve's and the dev's). What the shares below are measured against.
   */
  supply: number;
  /**
   * What the create transaction credited to wallets other than the curve, in base units - the
   * dev's initial buy, which rides in the create on Pump.fun. 0 when the dev bought nothing.
   */
  devBought: number;
  /**
   * The token accounts the create credited besides the curve's - the dev's initial buy, with what
   * each took - so whether the dev still holds is one balance read of them, like the buyers'.
   * Empty when the dev bought nothing; absent on readings built without it.
   */
  devAccounts?: LaunchBuyer[];
  /** Slot of the create transaction, when the provider gave one. */
  createSlot: number | null;
  /**
   * Block zero: every wallet credited in the create transaction's own slot besides the dev and the
   * curve (the launch's snipers in the strict sense, user ask 2026-10-22), with what each took
   * there. Not capped at the first-buyer count, so a launch whose bundle runs past 25 wallets
   * still counts them all. Empty with no slots to go by; absent on readings built without it.
   */
  blockZeroBuyers?: LaunchBuyer[];
  /**
   * Block one (user ask 2026-12-08): every wallet credited in the slot right after the create's
   * (createSlot + 1) that did not already buy in block zero, the dev and the curve aside, with what
   * each took there. Snipers that watch for the create and land in the very next block are as
   * likely bundled as block zero's: on launches whose snipers all landed one block late, Block 0
   * read 0% alone. Empty with no slots to go by; absent on readings built before it.
   */
  blockOneBuyers?: LaunchBuyer[];
  /**
   * The washed bundle (user ask 2026-12-05, findWashedBundle): in the launch's first
   * WASH_WINDOW_SLOTS slots, supply sold off in one slot and bought back in that same slot, after
   * the sale, by other wallets. The tokens sold (base units, 0 when no slot matched) and the
   * wallets that bought them back, with what each took there. Absent with no slots to go by, and
   * on readings built before it.
   */
  washSold?: number;
  washRebuyers?: LaunchBuyer[];
  /**
   * The wash rule the figures above were read under: WASH_RULE from 2026-12-08's audit (buy-backs
   * anywhere in the sale's block, and only from a read that saw past the window). Absent on reads
   * saved before, whose wash figures launchFigures reads as unknown.
   */
  washRule?: number;
}

/** The launch's shape as the models read it (features firstBuyersSupplyPct and friends). */
export interface LaunchFigures {
  /** % of the supply the first buyers bought, across the transactions read. */
  firstBuyersSupplyPct: number | null;
  /** First buyers whose first buy landed in the create transaction's own slot: the bundle. */
  launchBundledBuyers: number | null;
  /** % of the supply the dev bought in the create transaction. */
  devBuySupplyPct: number | null;
  /**
   * How many wallets bought in the create transaction's slot (block zero, the dev aside), and the
   * % of the supply they bought there. Null with no slots to go by.
   */
  blockZeroBuyers: number | null;
  blockZeroBoughtPct: number | null;
  /**
   * The same for block one (the slot after the create's, block zero's wallets aside). Null with no
   * slots, and on readings saved before it (2026-12-08).
   */
  blockOneBuyers: number | null;
  blockOneBoughtPct: number | null;
  /**
   * The washed bundle (findWashedBundle): % of the supply sold and bought back in the same slot in
   * the launch's first seconds (0 when none), and how many wallets bought it back. Null with no
   * slots, and on readings saved before the check.
   */
  washSoldPct: number | null;
  washRebuyers: number | null;
}

/**
 * The figures from a reading. Null across the board for a reading with no supply (not a curve
 * launch); the bundle count is null when the provider gave no slots.
 */
export function launchFigures(
  reading: Pick<
    LaunchBuyersReading,
    | "buyers"
    | "supply"
    | "devBought"
    | "createSlot"
    | "blockZeroBuyers"
    | "blockOneBuyers"
    | "washSold"
    | "washRebuyers"
    | "washRule"
  >,
): LaunchFigures {
  if (!(reading.supply > 0)) {
    return {
      firstBuyersSupplyPct: null,
      launchBundledBuyers: null,
      devBuySupplyPct: null,
      blockZeroBuyers: null,
      blockZeroBoughtPct: null,
      blockOneBuyers: null,
      blockOneBoughtPct: null,
      washSoldPct: null,
      washRebuyers: null,
    };
  }
  const washed =
    reading.createSlot !== null &&
    reading.washRule === WASH_RULE &&
    reading.washSold !== undefined &&
    reading.washRebuyers !== undefined;
  const bought = reading.buyers.reduce((sum, b) => sum + b.bought, 0);
  const blockZero = reading.createSlot === null ? undefined : reading.blockZeroBuyers;
  const blockOne = reading.createSlot === null ? undefined : reading.blockOneBuyers;
  const boughtPct = (list: readonly LaunchBuyer[]) =>
    (list.reduce((sum, b) => sum + b.bought, 0) / reading.supply) * 100;
  return {
    firstBuyersSupplyPct: (bought / reading.supply) * 100,
    launchBundledBuyers:
      reading.createSlot === null
        ? null
        : reading.buyers.filter((b) => b.slot !== null && b.slot === reading.createSlot).length,
    devBuySupplyPct: (reading.devBought / reading.supply) * 100,
    blockZeroBuyers: blockZero ? blockZero.length : null,
    blockZeroBoughtPct: blockZero ? boughtPct(blockZero) : null,
    blockOneBuyers: blockOne ? blockOne.length : null,
    blockOneBoughtPct: blockOne ? boughtPct(blockOne) : null,
    washSoldPct: washed ? (reading.washSold! / reading.supply) * 100 : null,
    washRebuyers: washed ? reading.washRebuyers!.length : null,
  };
}

/** The parts of a getTransaction-shaped result this reads. Loose: providers vary the key shape. */
export interface RawLaunchTx {
  blockTime?: number | null;
  slot?: number | null;
  meta?: {
    err?: unknown;
    preTokenBalances?: RawTokenBalance[] | null;
    postTokenBalances?: RawTokenBalance[] | null;
    loadedAddresses?: { writable?: string[]; readonly?: string[] } | null;
  } | null;
  transaction?: {
    message?: { accountKeys?: (string | { pubkey?: string })[] };
  } | null;
}

interface RawTokenBalance {
  accountIndex: number;
  mint?: string;
  owner?: string;
  uiTokenAmount?: { amount?: string };
}

/**
 * The account keys a balance's accountIndex points into: the static keys, then (for a v0/v1
 * transaction in "json" encoding) the lookup-table addresses, writable before readonly.
 * jsonParsed already folds those into accountKeys as objects, with no loadedAddresses.
 */
function accountKeys(tx: RawLaunchTx): string[] {
  const keys = (tx.transaction?.message?.accountKeys ?? []).map((k) =>
    typeof k === "string" ? k : (k?.pubkey ?? ""),
  );
  const loaded = tx.meta?.loadedAddresses;
  if (loaded) keys.push(...(loaded.writable ?? []), ...(loaded.readonly ?? []));
  return keys;
}

/** Per owner, how this transaction moved their balance of `mint`, and the account it moved in. */
function balanceChanges(
  tx: RawLaunchTx,
  mint: string,
): { owners: Map<string, { delta: number; account: string }>; hadPre: boolean } {
  const keys = accountKeys(tx);
  const owners = new Map<string, { delta: number; account: string }>();
  const add = (b: RawTokenBalance, sign: 1 | -1) => {
    if (b.mint !== mint || !b.owner) return;
    const amount = Number(b.uiTokenAmount?.amount ?? 0);
    if (!Number.isFinite(amount)) return;
    const entry = owners.get(b.owner) ?? { delta: 0, account: keys[b.accountIndex] ?? "" };
    entry.delta += sign * amount;
    if (!entry.account) entry.account = keys[b.accountIndex] ?? "";
    owners.set(b.owner, entry);
  };
  const pre = (tx.meta?.preTokenBalances ?? []).filter((b) => b.mint === mint);
  for (const b of pre) add(b, -1);
  for (const b of tx.meta?.postTokenBalances ?? []) add(b, 1);
  return { owners, hadPre: pre.length > 0 };
}

/**
 * The first `maxBuyers` wallets to buy `mint`, from its earliest transactions in order.
 *
 * The first transaction must be the launch: it mints the supply, so no account held the mint
 * before it. Everyone it credits - the bonding curve, which takes the supply, and the dev, whose
 * initial buy rides in the create transaction - is excluded from the buyers for good, which also
 * keeps the curve from counting as a "buyer" each time someone sells into it. After that, any
 * other wallet whose balance goes up is a buyer, in the order it first did. Failed transactions
 * move no balances and are skipped.
 *
 * Returns null when the first transaction isn't a launch (an incomplete history), since the
 * order of buyers would then be wrong.
 */
export function parseLaunchBuyers(
  mint: string,
  txs: readonly RawLaunchTx[],
  maxBuyers: number,
): LaunchBuyersReading | null {
  const ok = txs.filter((tx) => tx && !tx.meta?.err && tx.meta);
  const create = ok[0];
  if (!create) return null;
  const launch = balanceChanges(create, mint);
  if (launch.hadPre || launch.owners.size === 0) return null;

  const excluded = new Set(launch.owners.keys());
  // The curve takes the supply, so it is the create's largest credit; whatever else the create
  // credited is the dev's initial buy (the dev's wallet, or several).
  let supply = 0;
  let curveDelta = 0;
  let curveOwner: string | null = null;
  for (const [owner, { delta }] of launch.owners) {
    supply += delta;
    if (delta > curveDelta) {
      curveDelta = delta;
      curveOwner = owner;
    }
  }
  const slotOf = (tx: RawLaunchTx): number | null =>
    typeof tx.slot === "number" && Number.isFinite(tx.slot) ? tx.slot : null;
  const buyers = new Map<string, LaunchBuyer>();
  const createSlot = slotOf(create);
  const blockZero = new Map<string, LaunchBuyer>();
  const blockOne = new Map<string, LaunchBuyer>();
  // The newest slot read. Transactions come oldest first, so every slot before it was read whole;
  // the last one may be cut off by the page (or the buyer count) and read only in part.
  let lastSlot: number | null = null;
  for (const tx of ok) {
    const slot = slotOf(tx);
    if (slot !== null && (lastSlot === null || slot > lastSlot)) lastSlot = slot;
  }
  /** Whether the read saw past `slot`, so `slot` and everything before it are whole. */
  const readPast = (slot: number) => lastSlot !== null && lastSlot > slot;
  for (const tx of ok.slice(1)) {
    const slot = slotOf(tx);
    const inBlockZero = createSlot !== null && slot === createSlot;
    const inBlockOne = createSlot !== null && slot === createSlot + 1;
    for (const [owner, change] of balanceChanges(tx, mint).owners) {
      if (excluded.has(owner) || change.delta <= 0) continue;
      // A block-zero wallet buying again in block one stays block zero's, counted once.
      const block = inBlockZero ? blockZero : inBlockOne && !blockZero.has(owner) ? blockOne : null;
      if (block && change.account) {
        const known = block.get(owner);
        if (known) known.bought += change.delta;
        else
          block.set(owner, {
            wallet: owner,
            tokenAccount: change.account,
            bought: change.delta,
            slot,
          });
      }
      const known = buyers.get(owner);
      if (known) {
        known.bought += change.delta;
      } else if (buyers.size < maxBuyers && change.account) {
        buyers.set(owner, {
          wallet: owner,
          tokenAccount: change.account,
          bought: change.delta,
          slot: slotOf(tx),
        });
      }
    }
  }
  const devAccounts: LaunchBuyer[] = [];
  for (const [owner, change] of launch.owners) {
    if (owner === curveOwner || change.delta <= 0 || !change.account) continue;
    devAccounts.push({
      wallet: owner,
      tokenAccount: change.account,
      bought: change.delta,
      slot: slotOf(create),
    });
  }
  // A window the read did not see the end of is unknown, not clean (audit 2026-12-08): a busy
  // launch's first page can end inside it, showing a sale without its buy-back. Block one alike.
  const wash =
    createSlot === null || !readPast(createSlot + WASH_WINDOW_SLOTS)
      ? null
      : findWashedBundle(mint, ok.slice(1), createSlot, curveOwner, supply);
  const blockOneWhole = createSlot !== null && readPast(createSlot + 1);
  return {
    buyers: [...buyers.values()],
    launchAt: create.blockTime ? new Date(create.blockTime * 1000) : null,
    supply,
    devBought: Math.max(0, supply - curveDelta),
    devAccounts,
    createSlot,
    blockZeroBuyers: [...blockZero.values()],
    ...(blockOneWhole ? { blockOneBuyers: [...blockOne.values()] } : {}),
    ...(wash ? { washSold: wash.sold, washRebuyers: wash.rebuyers, washRule: WASH_RULE } : {}),
  };
}

/**
 * The slots after the create's that findWashedBundle reads: the create's own and the next 12,
 * about 5 seconds at Solana's ~400 ms slots (user ask 2026-12-05: "only the first ~5s").
 */
export const WASH_WINDOW_SLOTS = 12;
/**
 * The wash rule's version, kept on each reading (LaunchBuyersReading.washRule). 2: buy-backs
 * anywhere in the sale's block (#1408), read only when the read saw past the window (audit
 * 2026-12-08). Readings without it read as unknown.
 */
export const WASH_RULE = 2;
/** The least one wallet must sell in a slot, as % of the supply, for the sale to count as a bundle's. */
export const WASH_MIN_SOLD_PCT = 1;
/** The buy-back must come to within this share of the tokens sold, either way (0.3: 70% to 130%). */
export const WASH_MATCH_TOLERANCE = 0.3;

/**
 * The washed bundle (user ask 2026-12-05): a wallet buys a large piece of the supply in an early
 * block, then in a later block sells it and, in that same block, other wallets buy back about the
 * same amount. Read on its own, the launch then looks clean: the dev or early buyer "sold", block
 * zero is small, and the wallets now holding the bundle look like ordinary buyers.
 *
 * Read off the launch read's transactions (no new call), each slot in the first WASH_WINDOW_SLOTS
 * after the create on its own. A slot matches when the wallets that each sold WASH_MIN_SOLD_PCT of
 * the supply or more in it (across its transactions) were bought back by the other wallets (the
 * curve aside) that bought in the same slot, to within WASH_MATCH_TOLERANCE of what they sold.
 * Every matching slot adds to the total. Until 2026-12-08 only buys in or after the first sale's
 * transaction counted, which missed a bundle that lands the new wallets' buys ahead of the sale
 * in the same block (user report 2026-12-08: Washed read 0% on most coins); the block is the unit,
 * as the pattern is described.
 *
 * What it can't tell: who owns the wallets. A busy slot whose ordinary buyers happen to absorb a
 * sniper's exit at about the same size matches too, which is why it is recorded before anything
 * decides on it.
 */
export function findWashedBundle(
  mint: string,
  txs: readonly RawLaunchTx[],
  createSlot: number,
  curveOwner: string | null,
  supply: number,
): { sold: number; rebuyers: LaunchBuyer[] } {
  const out = { sold: 0, rebuyers: [] as LaunchBuyer[] };
  if (!(supply > 0)) return out;
  const last = createSlot + WASH_WINDOW_SLOTS;
  const slots = new Map<number, Map<string, { delta: number; account: string }>[]>();
  for (const tx of txs) {
    const slot = typeof tx.slot === "number" && Number.isFinite(tx.slot) ? tx.slot : null;
    if (slot === null || slot < createSlot || slot > last) continue;
    const list = slots.get(slot) ?? [];
    list.push(balanceChanges(tx, mint).owners);
    slots.set(slot, list);
  }
  const minSold = (supply * WASH_MIN_SOLD_PCT) / 100;
  const rebuyers = new Map<string, LaunchBuyer>();
  for (const [slot, list] of slots) {
    // Each wallet's sales across the slot (a bundle can sell in pieces).
    const sales = new Map<string, { sold: number }>();
    for (const owners of list) {
      for (const [owner, change] of owners) {
        if (owner === curveOwner || change.delta >= 0) continue;
        const known = sales.get(owner);
        if (known) known.sold += -change.delta;
        else sales.set(owner, { sold: -change.delta });
      }
    }
    const sellers = new Set<string>();
    let sold = 0;
    for (const [owner, sale] of sales) {
      if (sale.sold < minSold) continue;
      sellers.add(owner);
      sold += sale.sold;
    }
    if (sold === 0) continue;
    const bought = new Map<string, LaunchBuyer>();
    for (const owners of list) {
      for (const [owner, change] of owners) {
        if (owner === curveOwner || sellers.has(owner) || change.delta <= 0 || !change.account) continue;
        const known = bought.get(owner);
        if (known) known.bought += change.delta;
        else bought.set(owner, { wallet: owner, tokenAccount: change.account, bought: change.delta, slot });
      }
    }
    const back = [...bought.values()].reduce((sum, b) => sum + b.bought, 0);
    if (Math.abs(back - sold) > sold * WASH_MATCH_TOLERANCE) continue;
    out.sold += sold;
    for (const b of bought.values()) {
      const known = rebuyers.get(b.wallet);
      if (known) known.bought += b.bought;
      else rebuyers.set(b.wallet, b);
    }
  }
  out.rebuyers = [...rebuyers.values()];
  return out;
}

/**
 * The % of `supply` the washed bundle's buy-back wallets (LaunchBuyersReading.washRebuyers) hold
 * now, from their token accounts' current balances (base units; a closed account is 0). 0 when
 * nothing was washed; null when any balance is missing or the supply is unknown, as
 * blockZeroHeldPct.
 */
export function washHeldPct(
  rebuyers: readonly LaunchBuyer[],
  balances: ReadonlyMap<string, number>,
  supply: number,
): number | null {
  return blockZeroHeldPct(rebuyers, balances, supply);
}

/** A buyer left holding under this share of what they bought counts as sold out (dust). */
export const LAUNCH_HOLDING_DUST_SHARE = 0.01;

/**
 * The share of `top10Holders` (wallet addresses, pool and LP already excluded) that are among
 * `sniperWallets` - the launch's first buyers - as a 0-100 percentage. Null with no holder list.
 */
export function sniperShareOfTop10(
  top10Holders: readonly string[],
  sniperWallets: ReadonlySet<string>,
): number | null {
  if (top10Holders.length === 0) return null;
  const snipers = top10Holders.filter((w) => sniperWallets.has(w)).length;
  return (snipers / top10Holders.length) * 100;
}

/**
 * Whether the dev still holds what their launch buy took, from the current balances of the token
 * accounts it landed in (base units; a closed account is 0): holding while more than
 * LAUNCH_HOLDING_DUST_SHARE of it is left, the cut the first buyers' count uses. Null when the
 * dev bought nothing at launch (nothing to follow here) or a balance is missing.
 */
export function devStillHolding(
  devAccounts: readonly LaunchBuyer[] | undefined,
  balances: ReadonlyMap<string, number>,
): boolean | null {
  if (!devAccounts || devAccounts.length === 0) return null;
  let held = 0;
  let bought = 0;
  for (const a of devAccounts) {
    const balance = balances.get(a.tokenAccount);
    if (balance === undefined) return null;
    held += balance;
    bought += a.bought;
  }
  return held > bought * LAUNCH_HOLDING_DUST_SHARE;
}

/**
 * The % of `supply` block zero's wallets (LaunchBuyersReading.blockZeroBuyers) hold now, from
 * their token accounts' current balances (base units, like `supply`; a closed account is 0): the
 * card's, the filters' and the safety screen's "Block 0" (user ask 2026-10-22). 0 for a launch
 * nobody sniped. Null when any balance is missing, as countStillHolding, or the supply is unknown.
 * What they moved to other wallets is not followed.
 */
export function blockZeroHeldPct(
  blockZero: readonly LaunchBuyer[],
  balances: ReadonlyMap<string, number>,
  supply: number,
): number | null {
  if (!(supply > 0)) return null;
  let held = 0;
  for (const b of blockZero) {
    const balance = balances.get(b.tokenAccount);
    if (balance === undefined) return null;
    held += balance;
  }
  return (held / supply) * 100;
}

/**
 * How many of `buyers` still hold, from their token accounts' current balances (base units; a
 * closed account is 0). Null when any balance is missing - a partial count would read low.
 */
export function countStillHolding(
  buyers: readonly LaunchBuyer[],
  balances: ReadonlyMap<string, number>,
): number | null {
  let holding = 0;
  for (const b of buyers) {
    const balance = balances.get(b.tokenAccount);
    if (balance === undefined) return null;
    if (balance > b.bought * LAUNCH_HOLDING_DUST_SHARE) holding += 1;
  }
  return holding;
}

/**
 * The share of the supply a first buyer must still hold to count on the card's, the token view's
 * and the filters' "First buyers holding" (user decision 2026-10-16): 0.1%. The models keep
 * countStillHolding, the figure they were trained on.
 */
export const FIRST_BUYER_SUPPLY_CUT = 0.001;

/**
 * How many of `buyers` hold FIRST_BUYER_SUPPLY_CUT of `supply` or more now, from their token
 * accounts' current balances (base units, like `supply`; a closed account is 0). Null when any
 * balance is missing, as countStillHolding, or the supply is unknown.
 */
export function countHoldingSupplyCut(
  buyers: readonly LaunchBuyer[],
  balances: ReadonlyMap<string, number>,
  supply: number,
): number | null {
  if (!(supply > 0)) return null;
  let holding = 0;
  for (const b of buyers) {
    const balance = balances.get(b.tokenAccount);
    if (balance === undefined) return null;
    if (balance >= supply * FIRST_BUYER_SUPPLY_CUT) holding += 1;
  }
  return holding;
}
