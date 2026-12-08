import type { Filter, FilterInput } from "./api";
import { GROUPS, SAFETY_CEILINGS, type NumberField } from "./filterFields";

/**
 * The Filters tab's step-by-step builder (design A, chosen 2026-12-08): a new or edited filter
 * walks through these steps in a modal. Only the market step's fields are required; every other
 * step can be skipped, and a field left blank is ignored.
 */
export const WIZARD_STEPS = [
  { id: "look", title: "Name & look" },
  { id: "market", title: "Market" },
  { id: "safety", title: "Safety" },
  { id: "momentum", title: "Momentum" },
  { id: "narrative", title: "Narrative" },
  { id: "review", title: "Review" },
] as const;
export type WizardStepId = (typeof WIZARD_STEPS)[number]["id"];

/**
 * The safety step's headline fields, shown as sliders up to the screen's own ceiling; the rest of
 * the Safety group sits under a fold.
 */
export const SAFETY_SLIDERS = [
  "maxTop10HolderPct",
  "maxLargestHolderPct",
  "maxBundledSupplyPct",
  "maxSniperTopHolderCount",
  "maxFreshTop10WalletPct",
  "maxBlockZeroHeldPct",
] as const satisfies readonly NumberField[];

/** Fields the presets set, in saved units. */
type PresetValues = Pick<
  FilterInput,
  (typeof SAFETY_SLIDERS)[number] | "maxEmptyTop10WalletPct" | "maxCexFundedCount"
>;

/**
 * Standard is the safety screen's own limits, the values a new filter opens on. Strict trades
 * alerts for cleaner holder books: roughly three quarters of each ceiling.
 */
export const SAFETY_PRESETS: Record<"standard" | "strict", PresetValues> = {
  standard: {
    maxTop10HolderPct: SAFETY_CEILINGS.maxTop10HolderPct,
    maxLargestHolderPct: SAFETY_CEILINGS.maxLargestHolderPct,
    maxBundledSupplyPct: SAFETY_CEILINGS.maxBundledSupplyPct,
    maxSniperTopHolderCount: SAFETY_CEILINGS.maxSniperTopHolderCount,
    maxFreshTop10WalletPct: SAFETY_CEILINGS.maxFreshTop10WalletPct,
    maxBlockZeroHeldPct: SAFETY_CEILINGS.maxBlockZeroHeldPct,
    maxEmptyTop10WalletPct: SAFETY_CEILINGS.maxEmptyTop10WalletPct,
    maxCexFundedCount: SAFETY_CEILINGS.maxCexFundedCount,
  },
  strict: {
    maxTop10HolderPct: 30,
    maxLargestHolderPct: 7,
    maxBundledSupplyPct: 30,
    maxSniperTopHolderCount: 14,
    maxFreshTop10WalletPct: 52,
    maxBlockZeroHeldPct: 7,
    maxEmptyTop10WalletPct: 50,
    maxCexFundedCount: 15,
  },
};
export type SafetyLevel = keyof typeof SAFETY_PRESETS | "custom";

/** Which preset a draft's safety fields match, or custom once any of them differs. */
export function safetyLevel(d: FilterInput): SafetyLevel {
  for (const level of ["standard", "strict"] as const) {
    const p = SAFETY_PRESETS[level];
    const same = (Object.keys(p) as (keyof PresetValues)[]).every((k) => d[k] === p[k]);
    if (same && d.excludeCriticalRiskFlags) return level;
  }
  return "custom";
}

export function applySafetyLevel(d: FilterInput, level: keyof typeof SAFETY_PRESETS): FilterInput {
  return { ...d, ...SAFETY_PRESETS[level], excludeCriticalRiskFlags: true };
}

/** How many fields of a group a draft sets, for the step rail's one-line summaries. */
export function groupSetCount(d: FilterInput, title: string): number {
  const g = GROUPS.find((x) => x.title === title);
  return g ? g.fields.filter((f) => d[f.key] != null).length : 0;
}

/** Why the draft can't be saved yet, and the step that fixes it; null when it can. */
export function draftProblem(d: FilterInput): { step: WizardStepId; text: string } | null {
  if (d.name.trim() === "") return { step: "look", text: "Give the filter a name." };
  if (!Number.isFinite(d.mcapMin) || !Number.isFinite(d.mcapMax))
    return { step: "market", text: "Set both ends of the market cap range." };
  if (d.mcapMin >= d.mcapMax) return { step: "market", text: "The market cap's From must be below its To." };
  if (
    d.minTokenAgeMinutes != null &&
    d.maxTokenAgeMinutes != null &&
    d.minTokenAgeMinutes > d.maxTokenAgeMinutes
  )
    return { step: "market", text: "The minimum age is above the maximum: the filter could never match." };
  return null;
}

/** A filter's 30-day rates, null until it has graded alerts. */
export interface FilterRates {
  graded: number;
  rate2x: number | null;
  rate4x: number | null;
  rate10x: number | null;
}

export function filterRates(f: Pick<Filter, "trackRecord">): FilterRates {
  const r = f.trackRecord;
  if (!r || r.graded === 0) return { graded: r?.graded ?? 0, rate2x: null, rate4x: null, rate10x: null };
  const tenDen = r.tenXGraded ?? r.graded;
  return {
    graded: r.graded,
    rate2x: (r.won2x / r.graded) * 100,
    rate4x: (r.won4x / r.graded) * 100,
    rate10x: r.won10x !== undefined && tenDen > 0 ? (r.won10x / tenDen) * 100 : null,
  };
}

/**
 * The tab's ranking, like the Models leaderboard: filters with enough graded alerts first, best
 * 2x rate on top (one market baseline for all, so that is also the order of their lift); then the
 * ones still warming up, most graded first. Ties keep the saved order.
 */
export function rankFilters<T extends Pick<Filter, "trackRecord">>(
  list: T[],
  minGraded: number,
): { filter: T; rates: FilterRates; rank: number | null }[] {
  const rows = list.map((filter, i) => ({ filter, rates: filterRates(filter), i }));
  const ranked = rows
    .filter((r) => r.rates.rate2x !== null && r.rates.graded >= minGraded)
    .sort((a, b) => b.rates.rate2x! - a.rates.rate2x! || a.i - b.i);
  const warming = rows
    .filter((r) => !ranked.includes(r))
    .sort((a, b) => b.rates.graded - a.rates.graded || a.i - b.i);
  return [
    ...ranked.map((r, n) => ({ filter: r.filter, rates: r.rates, rank: n + 1 })),
    ...warming.map((r) => ({ filter: r.filter, rates: r.rates, rank: null })),
  ];
}

/** The graded alerts a filter needs before it ranks (and the hero names it). */
export const MIN_GRADED_TO_RANK = 10;

/** The draft as the preview reads it: the criteria alone, less its name, look and switches. */
export function previewCriteria(
  d: FilterInput,
): Omit<FilterInput, "name" | "color" | "icon" | "isActive" | "shareOnLeaderboard"> {
  const { name: _n, color: _c, icon: _i, isActive: _a, shareOnLeaderboard: _s, ...criteria } = d;
  return criteria;
}

/** What the preview says it skipped, in the builder's words. */
export const PREVIEW_UNCHECKED: Record<string, string> = {
  excludeCriticalRiskFlags: "the RugCheck flag",
  narrativeKeywords: "keywords",
  narrativeCategories: "sub-themes",
  excludeNarrativeCategories: "sub-themes",
};

export function uncheckedText(unchecked: readonly string[]): string | null {
  const words = [...new Set(unchecked.map((u) => PREVIEW_UNCHECKED[u] ?? u))];
  if (words.length === 0) return null;
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
  return `The preview can't check ${list}, so it may count a few coins the filter would skip.`;
}
