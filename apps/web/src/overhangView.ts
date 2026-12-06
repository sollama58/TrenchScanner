import { usd } from "./format";

/**
 * The hackathon page's Overhang, as the reader sees it (tabs/HackathonTab.tsx): pure, so the
 * wording and the meter's scale are unit-tested. The reading itself is core's wallets/overhang.ts.
 */

/** What GET /overhang/coin/:mint answers (apps/api routes/overhang.ts). */
export interface OverhangSummary {
  walletsRead: number;
  walletsWithBasis: number;
  walletsInProfit: number;
  walletsUnderwater: number;
  unsoldProfitUsd: number;
  underwaterUsd: number;
  realizedUsd: number;
  top5Share: number | null;
  overhang: number | null;
  overhangToMcap: number | null;
  underwaterShare: number | null;
}
export interface OverhangMarket {
  priceUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  from: "scan" | "coingecko" | "holders" | "recorded";
}
export interface OverhangWalletRow {
  address: string;
  label: string | null;
  kol: boolean;
  heldPct: number | null;
  unsoldUsd: number | null;
  realizedUsd: number | null;
  avgBuyUsd: number | null;
  estimated: boolean;
}
export interface OverhangCoin {
  mintAddress: string;
  symbol: string | null;
  name: string | null;
  source: "live" | "recorded";
  readAt: string;
  market: OverhangMarket;
  summary: OverhangSummary;
  wallets: OverhangWalletRow[];
}
export interface OverhangRecentRow {
  mintAddress: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  alertAt: string;
  marketCapUsd: number | null;
  overhang: number | null;
  unsoldProfitUsd: number;
  walletsWithBasis: number;
  overhangAfter: number | null;
  won: boolean | null;
}
/** What GET /overhang/recent answers. */
export interface OverhangRecent {
  rows: OverhangRecentRow[];
}
export interface OverhangStudyBand {
  from: number;
  to: number | null;
  graded: number;
  wins: number;
}
export interface OverhangStudy {
  since: string | null;
  readings: number;
  graded: number;
  wins: number;
  bands: OverhangStudyBand[];
}

/** The meter's bands, by unsold profit over liquidity: the study's own cuts (the API's OVERHANG_BANDS). */
export const OVERHANG_LEVELS = [
  { from: 0, name: "Light", tone: "low" },
  { from: 0.25, name: "Moderate", tone: "mid" },
  { from: 1, name: "Heavy", tone: "high" },
  { from: 3, name: "Extreme", tone: "max" },
] as const;
export type OverhangLevel = (typeof OVERHANG_LEVELS)[number];

/**
 * The same bands against the market cap, for a coin whose liquidity we have not read: a curve
 * coin's liquidity runs near a fifth of its market cap, so each cut is the liquidity cut over five.
 */
const MCAP_SCALE = 5;

/** The reading as one comparable number on the liquidity scale; null when neither ratio is known. */
export function overhangScore(summary: OverhangSummary): number | null {
  if (summary.overhang !== null) return summary.overhang;
  return summary.overhangToMcap === null ? null : summary.overhangToMcap * MCAP_SCALE;
}

export function overhangLevel(score: number | null): OverhangLevel | null {
  if (score === null || !Number.isFinite(score)) return null;
  return [...OVERHANG_LEVELS].reverse().find((l) => score >= l.from) ?? OVERHANG_LEVELS[0];
}

/** The meter's top: readings at or past it fill the bar. */
export const METER_MAX = 6;

/**
 * Where a score sits on the meter, 0-1. Square-root scaled, so the cuts at 0.25x, 1x and 3x sit
 * apart instead of crowding the left edge.
 */
export function meterPosition(score: number | null): number {
  if (score === null || !Number.isFinite(score) || score <= 0) return 0;
  return Math.min(1, Math.sqrt(score / METER_MAX));
}

/** "2.3x", "0.4x", "12x": a ratio as the page says it. */
export function times(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "–";
  return `${value >= 10 ? value.toFixed(0) : value >= 1 ? value.toFixed(1) : value.toFixed(2)}x`;
}

/** The reading in one plain sentence. */
export function overhangSentence(summary: OverhangSummary, market: OverhangMarket): string {
  if (summary.walletsWithBasis === 0)
    return "CoinGecko has no cost basis for this coin's largest wallets yet, so there is no profit to measure.";
  if (summary.unsoldProfitUsd <= 0)
    return summary.walletsUnderwater > 0
      ? `None of the ${summary.walletsWithBasis} largest wallets with a known cost is in profit: nobody is waiting to cash out on the next buyer.`
      : "The largest wallets are sitting at about what they paid.";
  const who = `The largest wallets hold ${usd(summary.unsoldProfitUsd)} of profit they have not sold`;
  if (summary.overhang !== null && market.liquidityUsd !== null)
    return `${who}, ${times(summary.overhang)} the ${usd(market.liquidityUsd)} of liquidity there to pay for it.`;
  if (summary.overhangToMcap !== null)
    return `${who}, ${Math.round(summary.overhangToMcap * 100)}% of the coin's market cap.`;
  return `${who}.`;
}

/** A second line: how concentrated the unsold profit is, and what has already been taken. */
export function overhangDetail(summary: OverhangSummary): string {
  const parts: string[] = [];
  if (summary.top5Share !== null && summary.walletsInProfit > 5)
    parts.push(`${Math.round(summary.top5Share * 100)}% of it sits in five wallets`);
  if (summary.realizedUsd > 0) parts.push(`${usd(summary.realizedUsd)} of profit has already been taken out`);
  if (summary.walletsUnderwater > 0)
    parts.push(
      `${summary.walletsUnderwater} of ${summary.walletsWithBasis} wallets are under water by ${usd(summary.underwaterUsd)} in all`,
    );
  if (parts.length === 0) return "";
  const text = parts.join("; ");
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

/** A study band's name: "under 0.25x", "0.25x to 1x", "3x and over". */
export function bandLabel(band: Pick<OverhangStudyBand, "from" | "to">): string {
  const n = (v: number) => `${v}x`;
  if (band.to === null) return `${n(band.from)} and over`;
  return band.from === 0 ? `under ${n(band.to)}` : `${n(band.from)} to ${n(band.to)}`;
}

/** A band's 2x rate in percent; null under `min` graded calls, where a rate would mislead. */
export function bandRate(band: OverhangStudyBand, min = 20): number | null {
  return band.graded >= min ? (band.wins / band.graded) * 100 : null;
}

/** The mint a #hackathon link carries (`#hackathon?mint=...`), if it is one. */
export function hackathonMint(hash: string): string | null {
  const query = hash.replace(/^#/, "").split("?")[1];
  const mint = query ? new URLSearchParams(query).get("mint") : null;
  return mint && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) ? mint : null;
}
export const hackathonHash = (mint: string | null) => (mint ? `#hackathon?mint=${mint}` : "#hackathon");
