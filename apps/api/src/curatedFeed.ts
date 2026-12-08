import { Prisma, type TokenSnapshot } from "@prisma/client";
import {
  prisma,
  PumpFunClient,
  readCreatorFeeBps,
  type PumpCharityShare,
  WIN_WINDOW_MINUTES,
  GOAL_WINDOW_MINUTES,
  TEN_X_WINDOW_MINUTES,
  GOAL_MULTIPLE,
  tenXVerdict,
  hit2xInWinWindow,
  disqualifiedByDrawdown,
  cleanPeakPriceUsd,
  FILL_LATEST_MS,
  fillStoppedByReturn,
  winTargetRule,
  winTargetSpec,
  contestantSpec,
} from "@trenchscanner/core";
import { donateConfigCharities, expandCharityRecipients } from "./donateGg.js";
import { feeWalletNames } from "./walletNames.js";
import { stonkCardFee, stonkLaunchFees, type StonkLaunchFee } from "./stonkLaunch.js";
import { enrichCreatorFeeDeskRewards } from "./deskRewardMeta.js";
import { SharedBatchCache } from "./sharedCache.js";
import { quoteIconsFor } from "./quoteIcons.js";
import { keptOtcDeskFeeForMint, otcDeskFeeForMint, otcDeskRoster, otcDeskRosterFor } from "./otcDesk.js";
import {
  creatorFeeWalletAddresses,
  OTC_DESKS_LINE,
  paysOtcDesks,
  resolveOtcDeskFee,
  type OtcDeskFee,
  type OtcRewardCoin,
} from "./feeDesks.js";
import {
  cardFeeRecipients,
  feeRecipientsFromAnalysis,
  mergeCharityShares,
  withFeeWalletNames,
  type CardFeeRecipient,
  type FeeWalletName,
  type ParsedFeeRecipient,
} from "./feeRecipients.js";

/**
 * Turning a CuratedAlert into a feed card.
 *
 * The Curated tab and the Live Feed show the same card, because a curated alert IS an alert -
 * the only difference is who picked it. That means a curated alert has to serialize into the
 * exact shape a Match does (alert-time snapshot, latest snapshot, reconciled "now" market cap,
 * peak-since-alert), plus a `curated` block carrying who called it and how the call is going.
 *
 * Keeping this in one place rather than in each route is what stops the two feeds drifting into
 * showing different numbers for the same alert.
 */

/**
 * Attaches each row's token's newest snapshot as `token.snapshots` (zero or one element).
 *
 * Not a nested `snapshots: { orderBy, take: 1 }` include: for a list of parents Prisma sends that
 * as one `WHERE "tokenId" IN (...) ORDER BY "takenAt" DESC` with NO limit and applies the
 * take-1 per parent in memory - so every feed page pulled every snapshot of every token on it
 * (up to ~1,400 a day per token, 30 days kept) out of the largest table in the database, on
 * every poll. This asks for one row per token through the (tokenId, takenAt) index instead.
 *
 * Also attaches `token.creatorFee`: where the coin's creator fee goes, from its TokenSage read
 * (rules 0.19.0), for the card's Dev tile. Null when the read doesn't say. And
 * `token.quoteImageUrl`: the image of the coin it trades against when that isn't SOL, for the
 * pair badge on the card's avatar (user ask 2026-10-22). Null when the quote has no Token row.
 */
export async function withLatestSnapshots<
  T extends { token: { id: string; mintAddress?: string; quoteMint?: string | null } },
>(
  rows: T[],
  // A caller that already knows the page's tokens can start this lookup alongside its own row
  // load and pass the result in, instead of waiting for the rows first.
  latest?: Promise<Map<string, TokenSnapshot>>,
): Promise<
  (T & {
    token: T["token"] & {
      snapshots: TokenSnapshot[];
      creatorFee: CardCreatorFee | null;
      quoteImageUrl: string | null;
    };
  })[]
> {
  const [byToken, fees, quoteImages] = await Promise.all([
    latest ?? sharedLatestSnapshotsByToken(rows.map((r) => r.token.id)),
    sharedCreatorFees.getMany(presentKeys(rows.map((r) => r.token.mintAddress))),
    sharedQuoteImages.getMany(presentKeys(rows.map((r) => r.token.quoteMint))),
  ]);
  return rows.map((r) => {
    const snapshot = byToken.get(r.token.id);
    const creatorFee = (r.token.mintAddress && fees.get(r.token.mintAddress)) || null;
    const quoteImageUrl = (r.token.quoteMint && quoteImages.get(r.token.quoteMint)) || null;
    return { ...r, token: { ...r.token, snapshots: snapshot ? [snapshot] : [], creatorFee, quoteImageUrl } };
  });
}

/**
 * How long one read of a coin's card data (its latest snapshot, creator fee and quote image)
 * answers other readers. Every open tab's feed carries much the same coins, and a model call has
 * them all refetch within seconds (the dashboard's nudge spread): each read those rows again,
 * a newest snapshot alone ~7 KB of holder lists in production, so a burst of N tabs was N reads
 * of the same coins and most of the API's CPU (capacity audit 2026-10-25). Five seconds covers
 * that burst and stays far inside the scan's own cadence and the feed's 45 s poll; the live caps
 * come from /live/market regardless.
 */
const CARD_DATA_SHARE_MS = 5_000;
/** Coins held per cache: a few pages' worth for every reader online, ~10 KB each at most. */
const CARD_DATA_MAX_KEYS = 2_000;

const sharedLatestSnapshots = new SharedBatchCache<TokenSnapshot & CarriedHolderTime>(
  CARD_DATA_SHARE_MS,
  CARD_DATA_MAX_KEYS,
  (ids) => latestSnapshotsByToken(ids),
);
const sharedCreatorFees = new SharedBatchCache<CardCreatorFee>(
  CARD_DATA_SHARE_MS,
  CARD_DATA_MAX_KEYS,
  (mints) => creatorFeesByMint(mints),
);
const sharedQuoteImages = new SharedBatchCache<string>(CARD_DATA_SHARE_MS, CARD_DATA_MAX_KEYS, (mints) =>
  quoteImagesByMint(mints),
);

/** latestSnapshotsByToken, shared across readers for CARD_DATA_SHARE_MS. Treat the rows as read-only. */
export function sharedLatestSnapshotsByToken(
  tokenIds: readonly string[],
): Promise<Map<string, TokenSnapshot & CarriedHolderTime>> {
  return sharedLatestSnapshots.getMany(tokenIds);
}

function presentKeys(keys: readonly (string | null | undefined)[]): string[] {
  return keys.filter((k): k is string => typeof k === "string" && k !== "");
}

const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

/**
 * The image of each non-SOL quote coin: Jupiter's icon for that mint (quoteIcons.ts), else the
 * coin's own Token row image (most quotes are launches the scan tracks). One indexed read for the
 * page's distinct quotes, and none when every pair is in SOL, which is nearly every page. A failed
 * read leaves the badges without images, never the page.
 */
export async function quoteImagesByMint(
  mints: readonly (string | null | undefined)[],
): Promise<Map<string, string>> {
  const unique = [
    ...new Set(mints.filter((m): m is string => typeof m === "string" && m !== "" && m !== WRAPPED_SOL_MINT)),
  ];
  if (unique.length === 0) return new Map();
  const [rows, icons] = await Promise.all([
    prisma.token
      .findMany({
        where: { mintAddress: { in: unique }, imageUrl: { startsWith: "https://" } },
        select: { mintAddress: true, imageUrl: true },
      })
      .catch(() => [] as { mintAddress: string; imageUrl: string | null }[]),
    quoteIconsFor(unique),
  ]);
  const out = new Map(rows.flatMap((r) => (r.imageUrl ? [[r.mintAddress, r.imageUrl] as const] : [])));
  // Jupiter's icon wins: some quote rows carry a paired launch's artwork (quoteIcons.ts).
  for (const [mint, icon] of icons) out.set(mint, icon);
  return out;
}

/**
 * Where a card's coin sends its creator fee (TokenNarrative.feeDestination and feeSummary).
 * `deskLine` is set when OTC Desks' roster names the reward coins for this mint, or when a
 * creator-fee wallet is one of those coins (user ask 2026-10-21). `deskRewards` is those coins,
 * each with the mint when the roster gave one, so a surface that can render tokens can.
 * Destination stays null when TokenSage has not said and only the desk has.
 */
export interface CardCreatorFee {
  destination: string | null;
  summary: string | null;
  /** OTC Desks' reward routing when their roster names this mint (user ask 2026-10-21). */
  deskLine?: string | null;
  /** Each reward coin in `deskLine`: its ticker or shortened mint, and the mint when known. */
  deskRewards?: OtcRewardCoin[] | null;
  /**
   * Creator fee in basis points when the read gave a whole rate from 1 to 10000 (5 is 0.05%).
   * Null when it didn't. The card shows this beside the gift on a holder-reward coin (user ask
   * 2026-10-21).
   */
  bps: number | null;
  /**
   * The charity's name for a Pump.fun charity coin (user ask 2026-10-21). Absent when the coin
   * is not a charity coin, or Pump.fun's payload did not name one. Several charities are named
   * on `recipients` instead of being folded into this one string.
   */
  charityName?: string | null;
  /**
   * Each fee recipient: its name, or the address shortened when it has none, and its share of
   * the fee in basis points when the read gave one.
   */
  recipients?: CardFeeRecipient[] | null;
  /**
   * Who pays the holder rewards in `deskLine` and `deskRewards` when it is not OTC Desks: "Stonk"
   * on a Stonks reward launch (user ask 2026-10-23). Absent means OTC Desks.
   */
  rewardHost?: string | null;
}

/** A loaded charity name is kept this long: the organization on a coin does not move. */
const CHARITY_NAME_OK_MS = 6 * 60 * 60_000;
/** A coin that answered with no name is left alone this long, then asked again. */
const CHARITY_NAME_MISS_MS = 10 * 60_000;
/**
 * A coin whose lookup failed (a timeout, an error, a budget hold) is not asked again for this
 * long: the feed awaits this lookup, so a slow Pump.fun would otherwise cost every poll its full
 * timeout (audit 2026-10-23, PF-2).
 */
const CHARITY_NAME_FAIL_MS = 60_000;
const charityNameCache = new Map<string, { shares: PumpCharityShare[]; until: number }>();

/** One organization, for the heart's single-name sentence. Several stay on `recipients`. */
function singleCharityName(shares: readonly PumpCharityShare[]): string | null {
  return shares.length === 1 ? shares[0]!.name : null;
}

/** The one charity's name when the chain has exactly one charity share and donate.gg named it. */
function singleNamedCharity(chain: readonly ParsedFeeRecipient[]): string | null {
  const charities = chain.filter((recipient) => recipient.kind === "charity");
  return charities.length === 1 && charities[0]!.named ? charities[0]!.label : null;
}

/**
 * Puts loaded charity names onto charity-fee rows (user ask 2026-10-21). Other destinations
 * are left as they were, and a blank name is not attached. `parsed` is the chain recipient
 * list, so a Pump.fun name replaces a shortened address instead of being copied onto every
 * recipient. `shares` is each organization and its percent.
 */
export function applyCharityNames(
  fees: Map<string, CardCreatorFee>,
  names: ReadonlyMap<string, string | null>,
  shares?: ReadonlyMap<string, PumpCharityShare[]>,
  parsed?: ReadonlyMap<string, ParsedFeeRecipient[]>,
): void {
  for (const [mint, fee] of fees) {
    if (fee.destination !== "charity") continue;
    const pump = shares?.get(mint) ?? [];
    const chain = parsed?.get(mint) ?? [];
    const merged = pump.length || chain.length ? mergeCharityShares(chain, pump) : [];
    const name = names.get(mint) ?? singleCharityName(pump) ?? singleNamedCharity(chain);
    if (!name && merged.length === 0) continue;
    fees.set(mint, {
      ...fee,
      ...(name ? { charityName: name } : {}),
      ...(merged.length ? { recipients: merged } : {}),
    });
  }
}

/**
 * Charity names for these mints, from Pump.fun's single-coin endpoint, remembered so a feed
 * poll does not ask again. A transport failure or a budget hold is not remembered: the next
 * read can try. Never throws.
 */
/**
 * Charity shares for these mints, from Pump.fun's single-coin endpoint, remembered so a feed
 * poll does not ask again. A transport failure or a budget hold is kept as no shares for
 * CHARITY_NAME_FAIL_MS, then tried again. Never throws. An empty list is a coin that named no
 * charity.
 */
export async function charitySharesByMint(
  mints: readonly string[],
): Promise<Map<string, PumpCharityShare[]>> {
  const now = Date.now();
  const out = new Map<string, PumpCharityShare[]>();
  const todo: string[] = [];
  for (const mint of mints) {
    const hit = charityNameCache.get(mint);
    if (hit && hit.until > now) {
      if (hit.shares.length) out.set(mint, hit.shares);
      continue;
    }
    todo.push(mint);
  }
  if (todo.length === 0) return out;
  const client = new PumpFunClient({ baseUrl: process.env.PUMPFUN_BASE_URL || undefined });
  await Promise.all(
    todo.map(async (mint) => {
      try {
        const shares = await client.charityShares(mint);
        charityNameCache.set(mint, {
          shares,
          until: now + (shares.length ? CHARITY_NAME_OK_MS : CHARITY_NAME_MISS_MS),
        });
        if (shares.length) out.set(mint, shares);
      } catch {
        // Pump.fun didn't answer. The cards still show the heart; a read in a minute can try.
        charityNameCache.set(mint, { shares: [], until: now + CHARITY_NAME_FAIL_MS });
      }
    }),
  );
  if (charityNameCache.size > 2_000) {
    const extra = charityNameCache.size - 2_000;
    let dropped = 0;
    for (const key of charityNameCache.keys()) {
      if (dropped >= extra) break;
      charityNameCache.delete(key);
      dropped += 1;
    }
  }
  return out;
}

/** The single charity name, when Pump.fun named exactly one. Several are on charitySharesByMint. */
export async function charityNamesByMint(mints: readonly string[]): Promise<Map<string, string>> {
  const shares = await charitySharesByMint(mints);
  const out = new Map<string, string>();
  for (const [mint, list] of shares) {
    const name = singleCharityName(list);
    if (name) out.set(mint, name);
  }
  return out;
}

/**
 * The creator-fee read for each mint that has one, in one primary-key lookup. A failed lookup
 * leaves the cards without it rather than failing the feed: it is a tooltip line. The desk
 * roster is asked on the token page (`waitForDesk`); a feed uses the roster already in hand.
 *
 * The rate is feeCreatorBps when a read has stored it. Rows from before that column still keep
 * creator_fee_bps inside the analysis document, and only a holder-reward coin with no column
 * reads that one number (user ask 2026-10-21). A basic read outside the band does not keep the
 * document, so the column is what those cards use after the next read.
 */
export async function creatorFeesByMint(
  mints: readonly (string | undefined)[],
  opts?: { waitForDesk?: boolean },
): Promise<Map<string, CardCreatorFee>> {
  const unique = [...new Set(mints.filter((m): m is string => typeof m === "string" && m !== ""))];
  if (unique.length === 0) return new Map();
  const [rows, roster, stonkMints] = await Promise.all([
    prisma.$queryRaw<
      {
        mintAddress: string;
        feeDestination: string | null;
        feeSummary: string | null;
        storedBps: number | null;
        analysisBps: string | null;
        feeRecipients: unknown;
        feeAdmin: string | null;
        marketCreator: string | null;
      }[]
    >`
      SELECT "mintAddress", "feeDestination", "feeSummary", "feeCreatorBps" AS "storedBps",
             CASE
               WHEN "feeCreatorBps" IS NULL AND "feeDestination" = 'holder_rewards'
               THEN "analysis" #>> '{market,creator_fee,creator_fee_bps}'
               ELSE NULL
             END AS "analysisBps",
             "analysis" #> '{market,creator_fee,recipients}' AS "feeRecipients",
             "analysis" #>> '{market,creator_fee,admin}' AS "feeAdmin",
             "analysis" #>> '{market,creator}' AS "marketCreator"
      FROM "TokenNarrative"
      WHERE "mintAddress" = ANY(${unique}::text[])
        AND "feeDestination" IS NOT NULL`.catch(() => []),
    // One coin's card on the token page (a lookup) also asks the host about that coin alone when
    // the sweep did not reach it (otcDeskRosterFor). A feed's many cards use the roster in hand.
    (opts?.waitForDesk === true && unique.length === 1
      ? otcDeskRosterFor(unique[0]!, { wait: true })
      : otcDeskRoster({ wait: opts?.waitForDesk === true })
    ).catch(() => new Map<string, OtcDeskFee>()),
    // Stonks coins: TokenSage reads Pump.fun's fee config only, so StonkFun says where theirs go.
    prisma.token
      .findMany({
        where: { mintAddress: { in: unique }, launchpad: "stonks" },
        select: { mintAddress: true },
      })
      .then((list) => list.map((t) => t.mintAddress))
      .catch(() => [] as string[]),
  ]);
  // Kept answers on a feed (the rest are read behind the request); the token page waits.
  const stonkFees =
    stonkMints.length > 0
      ? await stonkLaunchFees(stonkMints, { wait: opts?.waitForDesk === true }).catch(
          () => new Map<string, StonkLaunchFee>(),
        )
      : new Map<string, StonkLaunchFee>();
  const walletsOf = new Map<string, string[]>();
  const parsedRecipients = new Map<string, ParsedFeeRecipient[]>();
  for (const r of rows) {
    const recipients = feeRecipientsFromAnalysis(jsonValue(r.feeRecipients));
    if (recipients.length) parsedRecipients.set(r.mintAddress, recipients);
    // Holder-reward coins pay a wallet too. Skipping them left an OTC desk's reward
    // coins off the card, so the gift rendered with no token.
    if (
      r.feeDestination !== "wallet" &&
      r.feeDestination !== "split" &&
      r.feeDestination !== "holder_rewards"
    )
      continue;
    walletsOf.set(
      r.mintAddress,
      creatorFeeWalletAddresses(
        { recipients: jsonValue(r.feeRecipients), admin: r.feeAdmin },
        r.marketCreator,
      ),
    );
  }
  // Each donation PDA as the charities on its donate.gg config, named and split (user ask
  // 2026-10-23). Pump.fun is asked below only for a charity coin donate.gg did not name.
  const charityConfigs = rows.flatMap((r) =>
    r.feeDestination === "charity"
      ? (parsedRecipients.get(r.mintAddress) ?? []).flatMap((p) => (p.configId ? [p.configId] : []))
      : [],
  );
  if (charityConfigs.length > 0) {
    const configs = await donateConfigCharities(charityConfigs);
    for (const r of rows) {
      const parsed = parsedRecipients.get(r.mintAddress);
      if (r.feeDestination === "charity" && parsed) {
        parsedRecipients.set(r.mintAddress, expandCharityRecipients(parsed, configs));
      }
    }
  }
  // TrenchScanner's own name for each fee wallet, and a KOL's picture (user ask 2026-10-23).
  const feeWallets = [...parsedRecipients.values()].flatMap((list) =>
    list.flatMap((r) => (r.address && !r.named && r.kind !== "charity" ? [r.address] : [])),
  );
  const stonkDevs = [...stonkFees.values()].flatMap((fee) =>
    fee.mode === "standard" && fee.creator ? [fee.creator] : [],
  );
  let walletNames = new Map<string, FeeWalletName>();
  if (feeWallets.length + stonkDevs.length > 0) {
    walletNames = await feeWalletNames([...feeWallets, ...stonkDevs]);
    if (walletNames.size > 0) {
      for (const [mint, list] of parsedRecipients) {
        parsedRecipients.set(mint, withFeeWalletNames(list, walletNames));
      }
    }
  }
  const out = new Map<string, CardCreatorFee>();
  // One roster row. The sentence and its coins are written together, including when
  // the feed has not waited and both are still empty. A creator-fee wallet that is an
  // OTC coin supplies that coin's basket; the pump mint's own row still wins.
  // A coin paying OTC Desks' own fee wallet past the roster sweep (user report 2026-10-23):
  // its kept one-coin answer, else the desk sentence alone, so the card shows the desk's gift
  // and not a wallet. Its reward coins are asked for behind the request, for the next poll.
  const deskFields = (mint: string): Pick<CardCreatorFee, "deskLine" | "deskRewards"> => {
    const wallets = walletsOf.get(mint);
    const desk = resolveOtcDeskFee(mint, wallets, roster);
    if (desk) return { deskLine: desk.line, deskRewards: desk.rewards };
    if (!paysOtcDesks(wallets)) return { deskLine: null, deskRewards: null };
    const kept = keptOtcDeskFeeForMint(mint);
    if (kept) return { deskLine: kept.line, deskRewards: kept.rewards };
    if (kept === undefined) void otcDeskFeeForMint(mint).catch(() => null);
    return { deskLine: OTC_DESKS_LINE, deskRewards: null };
  };
  for (const r of rows) {
    if (!r.feeDestination) continue;
    const parsed = parsedRecipients.get(r.mintAddress) ?? [];
    out.set(r.mintAddress, {
      destination: r.feeDestination,
      summary: r.feeSummary,
      bps: readCreatorFeeBps(r.storedBps ?? r.analysisBps),
      recipients: parsed.length ? cardFeeRecipients(parsed) : null,
      ...deskFields(r.mintAddress),
    });
  }
  const charityMints = [...out].filter(([, fee]) => fee.destination === "charity").map(([mint]) => mint);
  if (charityMints.length > 0) {
    const unnamed = charityMints.filter((mint) => {
      const charities = (parsedRecipients.get(mint) ?? []).filter((p) => p.kind === "charity");
      return charities.length === 0 || charities.some((p) => !p.named);
    });
    const shares =
      unnamed.length > 0 ? await charitySharesByMint(unnamed) : new Map<string, PumpCharityShare[]>();
    const names = new Map<string, string>();
    for (const [mint, list] of shares) {
      const name = singleCharityName(list);
      if (name) names.set(mint, name);
    }
    applyCharityNames(out, names, shares, parsedRecipients);
  }
  // A Stonks coin's own routing, unless TokenSage already read one (user ask 2026-10-23).
  for (const [mint, fee] of stonkFees) {
    if (out.get(mint)?.destination) continue;
    out.set(mint, stonkCardFee(fee, fee.creator ? walletNames.get(fee.creator) : undefined));
  }
  for (const mint of unique) {
    if (out.has(mint)) continue;
    const desk = resolveOtcDeskFee(mint, walletsOf.get(mint), roster);
    if (!desk) continue;
    out.set(mint, {
      destination: null,
      summary: null,
      bps: null,
      deskLine: desk.line,
      deskRewards: desk.rewards,
    });
  }
  await enrichCreatorFeeDeskRewards(out);
  return out;
}

/** jsonb from a raw query, including a driver that handed the column back as text. */
function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

export async function latestSnapshotsByToken(
  tokenIds: readonly string[],
): Promise<Map<string, TokenSnapshot & CarriedHolderTime>> {
  const ids = [...new Set(tokenIds)];
  if (ids.length === 0) return new Map();
  // The newest row carries the holder reading - the list, its clusters and its same-minute
  // groups - only when it was a new reading (worker holderListWrites.ts), so the newest reading
  // before it rides along: the token view's bubble map and top holders read the card's latest
  // snapshot first, and a reading means the same whichever row it came from. Bounded to
  // CARRIED_HOLDER_LIST_MS before the row, like withCarriedHolderList.
  const snapshots = await prisma.$queryRaw<
    (TokenSnapshot & {
      carriedHolders: Prisma.JsonValue | null;
      carriedClusters: Prisma.JsonValue | null;
      carriedSameTime: Prisma.JsonValue | null;
      carriedAt: Date | null;
      carriedBalancesAt: Date | null;
      carriedChainReadAt: Date | null;
      carriedNextReadAt: Date | null;
    })[]
  >`
    SELECT s.*, h."linkedHolders" AS "carriedHolders", h."linkedClusters" AS "carriedClusters",
           h."sameTimeClusters" AS "carriedSameTime", h."takenAt" AS "carriedAt",
           h."holderBalancesAt" AS "carriedBalancesAt", h."holderChainReadAt" AS "carriedChainReadAt",
           h."holderNextReadAt" AS "carriedNextReadAt"
    FROM unnest(${ids}::text[]) AS t(id)
    CROSS JOIN LATERAL (
      SELECT * FROM "TokenSnapshot" WHERE "tokenId" = t.id ORDER BY "takenAt" DESC LIMIT 1
    ) s
    LEFT JOIN LATERAL (
      SELECT "linkedHolders", "linkedClusters", "sameTimeClusters", "takenAt",
             "holderBalancesAt", "holderChainReadAt", "holderNextReadAt" FROM "TokenSnapshot"
      WHERE s."linkedHolders" IS NULL
        AND "tokenId" = t.id
        AND "takenAt" < s."takenAt"
        AND "takenAt" >= s."takenAt" - make_interval(secs => ${CARRIED_HOLDER_LIST_MS / 1000}::float8)
        AND "linkedHolders" IS NOT NULL
      ORDER BY "takenAt" DESC
      LIMIT 1
    ) h ON true`;
  return new Map(
    snapshots.map(
      ({
        carriedHolders,
        carriedClusters,
        carriedSameTime,
        carriedAt,
        carriedBalancesAt,
        carriedChainReadAt,
        carriedNextReadAt,
        ...s
      }) => [
        s.tokenId,
        s.linkedHolders === null && carriedHolders !== null
          ? {
              ...s,
              linkedHolders: carriedHolders,
              linkedClusters: s.linkedClusters ?? carriedClusters,
              sameTimeClusters: s.sameTimeClusters ?? carriedSameTime,
              ...(carriedAt ? { holdersAt: carriedChainReadAt ?? carriedAt } : {}),
              ...(carriedBalancesAt ? { holderBalancesAt: carriedBalancesAt } : {}),
              ...(carriedChainReadAt ? { holderChainReadAt: carriedChainReadAt } : {}),
              ...(carriedNextReadAt ? { holderNextReadAt: carriedNextReadAt } : {}),
            }
          : s,
      ],
    ),
  );
}

/**
 * How far back of a snapshot the newest holder list is looked for. A coin whose list is still
 * being read has one at most HOLDER_LIST_REWRITE_MS (10 min) before any of its rows; two hours
 * covers a coin that left the band, and bounds the index walk for one that never had a list.
 */
const CARRIED_HOLDER_LIST_MS = 2 * 3_600_000;

/**
 * On a snapshot whose holder reading was carried from an earlier row: when that list was taken
 * (its chain read, else that row's takenAt). Not the balance-stream time, which moves on a trade
 * without a new read of who the holders are, and not this row's own takenAt (a scan every few
 * seconds). The token view's "Last updated" and its countdown count from this. Absent on a row
 * carrying its own list.
 */
export interface CarriedHolderTime {
  holdersAt?: Date;
}

/**
 * A snapshot with the coin's newest holder reading before it when its own list is null - the
 * single-row form of what latestSnapshotsByToken does for a page (see there).
 */
export async function withCarriedHolderList<
  S extends {
    tokenId: string;
    takenAt: Date;
    linkedHolders: Prisma.JsonValue | null;
    linkedClusters?: Prisma.JsonValue | null;
    sameTimeClusters?: Prisma.JsonValue | null;
  },
>(snapshot: S | null): Promise<(S & CarriedHolderTime) | null> {
  if (snapshot === null || snapshot.linkedHolders !== null) return snapshot;
  const carried = await prisma.tokenSnapshot.findFirst({
    where: {
      tokenId: snapshot.tokenId,
      takenAt: { lt: snapshot.takenAt, gte: new Date(snapshot.takenAt.getTime() - CARRIED_HOLDER_LIST_MS) },
      linkedHolders: { not: Prisma.DbNull },
    },
    orderBy: { takenAt: "desc" },
    select: {
      linkedHolders: true,
      linkedClusters: true,
      sameTimeClusters: true,
      takenAt: true,
      holderBalancesAt: true,
      holderChainReadAt: true,
      holderNextReadAt: true,
    },
  });
  return carried === null
    ? snapshot
    : {
        ...snapshot,
        linkedHolders: carried.linkedHolders,
        linkedClusters: snapshot.linkedClusters ?? carried.linkedClusters,
        sameTimeClusters: snapshot.sameTimeClusters ?? carried.sameTimeClusters,
        holdersAt: carried.holderChainReadAt ?? carried.takenAt,
        ...(carried.holderBalancesAt ? { holderBalancesAt: carried.holderBalancesAt } : {}),
        ...(carried.holderChainReadAt ? { holderChainReadAt: carried.holderChainReadAt } : {}),
        ...(carried.holderNextReadAt ? { holderNextReadAt: carried.holderNextReadAt } : {}),
      };
}

/**
 * withCarriedHolderList for a page of snapshots read by id (the Stream's entry rows), in one
 * statement: each row without a list gets the coin's newest reading before it, the same bound.
 */
export async function withCarriedHolderLists<
  S extends {
    id: string;
    linkedHolders: Prisma.JsonValue | null;
    linkedClusters?: Prisma.JsonValue | null;
    sameTimeClusters?: Prisma.JsonValue | null;
  },
>(snapshots: readonly S[]): Promise<(S & CarriedHolderTime)[]> {
  const ids = snapshots.filter((s) => s.linkedHolders === null).map((s) => s.id);
  if (ids.length === 0) return [...snapshots];
  const rows = await prisma.$queryRaw<
    {
      id: string;
      linkedHolders: Prisma.JsonValue;
      linkedClusters: Prisma.JsonValue | null;
      sameTimeClusters: Prisma.JsonValue | null;
      takenAt: Date;
      holderBalancesAt: Date | null;
      holderChainReadAt: Date | null;
      holderNextReadAt: Date | null;
    }[]
  >`
    SELECT s.id, h."linkedHolders", h."linkedClusters", h."sameTimeClusters", h."takenAt",
           h."holderBalancesAt", h."holderChainReadAt", h."holderNextReadAt"
    FROM unnest(${ids}::text[]) AS t(id)
    JOIN "TokenSnapshot" s ON s.id = t.id
    CROSS JOIN LATERAL (
      SELECT "linkedHolders", "linkedClusters", "sameTimeClusters", "takenAt",
             "holderBalancesAt", "holderChainReadAt", "holderNextReadAt" FROM "TokenSnapshot"
      WHERE "tokenId" = s."tokenId"
        AND "takenAt" < s."takenAt"
        AND "takenAt" >= s."takenAt" - make_interval(secs => ${CARRIED_HOLDER_LIST_MS / 1000}::float8)
        AND "linkedHolders" IS NOT NULL
      ORDER BY "takenAt" DESC
      LIMIT 1
    ) h`;
  const carriedById = new Map(rows.map((r) => [r.id, r]));
  return snapshots.map((s) => {
    const carried = s.linkedHolders === null ? carriedById.get(s.id) : undefined;
    return carried === undefined
      ? s
      : {
          ...s,
          linkedHolders: carried.linkedHolders,
          linkedClusters: s.linkedClusters ?? carried.linkedClusters,
          sameTimeClusters: s.sameTimeClusters ?? carried.sameTimeClusters,
          holdersAt: carried.holderChainReadAt ?? carried.takenAt,
          ...(carried.holderBalancesAt ? { holderBalancesAt: carried.holderBalancesAt } : {}),
          ...(carried.holderChainReadAt ? { holderChainReadAt: carried.holderChainReadAt } : {}),
          ...(carried.holderNextReadAt ? { holderNextReadAt: carried.holderNextReadAt } : {}),
        };
  });
}

/**
 * The token columns a card carries: everything but the AI text read (aiTextScores), which is a
 * model input the worker keeps on the row, not something any card shows - every card on every
 * poll was shipping it.
 */
export const TOKEN_CARD_SELECT = {
  id: true,
  mintAddress: true,
  symbol: true,
  name: true,
  pairAddress: true,
  // Where it launched (Pump.fun, Stonks, Float...), for the card's launchpad pill.
  launchpad: true,
  // The coin it trades against, for the card's quote pill when that isn't SOL.
  quoteMint: true,
  quoteSymbol: true,
  imageUrl: true,
  firstSeenAt: true,
  hasTwitter: true,
  hasTelegram: true,
  hasWebsite: true,
  // The coin's own X, Telegram and website, for the card's link pills (Settings › Feed appearance).
  twitterUrl: true,
  telegramUrl: true,
  websiteUrl: true,
  narrativeTags: true,
  description: true,
  discoverySource: true,
  dexBoosted: true,
  // DexScreener token info (user ask 2026-10-21). The checked-at column stays off the card.
  dexInfo: true,
  dexInfoPaidAt: true,
  dexInfoUpdated: true,
  firstInBandAt: true,
  lastViewedAt: true,
  liveMarketCapUsd: true,
  livePriceUsd: true,
  liveDataAt: true,
  lastLiveAt: true,
  lastMcapUsd: true,
  // The last measured wallet readings, for a card whose snapshots lack one (rationed checks).
  lastEmptyTop10WalletPct: true,
  lastFreshTop10WalletPct: true,
} satisfies Prisma.TokenSelect;

/** Everything a curated card needs, in one Prisma include - plus withLatestSnapshots. */
export const curatedAlertInclude = {
  token: { select: TOKEN_CARD_SELECT },
  snapshot: true,
  candidateOutcome: {
    select: {
      anchorAt: true,
      anchorPriceUsd: true,
      peak1hPriceUsd: true,
      low1hPriceUsd: true,
      lowBefore2xPriceUsd: true,
      peak24hPriceUsd: true,
      peak24hAt: true,
      peakBeforeStopPriceUsd: true,
      peakBeforeStop60mPriceUsd: true,
      stopped60mAt: true,
      hit2xAt: true,
      finalizedAt: true,
      finalized24hAt: true,
      peak1hReturnPct: true,
      maxDrawdown1hPct: true,
      hit2xIn15m: true,
      hit2xIn1h: true,
      hit4xIn1h: true,
      hit10xIn1h: true,
      disqualified: true,
      peak24hReturnPct: true,
      runPeakMinutes: true,
      // The fill target's running grade and verdict (core's curation/fillTarget.ts), for the
      // card's verdict when WIN_TARGET_RULE reports it.
      fillPriceUsd: true,
      fillHit2xAt: true,
      fillStoppedAt: true,
      fillWin: true,
      fillReturnPct: true,
    },
  },
} satisfies Prisma.CuratedAlertInclude;

export type CuratedAlertWithRelations = Awaited<
  ReturnType<
    typeof withLatestSnapshots<Prisma.CuratedAlertGetPayload<{ include: typeof curatedAlertInclude }>>
  >
>[number];

/** How one curated call is going / went, resolved from the freshest source available. */
export interface OutcomeView {
  /**
   * watching: the 15-minute win window is still open. won/missed/disqualified: the verdict.
   * unknown: the training row was pruned before its copies landed - surfaced honestly rather
   * than guessed at.
   */
  status: "watching" | "won" | "missed" | "disqualified" | "unknown";
  /** True the moment a 2x is observed inside the win window - the badge flips right then. */
  hit2x: boolean;
  /** Whether the run went on to clear the 4x goal within 30 minutes. Null until it's knowable. */
  hitGoal: boolean | null;
  /**
   * The third tier: whether the run reached 10x within an hour, before the stop. Null until it's
   * knowable, and on calls from before the tier existed (they never tracked it).
   */
  hitTenX: boolean | null;
  /** Final once the goal window closes; the running peak-so-far before that. */
  peak1hReturnPct: number | null;
  maxDrawdown1hPct: number | null;
  /** The run peak: keeps climbing for winners until their 24h watch ends. */
  peak24hReturnPct: number | null;
  /** Minutes from the alert to the run peak so far; null until it has traded above the alert price. */
  runPeakMinutes: number | null;
  /** The 24h book is closed - every number above is final. */
  finalized: boolean;
  /** Minutes left in the WIN window, for the countdown badge. Null once it has closed. */
  minutesLeft: number | null;
  /**
   * Present only when the verdict above is the fill target's (WIN_TARGET_RULE=fill30 and the call
   * has a fill): the window the card counts down, the stop, the fill the 2x is measured from and,
   * once the trade is out, its return after costs. Absent, the verdict is the classic rule's.
   */
  target?: {
    rule: "fill30";
    windowMinutes: number;
    stopPct: number;
    fillPriceUsd: number | null;
    returnPct: number | null;
  };
}

/** The fill target's columns as a copy (CuratedAlert, Match) carries them. */
interface FillCopy {
  fillPriceUsd?: number | null;
  fillWin?: boolean | null;
  fillReturnPct?: number | null;
}
/** The fill target's running grade on an open grading row. */
interface FillLive extends FillCopy {
  fillHit2xAt?: Date | null;
  fillStoppedAt?: Date | null;
}

type OutcomeSources = Pick<
  CuratedAlertWithRelations,
  | "createdAt"
  | "peak1hReturnPct"
  | "maxDrawdown1hPct"
  | "hit2xIn15m"
  | "hit2xIn1h"
  | "hit4xIn1h"
  | "hit10xIn1h"
  | "disqualified"
  | "peak24hReturnPct"
  | "runPeakMinutes"
  | "outcomeFinalizedAt"
> &
  FillCopy & {
    candidateOutcome:
      (Omit<NonNullable<CuratedAlertWithRelations["candidateOutcome"]>, keyof FillLive> & FillLive) | null;
  };

/**
 * Resolves an alert's outcome from the freshest source available: the live CandidateOutcome link
 * while it exists (updated every watcher tick), the columns copied onto the alert after the
 * training row has been pruned.
 *
 * The verdict lands when the 15-minute win window closes; hit2x flips the moment a 2x is observed
 * inside it, so the badge can show the win before the window is up. The 4x goal settles when the
 * 30-minute goal window closes.
 */
/**
 * A call's Peak. Once the coin's own minute closes vouch for it (peakCheckedAt, worker
 * jobs/candlePeaks.ts), its market-cap high since the call alone - replaced by the candles, lower
 * included, so a stale or wicked watcher reading can't put a bad high back; the card folds its
 * "Now" in between candle reads, as a filter alert's does. Before that, the better of its run peak
 * (watched only while its grading row is - 30 minutes for a call that didn't double) and that
 * high, which the readings only raise: the run peak alone made a card's Peak walk back once the
 * live price that had overtaken it fell. A filter alert's Peak follows the same rule
 * (matchPeakPct).
 */
export function callPeakPct(
  runPeakPct: number | null,
  alert: { peakMcapUsd: number | null; anchorMcapUsd: number; peakCheckedAt: Date | null },
): number | null {
  const athPct =
    alert.peakMcapUsd !== null && alert.anchorMcapUsd > 0
      ? (alert.peakMcapUsd / alert.anchorMcapUsd - 1) * 100
      : null;
  const fromAth = athPct !== null && Number.isFinite(athPct) && athPct > 0 ? athPct : null;
  if (alert.peakCheckedAt != null || runPeakPct === null) return fromAth;
  return fromAth === null ? runPeakPct : Math.max(runPeakPct, fromAth);
}

/**
 * A filter alert's Peak, by callPeakPct's rule: its tracked ATH (peakReturnPct) alone once the
 * candles vouch for it, else that or, while it has none, its grading row's run peak.
 */
export function matchPeakPct(
  match: { peakReturnPct: number | null; peakCheckedAt: Date | null },
  runPeakPct: number | null,
): number | null {
  if (match.peakCheckedAt != null) return match.peakReturnPct;
  return match.peakReturnPct ?? runPeakPct;
}

/**
 * When a call's Peak (callPeakPct, same inputs) came: its run peak's moment (runPeakMinutes after
 * the call) when that is the Peak, else its market-cap high's (peakMcapAt). Null when the Peak or
 * its time is unknown. A card a call folds into re-bases the call's Peak onto the filter alert's
 * price only when it came at or after that alert (foldedCallPeakPct).
 */
export function callPeakAt(
  runPeakPct: number | null,
  runPeakMinutes: number | null,
  alert: {
    createdAt: Date;
    peakMcapUsd: number | null;
    peakMcapAt: Date | null;
    anchorMcapUsd: number;
    peakCheckedAt: Date | null;
  },
): Date | null {
  const peak = callPeakPct(runPeakPct, alert);
  if (peak === null) return null;
  if (alert.peakCheckedAt == null && peak === runPeakPct && runPeakMinutes !== null) {
    return new Date(alert.createdAt.getTime() + runPeakMinutes * 60_000);
  }
  return peak === callPeakPct(null, alert) ? alert.peakMcapAt : null;
}

/**
 * A call's Peak as a return on the market cap of the filter alert it folded into, or null when it
 * can't count there: it came before that alert (a run that peaked and pulled back before the
 * filter fired is no run above the filter's price), or its time is unknown.
 */
export function foldedCallPeakPct(
  call: { peakMcapUsd: number | null; peakAt: Date | null },
  matchedAt: Date,
  alertMcapUsd: number,
): number | null {
  if (call.peakMcapUsd === null || call.peakAt === null || !(alertMcapUsd > 0)) return null;
  if (call.peakAt.getTime() < matchedAt.getTime()) return null;
  const pct = (call.peakMcapUsd / alertMcapUsd - 1) * 100;
  return Number.isFinite(pct) ? pct : null;
}

export function resolveOutcome(alert: OutcomeSources): OutcomeView {
  const classic = resolveClassicOutcome(alert);
  return winTargetRule() === "fill30" ? (fillOutcome(alert, classic) ?? classic) : classic;
}

/**
 * The fill target's reading of a call (core's curation/fillTarget.ts), laid over the classic view:
 * the peaks and the run stay as they are (measured from the alert price), the verdict, the
 * countdown and the tiers follow the fill. Null when the call has no fill to grade from, and the
 * classic verdict stands (curation/winTarget.ts).
 *
 * "disqualified" is a stop-out here as it is on the classic rule: the badge reads "Stopped out".
 * The 4x and 10x tiers are the classic ones, shown only on a call that also won on the fill.
 */
function fillOutcome(alert: OutcomeSources, classic: OutcomeView, now = Date.now()): OutcomeView | null {
  if (classic.status === "unknown") return null;
  const live = alert.candidateOutcome;
  const spec = winTargetSpec("fill30");
  const view = (
    status: "watching" | "won" | "missed" | "disqualified",
    fillPriceUsd: number | null,
    returnPct: number | null,
    minutesLeft: number | null,
  ): OutcomeView => ({
    ...classic,
    status,
    hit2x: status === "won",
    hitGoal: status === "won" ? classic.hitGoal : status === "watching" ? null : false,
    hitTenX: status === "won" ? classic.hitTenX : status === "watching" ? null : false,
    minutesLeft,
    target: {
      rule: "fill30",
      windowMinutes: spec.windowMinutes,
      stopPct: spec.stopPct,
      fillPriceUsd,
      returnPct,
    },
  });
  const settled = (row: FillCopy, stopped: boolean): OutcomeView | null =>
    row.fillWin == null
      ? null
      : view(
          row.fillWin ? "won" : stopped ? "disqualified" : "missed",
          row.fillPriceUsd ?? null,
          row.fillReturnPct ?? null,
          null,
        );

  if (live?.finalizedAt != null) return settled(live, live.fillStoppedAt != null);
  if (alert.hit2xIn1h != null) return settled(alert, fillStoppedByReturn(alert.fillReturnPct));
  if (!live) return null;

  const elapsedMs = now - live.anchorAt.getTime();
  const minutesLeft = Math.max(0, Math.round(spec.windowMinutes - elapsedMs / 60_000));
  const fill = live.fillPriceUsd ?? null;
  if (fill === null) {
    // No fill yet: watched for as long as one can still land, with a minute for the watcher's
    // tick to be stored. Past that there is no trade to grade, and the classic verdict stands.
    return elapsedMs <= FILL_LATEST_MS + 60_000 ? view("watching", null, null, minutesLeft) : null;
  }
  if (live.fillHit2xAt != null) return view("won", fill, null, null);
  if (live.fillStoppedAt != null) return view("disqualified", fill, null, null);
  if (elapsedMs >= spec.windowMinutes * 60_000) return view("missed", fill, null, null);
  return view("watching", fill, null, minutesLeft);
}

function resolveClassicOutcome(alert: OutcomeSources): OutcomeView {
  const live = alert.candidateOutcome;
  const pctFrom = (price: number, anchor: number) => ((price - anchor) / anchor) * 100;

  const peaks = {
    peak1hReturnPct: live ? pctFrom(live.peak1hPriceUsd, live.anchorPriceUsd) : alert.peak1hReturnPct,
    maxDrawdown1hPct: live ? pctFrom(live.low1hPriceUsd, live.anchorPriceUsd) : alert.maxDrawdown1hPct,
    peak24hReturnPct:
      alert.peak24hReturnPct ??
      live?.peak24hReturnPct ??
      (live ? pctFrom(live.peak24hPriceUsd, live.anchorPriceUsd) : null),
    runPeakMinutes:
      alert.runPeakMinutes ??
      live?.runPeakMinutes ??
      (live?.peak24hAt ? (live.peak24hAt.getTime() - live.anchorAt.getTime()) / 60_000 : null),
  };

  // The stored verdict, from whichever source has it. hit2xIn1h is THE bar (2x within 15 minutes
  // since 2026-10-05; the name predates it), and every graded row carries it - the migration
  // re-graded older rows under the current windows.
  const stored =
    live?.finalizedAt != null
      ? {
          won: live.hit2xIn1h,
          disqualified: live.disqualified,
          hitGoal: live.hit4xIn1h,
          hitTenX: live.hit10xIn1h ?? alert.hit10xIn1h,
        }
      : alert.hit2xIn1h != null
        ? {
            won: alert.hit2xIn1h,
            disqualified: alert.disqualified,
            hitGoal: alert.hit4xIn1h,
            hitTenX: alert.hit10xIn1h,
          }
        : null;

  // The 10x tier settles up to an hour after the alert - past the 4x - so a clean winner's row can
  // carry its 2x/4x verdict while the 10x is still open; that part is read off the live aggregates.
  // The same rule the watcher applies (tenXVerdict), for a clean win.
  const tenXOf = (storedTenX: boolean | null): boolean | null => {
    if (storedTenX !== null || !live) return storedTenX;
    const hourClosed = Date.now() - live.anchorAt.getTime() >= TEN_X_WINDOW_MINUTES * 60_000;
    return tenXVerdict(live, true, hourClosed);
  };

  if (stored) {
    return {
      status: stored.disqualified ? "disqualified" : stored.won ? "won" : "missed",
      hit2x: stored.won === true,
      hitGoal: stored.hitGoal,
      hitTenX: stored.won === true && !stored.disqualified ? tenXOf(stored.hitTenX) : false,
      ...peaks,
      finalized: alert.outcomeFinalizedAt != null,
      minutesLeft: null,
    };
  }

  // The row closed with no verdict: no price was ever seen inside the win window (the worker was
  // down, or the mint had no price), so nothing was measured - the watcher retires such a row
  // ungraded and stamps only the closing time on the alert. Not a miss: the unmoved aggregates
  // below would read as one, and the hit-rate report leaves these out of pending and graded alike.
  const ungraded = live
    ? live.finalized24hAt != null && live.finalizedAt == null
    : alert.outcomeFinalizedAt != null;
  if (ungraded) {
    return {
      status: "unknown",
      hit2x: false,
      hitGoal: null,
      hitTenX: null,
      peak1hReturnPct: null,
      maxDrawdown1hPct: null,
      peak24hReturnPct: null,
      runPeakMinutes: null,
      finalized: true,
      minutesLeft: null,
    };
  }

  if (live) {
    // Everything below is derived from the live aggregates rather than waiting on the row to
    // finalize - same rules the watcher will apply, just applied now.
    const hit2x = hit2xInWinWindow(live);
    // Held to the same stop as the 2x - a run that breached -50% first stopped its buyer out.
    // Judged on the peak before the stop, as the watcher does (see cleanPeakPriceUsd).
    const hitGoal =
      hit2x &&
      !disqualifiedByDrawdown(live) &&
      cleanPeakPriceUsd(live) >= live.anchorPriceUsd * GOAL_MULTIPLE;
    const elapsedMin = (Date.now() - live.anchorAt.getTime()) / 60_000;
    // Only a clean win can reach the tier - the peak alone would credit a stopped-out run.
    const tenX = hit2x && !disqualifiedByDrawdown(live) ? tenXOf(null) : null;

    // A 2x reached after the stop is settled the moment it lands: the trough that decides it
    // freezes at the first 2x (see applyPriceTick), so nothing left in the window can change it.
    // Showing it as "watching" put a green 2x check on a stopped-out call for up to 15 minutes.
    const disqualified = hit2x && disqualifiedByDrawdown(live);
    // A call past the stop with no 2x yet can no longer win (the grade is 2x before the stop), so
    // it settles as a miss now rather than reading as live for the rest of the window (audit 10-27
    // WB-17). A 2x that still lands later turns it "disqualified", as above.
    const stopped = !hit2x && disqualifiedByDrawdown(live);
    if (elapsedMin >= WIN_WINDOW_MINUTES || disqualified || stopped) {
      return {
        status: disqualified ? "disqualified" : hit2x ? "won" : "missed",
        hit2x,
        hitGoal: hitGoal ? true : elapsedMin >= GOAL_WINDOW_MINUTES || stopped ? false : null,
        hitTenX:
          live.peakBeforeStop60mPriceUsd == null
            ? null
            : !hit2x || disqualified
              ? false
              : (tenX ?? (elapsedMin >= TEN_X_WINDOW_MINUTES ? false : null)),
        ...peaks,
        finalized: false,
        minutesLeft: null,
      };
    }

    // Derived from the anchor rather than sent as a countdown the client has to keep in step -
    // the card renders it once and ticks it locally.
    return {
      status: "watching",
      hit2x,
      hitGoal: hitGoal ? true : null,
      hitTenX: tenX,
      ...peaks,
      finalized: false,
      minutesLeft: Math.max(0, Math.round(WIN_WINDOW_MINUTES - elapsedMin)),
    };
  }

  return {
    status: "unknown",
    hit2x: false,
    hitGoal: null,
    hitTenX: null,
    peak1hReturnPct: null,
    maxDrawdown1hPct: null,
    peak24hReturnPct: null,
    runPeakMinutes: null,
    finalized: false,
    minutesLeft: null,
  };
}

/** The `curated` block both feeds attach to a card the curator picked. */
export function curatedMeta(alert: CuratedAlertWithRelations) {
  const outcome = resolveOutcome(alert);
  const peakPct = callPeakPct(outcome.peak24hReturnPct, alert);
  return {
    alertId: alert.id,
    /** "heuristic-v1", or the id of the trained model that emitted it. */
    source: alert.source,
    /**
     * The contestant whose call this is (curation/contestants.ts), with the name it held when it
     * made the call (seats evolve - see CuratorLane); rows from before names were stored fall
     * back to the seat's founding name.
     */
    model: alert.model,
    modelName: alert.modelName ?? (alert.model ? (contestantSpec(alert.model)?.name ?? alert.model) : null),
    confidence: alert.confidence,
    /** "high" for a high-conviction call, "standard" otherwise, null on rules calls and older rows. */
    tier: alert.tier,
    /** The 2x rate of recent out-of-sample calls ranked like this one at emission, in percent. */
    calibratedPct: alert.calibratedPct,
    /** The rate the card quotes: the call's own band from 35% up, else the model's pooled rate; null when unmeasured. */
    shownPct: alert.shownPct,
    /**
     * Pump.fun's market cap as the call went out, else the Jupiter quote the call was priced from;
     * null when neither answered. Display only: Peak and the verdict are measured from the alert
     * price (the call's anchor).
     */
    liveMcapUsd: alert.liveMcapUsd,
    // An "AI: ..." line was how a gate-mode reviewer's reasoning reached public cards; that is now
    // admin-only (see attachAiReviewsForAdmin), so any such line already stored is held back too.
    reasons: alert.reasons.filter((r) => !r.startsWith("AI: ")),
    alertedAt: alert.createdAt,
    outcome,
    /** The call's Peak, which only rises: its run peak or its market-cap high since, the larger. */
    peakPct,
    /**
     * That Peak as a market cap. A card this call folds into keeps the filter alert's market cap,
     * so it re-bases the call's Peak from this rather than from the call's own alert price.
     */
    peakMcapUsd: peakPct !== null && peakPct > 0 ? alert.anchorMcapUsd * (1 + peakPct / 100) : null,
    /**
     * When that Peak came (callPeakAt), null when unknown: a folded card re-bases it only when it
     * came at or after the filter alert, and a run that peaked before is not one above its price.
     */
    peakAt: callPeakAt(outcome.peak24hReturnPct, outcome.runPeakMinutes, alert),
    /**
     * The Narrative seat's later view of this call, once TokenSage's deep read decided: "agrees"
     * or "warns". Null until then, and on the Narrative seat's own calls. Whether the card shows
     * it is the reader's Customize toggle (FeedAppearance.narrativeNote) or, unset, GET
     * /config/narrative-note.
     */
    narrative:
      alert.narrativeVerdict === "agrees" || alert.narrativeVerdict === "warns"
        ? { verdict: alert.narrativeVerdict, at: alert.narrativeNotedAt ?? alert.createdAt }
        : null,
  };
}

/**
 * A curated alert as a feed card, structurally identical to a serialized Match.
 *
 * Deliberately Match-shaped rather than a new response type: both feeds render the same
 * component, and during a deploy where the API is ahead of the bundle an older client renders
 * these as ordinary cards instead of breaking on an unknown shape.
 *
 * `snapshot` prefers the real scan snapshot this alert was emitted from. Once that snapshot ages
 * past the retention horizon (the alert outlives it - see CuratedAlert.snapshotId) the card
 * falls back to a minimal one synthesized from the anchor figures: the market cap and price are
 * exactly right, and every field the scan would have filled reads null rather than zero, because
 * "we no longer hold that detail" is not the same as "it was nothing".
 */
/**
 * A snapshot as a feed card carries it: without its flaggedTrades, which no card reads (the token
 * chart reads its own copy from the database) and which were ~15% of every feed page (2026-10-19).
 */
export function cardSnapshot<S extends { flaggedTrades?: unknown }>(snapshot: S): Omit<S, "flaggedTrades"> {
  const { flaggedTrades: _trades, ...rest } = snapshot;
  return rest;
}

/**
 * A signed-in feed card without its scans' holder lists (owner pick 2026-12-08): the lists were
 * about two thirds of every feed page (~38 of ~57 KB gzipped) and went out again on each poll, while
 * only the token view reads them. It fetches them on opening (GET /matches/holders). A reading that
 * didn't keep its linked count keeps its list, since the card's Linked tile counts the list then
 * (linkedCount.ts). The guest feed keeps its lists: a guest's token view can't read the coin's scans.
 */
export function withoutHolderLists<
  C extends {
    snapshot: { linkedHolders?: unknown; linkedWalletCount?: number | null };
    latestSnapshot: { linkedHolders?: unknown; linkedWalletCount?: number | null } | null;
  },
>(card: C): C {
  const omit = <S extends { linkedHolders?: unknown; linkedWalletCount?: number | null }>(s: S): S => {
    if (s.linkedHolders == null || s.linkedWalletCount == null) return s;
    const { linkedHolders: _list, ...rest } = s;
    return { ...rest, linkedHoldersOmitted: true } as unknown as S;
  };
  return {
    ...card,
    snapshot: omit(card.snapshot),
    latestSnapshot: card.latestSnapshot && omit(card.latestSnapshot),
  };
}

/**
 * Age at the alert, from the newest scan, so the feed's Age tile still has a clock after the
 * alert snapshot is dropped. The tile ages `ageMinutes` forward from the snapshot's own time,
 * which for the stand-in is the alert.
 */
function ageMinutesAtAlert(
  alertAt: Date,
  latest: { ageMinutes?: number | null; takenAt?: Date | null } | null,
): number | null {
  if (!latest || latest.ageMinutes == null || !(latest.takenAt instanceof Date)) return null;
  const age = latest.ageMinutes + (alertAt.getTime() - latest.takenAt.getTime()) / 60_000;
  return Number.isFinite(age) && age >= 0 ? age : null;
}

/** Volume over the cap the card shows. A ratio stored against the scan cap is moved onto the anchor. */
function anchorVolumeToMcap(
  stored: { marketCapUsd?: number | null; volume24hUsd?: number | null; volumeToMcapRatio?: number | null },
  anchorMcapUsd: number,
): number | null {
  const volume = stored.volume24hUsd;
  if (typeof volume === "number" && Number.isFinite(volume) && anchorMcapUsd > 0)
    return volume / anchorMcapUsd;
  const ratio = stored.volumeToMcapRatio;
  const scanCap = stored.marketCapUsd;
  if (
    typeof ratio === "number" &&
    Number.isFinite(ratio) &&
    typeof scanCap === "number" &&
    scanCap > 0 &&
    anchorMcapUsd > 0 &&
    scanCap !== anchorMcapUsd
  ) {
    return (ratio * scanCap) / anchorMcapUsd;
  }
  return typeof ratio === "number" && Number.isFinite(ratio) ? ratio : null;
}

export function serializeCuratedAlert(
  alert: CuratedAlertWithRelations,
  currentMarketCap: (
    token: { liveMarketCapUsd: number | null; liveDataAt: Date | null },
    latestSnapshot: { marketCapUsd: number; takenAt: Date } | null,
  ) => { marketCapUsd: number | null; at: Date | null },
) {
  const { snapshots, ...token } = alert.token;
  const latestSnapshot = snapshots[0] ?? null;
  const current = currentMarketCap(token, latestSnapshot);
  const outcome = resolveOutcome(alert);

  const stored = alert.snapshot ?? {
    id: `${alert.id}-anchor`,
    tokenId: alert.tokenId,
    takenAt: alert.createdAt,
    priceUsd: alert.anchorPriceUsd,
    marketCapUsd: alert.anchorMcapUsd,
    liquidityUsd: null,
    volume24hUsd: null,
    volume5mUsd: null,
    volume1hUsd: null,
    volumeToMcapRatio: null,
    buys24h: null,
    sells24h: null,
    holderCount: null,
    holderGrowthPct: null,
    top10HolderPct: null,
    devWalletPct: null,
    riskScore: null,
    riskFlags: [],
    freshTop10WalletPct: null,
    emptyTop10WalletPct: null,
    sniperTop10WalletPct: null,
    linkedWalletPct: null,
    linkedClusterCount: null,
    linkedWalletCount: null,
    linkedWalletsChecked: null,
    linkedLargestClusterPct: null,
    linkedCreatorPct: null,
    kolBundledPct: null,
    bundledSupplyPct: null,
    bundledSupplyCount: null,
    transferredSupplyPct: null,
    transferWalletCount: null,
    transferHoldersChecked: null,
    holderTransfers: null,
    linkedWalletPctExTransfers: null,
    linkedWalletCountExTransfers: null,
    kolBundledPctExTransfers: null,
    bundledSupplyPctExTransfers: null,
    bundledSupplyCountExTransfers: null,
    linkedClustersExTransfers: null,
    linkedClusters: null,
    linkedHolders: null,
    cexFundedPct: null,
    sameTimeFundedPct: null,
    sameTimeClusterCount: null,
    sameTimeFundedCount: null,
    bundledWalletCount: null,
    sameTimeClusters: null,
    cexFundedCount: null,
    cexFundedHolders: null,
    flaggedBuyers: null,
    flaggedSellers: null,
    flaggedBuySol: null,
    flaggedSellSol: null,
    flaggedTrades: null,
    firstBuyersHolding: null,
    firstBuyersSeen: null,
    firstBuyersHoldingCut: null,
    devHolding: null,
    isMayhemMode: null,
    graduated: null,
    mintAuthorityActive: null,
    freezeAuthorityActive: null,
    lpBurned: null,
    ageMinutes: ageMinutesAtAlert(alert.createdAt, latestSnapshot),
    // The token's composite score is a scan figure this synthesized snapshot doesn't hold (the
    // card shows it under "Score"); the model's own confidence is on `curated`.
    score: null,
    scoreMomentum: null,
    scoreHolderHealth: null,
    scoreAge: null,
    scoreNarrative: null,
    rugScreenPassed: true,
    rugScreenReasons: [],
  };
  // The card's alert figures are the call's anchor, the price its Peak and verdict count from.
  // Since calls are priced from a fresh Jupiter quote (label rule 4), the scan snapshot's
  // DexScreener price can be far from it (45-60 s stale): the snapshot's market cap under a Peak
  // counted from the anchor put a $11k call's 6x on a $47k alert, an ATH of $294k.
  const snapshot = cardSnapshot({
    ...stored,
    priceUsd: alert.anchorPriceUsd,
    marketCapUsd: alert.anchorMcapUsd,
    volumeToMcapRatio: anchorVolumeToMcap(stored, alert.anchorMcapUsd),
  });

  // The peak the card's ATH section shows. Derived from the outcome watcher's peak rather than
  // the Match peak job (which only tracks matches): supply is fixed for these tokens, so a price
  // multiple IS a market cap multiple. Null until it has actually traded above the alert.
  const peakPct = callPeakPct(outcome.peak24hReturnPct, alert);
  const peakMcapUsd = peakPct !== null && peakPct > 0 ? alert.anchorMcapUsd * (1 + peakPct / 100) : null;

  return {
    id: alert.id,
    kind: "curated" as const,
    userId: "",
    filterId: "",
    tokenId: alert.tokenId,
    snapshotId: snapshot.id,
    matchedAt: alert.createdAt,
    score: alert.confidence,
    deliveredDashboard: true,
    peakMcapUsd,
    peakMcapAt: null,
    peakReturnPct: peakMcapUsd !== null ? peakPct : null,
    hitHundredPctAt: null,
    token,
    snapshot,
    latestSnapshot: latestSnapshot && cardSnapshot(latestSnapshot),
    currentMarketCapUsd: current.marketCapUsd,
    currentMarketCapAt: current.at,
    filter: { id: "curated", name: "Curated" },
    curated: curatedMeta(alert),
  };
}

/**
 * Folds a curated card into a match card for the same token when both landed on the same page.
 *
 * A curated alert and one of this user's own matches this close together are the same event seen
 * twice - their filter caught it and the curator picked it - so the page shows one card wearing
 * both facts rather than two cards for one token.
 *
 * It folds the cards it is given. The Live feed gives it every filter alert and call group around
 * a page's tokens (planFeedFolds) rather than the page alone, so a fold doesn't change when its two
 * cards land on different pages; the stats and returns give it their whole window.
 *
 * Each match absorbs at most one alert, so a token alerted twice still yields two cards.
 */
export function foldCuratedIntoPage<
  T extends {
    id: string;
    kind: "match" | "curated";
    tokenId: string;
    matchedAt: Date;
    curated: { alertId: string } | null;
  },
>(cards: T[], windowMs: number): T[] {
  const absorbed = new Set<string>();
  // Keyed by the match card's own id, not tokenId + timestamp. Two of a user's filters catching
  // the same token in one scan cycle produce two Match rows whose matchedAt can be identical to
  // the millisecond - so that composite key was not unique, and the map lookup below then
  // stamped the curated badge onto BOTH cards while the standalone curated card was removed:
  // one alert rendered as two curated-badged cards, against the documented one-absorption rule.
  const folded = new Map<string, T["curated"]>();
  // Candidate twins by token, in page order: a page is twelve cards, but the Live tiles fold a
  // whole day's feed (thousands of cards) through here too, where a scan per alert was quadratic.
  const matchesByToken = new Map<string, T[]>();
  for (const card of cards) {
    if (card.kind !== "match" || card.curated !== null) continue;
    const list = matchesByToken.get(card.tokenId);
    if (list) list.push(card);
    else matchesByToken.set(card.tokenId, [card]);
  }

  for (const card of cards) {
    if (card.kind !== "curated" || !card.curated) continue;
    const twin = matchesByToken
      .get(card.tokenId)
      ?.find(
        (m) => !folded.has(m.id) && Math.abs(m.matchedAt.getTime() - card.matchedAt.getTime()) <= windowMs,
      );
    if (!twin) continue;
    folded.set(twin.id, card.curated);
    absorbed.add(card.curated.alertId);
  }

  return cards
    .filter((c) => !(c.kind === "curated" && c.curated && absorbed.has(c.curated.alertId)))
    .map((c) => {
      const meta = folded.get(c.id);
      return meta && c.kind === "match" ? { ...c, curated: meta } : c;
    });
}

/** Which model calls fold into which of the reader's filter alerts, by the cards' ids. */
export interface FeedFolds {
  /** Lead call ids whose cards fold into a filter alert, wherever that alert sits in the feed. */
  absorbed: Set<string>;
  /** Filter alert id to the lead call id it wears. */
  wornBy: Map<string, string>;
}

/**
 * The feed's folds for the cards on one page, decided over every filter alert and call group on
 * the page's tokens around it rather than over the page alone (user report 2026-10-25).
 *
 * Folding only within a page made a call's card depend on where the page ended. A model call a
 * minute after the reader's filter alert on the same coin folded into that alert while both were
 * on page 1. A dozen newer alerts later the filter alert slid onto page 2, the fold no longer held,
 * and the call came back as a card of its own near the bottom of page 1, already "8m ago": to the
 * reader, a model alert that arrived minutes late. Deciding over the token's neighbourhood keeps
 * each fold the same on every page and every refetch.
 *
 * The rule is foldCuratedIntoPage's, run over the merged feed order (a match at its matchedAt, a
 * group at its newest call; matches first on a tie, as the route sorts). `matches` and `groups` are
 * every one on the page's tokens from at least two fold windows before the page's oldest card
 * (matches) and three (calls, so the groups are whole): a fold is greedy newest first, so nothing
 * older than that can change one on the page.
 */
export function planFeedFolds(
  matches: readonly { id: string; tokenId: string; matchedAt: Date }[],
  groups: readonly CallGroup<{ id: string; tokenId: string; createdAt: Date }>[],
  windowMs: number,
): FeedFolds {
  type Card = {
    id: string;
    kind: "match" | "curated";
    tokenId: string;
    matchedAt: Date;
    curated: { alertId: string } | null;
  };
  const run: Card[] = [
    ...matches.map((m) => ({
      at: m.matchedAt.getTime(),
      card: { id: m.id, kind: "match" as const, tokenId: m.tokenId, matchedAt: m.matchedAt, curated: null },
    })),
    ...groups.map((g) => ({
      at: g.newest.createdAt.getTime(),
      card: {
        id: g.lead.id,
        kind: "curated" as const,
        tokenId: g.lead.tokenId,
        matchedAt: g.lead.createdAt,
        curated: { alertId: g.lead.id },
      },
    })),
  ]
    .sort((a, b) => b.at - a.at)
    .map((r) => r.card);
  const folded = foldCuratedIntoPage(run, windowMs);
  const absorbed = new Set(groups.map((g) => g.lead.id));
  const wornBy = new Map<string, string>();
  for (const card of folded) {
    if (card.kind === "curated") absorbed.delete(card.id);
    else if (card.curated) wornBy.set(card.id, card.curated.alertId);
  }
  return { absorbed, wornBy };
}

/** One model's call on a token, as listed on a card several models called. */
export interface ModelCall {
  model: string | null;
  modelName: string | null;
  confidence: number;
  tier: string | null;
  calibratedPct: number | null;
  shownPct: number | null;
  alertedAt: Date;
  /** The call's stored anchor cap. Null when that row did not carry one. */
  mcapUsd: number | null;
}

/**
 * A curated alert and one of a user's matches for the same token, this close together, are
 * the same event seen twice - the scanner alerted them and the curator picked it. The feed shows
 * one card carrying both facts rather than two cards for one token.
 */
export const CURATED_MATCH_LINK_WINDOW_MS = 6 * 3_600_000;

/** Calls on one token collapsed into one card. */
export interface CallGroup<T> {
  /** The first call: the card shows it (that is when the token was alerted, and its alert price). */
  lead: T;
  /** The latest call: where the card sits in the feed. */
  newest: T;
  /** Every model that called it, first call first. */
  calls: ModelCall[];
}

/**
 * Collapses calls on the same token by different models into one entry, so a reader following
 * several models sees a token once however many of them called it.
 *
 * Groups are built from the newest call backwards: an older call joins when it lands within
 * `windowMs` of the group's newest call and is from a model not already in it (a model calling
 * the same token again after its own cooldown is a new alert, not a duplicate). Built this way, a
 * group only depends on calls newer than its own, so the newest `n * models` calls always hold the
 * top `n` groups whole up to their newest call - which is what makes paging over them exact. A
 * group sits at its newest call; its older calls past what was read are filled in afterwards
 * (see the /matches route). Takes rows newest first; returns groups newest first.
 */
export function groupSameTokenCalls<
  T extends {
    tokenId: string;
    createdAt: Date;
    model: string | null;
    modelName: string | null;
    confidence: number;
    tier?: string | null;
    calibratedPct?: number | null;
    shownPct?: number | null;
    anchorMcapUsd?: number | null;
  },
>(rowsNewestFirst: T[], windowMs: number): CallGroup<T>[] {
  const open = new Map<string, { newest: T; rows: T[] }>();
  const groups: { newest: T; rows: T[] }[] = [];
  for (const row of rowsNewestFirst) {
    const group = open.get(row.tokenId);
    if (
      group &&
      group.newest.createdAt.getTime() - row.createdAt.getTime() <= windowMs &&
      !group.rows.some((r) => r.model === row.model)
    ) {
      group.rows.push(row);
      continue;
    }
    const fresh = { newest: row, rows: [row] };
    open.set(row.tokenId, fresh);
    groups.push(fresh);
  }
  return groups.map(({ newest, rows }) => {
    const oldestFirst = [...rows].reverse();
    return {
      lead: oldestFirst[0]!,
      newest,
      calls: oldestFirst.map((r) => ({
        model: r.model,
        modelName: r.modelName ?? (r.model ? (contestantSpec(r.model)?.name ?? r.model) : null),
        confidence: r.confidence,
        tier: r.tier ?? null,
        calibratedPct: r.calibratedPct ?? null,
        shownPct: r.shownPct ?? null,
        alertedAt: r.createdAt,
        mcapUsd: typeof r.anchorMcapUsd === "number" && r.anchorMcapUsd > 0 ? r.anchorMcapUsd : null,
      })),
    };
  });
}

/** The AI reviewer's verdict on a curated alert, as only admins see it. */
export interface AdminAiReview {
  mode: string;
  decision: string | null;
  probability2x: number | null;
  probability4x: number | null;
  reasoning: string | null;
  risks: string[];
  error: string | null;
}

/**
 * Adds the AI reviewer's verdict and reasoning to each curated card - for admin wallets only.
 *
 * The reasoning is model output over launcher-written token text, so it never goes on the public
 * card; it stays in the AiReview table and is shown here to the people who tune the reviewer.
 * One query per page, run after the shared page cache so cached rows never carry it.
 */
export async function attachAiReviewsForAdmin<T extends { curated: { alertId: string } | null }>(
  cards: T[],
  isAdmin: boolean,
): Promise<(T & { curated: (NonNullable<T["curated"]> & { aiReview?: AdminAiReview }) | null })[]> {
  const alertIds = cards.flatMap((c) => (c.curated ? [c.curated.alertId] : []));
  if (!isAdmin || alertIds.length === 0) return cards as never;
  const reviews = await prisma.aiReview.findMany({
    where: { curatedAlertId: { in: alertIds } },
    orderBy: { createdAt: "desc" },
    select: {
      curatedAlertId: true,
      mode: true,
      decision: true,
      probability2x: true,
      probability4x: true,
      reasoning: true,
      risks: true,
      error: true,
    },
  });
  const byAlert = new Map<string, AdminAiReview>();
  for (const { curatedAlertId, ...review } of reviews) {
    if (curatedAlertId && !byAlert.has(curatedAlertId)) byAlert.set(curatedAlertId, review);
  }
  return cards.map((card) => {
    const review = card.curated ? byAlert.get(card.curated.alertId) : undefined;
    return review ? { ...card, curated: { ...card.curated!, aiReview: review } } : card;
  }) as never;
}
