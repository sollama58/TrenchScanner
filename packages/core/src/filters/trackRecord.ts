import { Prisma, prisma } from "../db.js";
import { winTargetRule, wonSql } from "../curation/winTarget.js";

/** A filter's graded alerts over the last TRACK_RECORD_DAYS - see loadFilterTrackRecords. */
export interface FilterTrackRecord {
  /** Alerts whose verdict is in. */
  graded: number;
  /**
   * Won on the rule the pages report (WIN_TARGET_RULE): by default, doubled within 15 minutes
   * without first falling through the 50% stop.
   */
  won2x: number;
  /** Reached 4x within 30 minutes, stop respected. */
  won4x: number;
  /** Reached 10x within an hour, stop respected. */
  won10x: number;
  /**
   * Graded alerts whose 10x tier is settled (losses, plus clean winners whose hour has closed) -
   * the 10x rate's denominator, so a winner still inside its hour doesn't read as a miss.
   */
  tenXGraded: number;
}

/** The window a filter's record covers - recent enough to describe the filter as it stands. */
export const TRACK_RECORD_DAYS = 30;

/** The windows the Filters tab can read a record over (its leaderboard switch); 30 is the default. */
export const TRACK_RECORD_WINDOWS = [1, 7, 30] as const;

/**
 * Each filter's graded alerts over the last `days` (TRACK_RECORD_DAYS unless asked): how many have a verdict, how many
 * doubled within 15 minutes without the stop, and how many reached 4x within 30. Scoped by user as well as
 * filter so the read rides Match's (userId, matchedAt) index.
 */
export async function loadFilterTrackRecords(
  filters: { id: string; userId: string }[],
  days: number = TRACK_RECORD_DAYS,
): Promise<Map<string, FilterTrackRecord>> {
  const out = new Map<string, FilterTrackRecord>();
  if (filters.length === 0) return out;
  const since = new Date(Date.now() - days * 86_400_000);
  const userIds = [...new Set(filters.map((f) => f.userId))];
  const filterIds = filters.map((f) => f.id);
  // The 2x count follows the rule the pages report (WIN_TARGET_RULE, curation/winTarget.ts); on the
  // classic rule it is the test this read always ran.
  const won = winTargetRule() === "classic" ? Prisma.sql`"hit2xIn1h" AND NOT "disqualified"` : wonSql();
  const rows = await prisma.$queryRaw<
    { filterId: string; graded: bigint; won2x: bigint; won4x: bigint; won10x: bigint; ten_x_graded: bigint }[]
  >`
    SELECT "filterId",
           count(*) AS graded,
           count(*) FILTER (WHERE ${won}) AS won2x,
           count(*) FILTER (WHERE "hit4xIn1h") AS won4x,
           count(*) FILTER (WHERE "hit10xIn1h") AS won10x,
           count(*) FILTER (WHERE "hit10xIn1h" IS NOT NULL
                              OR NOT ("hit2xIn1h" AND NOT COALESCE("disqualified", false))) AS ten_x_graded
    FROM "Match"
    WHERE "userId" = ANY(${userIds}) AND "matchedAt" > ${since}
      AND "filterId" = ANY(${filterIds}) AND "hit2xIn1h" IS NOT NULL
    GROUP BY "filterId"`;
  for (const id of filterIds) out.set(id, { graded: 0, won2x: 0, won4x: 0, won10x: 0, tenXGraded: 0 });
  for (const r of rows) {
    out.set(r.filterId, {
      graded: Number(r.graded),
      won2x: Number(r.won2x),
      won4x: Number(r.won4x),
      won10x: Number(r.won10x),
      tenXGraded: Number(r.ten_x_graded),
    });
  }
  return out;
}
