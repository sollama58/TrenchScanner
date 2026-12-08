/**
 * The Side Wallet Checker's cutoffs (user asks 2026-10-14), in one place: the worker's
 * kolSideWalletsJob.ts builds the lists and labels with them, the API serves them to the
 * Utilities tab (GET /utilities/side-wallets), and the dashboard shows them beside the lists.
 */

export const SIDE_WINDOWS = ["24h", "7d", "30d"] as const;
export type SideWindow = (typeof SIDE_WINDOWS)[number];

/** A shared coin: the wallet's first buy is within this many minutes of the KOL's, before or after. */
export const SIDE_GAP_MINUTES = 5;

/** The fewest coins in common a wallet needs to be listed under a KOL, per window. */
export const SIDE_MIN_SHARED: Readonly<Record<SideWindow, number>> = { "24h": 5, "7d": 15, "30d": 25 };

/** The lowest % of the KOL's coins in the window a listed wallet must share. */
export const SIDE_MIN_PCT = 50;

/**
 * A bot, left out of every list: a wallet that bought at least SIDE_BOT_MIN_COINS tracked coins and
 * more than SIDE_BOT_SHARE of every tracked coin in the last 30 days (a copy-trade or sniping bot
 * is in nearly everything; a side wallet follows its owner). User ask 2026-10-17: the share moved from
 * 75% to 50%. No wallet ever reached 75% (the busiest bought 65% of every coin, the two marked by
 * hand 63-64%), while the busiest KOL buys about 5%.
 */
export const SIDE_BOT_MIN_COINS = 200;
export const SIDE_BOT_SHARE = 0.5;

/**
 * A likely bot (user asks 2026-10-14): a wallet that, over the last 7 days, shared more than
 * SIDE_LIKELY_BOT_MIN_SHARED coins at over SIDE_LIKELY_BOT_PCT % with each of at least
 * SIDE_LIKELY_BOT_MIN_KOLS KOLs (more than three). One person rarely runs side wallets for four
 * KOLs; a copy-trade bot follows them all. It is taken off every list (each KOL's list counts the
 * ones hidden) and never carries the Possible Side label.
 */
export const SIDE_LIKELY_BOT_MIN_KOLS = 4;
export const SIDE_LIKELY_BOT_PCT = 60;
export const SIDE_LIKELY_BOT_MIN_SHARED = 50;
/**
 * A wallet that bought at least this share of its own 7-day coins alongside one KOL is that KOL's,
 * not a copy-trade bot, however many other KOLs it also matches (user ask 2026-10-17: Cupsey's side
 * wallets were read as likely bots and lost their labels). A bot following every KOL spreads its
 * buys; a side wallet buys what its owner buys.
 */
export const SIDE_LOYAL_SHARE = 0.7;

/**
 * A wallet holding Probable Side labels for at least this many KOLs at once is a likely bot (user
 * decision 2026-12-08): it loses them all. The 7-day likely-bot read compares one week only, so
 * labels earned in different weeks piled up (one wallet held them for Cupsey, Decu, Jijo and
 * Cented). One person rarely runs a side wallet for three KOLs. A transfer tie counts like any label.
 */
export const SIDE_MULTI_KOL_LABELS = 3;

/**
 * Wallets marked as bots by hand (user ask 2026-10-15): treated as likely bots whatever their
 * numbers, so they are off every KOL's list (counted in its "likely bots hidden") and never carry
 * a Possible Side, Known Side or KOL Funded Wallet label.
 */
export const MARKED_BOT_WALLETS: ReadonlySet<string> = new Set([
  "ssssswdk4RR8HqkE3uwUWzDbd6mXFTTPjcXBKNzQ57E",
  "sssssDdMNAWKingjpEojkTNdVuZrBe7FsJLaGtexe7d",
]);

/**
 * A possible side wallet (KolPossibleSide, the "Possible Side" label): over one of these recent
 * spans it bought at least minPct % of the KOL's coins alongside it, on at least minShared coins.
 * The first tier a wallet meets is the one stored.
 */
export const POSSIBLE_SIDE_TIERS = [
  { hours: 24, minPct: 100, minShared: 10 },
  { hours: 48, minPct: 90, minShared: 25 },
  { hours: 72, minPct: 80, minShared: 50 },
  // User ask 2026-10-17: over 7 days, 70% on 100+ coins or 65% on 200+.
  { hours: 168, minPct: 70, minShared: 100 },
  { hours: 168, minPct: 65, minShared: 200 },
  // User decision 2026-12-08: over 30 days, 70% of the KOL's coins on 25+, and at least
  // minLoyalPct % of the wallet's own coins bought alongside the KOL (a side wallet buys what its
  // owner buys; a busy wallet that also buys with everyone else does not). The 7-day tiers missed
  // wallets that buy almost only with their KOL (82-100% of their own coins) once a KOL's pace
  // fell under their coin counts. Only the KOLs' hourly run reads this span.
  { hours: 720, minPct: 70, minShared: 25, minLoyalPct: 50 },
] as const satisfies readonly PossibleSideTier[];

/** One Probable Side tier; minLoyalPct also asks this share of the wallet's own coins in the span. */
export interface PossibleSideTier {
  hours: number;
  minPct: number;
  minShared: number;
  minLoyalPct?: number;
}
export type SideTierHours = (typeof POSSIBLE_SIDE_TIERS)[number]["hours"];

/**
 * A possible-side label stays this many days past the last hourly run the wallet met any tier,
 * unless it is high confidence (isHighConfidenceSide), which is never dropped for age.
 */
export const POSSIBLE_SIDE_HOLD_DAYS = 90;

/**
 * A high-confidence Probable Side (user ask 2026-12-03: a strong side wallet should not lose its
 * label or KOL just because it went quiet): it bought alongside the KOL on at least this many coins,
 * or a transfer tier tied it to the KOL. Only the 24-hour tier can earn a label on fewer coins (10),
 * and that thinnest match is the one still dropped POSSIBLE_SIDE_HOLD_DAYS after it last qualified.
 * Once a label is high confidence it stays so (KolPossibleSide.highConfidence), whatever later runs
 * read. A bot read or a stricter rules version still removes it: those are not about age.
 */
export const HIGH_CONFIDENCE_SIDE_MIN_SHARED = 25;

export function isHighConfidenceSide(label: { shared: number; transfers: number }): boolean {
  return label.shared >= HIGH_CONFIDENCE_SIDE_MIN_SHARED || label.transfers > 0;
}

/**
 * The version of the label rules above (KolPossibleSide.rulesVersion). The hold keeps only labels
 * earned under these rules: one stored under an older version is dropped on the next run and comes
 * back only if the wallet qualifies again (user ask 2026-10-14: labels from the old cutoffs lingered).
 * Bump it only when a tier gets stricter: a bump drops every held label that doesn't qualify on the
 * next run. A new or looser tier needs none, and neither do the bot cutoffs, since a wallet read as a
 * bot loses its labels on every run anyway (2026-10-17: bump 2 for the bot share cleared held labels
 * of real side wallets). 1: the 2026-10-14 cutoffs. 2: the bot share at 50% (2026-10-17).
 */
export const POSSIBLE_SIDE_RULES_VERSION = 2;

/** The cutoffs as the API serves them to the dashboard. */
export interface SideWalletRules {
  gapMinutes: number;
  minShared: Record<SideWindow, number>;
  minPct: number;
  bot: { minCoins: number; minPct: number; days: number };
  likelyBot: {
    minKols: number;
    minPct: number;
    minShared: number;
    window: SideWindow;
    loyalPct: number;
    /** Labels for this many KOLs at once make a wallet a likely bot. */
    labeledKols: number;
  };
  tiers: PossibleSideTier[];
  holdDays: number;
  /** A label with this many shared coins, or a transfer tie, is high confidence and never expires. */
  highConfidenceMinShared: number;
}

export function sideWalletRules(): SideWalletRules {
  return {
    gapMinutes: SIDE_GAP_MINUTES,
    minShared: { ...SIDE_MIN_SHARED },
    minPct: SIDE_MIN_PCT,
    bot: { minCoins: SIDE_BOT_MIN_COINS, minPct: SIDE_BOT_SHARE * 100, days: 30 },
    likelyBot: {
      minKols: SIDE_LIKELY_BOT_MIN_KOLS,
      minPct: SIDE_LIKELY_BOT_PCT,
      minShared: SIDE_LIKELY_BOT_MIN_SHARED,
      window: "7d",
      loyalPct: SIDE_LOYAL_SHARE * 100,
      labeledKols: SIDE_MULTI_KOL_LABELS,
    },
    tiers: POSSIBLE_SIDE_TIERS.map((t) => ({ ...t })),
    holdDays: POSSIBLE_SIDE_HOLD_DAYS,
    highConfidenceMinShared: HIGH_CONFIDENCE_SIDE_MIN_SHARED,
  };
}
