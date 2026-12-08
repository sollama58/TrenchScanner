import { prisma } from "@trenchscanner/core";

/**
 * How well each seat's live score ranks the moments it is served on: for one row kind over a
 * window, every finalized outcome row's stored seat scores (CandidateOutcome.seatScores, written
 * at the decision) against its 2x label (labelValue > 0, core's isWin), folded into each seat's
 * rank AUC and its 2x rate by tenth of score.
 *
 * Why (model evaluation 2026-12-07): every other read is the record of a seat's calls, never of
 * the rows it passed on, so it could not show that the seats sort the bottom half of the pool
 * well and the top half hardly at all (each tenth from the median up doubled 17-22% on event
 * rows) - the finding needed the full outcomes export. Read-only; the pool is every banked row of
 * the kind, before any seat's cutoff.
 */

export const RANKING_KINDS = ["event", "entry", "second", "hourly"] as const;
export type RankingKind = (typeof RANKING_KINDS)[number];
export const RANKING_MAX_DAYS = 14;
/** Bounds a runaway read: a week of event rows is about 5,000. */
export const RANKING_MAX_ROWS = 60_000;
/** A seat needs this many scored rows, and wins and losses both, before its AUC is given. */
export const RANKING_MIN_ROWS = 200;
const TENTHS = 10;

export interface RankingRow {
  seatScores: unknown;
  won: boolean;
}

export interface SeatRanking {
  seat: string;
  rows: number;
  wins: number;
  /** Probability a random winner outscores a random loser (ties count half); null when thin. */
  auc: number | null;
  /** 2x rate by tenth of the seat's score, lowest tenth first; empty when thin. */
  tenths: { tenth: number; rows: number; wins: number; ratePct: number }[];
}

/** Rank AUC with tied scores averaged (Mann-Whitney), or null without both outcomes. */
export function rankAuc(scored: readonly { score: number; won: boolean }[]): number | null {
  const wins = scored.filter((r) => r.won).length;
  const losses = scored.length - wins;
  if (wins === 0 || losses === 0) return null;
  const sorted = [...scored].sort((a, b) => a.score - b.score);
  let rankSumWins = 0;
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1]!.score === sorted[i]!.score) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (sorted[k]!.won) rankSumWins += avgRank;
    i = j + 1;
  }
  return (rankSumWins - (wins * (wins + 1)) / 2) / (wins * losses);
}

/** Folds the rows into each seat's ranking, seats in AUC order (thin ones last). */
export function foldRanking(rows: readonly RankingRow[]): {
  pool: { rows: number; wins: number; ratePct: number | null };
  seats: SeatRanking[];
} {
  const bySeat = new Map<string, { score: number; won: boolean }[]>();
  for (const row of rows) {
    const scores = row.seatScores;
    if (typeof scores !== "object" || scores === null || Array.isArray(scores)) continue;
    for (const [seat, v] of Object.entries(scores as Record<string, unknown>)) {
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      let list = bySeat.get(seat);
      if (!list) bySeat.set(seat, (list = []));
      list.push({ score: v, won: row.won });
    }
  }
  const seats: SeatRanking[] = [...bySeat.entries()].map(([seat, scored]) => {
    const wins = scored.filter((r) => r.won).length;
    const thin = scored.length < RANKING_MIN_ROWS;
    const auc = thin ? null : rankAuc(scored);
    const tenths: SeatRanking["tenths"] = [];
    if (!thin) {
      // Equal-count tenths by rank; ties are split by arrival order, as a cutoff would split them.
      const sorted = [...scored].sort((a, b) => a.score - b.score);
      for (let t = 0; t < TENTHS; t++) {
        const part = sorted.slice(
          Math.floor((t * sorted.length) / TENTHS),
          Math.floor(((t + 1) * sorted.length) / TENTHS),
        );
        const w = part.filter((r) => r.won).length;
        tenths.push({
          tenth: t + 1,
          rows: part.length,
          wins: w,
          ratePct: part.length ? (w / part.length) * 100 : 0,
        });
      }
    }
    return { seat, rows: scored.length, wins, auc, tenths };
  });
  seats.sort((a, b) => (b.auc ?? -1) - (a.auc ?? -1) || a.seat.localeCompare(b.seat));
  const wins = rows.filter((r) => r.won).length;
  return {
    pool: { rows: rows.length, wins, ratePct: rows.length ? (wins / rows.length) * 100 : null },
    seats,
  };
}

export async function buildModelRanking(opts: { since: Date; until: Date; kind: RankingKind }) {
  const rows = await prisma.$queryRaw<{ seatScores: unknown; labelValue: number | null }[]>`
    SELECT "seatScores", "labelValue"
    FROM "CandidateOutcome"
    WHERE "sampleKind" = ${opts.kind}
      AND "anchorAt" >= ${opts.since} AND "anchorAt" < ${opts.until}
      AND "finalizedAt" IS NOT NULL
      -- Rows closed ungraded (never priced in the window, or a voided 1000x+ peak) are no verdict,
      -- not a loss (audit 2026-12-08).
      AND "labelValue" IS NOT NULL
      AND "seatScores" IS NOT NULL
    ORDER BY "anchorAt" DESC
    LIMIT ${RANKING_MAX_ROWS}`;
  const folded = foldRanking(rows.map((r) => ({ seatScores: r.seatScores, won: (r.labelValue ?? 0) > 0 })));
  return {
    since: opts.since,
    until: opts.until,
    kind: opts.kind,
    truncated: rows.length >= RANKING_MAX_ROWS,
    ...folded,
  };
}
