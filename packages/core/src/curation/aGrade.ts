/**
 * The A-grade tier, in shadow (owner ask 2026-12-09, thread "Find ways to raise alert accuracy
 * and profit"): the slice of the feed that has held the highest hit rate out of sample, graded
 * live before anyone is shown it. It is meant to replace the high-conviction tier, which called
 * nothing in the 7 days to 2026-12-09 (its line is the top 0.5% of each seat's scores); that swap
 * changes what subscribers receive and waits for the owner once this slice has its own week.
 *
 * The rule: Top Slice's calls on fast-path coins (decision rows of kind "entry"). Measured on
 * production 2026-11-25..12-09, the first call per decision row, graded on today's label:
 * - Top Slice on fast-path coins: 26 of 74 (35.1% [25.2-46.5]), simulated return +18% a call.
 *   Both halves held: 33% (fit late, tested on 12-01..12-05) and 44-47% (fit early, 12-05..12-09).
 * - Top Slice on scanned coins: 15 of 79 (19.0%), about every called coin's rate.
 * - Every called fast-path coin: 22.5%; every called scanned coin: 17.5%.
 * Ruled out on the same rows: Consensus's top 2-5% (36% one half, 17-20% the other), seat
 * agreement counts (flat at 24-27% from 5 seats up) and a live referent wave (no lift on scanned
 * coins, 23-29% on fast-path ones at small n).
 *
 * About five calls a day. Nothing is fitted: the members' own lines decide (curation/topSlice.ts).
 */
import { TOP_SLICE_CONTESTANT } from "./contestants.js";

/** The seat whose calls an A-grade call is. */
export const A_GRADE_MODEL = TOP_SLICE_CONTESTANT;
/** The decision row kind an A-grade call is made on (the fast path's rows). */
export const A_GRADE_SAMPLE_KIND = "entry";

/** True when a call by `model` on a decision row of `sampleKind` is A-grade. */
export function isAGradeCall(
  model: string | null | undefined,
  sampleKind: string | null | undefined,
): boolean {
  return model === A_GRADE_MODEL && sampleKind === A_GRADE_SAMPLE_KIND;
}

/** The rule in words, for reports. */
export const A_GRADE_RULE = "Top Slice's calls on fast-path coins (shadow: graded, not yet shown)";
