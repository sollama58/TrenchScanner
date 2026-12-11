import { prisma } from "../db.js";
import { DEFAULT_BLOCKED_NAMES, normalizeName } from "./safety.js";

/**
 * New Pairs settings the admin panel changes (NewPairSettings, one row):
 *
 *   minMcap, minLiquidity   floors a token must clear to be listed
 *   shortlistSize           how many of the best-scoring tokens get top-50 holder checks on top of
 *                           every listable coin, which always does (holderJob.ts)
 *   dailyCredits            Helius credits a day for the whole feature
 *   blockedNames            names never listed (complete matches, case ignored; safety.ts)
 *
 * The daily credits can only be lowered here. NEWPAIRS_HELIUS_DAILY_CREDITS is the ceiling:
 * raising spend is a deliberate change to render.yaml, not a number typed into a form. A stored
 * value above the ceiling is read as the ceiling, so lowering the env var takes effect at once.
 */

export const NEWPAIR_SETTINGS_ID = "newpairs";
export const NEWPAIR_SETTINGS_BOUNDS = {
  minMcap: [0, 1e9],
  minLiquidity: [0, 1e9],
  shortlistSize: [10, 200],
} as const;
export const DEFAULT_SHORTLIST = 50;
export const DEFAULT_FLOORS = { minMcap: 25_000, minLiquidity: 5_000 } as const;
export const MAX_BLOCKED_NAMES = 500;
export const MAX_BLOCKED_NAME_LENGTH = 100;

export interface NewPairSettingsValue {
  minMcap: number;
  minLiquidity: number;
  shortlistSize: number;
  dailyCredits: number;
  /** NEWPAIRS_HELIUS_DAILY_CREDITS: the most dailyCredits can be. */
  maxDailyCredits: number;
  blockedNames: string[];
}

export type NewPairSettingsInput = Partial<
  Pick<NewPairSettingsValue, "minMcap" | "minLiquidity" | "shortlistSize" | "dailyCredits" | "blockedNames">
>;

/** A refused change: the message names the field and its range. */
export class NewPairSettingsError extends Error {}

/**
 * A list of names → the stored form: trimmed, inner spaces collapsed, blanks and case-insensitive
 * duplicates dropped, first spelling kept. null when it is not a list of strings within the limits.
 */
export function cleanBlockedNames(list: unknown): string[] | null {
  if (!Array.isArray(list) || list.length > MAX_BLOCKED_NAMES) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== "string") return null;
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name) continue;
    if (name.length > MAX_BLOCKED_NAME_LENGTH) return null;
    const key = normalizeName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

type Row = {
  minMcap: number;
  minLiquidity: number;
  shortlistSize: number;
  dailyCredits: number | null;
  blockedNames: string[];
  blockedNamesSet: boolean;
} | null;

const inRange = (v: number, [lo, hi]: readonly [number, number]) => Number.isFinite(v) && v >= lo && v <= hi;

/** A stored row (or none) → the effective settings. Anything out of range reads as its default. */
export function parseNewPairSettings(row: Row, ceiling: number): NewPairSettingsValue {
  const B = NEWPAIR_SETTINGS_BOUNDS;
  const shortlist = row?.shortlistSize;
  return {
    minMcap: row && inRange(row.minMcap, B.minMcap) ? row.minMcap : DEFAULT_FLOORS.minMcap,
    minLiquidity:
      row && inRange(row.minLiquidity, B.minLiquidity) ? row.minLiquidity : DEFAULT_FLOORS.minLiquidity,
    shortlistSize:
      shortlist !== undefined && Number.isInteger(shortlist) && inRange(shortlist, B.shortlistSize)
        ? shortlist
        : DEFAULT_SHORTLIST,
    dailyCredits:
      row?.dailyCredits != null && row.dailyCredits >= 0 ? Math.min(row.dailyCredits, ceiling) : ceiling,
    maxDailyCredits: ceiling,
    blockedNames: row?.blockedNamesSet
      ? (cleanBlockedNames(row.blockedNames) ?? [])
      : [...DEFAULT_BLOCKED_NAMES],
  };
}

export async function getNewPairSettings(ceiling: number): Promise<NewPairSettingsValue> {
  const row = await prisma.newPairSettings.findUnique({ where: { id: NEWPAIR_SETTINGS_ID } });
  return parseNewPairSettings(row, ceiling);
}

/** The blocked names in compared form (safety.ts normalizeName). */
export async function blockedNameSet(ceiling: number): Promise<Set<string>> {
  return new Set((await getNewPairSettings(ceiling)).blockedNames.map(normalizeName));
}

/** Validates a change and stores it; only the keys given change. Throws NewPairSettingsError. */
export async function saveNewPairSettings(
  input: unknown,
  ceiling: number,
  updatedBy?: string,
): Promise<NewPairSettingsValue> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new NewPairSettingsError("Settings must be an object");
  const given = input as Record<string, unknown>;
  const current = await getNewPairSettings(ceiling);
  const next = { ...current };
  for (const key of ["minMcap", "minLiquidity"] as const) {
    const v = given[key];
    if (v === undefined) continue;
    const range = NEWPAIR_SETTINGS_BOUNDS[key];
    if (typeof v !== "number" || !inRange(v, range))
      throw new NewPairSettingsError(`${key} must be a number from ${range[0]} to ${range[1]}`);
    next[key] = v;
  }
  if (given.shortlistSize !== undefined) {
    const v = given.shortlistSize;
    const range = NEWPAIR_SETTINGS_BOUNDS.shortlistSize;
    if (typeof v !== "number" || !Number.isInteger(v) || !inRange(v, range)) {
      throw new NewPairSettingsError(`shortlistSize must be a whole number from ${range[0]} to ${range[1]}`);
    }
    next.shortlistSize = v;
  }
  if (given.dailyCredits !== undefined) {
    const v = given.dailyCredits;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0)
      throw new NewPairSettingsError("dailyCredits must be a whole number, 0 or more");
    if (v > ceiling)
      throw new NewPairSettingsError(
        `dailyCredits cannot be above ${ceiling}, the limit set by NEWPAIRS_HELIUS_DAILY_CREDITS`,
      );
    next.dailyCredits = v;
  }
  let namesSet = false;
  if (given.blockedNames !== undefined) {
    const names = cleanBlockedNames(given.blockedNames);
    if (!names) {
      throw new NewPairSettingsError(
        `blockedNames must be a list of at most ${MAX_BLOCKED_NAMES} names, each up to ${MAX_BLOCKED_NAME_LENGTH} characters`,
      );
    }
    next.blockedNames = names;
    namesSet = true;
  }
  const data = {
    minMcap: next.minMcap,
    minLiquidity: next.minLiquidity,
    shortlistSize: next.shortlistSize,
    dailyCredits: next.dailyCredits,
    ...(namesSet ? { blockedNames: next.blockedNames, blockedNamesSet: true } : {}),
    updatedBy: updatedBy ?? null,
  };
  await prisma.newPairSettings.upsert({
    where: { id: NEWPAIR_SETTINGS_ID },
    create: { id: NEWPAIR_SETTINGS_ID, ...data },
    update: data,
  });
  return getNewPairSettings(ceiling);
}
