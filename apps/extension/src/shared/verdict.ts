import { namedRate } from "./rate";
import { FLAG_IDS, FLAG_LABELS } from "./settings";
import type { FlagId, OverlaySettings, OverlayToken } from "./types";

/**
 * What one tracked row shows, decided from the token and the reader's settings. Pure, so the
 * content script and the tests agree on it.
 */
export type RingKind = "model" | "filter" | "both" | "risk";
export type FlagLevel = "ok" | "mid" | "hi";

export interface FlagReading {
  id: FlagId;
  label: string;
  short: string;
  text: string;
  level: FlagLevel;
}

export interface RowVerdict {
  ring: RingKind | null;
  badge: string | null;
  flags: FlagReading[];
  /** Some enabled flag is past its threshold, whatever ring is shown. */
  risky: boolean;
  /** The model call and filter match behind the ring, for their own colour and effect. */
  modelId: string | null;
  filterId: string | null;
}

export function readFlag(id: FlagId, token: OverlayToken, threshold: number | null): FlagReading | null {
  const value = token.stats?.[id];
  if (value === null || value === undefined) return null;
  const meta = FLAG_LABELS[id];
  if (typeof value === "boolean") {
    return {
      id,
      label: meta.label,
      short: meta.short,
      text: value ? "Yes" : "No",
      level: value ? "hi" : "ok",
    };
  }
  const text = `${meta.unit === "%" ? `${Math.round(value)}%` : String(value)}${trendOf(id, token)}`;
  let level: FlagLevel = "ok";
  if (threshold !== null) {
    if (value > threshold) level = "hi";
    else if (value > threshold * 0.6) level = "mid";
  }
  return { id, label: meta.label, short: meta.short, text, level };
}

/**
 * Which way a number moved since about five minutes back (the API's stats.earlier, user ask
 * 2026-10-27: a bundle forming shows as EMPTY 3↑): "↑", "↓", or "" when it held, or when there is
 * nothing to compare. A share must move two points and a count one, so a rounding wobble shows
 * nothing.
 */
export function trendOf(id: FlagId, token: OverlayToken): string {
  const now = token.stats?.[id];
  const then = token.stats?.earlier?.[id];
  if (typeof now !== "number" || typeof then !== "number") return "";
  const step = FLAG_LABELS[id].unit === "%" ? 2 : 1;
  if (now - then >= step) return "↑";
  if (then - now >= step) return "↓";
  return "";
}

/**
 * The coin's creator in a few words (user ask 2026-10-27): how many coins it launched in 14 days,
 * how many won and how many were stopped out, with its dev launch score as the level (higher is
 * riskier). Null when the scanner doesn't know the creator.
 */
export function devReading(
  token: OverlayToken,
): { short: string; text: string; level: FlagLevel; family: string | null } | null {
  const dev = token.dev;
  if (!dev) return null;
  const family = dev.family
    ? `Funder paid for ${dev.family.creators} creators: ${dev.family.launches} launches, ${dev.family.wins} won`
    : null;
  const r = dev.record;
  if (!r) return { short: "DEV new", text: "No other launches on record in 14 days", level: "ok", family };
  const level: FlagLevel = r.score >= 70 ? "hi" : r.score >= 40 ? "mid" : "ok";
  return {
    short: `DEV ${r.launches}L ${r.wins}W`,
    text: `${r.launches} ${r.launches === 1 ? "launch" : "launches"}, ${r.wins} won, ${r.stops} stopped out`,
    level,
    family,
  };
}

/**
 * The model call and filter match that alerted the reader: the earliest of each. The API lists them
 * oldest first since 0.4.0; picked by time here too, so an older answer (newest first) can't put a
 * later re-call, at a higher cap, in the alert's place.
 */
export function alertCall(token: OverlayToken): OverlayToken["modelCalls"][number] | undefined {
  return earliest(token.modelCalls);
}

export function alertMatch(token: OverlayToken): OverlayToken["filterMatches"][number] | undefined {
  return earliest(token.filterMatches);
}

/** The reader's first alert on the token, call or match: its time and the cap it alerted at. */
export function firstAlert(
  token: OverlayToken,
): { at: string; mcapUsd: number | null; win?: boolean | null } | undefined {
  return earliest<{ at: string; mcapUsd: number | null; win?: boolean | null }>([
    ...token.modelCalls,
    ...token.filterMatches,
  ]);
}

function earliest<T extends { at: string }>(list: readonly T[]): T | undefined {
  let first: T | undefined;
  for (const item of list) if (!first || Date.parse(item.at) < Date.parse(first.at)) first = item;
  return first;
}

export function verdictFor(token: OverlayToken, settings: OverlaySettings): RowVerdict {
  const flags = FLAG_IDS.flatMap((id) => {
    const pref = settings.flags[id];
    if (!pref.on) return [];
    const reading = readFlag(id, token, pref.threshold);
    return reading ? [reading] : [];
  });
  const risky = flags.some((f) => f.level === "hi");

  const aiOk = !settings.rings.aiBuyOnly || token.ai?.decision === "buy";
  const model = settings.rings.modelAlerts && aiOk ? alertCall(token) : undefined;
  const filter = settings.rings.filterMatches ? alertMatch(token) : undefined;

  let ring: RingKind | null = null;
  let badge: string | null = null;
  if (model && filter) ring = "both";
  else if (model) ring = "model";
  else if (filter) ring = "filter";
  else if (settings.rings.riskRing && risky) ring = "risk";

  if (model) {
    badge = namedRate((model.name ?? model.model).slice(0, 14), model.calibratedPct);
  } else if (filter) {
    badge = filter.filterName.slice(0, 18);
  } else if (ring === "risk") {
    const worst = flags.find((f) => f.level === "hi")!;
    badge = `${worst.short} ${worst.text}`;
  }
  return { ring, badge, flags, risky, modelId: model?.model ?? null, filterId: filter?.filterId ?? null };
}
