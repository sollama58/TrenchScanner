/**
 * The Utilities tab's New Pairs (apps/api routes/newPairs.ts, core newPairs/): shapes and pure
 * display helpers, unit-tested in newPairs.test.ts.
 */

export const NEW_PAIR_WINDOWS = ["3d", "7d", "14d"] as const;
export type NewPairWindow = (typeof NEW_PAIR_WINDOWS)[number];

/** Mirrors core newPairs/read.ts NewPairRow. */
export interface NewPairRow {
  rank?: number | null;
  mint: string;
  name: string | null;
  symbol: string | null;
  logo: string | null;
  launchpad: string | null;
  graduatedAt: string;
  score: number | null;
  scoreState: "holders_pending" | "holders_stale" | "full";
  confidence: number | null;
  risk: number | null;
  price: number | null;
  marketCap: number | null;
  liquidity: number | null;
  volume24h: number | null;
  priceChange24h: number | null;
  drawdown: number | null;
  holders: number | null;
  holdersChange24h: number | null;
  top10Pct: number | null;
  top50Pct: number | null;
  devPct: number | null;
  retention12h: number | null;
  flags: string[];
  rugged: boolean;
}

/** GET /new-pairs. */
export interface NewPairList {
  window: NewPairWindow;
  scoredAt: string | null;
  total: number;
  rugged: number;
  shown: number;
  floors: { marketCap: number; liquidity: number };
  tokens: NewPairRow[];
}

/** GET /new-pairs/:mint. */
export interface NewPairDetail {
  token: NewPairRow;
  topHolders: {
    sampledAt: string | null;
    previousSampledAt: string | null;
    holders: { rank: number; wallet: string; pct: number | null; changePct: number | null; isNew: boolean }[];
    exited: string[];
  };
  samples: {
    at: string;
    holders: number | null;
    top10Pct: number | null;
    top50Pct: number | null;
    devPct: number | null;
    retention12h: number | null;
  }[];
  series: { t: number; holders: number | null; marketCap: number | null }[];
}

const LAUNCHPADS: Readonly<Record<string, string>> = {
  pumpfun: "Pump.fun",
  "meteora-dbc": "Meteora DBC",
  launchlab: "LaunchLab",
};

/** A detector id (pumpfun) or the stored launchpad label (Pump.fun, Bags) as shown. */
export function launchpadName(id: string | null): string {
  return (id && (LAUNCHPADS[id] ?? id)) || "Other";
}

/** A token's age from its graduation: "45m", "7h", "3d 4h". */
export function ageText(graduatedAt: string, now = Date.now()): string {
  const ms = Math.max(0, now - Date.parse(graduatedAt));
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

const FLAG_TEXT: Readonly<Record<string, string>> = {
  rugged: "Rugged",
  wash: "Volume looks washed",
  sybil: "Look-alike holder wallets",
  whale: "Whale-heavy",
  bundle: "Bundled supply",
};

/** A risk flag as words; an unknown flag reads as itself. */
export function flagText(flag: string): string {
  return FLAG_TEXT[flag] ?? flag;
}

/** What the score rests on, for its tooltip. */
export function scoreNote(row: Pick<NewPairRow, "scoreState" | "confidence">): string {
  const conf = row.confidence != null ? ` Confidence ${Math.round(row.confidence * 100)}%.` : "";
  if (row.scoreState === "holders_pending")
    return `Market data only: the top-holder check has not run yet.${conf}`;
  if (row.scoreState === "holders_stale") return `The top-holder check is over a day old.${conf}`;
  return `Market and top-holder data.${conf}`;
}
