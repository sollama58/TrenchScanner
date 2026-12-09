/**
 * The hit-rate goals the dashboard shows its readers, and the scale their bars are drawn on.
 *
 * Owner decision 2026-12-09: the backend's targets (75% of alerts hit 2x, 50% hit 4x, 25% hit 10x;
 * board.targets and board.scoring.tenXTargetPct) stay as they are for scoring and training, but
 * shown to users they read as unreachable and made the models look worse than they are. Readers
 * see one goal, 2x on 50% of alerts; the 4x and 10x rates are shown without a goal. Where the page
 * explains how the model score is computed, it still prints the real targets, since those are the
 * numbers in the formula.
 */

export type RateTier = "2x" | "4x" | "10x";

/** The 2x goal readers see, in percent. */
export const SHOWN_GOAL_2X_PCT = 50;

/** The goal shown beside each tier's rate, in percent; null where no goal is shown. */
export const SHOWN_GOAL_PCT: Record<RateTier, number | null> = {
  "2x": SHOWN_GOAL_2X_PCT,
  "4x": null,
  "10x": null,
};

/**
 * The least each tier's bar spans, in percent (user ask 2026-12-09: bars on a 0-100 track looked
 * empty). Sized so a typical rate fills a fair share of the track, with the 2x goal inside it.
 */
const SCALE_FLOOR_PCT: Record<RateTier, number> = { "2x": 60, "4x": 20, "10x": 5 };

/**
 * The top of a tier's bar, in percent: its floor, grown in round steps to fit any larger value so
 * a strong rate never runs off the end, and never past 100.
 */
export function rateScalePct(tier: RateTier, ...values: (number | null | undefined)[]): number {
  const floor = SCALE_FLOOR_PCT[tier];
  const top = Math.max(floor, ...values.filter((v): v is number => v != null && Number.isFinite(v)));
  if (top <= floor) return floor;
  const step = floor >= 20 ? 10 : 5;
  return Math.min(100, Math.ceil(top / step) * step);
}

/** Where `value` sits on a track that spans 0 to `scale`, 0-100. */
export function onScale(value: number | null | undefined, scale: number): number {
  if (value == null || !Number.isFinite(value) || !(scale > 0)) return 0;
  return Math.min(100, Math.max(0, (value / scale) * 100));
}

/**
 * The shown goals in the shape of the board's `targets`, for the tables and charts that tone a
 * 2x and a 4x rate side by side: 2x against the shown goal, 4x against none.
 */
export const SHOWN_TARGETS = { hitRate2xPct: SHOWN_GOAL_2X_PCT, hitRate4xPct: null } as const;
