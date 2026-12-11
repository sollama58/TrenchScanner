import { prisma } from "../db.js";
import { wilsonLowerBound } from "../wilson.js";
import { MEMBER_MIN_EXAM_LIFT } from "./combinerMembers.js";
import type { ContestantSpec } from "./contestants.js";

/**
 * The pass mark for calling live: a seat whose own record says it adds nothing over the market
 * goes tracking-only on its own, and comes back once its record clears again.
 *
 * Until 2026-11-11 a seat stopped calling only when its spec was hand-set tracking-only
 * (ContestantSpec.trackingOnly: Safe and Return Regression, #1072). The full audit of 2026-10-27
 * (MT-2) found four seats calling live with a 7-day lift lower bound at or under the market
 * (Narrative 0.46, Gems 0.85, Profit Factor 0.99, Order Flow 1.05). The user kept them calling and
 * asked for a re-measure; on 2026-11-10 three had recovered (1.21-1.52) and Narrative was still
 * under the market but on too few calls to judge (notes/seat-pass-mark-2026-11-10). The user then
 * chose the automatic rule over hand-setting a seat (decision 2026-11-11).
 *
 * The rule (the audit's option a): a seat is benched when
 *  - its live lift lower bound (the Wilson 95% lower bound of its 2x rate over the market's 2x
 *    rate) is under PASS_MARK_MIN_LIVE_LIFT on at least PASS_MARK_MIN_GRADED graded calls in the
 *    last PASS_MARK_WINDOW_HOURS, or
 *  - on a thinner record (PASS_MARK_THIN_MIN_GRADED up to PASS_MARK_MIN_GRADED calls), its 2x rate
 *    itself is under the market's, or
 *  - its exam 2x rate is under MEMBER_MIN_EXAM_LIFT times the exam's reference rows' 2x rate (the
 *    same line that keeps a weak seat out of the voting combiners).
 * It calls again when none holds - for its live record, only once it is back at the return line
 * (PASS_MARK_RETURN_LIVE_LIFT), so a seat on the line doesn't flip in and out at the hourly
 * re-judge (owner decision 2026-12-10: momentum benched at 1.095 that day, and healthy seats went
 * quiet after each training run and read as broken).
 *
 * The lines (owner decision 2026-12-11): bench under 1.0, return at 1.05. The bar was 1.1 / 1.15
 * until then. By 12-11 it had benched 28 seats and left 9 calling (alerts at 0.4x): the field's
 * live lift had worn down from about 1.3 to about 1.15 since late November, and at 600-900 calls a
 * week a 1.1 lower bound takes an actual lift near 1.25, so seats hitting 2x 12-25% more often than
 * the market (momentum, forest, rules, the wide seats) sat out. Meanwhile seats under 300 calls
 * weren't judged live at all, and three calling below the market (quad-check 16.3% on 104, gems 1
 * of 12) kept calling; the thin-record line closes that.
 *
 * "Its calls" are the decision moments where the seat's score cleared its own cutoff
 * (CandidateOutcome.seatCalls), not its alerts: a benched seat sends nothing, so an alert record
 * could never clear it again. Both sides are graded "event" rows (the market is every graded one),
 * so the lift compares the same population. A benched seat still scores and is banked, so the
 * combiners that read it are unchanged.
 */

/** The live window the pass mark reads: seven days, the audit's window. */
export const PASS_MARK_WINDOW_HOURS = 168;
/** A seat is judged on its live record only from this many graded calls in the window. */
export const PASS_MARK_MIN_GRADED = 300;
/** The live lift lower bound a seat must hold to keep calling: beating the market at 95%. */
export const PASS_MARK_MIN_LIVE_LIFT = 1.0;
/** The live lift lower bound a benched seat must reach to call again (above the bench line, so it doesn't flap). */
export const PASS_MARK_RETURN_LIVE_LIFT = 1.05;
/**
 * A seat with this many graded calls, but fewer than PASS_MARK_MIN_GRADED, is judged on its 2x
 * rate itself: benched under the market's (lift 1.0), back at PASS_MARK_RETURN_LIVE_LIFT.
 */
export const PASS_MARK_THIN_MIN_GRADED = 100;
/**
 * When the lines above took effect. A seat benched before it was benched under the old 1.1 bar,
 * so its bench doesn't hold it to the new return line: it is judged afresh.
 */
export const PASS_MARK_RULE_SINCE = new Date("2026-12-11T17:30:00Z");
/** The z of the Wilson bound on a seat's live 2x rate (95%, as the audit's tables). */
export const PASS_MARK_Z = 1.96;

export interface PassMarkInput {
  /** The seat's graded calls in the window, and the clean 2x among them. */
  graded: number;
  wins: number;
  /** Every graded decision moment in the window, and the clean 2x among them. */
  marketGraded: number;
  marketWins: number;
  /** The active model's exam 2x rate (wins / graded), or null without an exam. */
  examWinRate: number | null;
  /** The exam's reference rows' 2x rate, or null when the run didn't store it. */
  examReferenceWinRate: number | null;
  /**
   * Whether the seat was calling at its last verdict. A benched seat (false) needs
   * PASS_MARK_RETURN_LIVE_LIFT to call again; a calling or never-judged seat keeps calling down to
   * PASS_MARK_MIN_LIVE_LIFT.
   */
  wasCalling?: boolean;
}

export interface PassMarkVerdict {
  calling: boolean;
  /** The live lift lower bound, or null with nothing graded or no market. */
  liveLiftLower: number | null;
  /** The exam lift, or null when either side is unknown. */
  examLift: number | null;
  reason: string;
}

const fixed = (x: number) => x.toFixed(2);

export function passMarkVerdict(input: PassMarkInput): PassMarkVerdict {
  const marketRate = input.marketGraded > 0 ? input.marketWins / input.marketGraded : 0;
  const liveLiftLower =
    input.graded > 0 && marketRate > 0
      ? wilsonLowerBound(input.wins, input.graded, PASS_MARK_Z) / marketRate
      : null;
  const examLift =
    input.examWinRate !== null && input.examReferenceWinRate !== null && input.examReferenceWinRate > 0
      ? input.examWinRate / input.examReferenceWinRate
      : null;
  const benched = input.wasCalling === false;
  const liveLine = benched ? PASS_MARK_RETURN_LIVE_LIFT : PASS_MARK_MIN_LIVE_LIFT;
  const held = benched ? " (the line a benched seat must reach to call again)" : "";
  const failures: string[] = [];
  if (liveLiftLower !== null && input.graded >= PASS_MARK_MIN_GRADED && liveLiftLower < liveLine) {
    failures.push(
      `its live lift lower bound is ${fixed(liveLiftLower)} on ${input.graded} graded calls, under ${liveLine}${held}`,
    );
  }
  const thinLift =
    marketRate > 0 && input.graded >= PASS_MARK_THIN_MIN_GRADED && input.graded < PASS_MARK_MIN_GRADED
      ? input.wins / input.graded / marketRate
      : null;
  if (thinLift !== null && thinLift < liveLine) {
    failures.push(
      `its 2x rate is ${fixed(thinLift)}x the market's on ${input.graded} graded calls, under ${liveLine}${held}`,
    );
  }
  if (examLift !== null && examLift < MEMBER_MIN_EXAM_LIFT) {
    failures.push(`its exam lift is ${fixed(examLift)}, under ${MEMBER_MIN_EXAM_LIFT}`);
  }
  if (failures.length > 0) {
    return { calling: false, liveLiftLower, examLift, reason: `Tracking only: ${failures.join("; ")}.` };
  }
  const live =
    liveLiftLower === null
      ? "no graded live calls yet"
      : thinLift !== null
        ? `2x rate ${fixed(thinLift)}x the market's on ${input.graded} graded calls`
        : input.graded < PASS_MARK_MIN_GRADED
          ? `${input.graded} graded live calls, under the ${PASS_MARK_THIN_MIN_GRADED} it is judged on`
          : `live lift lower bound ${fixed(liveLiftLower)} on ${input.graded} graded calls`;
  const exam = examLift === null ? "no exam lift" : `exam lift ${fixed(examLift)}`;
  return { calling: true, liveLiftLower, examLift, reason: `Calling: ${live}; ${exam}.` };
}

/**
 * The seat's last verdict as the rule reads it: a bench from before PASS_MARK_RULE_SINCE was made
 * on the old bar, so it doesn't count as benched (the seat is judged as if calling).
 */
export function passMarkPriorCalling(
  prior: { calling: boolean; changedAt: Date } | undefined,
): boolean | undefined {
  if (prior === undefined) return undefined;
  if (!prior.calling && prior.changedAt < PASS_MARK_RULE_SINCE) return undefined;
  return prior.calling;
}

/** The seats the pass mark judges: every calling seat except the hand-set tracking-only and retired ones. */
export function passMarkSeats(roster: readonly ContestantSpec[]): ContestantSpec[] {
  return roster.filter((s) => s.trackingOnly !== true && s.retired !== true);
}

export interface SeatCallRecord {
  graded: number;
  wins: number;
}

/**
 * Each seat's graded would-be calls (CandidateOutcome.seatCalls) and the market over the window
 * ending at `now`. A clean 2x is hit2xIn1h on a row that wasn't disqualified, as everywhere else.
 */
export async function loadPassMarkRecords(
  now: Date,
): Promise<{ seats: Map<string, SeatCallRecord>; market: SeatCallRecord }> {
  const since = new Date(now.getTime() - PASS_MARK_WINDOW_HOURS * 3_600_000);
  const [seatRows, marketRows] = await Promise.all([
    prisma.$queryRaw<{ seat: string; graded: bigint; wins: bigint }[]>`
      SELECT s.seat, count(*) AS graded,
             count(*) FILTER (WHERE co."hit2xIn1h" = true AND co."disqualified" IS NOT TRUE) AS wins
      FROM "CandidateOutcome" co, jsonb_array_elements_text(co."seatCalls") AS s(seat)
      WHERE co."sampleKind" = 'event' AND jsonb_typeof(co."seatCalls") = 'array'
        AND co."anchorAt" > ${since} AND co."anchorAt" <= ${now}
        AND co."hit2xIn1h" IS NOT NULL
      GROUP BY s.seat`,
    // The market: the graded moments the seats decided on since seatCalls is written.
    prisma.$queryRaw<{ graded: bigint; wins: bigint }[]>`
      SELECT count(*) AS graded,
             count(*) FILTER (WHERE "hit2xIn1h" = true AND "disqualified" IS NOT TRUE) AS wins
      FROM "CandidateOutcome"
      WHERE "sampleKind" = 'event' AND "anchorAt" > ${since} AND "anchorAt" <= ${now}
        AND "hit2xIn1h" IS NOT NULL AND "seatCalls" IS NOT NULL`,
  ]);
  const seats = new Map<string, SeatCallRecord>();
  for (const r of seatRows) seats.set(r.seat, { graded: Number(r.graded), wins: Number(r.wins) });
  const m = marketRows[0];
  return { seats, market: { graded: Number(m?.graded ?? 0), wins: Number(m?.wins ?? 0) } };
}

/** The exam side of each seat: its active model's exam record and the run's reference 2x rate. */
export async function loadExamLifts(
  ids: readonly string[],
): Promise<Map<string, { examWinRate: number | null; examReferenceWinRate: number | null }>> {
  const out = new Map<string, { examWinRate: number | null; examReferenceWinRate: number | null }>();
  if (ids.length === 0) return out;
  const rows = await prisma.curatorModel.findMany({
    where: { status: "active", contestant: { in: [...ids] } },
    orderBy: { createdAt: "desc" },
    select: { contestant: true, evalMetrics: true },
  });
  for (const row of rows) {
    if (!row.contestant || out.has(row.contestant)) continue;
    const m = (row.evalMetrics ?? {}) as {
      exam?: { graded?: unknown; wins?: unknown };
      examReferenceWinRate?: unknown;
    };
    const graded = typeof m.exam?.graded === "number" ? m.exam.graded : 0;
    const wins = typeof m.exam?.wins === "number" ? m.exam.wins : 0;
    out.set(row.contestant, {
      examWinRate: graded > 0 ? wins / graded : null,
      examReferenceWinRate: typeof m.examReferenceWinRate === "number" ? m.examReferenceWinRate : null,
    });
  }
  return out;
}

export interface PassMarkRecord {
  contestant: string;
  calling: boolean;
  graded: number;
  wins: number;
  marketGraded: number;
  marketWins: number;
  liveLiftLower: number | null;
  examLift: number | null;
  reason: string;
  judgedAt: Date;
  /** When `calling` last changed (first judged, for a seat never benched). */
  changedAt: Date;
}

/**
 * Judges every seat on the roster and stores the verdicts (CuratorPassMark, one row per seat).
 * Returns the verdicts and the seats whose verdict changed.
 */
export async function rejudgePassMarks(
  roster: readonly ContestantSpec[],
  now = new Date(),
): Promise<{ verdicts: PassMarkRecord[]; changed: string[] }> {
  const seats = passMarkSeats(roster);
  const ids = seats.map((s) => s.id);
  const [records, exams, previous] = await Promise.all([
    loadPassMarkRecords(now),
    loadExamLifts(ids),
    prisma.curatorPassMark.findMany({ where: { contestant: { in: ids } } }),
  ]);
  const before = new Map(previous.map((p) => [p.contestant, p]));
  const verdicts: PassMarkRecord[] = [];
  const changed: string[] = [];
  for (const id of ids) {
    const live = records.seats.get(id) ?? { graded: 0, wins: 0 };
    const exam = exams.get(id) ?? { examWinRate: null, examReferenceWinRate: null };
    const verdict = passMarkVerdict({
      graded: live.graded,
      wins: live.wins,
      marketGraded: records.market.graded,
      marketWins: records.market.wins,
      ...exam,
      wasCalling: passMarkPriorCalling(before.get(id)),
    });
    const prior = before.get(id);
    const flipped = prior !== undefined && prior.calling !== verdict.calling;
    // A seat seen for the first time while calling isn't a change; one benched at once is.
    if (flipped || (prior === undefined && !verdict.calling)) changed.push(id);
    const data = {
      calling: verdict.calling,
      graded: live.graded,
      wins: live.wins,
      marketGraded: records.market.graded,
      marketWins: records.market.wins,
      liveLiftLower: verdict.liveLiftLower,
      examLift: verdict.examLift,
      reason: verdict.reason,
      judgedAt: now,
      changedAt: prior === undefined || flipped ? now : prior.changedAt,
    };
    await prisma.curatorPassMark.upsert({
      where: { contestant: id },
      create: { contestant: id, ...data },
      update: data,
    });
    verdicts.push({ contestant: id, ...data });
  }
  return { verdicts, changed };
}

/** The seats the pass mark has benched: they score and bank as before, but send nothing. */
export async function loadBenchedSeats(): Promise<Set<string>> {
  const rows = await prisma.curatorPassMark.findMany({
    where: { calling: false },
    select: { contestant: true },
  });
  return new Set(rows.map((r) => r.contestant));
}

/**
 * Every seat's stored verdict, by seat. The readers that explain a quiet seat (the ops reads, Admin
 * > Models) show it: until 2026-12-09 a benched seat read only as "silent", and a health check
 * took five seats the pass mark had benched overnight for a broken training run.
 */
export async function loadPassMarks(): Promise<Map<string, PassMarkRecord>> {
  const rows = await prisma.curatorPassMark.findMany();
  return new Map(rows.map((r) => [r.contestant, r]));
}

/** The roster with each benched seat marked tracking-only, for the readers that only ask "does it call". */
export function withPassMark(
  roster: readonly ContestantSpec[],
  benched: ReadonlySet<string>,
): ContestantSpec[] {
  return roster.map((s) => (benched.has(s.id) && s.trackingOnly !== true ? { ...s, trackingOnly: true } : s));
}
