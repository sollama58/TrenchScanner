import type { Card } from "./api";
import { scopeSampleCard } from "./scopeSample";

/**
 * The Customize window's preview cards (user ask 2026-12-08): Scope's example coin with a reading
 * on every tile and a model's reasons, so switching any part of the card on shows it, plus three
 * more coins for the "Your feed" view (a win, a fresh call and a miss) so columns, spacing and the
 * graded outlines show as they would on the feed.
 */
export function previewCards(now: number): Card[] {
  const base = scopeSampleCard(now);
  const full = withReadings(base);
  return [
    full,
    variant(full, now, {
      key: "won",
      symbol: "ROCKET",
      name: "Rocket Fuel",
      ageMs: 9 * 60_000,
      alertMcap: 41_000,
      nowMcap: 96_400,
      peakPct: 168,
      status: "won",
      hit2x: true,
    }),
    variant(full, now, {
      key: "fresh",
      symbol: "PEPITO",
      name: "Pepito",
      ageMs: 12_000,
      alertMcap: 22_800,
      nowMcap: 24_100,
      peakPct: 9,
      status: "watching",
      hit2x: false,
    }),
    variant(full, now, {
      key: "missed",
      symbol: "DUSTY",
      name: "Dusty Coin",
      ageMs: 18 * 60_000,
      alertMcap: 30_200,
      nowMcap: 14_600,
      peakPct: 22,
      status: "missed",
      hit2x: false,
    }),
  ];
}

/** Every tile with a reading, where the example coin leaves some unchecked. */
function withReadings(card: Card): Card {
  const snapshot = {
    ...card.snapshot,
    blockZeroHeldPct: 3.4,
    blockZeroBuyers: 2,
    washSoldPct: 4.2,
    washRebuyers: 3,
    washHeldPct: 1.1,
    cohortRecentMaxSize: 3,
    cohortRecentBuyersPct: 6,
    firstBuyersSeen: 25,
    sniperTopHoldersChecked: 25,
  };
  const curated = card.curated
    ? {
        ...card.curated,
        reasons: ["Fresh wallets low for its age", "Volume building over 5 minutes", "Holders spread wide"],
      }
    : card.curated;
  return { ...card, snapshot, curated } as Card;
}

function variant(
  card: Card,
  now: number,
  v: {
    key: string;
    symbol: string;
    name: string;
    ageMs: number;
    alertMcap: number;
    nowMcap: number;
    peakPct: number;
    status: "watching" | "won" | "missed";
    hit2x: boolean;
  },
): Card {
  const at = new Date(now - v.ageMs).toISOString();
  const id = `customize-sample-${v.key}`;
  const curated = card.curated
    ? {
        ...card.curated,
        alertId: id,
        alertedAt: at,
        outcome: card.curated.outcome
          ? {
              ...card.curated.outcome,
              status: v.status,
              hit2x: v.hit2x,
              peak1hReturnPct: v.peakPct,
              peak24hReturnPct: v.status === "watching" ? null : v.peakPct,
              finalized: v.status !== "watching",
              minutesLeft: v.status === "watching" ? 15 : null,
            }
          : null,
      }
    : card.curated;
  return {
    ...card,
    id,
    tokenId: id,
    matchedAt: at,
    peakReturnPct: v.peakPct,
    currentMarketCapUsd: v.nowMcap,
    token: { ...card.token, id, symbol: v.symbol, name: v.name },
    snapshot: { ...card.snapshot, takenAt: at, marketCapUsd: v.alertMcap },
    curated,
  } as Card;
}
