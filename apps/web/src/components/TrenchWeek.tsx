import { useId, useState, type PointerEvent } from "react";
import { usePolling } from "../hooks";
import {
  agoLabel,
  agoWords,
  deltaText,
  sparkPath,
  statDelta,
  statText,
  trailingMean,
  TRENCH_STATS,
  type StatKey,
  type StatSpec,
  type TrenchWeekAnswer,
} from "../marketBar";
import { Skeleton } from "./Skeleton";
import { ShareButton } from "./ShareImageDialog";

/**
 * Market weather's trench stats (user ask 2026-10-24): the Live tab's market-bar stats for the last
 * two summed hours, each against the same two hours 2h, 6h, 24h, 48h, 72h and a week earlier, with
 * the week's trend behind it as a line of back-to-back two-hour windows. Aggregates only, read from
 * `${base}/market/trench/week` (apps/api/src/marketBar.ts buildTrenchWeek).
 *
 * Laid out as one table and one chart (user ask 2026-12-11): six tiles each holding six tiny delta
 * boxes wrapped "vs 24h" and "▼11pt" into each other, and six 56px sparklines of 84 noisy windows
 * read as scribble. The table gives every comparison a real cell, and the chart shows the stat the
 * reader picks at full width, smoothed over 12 hours with the raw windows faint behind it.
 */

const POLL_MS = 5 * 60_000;
const CHART_W = 720;
const CHART_H = 160;
/** The smoothed line's trailing window, in two-hour steps: 12 hours. */
const SMOOTH_STEPS = 6;

/** "13:00": the windows start and end on the hour. */
const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "Tue 13:00–15:00", for a point on the week's line. */
const windowText = (from: string, to: string) =>
  `${new Date(from).toLocaleDateString([], { weekday: "short" })} ${hhmm(from)}–${hhmm(to)}`;

export function TrenchWeek({ base }: { base: string }) {
  const q = usePolling<TrenchWeekAnswer>(`${base}/market/trench/week`, POLL_MS);
  const [pick, setPick] = useState<StatKey>("hit2xPct");
  const d = q.data;
  if (!d) {
    // Informational, like the gauge: a failed read leaves the rest of the weather standing.
    if (q.error) return null;
    return <Skeleton lines={3} height={64} />;
  }
  const cur = d.current;
  const spec = TRENCH_STATS.find((s) => s.key === pick) ?? TRENCH_STATS[0]!;
  return (
    <div className={`lh-trench${q.stale ? " stale" : ""}`} aria-busy={q.stale}>
      <div className="lh-trench-head">
        <div>
          <span className="eyebrow">
            The trenches · last {d.windowHours}h · {hhmm(cur.from)}–{hhmm(cur.to)}
          </span>
          <h3>Against the same {d.windowHours} hours earlier</h3>
        </div>
        <ShareButton
          title="The trenches against the week"
          fileName="trenchscanner-trench-weather"
          caption={`TrenchScanner: the trenches' last ${d.windowHours} hours against the last week`}
          wide
          render={() => import("./lighthouseCards").then((m) => m.renderTrenchWeekCard(d))}
        />
      </div>
      <CompareTable data={d} pick={spec.key} onPick={setPick} />
      <WeekChart spec={spec} data={d} onPick={setPick} />
      <p className="faint small lh-trench-foot">
        {cur.samples.graded.toLocaleString()} graded calls · {cur.samples.screened.toLocaleString()} tokens
        screened in the window. Each change is now minus then: runners in runners, the rest in percentage
        points; hover a cell for the earlier value. Rates need {d.minSample}+ graded calls, and the newest
        hours keep grading for an hour. They count each coin's decision moments; the market weather also
        counts the hourly re-reads of every coin in the band, older ones included, so its 2x rate reads lower.
      </p>
    </div>
  );
}

/** Every stat against every earlier window: one row a stat, one column a window. */
function CompareTable({
  data,
  pick,
  onPick,
}: {
  data: TrenchWeekAnswer;
  pick: StatKey;
  onPick: (k: StatKey) => void;
}) {
  return (
    <div className="lh-trench-scroll">
      <table className="lh-trench-table">
        <thead>
          <tr>
            <th scope="col" className="lh-tt-stat">
              <span className="sr-only">Stat</span>
            </th>
            <th scope="col" className="lh-tt-now">
              Now
            </th>
            {data.compare.map((c) => (
              <th key={c.hoursAgo} scope="col" title={windowText(c.from, c.to)}>
                vs {agoLabel(c.hoursAgo)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {TRENCH_STATS.map((spec) => {
            const now = data.current.stats[spec.key];
            const on = spec.key === pick;
            return (
              <tr key={spec.key} className={on ? "on" : undefined}>
                <th scope="row" className="lh-tt-stat">
                  <button
                    type="button"
                    aria-pressed={on}
                    title={`${spec.title}. Show its week below.`}
                    onClick={() => onPick(spec.key)}
                  >
                    {spec.label}
                  </button>
                </th>
                <td className="num lh-tt-now">{statText(spec, now)}</td>
                {data.compare.map((c) => (
                  <DeltaCell key={c.hoursAgo} spec={spec} now={now} window={c} />
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DeltaCell({
  spec,
  now,
  window: c,
}: {
  spec: StatSpec;
  now: number | null;
  window: TrenchWeekAnswer["compare"][number];
}) {
  const then = c.stats[spec.key];
  const dl = statDelta(spec, now, then);
  const words =
    dl.value === null
      ? `no reading ${agoWords(c.hoursAgo)} ago`
      : dl.dir === "flat"
        ? `about the same as ${agoWords(c.hoursAgo)} ago`
        : `${dl.dir === "up" ? "up" : "down"} ${deltaText(dl)} on ${agoWords(c.hoursAgo)} ago`;
  return (
    <td
      className={`num lh-tt-delta ${dl.tone ?? ""}`}
      title={`${windowText(c.from, c.to)}: ${statText(spec, then)} (${words})`}
    >
      {dl.dir === null ? (
        <span className="faint">–</span>
      ) : dl.dir === "flat" ? (
        <span className="faint">≈</span>
      ) : (
        <>
          <span aria-hidden className="lh-tt-arrow">
            {dl.dir === "up" ? "▲" : "▼"}
          </span>
          {deltaText(dl)}
        </>
      )}
      <span className="sr-only">{words}</span>
    </td>
  );
}

/** One stat's week at full width: the 12-hour trend, the raw windows faint behind, and a readout. */
function WeekChart({
  spec,
  data,
  onPick,
}: {
  spec: StatSpec;
  data: TrenchWeekAnswer;
  onPick: (k: StatKey) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const gradId = useId();
  const values = data.series.map((w) => w.stats[spec.key]);
  const smooth = trailingMean(values, SMOOTH_STEPS);
  const zero = spec.kind === "count";
  // The raw windows set the scale; the smoothed line is drawn on the same one.
  const raw = sparkPath(values, CHART_W, CHART_H, zero);
  const line = sparkPath(smooth, CHART_W, CHART_H, zero, [raw.lo, raw.hi]);
  const last = values.length - 1;
  const at = hover ?? last;
  const w = data.series[at];
  const atRaw = values[at] ?? null;
  const atSmooth = smooth[at] ?? null;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    setHover(Math.round(t * last));
  };
  // A tick at each local midnight inside the week.
  const ticks: { i: number; label: string }[] = [];
  data.series.forEach((s, i) => {
    if (i === 0) return;
    const prev = new Date(data.series[i - 1]!.from);
    const here = new Date(s.from);
    if (here.getDate() !== prev.getDate()) {
      ticks.push({ i, label: here.toLocaleDateString([], { weekday: "short" }) });
    }
  });
  return (
    <div className="lh-week">
      <div className="lh-week-head">
        <div className="segmented small wrap lh-week-pick" role="tablist" aria-label="Stat to chart">
          {TRENCH_STATS.map((s) => (
            <button
              key={s.key}
              type="button"
              role="tab"
              aria-selected={s.key === spec.key}
              className={s.key === spec.key ? "on" : ""}
              onClick={() => onPick(s.key)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div className="lh-week-read" aria-live="polite">
          <span className="faint">{hover === null || !w ? "Now" : windowText(w.from, w.to)}</span>
          <span className="num lh-week-value">{statText(spec, atRaw)}</span>
          <span className="faint num">12h avg {statText(spec, atSmooth)}</span>
        </div>
      </div>
      <div className="lh-week-plot">
        <div className="lh-week-axis num faint" aria-hidden>
          <span>{statText(spec, raw.hi)}</span>
          <span>{statText(spec, raw.lo)}</span>
        </div>
        <svg
          className="lh-week-svg"
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`${spec.label} over the last week, in ${data.windowHours}-hour steps, with a 12-hour average`}
          onPointerMove={move}
          onPointerDown={move}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            <linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity="0.22" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <line key={t.i} className="lh-week-grid" x1={raw.x(t.i)} x2={raw.x(t.i)} y1={0} y2={CHART_H} />
          ))}
          <path className="lh-week-raw" d={raw.d} />
          <path d={line.area} fill={`url(#${gradId})`} stroke="none" />
          <path className="lh-week-line" d={line.d} />
          {hover !== null && (
            <line className="lh-spark-rule" x1={raw.x(at)} x2={raw.x(at)} y1={0} y2={CHART_H} />
          )}
          {/* A round-capped dot-length stroke, not a circle: the box stretches (preserveAspectRatio
              none), which would squash a circle into an oval; a non-scaling stroke stays round. */}
          {atRaw !== null && (
            <path className="lh-week-dot" d={`M${raw.x(at).toFixed(1)} ${raw.y(atRaw).toFixed(1)}l0.01 0`} />
          )}
        </svg>
        <div className="lh-week-ticks faint" aria-hidden>
          {ticks.map((t) => (
            <span key={t.i} style={{ left: `${(raw.x(t.i) / CHART_W) * 100}%` }}>
              {t.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
