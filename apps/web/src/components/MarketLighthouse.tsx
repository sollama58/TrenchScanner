import { useState, type PointerEvent } from "react";
import type {
  LighthouseCount,
  LighthouseScreen,
  LighthouseSignals,
  LighthouseTally,
  MarketLighthouse,
  MarketWeather,
} from "../api";
import { usePolling } from "../hooks";
import { lighthouseHoursPath, lighthousePath } from "../routes";
import { ago, halfHour, pct, signedPct, usd } from "../format";
import { narrativeBaseline, relativeScale, signedPts, type NarrativeBaseline } from "../lighthouseMetrics";
import { intervalText, MIN_GRADED_FOR_RATE, RULE_NOTE_UNFILTERED, wilson } from "../rates";
import { HBarChart } from "./Charts";
import { Skeleton } from "./Skeleton";
import { InfoIcon, LighthouseIcon } from "./Icons";
import { ExitPlanInfo } from "./ExitPlanInfo";
import {
  renderFeeRecipientsCard,
  renderNarrativeMixCard,
  renderHourOfDayCard,
  renderNarrativesPayCard,
  renderScreenedCard,
  renderSignalsCard,
  renderSubNarrativesCard,
  renderTokenSageCard,
} from "./lighthouseCards";
import { SafetyGauge } from "./SafetyGauge";
import { ShareButton } from "./ShareImageDialog";
import { WeatherGauge } from "./WeatherGauge";
import { AsOf } from "./AsOf";
import {
  BeamClock,
  bestHour,
  Chapter,
  spanOf,
  useChapterWindow,
  WindowSwitch,
  windowLabel,
  type ChapterLink,
  type Keeper,
} from "./Beacon";
import { changeSlots } from "../pricingChange";
import {
  clockHour,
  hourSpan,
  hourStats,
  localClock,
  localHours,
  MIN_HOUR_GRADED,
  niceCeil,
  type HourOfDayData,
  type HourRow,
} from "../hourOfDay";

/**
 * The Market Lighthouse, the Lighthouse tab's chapters (Beacon.tsx): how every token that passed the pre-checks
 * did, then what TokenSage sees across the new coins the scanner reads - which narratives are
 * rising, where their stories come from, what gets flagged - and how the models' calls did by
 * narrative. Aggregates only (see the API's marketLighthouse.ts), so guests read
 * the same answer as subscribers without seeing any live coin early.
 *
 * Colors: the tide and the mix share one mapping, the categorical slots --series-1..5 in fixed
 * order for the biggest narratives, then a neutral "other". Every chart names its series in a
 * legend or a label beside the mark, never color alone.
 */

/**
 * The windows each part reads over (the API's marketLighthouse.ts): TokenSage's reads up to a
 * fortnight, the screen and the signals up to a month, the hour of day from three days to all of
 * it (a day is one sample an hour). Per chapter since 2026-12-10; the hero's switch sets them all.
 */
export const WINDOWS = [1, 3, 7, 14] as const;
export type Days = number;
const SCREEN_WINDOWS = [1, 3, 7, 14, 30] as const;
const HOUR_WINDOWS = [3, 7, 14, 30, 0] as const;
const SIGNAL_WINDOWS = [1, 3, 7, 14, 30] as const;
/** A share image's file name for a window: "trenchscanner-narrative-mix-24h". */
const fileFor = (name: string, days: number) => `trenchscanner-${name}-${windowLabel(days).toLowerCase()}`;

/** Graded alerts below which a narrative's hit rate shows as early rather than as a verdict. */
export const MIN_GRADED = MIN_GRADED_FOR_RATE;

/** TokenSage's codes ("x_link_reused", "about_this_coin") as words. */
export const words = (code: string) => code.replace(/[_-]+/g, " ").trim();

const share = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : null);

/** Series class for a label: the tide's order decides it, so the mix and the tide agree. */
export function seriesClassFor(order: string[]) {
  return (label: string) => {
    const i = order.indexOf(label);
    return label === "other" || i < 0 ? "lh-other" : `lh-s${i + 1}`;
  };
}

/**
 * The chapters of the Beacon Lighthouse (Beacon.tsx, user pick 2026-12-10) that read one window:
 * the weather, the safety screen, how screened tokens did, the hour of day, what TokenSage sees,
 * then fees and signals. Each chapter's keeper bot says what its numbers show; the cards below
 * are the same aggregates as before.
 */
export const CHAPTERS: ChapterLink[] = [
  { id: "lh-weather", label: "Weather" },
  { id: "lh-safety", label: "Safety screen" },
  { id: "lh-screened", label: "How tokens did" },
  { id: "lh-hours", label: "Hour of day" },
  { id: "lh-sage", label: "What TokenSage sees" },
  { id: "lh-signals", label: "Signals" },
];

/** Each chapter's keeper: a bot drawn for colour only (the name picks its hue), never a model's numbers. */
export const KEEPERS: Record<string, Keeper> = {
  weather: { kind: "hunter", name: "Momentum" },
  safety: { kind: "safe", name: "Safe" },
  screened: { kind: "sniper", name: "Sharp" },
  hours: { kind: "pattern", name: "Order Flow" },
  sage: { kind: "hype", name: "Gems" },
  signals: { kind: "team", name: "Agreement" },
  logbook: { kind: "crowd", name: "Consensus" },
};

function weatherSay(w: MarketWeather | null) {
  if (!w) return null;
  if (w.condition === "unknown" || w.recentRatePct === null)
    return <>Too few launch moments graded in the last {w.recentHours} hours to read the weather yet.</>;
  const word = w.condition === "normal" ? "steady" : w.condition;
  return (
    <>
      It&apos;s <b>{word}</b> out there: {pct(w.recentRatePct, 1)} doubled in the last {w.recentHours} hours
      {w.trailingRatePct !== null ? <> against {pct(w.trailingRatePct, 1)} over the week</> : null}.
    </>
  );
}

/** Loading and failure for a chapter whose answer hasn't landed. */
function Pending({ error, what }: { error: Error | null; what: string }) {
  if (error)
    return (
      <p className="error">
        Couldn&apos;t load {what}: {error.message}
      </p>
    );
  return (
    <div className="stack">
      <Skeleton lines={2} height={56} />
      <Skeleton lines={4} />
    </div>
  );
}

/**
 * The Lighthouse tab's chapters, each over its own window (useChapterWindow), which follows the
 * hero's switch (`days`) until picked. Chapters on one window share its answer: usePolling holds
 * one per path.
 */
export function LighthouseBody({ base, days }: { base: string; days: number }) {
  // The weather chapter reads its own endpoint over a fixed few hours against the week: no switch.
  const weather = usePolling<MarketWeather>(`${base}/weather`, 300_000).data;
  return (
    <div className="lh-content">
      <Chapter
        id="lh-weather"
        n={1}
        title="The weather over the trenches"
        keeper={KEEPERS.weather!}
        say={weatherSay(weather)}
      >
        <WeatherGauge base={base} />
      </Chapter>
      <SafetyChapter base={base} hero={days} />
      <ScreenedChapter base={base} hero={days} />
      <HoursChapter base={base} hero={days} />
      <SageChapter base={base} hero={days} />
      <SignalsChapter base={base} hero={days} />
    </div>
  );
}

const screenPath = (base: string, days: number) => `${base}/lighthouse/screen?days=${days}`;

function SafetyChapter({ base, hero }: { base: string; hero: number }) {
  const [days, setDays] = useChapterWindow(hero, SCREEN_WINDOWS, 1);
  const q = usePolling<LighthouseScreen>(screenPath(base, days), 300_000);
  const safety = q.data?.safetyScreen;
  const checked = safety ? safety.accepted + safety.rejected : 0;
  return (
    <Chapter
      id="lh-safety"
      n={2}
      title="The rocks: safety screen"
      keeper={KEEPERS.safety!}
      tools={
        <WindowSwitch windows={SCREEN_WINDOWS} days={days} onDays={setDays} label="Safety screen window" />
      }
      say={
        safety && checked > 0 ? (
          <>
            The screen turned away <b>{pct(safety.rejectedPct, 1)}</b> of the {checked.toLocaleString()}{" "}
            tokens it checked in the last {spanOf(days)} as Probable Rugs, before any were graded.
          </>
        ) : null
      }
    >
      {!q.data ? (
        <Pending error={q.error} what="the safety screen" />
      ) : safety ? (
        <div className={`bcn-stack${q.stale ? " stale" : ""}`} aria-busy={q.stale}>
          <SafetyGauge s={safety} span={spanOf(days)} days={days} />
        </div>
      ) : (
        <section className="lh-section">
          <p className="muted small">The safety screen&apos;s counts aren&apos;t in for this window yet.</p>
        </section>
      )}
    </Chapter>
  );
}

function ScreenedChapter({ base, hero }: { base: string; hero: number }) {
  const [days, setDays] = useChapterWindow(hero, SCREEN_WINDOWS, 1);
  const q = usePolling<LighthouseScreen>(screenPath(base, days), 300_000);
  const s = q.data?.screened;
  return (
    <Chapter
      id="lh-screened"
      n={3}
      title="How screened tokens did"
      keeper={KEEPERS.screened!}
      tools={
        <WindowSwitch windows={SCREEN_WINDOWS} days={days} onDays={setDays} label="Screened tokens window" />
      }
      say={
        s && s.graded > 0 ? (
          <>
            Of <b>{s.graded.toLocaleString()}</b> tokens graded in the last {spanOf(days)},{" "}
            <b>{pct(s.hit2xPct, 1)}</b> reached 2x inside 15 minutes.
          </>
        ) : null
      }
    >
      {!q.data || !s ? (
        <Pending error={q.error} what="how screened tokens did" />
      ) : (
        <div className={`bcn-stack${q.stale ? " stale" : ""}`} aria-busy={q.stale}>
          <p className="lh-as-of">
            <AsOf computedAt={q.data.computedAt} />
          </p>
          <Screened s={s} span={spanOf(days)} days={days} since={q.data.window.since} />
        </div>
      )}
    </Chapter>
  );
}

function HoursChapter({ base, hero }: { base: string; hero: number }) {
  const [days, setDays] = useChapterWindow(hero, HOUR_WINDOWS, 0);
  const q = usePolling<HourOfDayData>(lighthouseHoursPath(base, days), 300_000);
  const best = bestHour(q.data);
  return (
    <Chapter
      id="lh-hours"
      n={4}
      title="When the tide turns"
      keeper={KEEPERS.hours!}
      tools={<WindowSwitch windows={HOUR_WINDOWS} days={days} onDays={setDays} label="Hour of day window" />}
      say={
        !q.data ? null : best ? (
          <>
            The beam sweeps the clock: the longer the wedge, the more often that hour&apos;s tokens doubled.{" "}
            <b>{best.label}</b> is best, at {pct(best.row.hit2xPct, 1)}.
          </>
        ) : (
          <>Too few graded tokens per hour to name a best one yet.</>
        )
      }
    >
      {!q.data ? (
        <Pending error={q.error} what="the hour of day" />
      ) : (
        <section className={`lh-section${q.stale ? " stale" : ""}`} aria-busy={q.stale}>
          <HourOfDay h={q.data} days={days} />
        </section>
      )}
    </Chapter>
  );
}

function SageChapter({ base, hero }: { base: string; hero: number }) {
  const [days, setDays] = useChapterWindow(hero, WINDOWS, 1);
  const q = usePolling<MarketLighthouse>(lighthousePath(base, days), 300_000);
  const d = q.data;
  const span = spanOf(days);
  const ranked = d ? narratives(d.outcomes.byCategory).filter((r) => r.graded >= MIN_GRADED) : [];
  return (
    <Chapter
      id="lh-sage"
      n={5}
      title="What TokenSage sees"
      keeper={KEEPERS.sage!}
      tools={<WindowSwitch windows={WINDOWS} days={days} onDays={setDays} label="TokenSage window" />}
      say={
        d && d.reads.total > 0 ? (
          <>
            TokenSage read <b>{d.reads.described.toLocaleString()}</b> new coins in the last {span}.
            {ranked.length > 1 ? (
              <>
                {" "}
                <b>{words(ranked[0]!.label)}</b> coins paid best on the models&apos; alerts,{" "}
                <b>{words(ranked[ranked.length - 1]!.label)}</b> worst.
              </>
            ) : null}
          </>
        ) : null
      }
    >
      {!d ? (
        <Pending error={q.error} what="what TokenSage sees" />
      ) : (
        <SageCards d={d} days={days} stale={q.stale} />
      )}
    </Chapter>
  );
}

function SageCards({ d, days, stale }: { d: MarketLighthouse; days: number; stale: boolean }) {
  const span = spanOf(days);
  const order = d.tide.series.map((s) => s.label).filter((l) => l !== "other");
  const cls = seriesClassFor(order);
  return (
    <div className={`bcn-stack${stale ? " stale" : ""}`} aria-busy={stale}>
      <section className="lh-section">
        <div className="bcn-card-head">
          <h3>TokenSage</h3>
          <span className={`lh-pill ${d.tokenSage.on ? "on" : "off"}`}>
            <span className="lh-pill-dot" aria-hidden />
            {d.tokenSage.on ? "live" : "off"}
          </span>
          {d.reads.total > 0 && (
            <span className="bcn-tools">
              <ShareButton
                title={`What TokenSage sees, last ${span}`}
                fileName={fileFor("tokensage", days)}
                caption={`TrenchScanner: ${d.reads.described.toLocaleString("en-US")} new coins read by TokenSage in the last ${span}`}
                render={() => renderTokenSageCard(d, span)}
              />
            </span>
          )}
        </div>
        {d.reads.total === 0 ? (
          <div className="lh-empty">
            <span className="lh-empty-icon" aria-hidden>
              <LighthouseIcon size={34} />
            </span>
            <h3>{d.tokenSage.on ? "No reads yet in this window" : "The light is off"}</h3>
            <p className="muted">
              {d.tokenSage.on
                ? `TokenSage is on, but nothing was read in the last ${span}. New coins show here as the scanner asks about them.`
                : "TokenSage isn't reading coins right now, so there is nothing to show here. This part fills in as soon as it is switched on."}
            </p>
          </div>
        ) : (
          <TokenSageKpis d={d} span={span} />
        )}
      </section>
      {d.reads.total > 0 && <TokenSageSections d={d} days={days} span={span} cls={cls} />}
      {d.reads.total > 0 && d.feeRecipients && <FeeRecipients d={d} days={days} span={span} />}
    </div>
  );
}

function SignalsChapter({ base, hero }: { base: string; hero: number }) {
  const [days, setDays] = useChapterWindow(hero, SIGNAL_WINDOWS, 1);
  // A day or a week is read from the full answer's cache on the API, the rest from their own.
  const q = usePolling<LighthouseSignals>(`${base}/lighthouse/signals?days=${days}`, 300_000);
  const s = q.data;
  const copyShare = s ? share(countOf(s.copies, "copies a recent coin"), sumOf(s.copies)) : null;
  return (
    <Chapter
      id="lh-signals"
      n={6}
      title="Signals behind the coins"
      keeper={KEEPERS.signals!}
      tools={<WindowSwitch windows={SIGNAL_WINDOWS} days={days} onDays={setDays} label="Signals window" />}
      say={
        copyShare !== null ? (
          <>
            <b>{pct(copyShare)}</b> of the coins read in the last {spanOf(days)} copy a coin launched in the
            30 days before.
          </>
        ) : null
      }
    >
      {!s ? (
        <Pending error={q.error} what="these signals" />
      ) : s.reads.described === 0 ? (
        <section className="lh-section">
          <p className="muted small">Signals fill in once TokenSage has read coins in this window.</p>
        </section>
      ) : (
        <SignalsAtAGlance s={s} days={days} stale={q.stale} />
      )}
    </Chapter>
  );
}

function TokenSageSections({
  d,
  days,
  span,
  cls,
}: {
  d: MarketLighthouse;
  days: Days;
  span: string;
  cls: (l: string) => string;
}) {
  const base = narrativeBaseline(d.outcomes.byCategory);
  return (
    <>
      <div className="lh-grid">
        <Section
          title="Narrative mix"
          note={`Share of the ${d.reads.described.toLocaleString()} coins read.`}
          share={
            <ShareButton
              title={`Narrative mix, last ${span}`}
              fileName={fileFor("narrative-mix", days)}
              caption={`TrenchScanner: the narrative mix of new Solana coins, last ${span}`}
              render={() => renderNarrativeMixCard(d, span)}
            />
          }
        >
          <Donut d={d} cls={cls} />
        </Section>
        <Section
          title="Hottest sub-narratives"
          note="Coins carrying each label, any confidence."
          share={
            <ShareButton
              title={`Hottest sub-narratives, last ${span}`}
              fileName={fileFor("sub-narratives", days)}
              caption={`TrenchScanner: the hottest sub-narratives on new Solana coins, last ${span}`}
              disabled={d.categories.length === 0}
              render={() => renderSubNarrativesCard(d, span)}
            />
          }
        >
          {d.categories.length ? (
            <HBarChart
              data={d.categories.slice(0, 8).map((c) => ({
                label: words(c.label.replace("/", " › ")),
                value: c.count,
                display: c.count.toLocaleString(),
              }))}
            />
          ) : (
            <p className="muted small">No sub-categories in this window.</p>
          )}
        </Section>
      </div>

      <Section
        title="Which narratives pay"
        share={
          <ShareButton
            title={`Which narratives pay, last ${span}`}
            fileName={fileFor("narratives-pay", days)}
            caption={`TrenchScanner: which narratives pay, last ${span}`}
            disabled={narratives(d.outcomes.byCategory).length === 0}
            render={() => renderNarrativesPayCard(d.outcomes, span)}
          />
        }
        planInfo
        note={`Model alerts in the last ${span} by their coin's narrative, against the average of every alert: how many points each narrative's average return under the exit plan sits above or below it, with its own return and 2x rate (and that rate's gap to the average). Narratives under ${MIN_GRADED} graded alerts stay faded; hover one for its 2x rate's 90% range. TokenSage can answer after an alert, so this shows what wins, not what a model knew. ${RULE_NOTE_UNFILTERED}`}
      >
        <HitRates rows={narratives(d.outcomes.byCategory)} cls={cls} baseline={base} />
        <p className="faint small lh-foot">
          {d.outcomes.described.toLocaleString()} of {d.outcomes.alerts.toLocaleString()} alerts had a
          TokenSage read · {d.outcomes.graded.toLocaleString()} graded overall
          {d.outcomes.graded > 0 ? <>, {pct(share(d.outcomes.won2x, d.outcomes.graded))} reached 2x</> : null}
          . The average each narrative is read against is every alert with a read: {signedPct(base.avgReturn)}{" "}
          return, {pct(base.rate2x)} reached 2x, over {base.graded.toLocaleString()} graded.
        </p>
      </Section>
    </>
  );
}

/** "Signals at a glance" over the chapter's window. */
function SignalsAtAGlance({ s, days, stale }: { s: LighthouseSignals; days: number; stale: boolean }) {
  const span = spanOf(days);
  return (
    <section className={`lh-section${stale ? " stale" : ""}`} aria-busy={stale}>
      <div className="lh-section-head">
        <h3>Signals at a glance</h3>
        <div className="lh-head-tools">
          <ShareButton
            title={`Signals at a glance, last ${span}`}
            fileName={fileFor("signals", days)}
            caption={`TrenchScanner: what TokenSage found behind new Solana coins, last ${span}`}
            render={() => renderSignalsCard({ ...s, deep: s.reads.deep, described: s.reads.described }, span)}
          />
        </div>
      </div>
      <p className="faint small">
        Coins read in the last {span}. Each bar is 100% of the coins that had that signal read.
      </p>
      <Signals s={s} />
    </section>
  );
}

function Signals({
  s,
}: {
  s: Pick<LighthouseSignals, "xVerdicts" | "news" | "copies" | "pairKinds"> & {
    reads: { described: number; deep: number };
    outcomes: { byCopy: LighthouseTally[] };
  };
}) {
  const quickOnly = s.reads.deep === 0;
  return (
    <>
      <div className="lh-splits">
        <Split
          title="X link check"
          rows={s.xVerdicts}
          empty={quickOnly ? "Waits on deep reads" : "No linked posts read"}
        />
        <Split title="In the news" rows={s.news} empty={quickOnly ? "Waits on deep reads" : "Not read yet"} />
        <Split title="Original or copy" rows={s.copies} empty="Not said yet" />
        <Split title="Trades against" rows={s.pairKinds} empty="Not said yet" />
      </div>
      {s.outcomes.byCopy.length > 0 && (
        <div className="lh-mini">
          <h4>Alerts on originals vs copies</h4>
          <HitRates rows={s.outcomes.byCopy} />
        </div>
      )}
    </>
  );
}

/**
 * Who gets the creator fee on the coins read (the alert card's FEES badge, in four groups), and
 * how model calls on each group's coins did. Coins TokenSage couldn't place are left out.
 */
function FeeRecipients({ d, days, span }: { d: MarketLighthouse; days: Days; span: string }) {
  const rows = d.feeRecipients ?? [];
  const byFeeRecipient = d.outcomes.byFeeRecipient ?? [];
  const known = sumOf(rows);
  return (
    <Section
      title="Fee recipients"
      planInfo
      note={`Who gets the creator fee on the coins read in the last ${span}: a charity, the holders or other wallets, a GitHub account, or the dev. Below, how model alerts on each group's coins did under the exit plan; groups under ${MIN_GRADED} graded alerts stay faded.`}
      share={
        <ShareButton
          title={`Fee recipients, last ${span}`}
          fileName={fileFor("fee-recipients", days)}
          caption={`TrenchScanner: who gets the creator fee on new Solana coins, last ${span}`}
          disabled={known === 0}
          render={() => renderFeeRecipientsCard({ feeRecipients: rows, byFeeRecipient }, span)}
        />
      }
    >
      <Split title="Coins read" rows={rows} empty="No fee recipients read yet" />
      {known > 0 && (
        <div className="lh-mini">
          <h4>Alerts by fee recipient</h4>
          <HitRates rows={bestFirst(byFeeRecipient)} />
        </div>
      )}
    </Section>
  );
}

/** TokenSage's headline numbers for the window. */
function TokenSageKpis({ d, span }: { d: MarketLighthouse; span: string }) {
  return (
    <>
      {!d.tokenSage.on && (
        <p className="notice">
          TokenSage isn&apos;t reading new coins right now. These are the reads it stored before it went quiet
          {d.reads.newestAt ? <> (newest {ago(d.reads.newestAt)})</> : null}.
        </p>
      )}
      <section className="lh-kpis" aria-label="Headline numbers">
        <Kpi
          label="Coins read"
          value={d.reads.described.toLocaleString()}
          sub={
            <>
              last {span}
              {d.reads.newestAt ? <> · newest {ago(d.reads.newestAt)}</> : null}
            </>
          }
        />
        <Kpi
          label="Story confidence"
          value={d.avgReferentConfidence === null ? "–" : pct(d.avgReferentConfidence * 100)}
          sub="how sure TokenSage is what a coin is about"
          meter={d.avgReferentConfidence}
        />
        <Kpi
          label="Copycats"
          value={pct(share(countOf(d.copies, "copies a recent coin"), sumOf(d.copies)))}
          sub="copy a coin launched in the last 30 days"
        />
      </section>
    </>
  );
}

const sumOf = (rows: LighthouseCount[]) => rows.reduce((s, r) => s + r.count, 0);
const countOf = (rows: LighthouseCount[], label: string) => rows.find((r) => r.label === label)?.count ?? 0;

function Kpi({
  label,
  value,
  sub,
  meter,
}: {
  label: string;
  value: string;
  sub: React.ReactNode;
  meter?: number | null;
}) {
  return (
    <div className="lh-kpi">
      <span className="lh-kpi-label">{label}</span>
      <span className="lh-kpi-value num">{value}</span>
      {meter !== undefined && (
        <span className="lh-meter" aria-hidden>
          <span style={{ width: `${Math.round(Math.min(1, Math.max(0, meter ?? 0)) * 100)}%` }} />
        </span>
      )}
      <span className="muted small">{sub}</span>
    </div>
  );
}

function Section({
  title,
  note,
  planInfo = false,
  share,
  children,
}: {
  title: string;
  note?: string;
  /** Its note speaks of returns on the exit plan: an info button after it opens the plan. */
  planInfo?: boolean;
  /** The section's Share button, beside its title. */
  share?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="lh-section">
      {share ? (
        <div className="lh-section-head">
          <h3>{title}</h3>
          {share}
        </div>
      ) : (
        <h3>{title}</h3>
      )}
      {note && (
        <p className="faint small">
          {note}
          {planInfo && <ExitPlanInfo />}
        </p>
      )}
      {children}
    </section>
  );
}

/** The window's narrative totals as a ring, labeled beside it. */
function Donut({ d, cls }: { d: MarketLighthouse; cls: (l: string) => string }) {
  const [hover, setHover] = useState<string | null>(null);
  const parts = d.tide.series
    .map((s) => ({ label: s.label, n: s.values.reduce((a, b) => a + b, 0) }))
    .filter((p) => p.n > 0);
  const total = parts.reduce((s, p) => s + p.n, 0);
  if (total === 0) return <p className="muted small">No coins described in this window.</p>;
  const r = 40;
  const c = 2 * Math.PI * r;
  // A 2px-ish gap between segments, in arc length, unless a segment is too thin to spare it.
  const gap = parts.length > 1 ? 1.6 : 0;
  let offset = 0;
  const focus = parts.find((p) => p.label === hover) ?? parts[0]!;
  // A tap keeps its pick when the finger lifts; only a mouse moving off clears it.
  const leave = (e: PointerEvent) => {
    if (e.pointerType === "mouse") setHover(null);
  };
  return (
    <div className="lh-donut">
      <svg viewBox="0 0 100 100" role="img" aria-label="Narrative mix" onPointerLeave={leave}>
        <circle cx="50" cy="50" r={r} className="lh-donut-track" />
        {parts.map((p) => {
          const len = (p.n / total) * c;
          const dash = Math.max(0.5, len - gap);
          const el = (
            <circle
              key={p.label}
              cx="50"
              cy="50"
              r={r}
              className={`lh-donut-seg ${cls(p.label)}${hover && hover !== p.label ? " dim" : ""}`}
              strokeDasharray={`${dash} ${c - dash}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 50 50)"
              onPointerEnter={() => setHover(p.label)}
              onPointerDown={() => setHover(p.label)}
            />
          );
          offset += len;
          return el;
        })}
        <text x="50" y="49" textAnchor="middle" className="lh-donut-value">
          {pct(share(focus.n, total))}
        </text>
        <text x="50" y="61" textAnchor="middle" className="lh-donut-sub">
          {words(focus.label).slice(0, 14)}
        </text>
      </svg>
      <ul className="lh-donut-list">
        {parts.map((p) => (
          <li
            key={p.label}
            className={hover === p.label ? "is-hover" : ""}
            onPointerEnter={() => setHover(p.label)}
            onPointerDown={() => setHover(p.label)}
            onPointerLeave={leave}
          >
            <span className={`lh-swatch ${cls(p.label)}`} />
            <span className="lh-donut-label">{words(p.label)}</span>
            <span className="num muted">{pct(share(p.n, total))}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One 100% bar: each answer's share of the coins that had the signal read. */
function Split({ title, rows, empty }: { title: string; rows: LighthouseCount[]; empty: string }) {
  const total = sumOf(rows);
  return (
    <div className="lh-split">
      <div className="lh-split-head">
        <span>{title}</span>
        {total > 0 && <span className="faint small num">{total.toLocaleString()} read</span>}
      </div>
      {total === 0 ? (
        <div className="lh-split-bar empty">
          <span className="faint small">{empty}</span>
        </div>
      ) : (
        <>
          <div
            className="lh-split-bar"
            role="img"
            aria-label={rows.map((r) => `${words(r.label)} ${pct(share(r.count, total))}`).join(", ")}
          >
            {rows.map((r, i) => (
              <span
                key={r.label}
                className={i < 5 ? `lh-s${i + 1}` : "lh-other"}
                style={{ flexGrow: r.count, flexBasis: 0 }}
                title={`${words(r.label)}: ${r.count.toLocaleString()} (${pct(share(r.count, total))})`}
              />
            ))}
          </div>
          <ul className="lh-split-legend">
            {rows.slice(0, 5).map((r, i) => (
              <li key={r.label}>
                <span className={`lh-swatch lh-s${i + 1}`} />
                {words(r.label)} <span className="num muted">{pct(share(r.count, total))}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** A group's average return under the exit plan, once any of its calls has one. */
const avgReturn = (t: LighthouseTally) => (t.returnN > 0 ? t.returnSum / t.returnN : null);

/**
 * Best first: groups with a settled sample (five graded calls) ahead of thin ones, then by average
 * return under the exit plan, then by 2x rate, then by how many calls back it.
 */
/**
 * The narrative rows worth ranking: best first, without "uncategorized", which is the coins
 * TokenSage couldn't file rather than a narrative. The API still tallies it, and the footer's
 * overall counts still include it.
 */
export const narratives = (rows: LighthouseTally[]) =>
  bestFirst(rows).filter((r) => r.label !== "uncategorized");

export function bestFirst(rows: LighthouseTally[]): LighthouseTally[] {
  const settled = (t: LighthouseTally) => (t.graded >= MIN_GRADED ? 1 : 0);
  const rate2x = (t: LighthouseTally) => (t.graded > 0 ? t.won2x / t.graded : -1);
  return [...rows].sort(
    (a, b) =>
      settled(b) - settled(a) ||
      (avgReturn(b) ?? -Infinity) - (avgReturn(a) ?? -Infinity) ||
      rate2x(b) - rate2x(a) ||
      b.graded - a.graded,
  );
}

/** The bar's reach either side of zero: an average return past this is drawn full. */
const RETURN_SCALE = 100;

/**
 * One row per group: the average return under the exit plan as a bar from zero, green to the
 * right for a gain and red to the left for a loss on a -100% to +100% scale, then the share of
 * graded calls that reached 2x and 10x, and how many calls that rests on.
 *
 * With a baseline it reads relative strength instead: the bar grows from the all-narrative
 * average, by how many points the group's average return sits above or below it, and the 2x rate
 * carries its own gap to the average 2x rate. Thin groups stay dimmed with uncolored figures, so
 * a lucky three calls never reads as a strong narrative.
 */
export function HitRates({
  rows,
  cls,
  baseline,
}: {
  rows: LighthouseTally[];
  cls?: (l: string) => string;
  baseline?: NarrativeBaseline;
}) {
  if (!rows.length)
    return <p className="muted small">No model alerts on described coins in this window yet.</p>;
  const base = baseline?.avgReturn ?? null;
  const relative = baseline !== undefined && base !== null;
  const gapOf = (r: LighthouseTally) => {
    const ret = avgReturn(r);
    return ret === null ? null : relative ? ret - base : ret;
  };
  const scale = relative
    ? relativeScale(rows.filter((r) => r.graded >= MIN_GRADED).map(gapOf))
    : RETURN_SCALE;
  const unit = relative ? " pts" : "%";
  return (
    <div className="lh-hits">
      <div className="lh-hit lh-hit-axis" aria-hidden>
        <span />
        <span className="lh-hit-scale">
          <i>
            -{scale}
            {unit}
          </i>
          <i>{relative ? `avg ${signedPct(base)}` : "0"}</i>
          <i>
            +{scale}
            {unit}
          </i>
        </span>
      </div>
      {rows.map((r) => {
        const ret = avgReturn(r);
        const gap = gapOf(r);
        const early = r.graded < MIN_GRADED;
        const tier = (won: number, over: number = r.graded) => (over > 0 ? pct(share(won, over)) : "–");
        const tenXOver = r.tenXGraded ?? r.graded;
        const r2x = share(r.won2x, r.graded);
        const gap2x = relative && r2x !== null && baseline.rate2x !== null ? r2x - baseline.rate2x : null;
        // Half the track is one side of the line; a hair of bar stays visible for a flat gap.
        const reach = gap === null ? 0 : Math.max(0.5, (Math.min(Math.abs(gap), scale) / scale) * 50);
        const tone = gap === null ? "" : gap < 0 ? "loss" : "gain";
        const valueTone = gap === null ? "" : relative && early ? "muted" : gap < 0 ? "lh-down" : "lh-up";
        const title = relative
          ? `${words(r.label)}: average return ${signedPct(ret)} against ${signedPct(base)} for all narratives (${signedPts(gap)}); 2x rate ${pct(r2x)} (${intervalText(wilson(r.won2x, r.graded))}) against ${pct(baseline.rate2x)}; 10x rate ${tier(r.won10x, tenXOver)}.${early ? " Too few graded alerts to judge yet." : ""}`
          : undefined;
        return (
          <div key={r.label} className={`lh-hit${early ? " early" : ""}`} title={title}>
            <span className="lh-hit-label">
              {cls && <span className={`lh-swatch ${cls(r.label)}`} />}
              {words(r.label)}
            </span>
            <span className="lh-hit-track diverging">
              <span className="lh-hit-zero" />
              {gap !== null && <span className={`lh-hit-fill ${tone}`} style={{ width: `${reach}%` }} />}
            </span>
            <span className={`lh-hit-value num ${valueTone}`}>
              {relative ? signedPts(gap).replace(" pts", "") : signedPct(ret)}
            </span>
            <span className="lh-hit-tiers muted">
              {relative ? (
                <>
                  return {signedPct(ret)} · 2x {tier(r.won2x)}
                  {gap2x !== null && (
                    <span className={early ? "" : gap2x < 0 ? "lh-down" : gap2x > 0 ? "lh-up" : ""}>
                      {" "}
                      ({signedPts(gap2x).replace(" pts", "")})
                    </span>
                  )}
                </>
              ) : (
                <>
                  2x {tier(r.won2x)} · 10x {tier(r.won10x, tenXOver)}
                </>
              )}
            </span>
            <span className="lh-hit-state muted">
              {early ? `${r.graded}/${MIN_GRADED} graded` : `${r.graded} graded`}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ---------- Screened tokens ----------

type ScreenedData = MarketLighthouse["screened"];

const TIERS = [
  { key: "hit2xPct", label: "2x within 15 min", short: "2x", cls: "lh-s1" },
  { key: "hit4xPct", label: "4x within 30 min", short: "4x", cls: "lh-s2" },
  { key: "hit10xPct", label: "10x within 1 hr", short: "10x", cls: "lh-s3" },
] as const;

function screenedBucketLabel(iso: string, bucketHours: number) {
  const t = new Date(iso);
  // Day buckets are UTC-aligned on the API; named in UTC so a browser west of it doesn't label
  // today's bucket with yesterday's date (the Lighthouse tab's ticks do the same).
  if (bucketHours >= 24)
    return t.toLocaleDateString([], { timeZone: "UTC", weekday: "short", day: "numeric" });
  const time = t.toLocaleTimeString([], { hour: "numeric", minute: halfHour(t) });
  // Over several days (6-hour buckets) a bare time repeats: name the day too.
  return bucketHours >= 6 ? `${t.toLocaleDateString([], { weekday: "short" })} ${time}` : time;
}

type ScreenedBucket = ScreenedData["byBucket"][number];

/**
 * The window's buckets with none missing: the API sends only buckets that hold a token, so every
 * bucket start from the window's first to the newest is filled in, an empty one with nothing
 * graded. The chart's columns then stay evenly spaced in time, with a gap where nothing was.
 */
export function fillBuckets(
  rows: readonly ScreenedBucket[],
  bucketHours: number,
  since: string,
  now = Date.now(),
): ScreenedBucket[] {
  const step = bucketHours * 3_600_000;
  if (!(step > 0)) return [...rows];
  const byStart = new Map(rows.map((b) => [Date.parse(b.at), b]));
  const starts = [...byStart.keys()];
  const sinceMs = Date.parse(since);
  const first = Math.min(...starts, Number.isFinite(sinceMs) ? Math.floor(sinceMs / step) * step : Infinity);
  const last = Math.max(...starts, Math.floor(now / step) * step);
  if (!Number.isFinite(first) || !Number.isFinite(last)) return [...rows];
  const out: ScreenedBucket[] = [];
  for (let t = first; t <= last; t += step) {
    out.push(
      byStart.get(t) ?? {
        at: new Date(t).toISOString(),
        graded: 0,
        hit2xPct: null,
        hit4xPct: null,
        hit10xPct: null,
        avgReturnPct: null,
      },
    );
  }
  return out;
}

/**
 * How every token that cleared the pre-checks did from its decision moment: hit rates per tier
 * and the average return under the fixed exit plan, overall and per bucket. One axis per chart:
 * the rates share a 0-100% scale, the return gets its own chart around zero.
 */
function Screened({ s, span, days, since }: { s: ScreenedData; span: string; days: number; since: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [explain, setExplain] = useState(false);
  // Empty buckets stay in as gaps, so the axis is linear in time (dropping them squeezed a quiet
  // night out of the chart, and a reader couldn't tell it had been there).
  const buckets = fillBuckets(s.byBucket, s.bucketHours, since);
  const anyGraded = buckets.some((b) => b.graded > 0);
  const per = s.bucketHours >= 24 ? "day" : `${s.bucketHours} hours`;
  const changes = changeSlots(
    buckets.map((b) => Date.parse(b.at)),
    s.bucketHours * 3_600_000,
  );
  // The second chart repeats the lines without the labels, under the first one's.
  const changeMark = (labelled: boolean) =>
    changes.map((c) => (
      <span
        key={c.label}
        className={`lh-change${c.pos / buckets.length > 0.6 ? " flip" : ""}`}
        style={{ left: `${(c.pos / buckets.length) * 100}%` }}
        aria-label={labelled ? c.label : undefined}
      >
        {labelled && <span>{c.label}</span>}
      </span>
    ));
  const rateMax = Math.max(
    10,
    ...buckets.flatMap((b) => [b.hit2xPct ?? 0, b.hit4xPct ?? 0, b.hit10xPct ?? 0]),
  );
  const top = Math.ceil(rateMax / 10) * 10;
  const retAbs = Math.max(5, ...buckets.map((b) => Math.abs(b.avgReturnPct ?? 0)));
  const latest = buckets.length - 1;
  // With nothing hovered the readout shows the newest bucket that has something graded.
  const newest = buckets.reduce((at, b, i) => (b.graded > 0 ? i : at), latest);
  const shown = hover !== null && hover <= latest ? hover : newest;
  const focus = buckets[shown];
  const summary = `A token counts once it passes the safety screen (authorities renounced, liquidity locked, not Mayhem Mode, no more than ${s.checks.freshWalletMaxPct}% fresh, under ${s.checks.emptyWalletRejectPct}% empty top-10 wallets, block-zero snipers holding under ${s.checks.blockZeroHeldRejectPct ?? 10}% of supply, top 10 owning under ${s.checks.top10HolderRejectPct ?? 40}%, no single holder over ${s.checks.largestHolderMaxPct ?? 10}%, under ${s.checks.linkedRejectCount ?? 20} of the top 25 linked and under ${s.checks.cexFundedRejectCount ?? 21} funded from an exchange${(s.checks.minPreBondSeconds ?? 5) > 0 ? `, bonding curve not filled inside ${s.checks.minPreBondSeconds ?? 5}s of launch` : ""}) and looks ready to decide on. Counted at the scan cycle's decision moments; the fast path's entry moments are not in it.`;

  return (
    <section className="lh-section lh-screened">
      <div className="lh-screened-head">
        <h3>How screened tokens did</h3>
        <div className="lh-head-tools">
          <button
            type="button"
            className="ghost lh-info"
            aria-expanded={explain}
            aria-controls="lh-checks"
            title={summary}
            onClick={() => setExplain((o) => !o)}
          >
            <InfoIcon size={14} />
            {explain ? "Hide the pre-checks" : "What are the pre-checks?"}
          </button>
          <ShareButton
            title={`How screened tokens did, last ${span}`}
            fileName={fileFor("screened", days)}
            caption={`TrenchScanner: ${pct(s.hit2xPct, 1)} of screened tokens hit 2x in the last ${span}`}
            disabled={s.graded === 0}
            render={() => renderScreenedCard(s, span)}
          />
        </div>
      </div>
      <p className="faint small">
        Every token that passed our pre-checks in the last {span}, graded from the price when it first looked
        ready. This is the whole field the models choose from, not their alerts.
      </p>
      {explain && <PreChecks s={s} />}

      <div className="lh-kpis lh-tier-kpis">
        {TIERS.map((t) => (
          <div key={t.key} className="lh-kpi">
            <span className="lh-kpi-label">
              <span className={`lh-swatch ${t.cls}`} /> Hit {t.label}
            </span>
            <span className="lh-kpi-value num">{pct(s[t.key], 1)}</span>
            <span className="muted small">
              {t.key === "hit10xPct"
                ? `${s.tenXGraded.toLocaleString()} settled`
                : `${s.graded.toLocaleString()} graded`}
            </span>
          </div>
        ))}
        <div className="lh-kpi">
          <span className="lh-kpi-label">Average return</span>
          <span className={`lh-kpi-value num ${retTone(s.avgReturnPct)}`}>
            {signedPct(s.avgReturnPct, 1)}
          </span>
          <span className="muted small">
            on the <ExitPlanInfo text="exit plan" /> · {s.returnGraded.toLocaleString()} graded
            {s.returnOpen ? (
              <span title="Still riding their trailing share: priced at the latest reading until they sell">
                , {s.returnOpen.toLocaleString()} open
              </span>
            ) : null}
          </span>
        </div>
      </div>

      {!anyGraded ? (
        <p className="muted small">No screened tokens have been graded in this window yet.</p>
      ) : (
        <div className="lh-screened-charts" onMouseLeave={() => setHover(null)}>
          <ul className="lh-legend">
            {TIERS.map((t) => (
              <li key={t.key}>
                <span className={`lh-swatch ${t.cls}`} />
                {t.short} rate
              </li>
            ))}
          </ul>
          {focus && (
            <div className="lh-readout" aria-live="polite">
              <strong>{screenedBucketLabel(focus.at, s.bucketHours)}</strong>
              <span className="num">{focus.graded.toLocaleString()} graded</span>
              {TIERS.map((t) => (
                <span key={t.key} className="lh-readout-item">
                  <span className={`lh-swatch ${t.cls}`} />
                  {t.short} <span className="num">{pct(focus[t.key], 1)}</span>
                </span>
              ))}
              <span className="lh-readout-item">
                avg return <span className="num">{signedPct(focus.avgReturnPct, 1)}</span>
              </span>
            </div>
          )}
          <div className="lh-rate-chart">
            <span className="lh-yaxis" aria-hidden>
              <span>{top}%</span>
              <span>{top / 2}%</span>
              <span>0%</span>
            </span>
            <div
              className="lh-groups"
              role="img"
              aria-label={`Hit rates of screened tokens per ${per}: 2x ${pct(s.hit2xPct, 1)}, 4x ${pct(s.hit4xPct, 1)}, 10x ${pct(s.hit10xPct, 1)} overall`}
            >
              {changeMark(true)}
              {buckets.map((b, i) => (
                <div
                  key={b.at}
                  className={`lh-group${hover === i ? " is-hover" : ""}`}
                  onMouseEnter={() => setHover(i)}
                  onClick={() => setHover(i)}
                >
                  {TIERS.map((t) => {
                    // An empty bucket keeps its place with no bar, rather than a sliver that reads as 0%.
                    const v = b[t.key];
                    return (
                      <span
                        key={t.key}
                        className={`lh-gbar ${t.cls}`}
                        style={v === null ? undefined : { height: `${Math.max(0.5, (v / top) * 100)}%` }}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <h4 className="lh-subchart">Average return per {per}</h4>
          <div className="lh-rate-chart">
            <span className="lh-yaxis" aria-hidden>
              <span>+{Math.round(retAbs)}%</span>
              <span>0%</span>
              <span>−{Math.round(retAbs)}%</span>
            </span>
            <div
              className="lh-ret"
              role="img"
              aria-label={`Average return of screened tokens per ${per}, ${signedPct(s.avgReturnPct, 1)} overall`}
            >
              {changeMark(false)}
              {buckets.map((b, i) => {
                const v = b.avgReturnPct ?? 0;
                const h = (Math.abs(v) / retAbs) * 50;
                return (
                  <div
                    key={b.at}
                    className={`lh-ret-col${hover === i ? " is-hover" : ""}`}
                    onMouseEnter={() => setHover(i)}
                    onClick={() => setHover(i)}
                  >
                    {b.avgReturnPct !== null && (
                      <span
                        className={`lh-ret-bar ${v >= 0 ? "up" : "down"}`}
                        style={{ height: `${Math.max(0.5, h)}%` }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="lh-axis lh-axis-inset" aria-hidden>
            {buckets.map((b) => {
              // Up to about seven labels on bucket starts that are whole multiples of the label
              // step, so they fall at the same clock times whatever the window's first bucket.
              const every = Math.ceil(buckets.length / 7);
              const k = Math.round(Date.parse(b.at) / (s.bucketHours * 3_600_000));
              return (
                <span key={b.at}>{k % every === 0 ? screenedBucketLabel(b.at, s.bucketHours) : ""}</span>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

const retTone = (v: number | null) => (v === null ? "" : v >= 0 ? "lh-up" : "lh-down");

/**
 * The screened field by hour of the day over the chapter's window, or everything the hourly
 * rollup has kept (`days` 0): which hours screen the most tokens, and which hours' tokens double
 * and pay, on the reader's clock (hourOfDay.ts lays the API's hours on it). The beam clock and the
 * hours worth calling out first, then three charts on one column per hour, so a reader lines up
 * busy against good.
 */
function HourOfDay({ h, days }: { h: HourOfDayData; days: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const clock = localClock();
  const { hours, minutes } = localHours(h, clock);
  const st = hourStats(hours);
  if (h.days === 0 || st.calls === 0)
    return (
      <p className="muted small">
        Nothing screened {days === 0 ? "in the hourly history yet" : `in the last ${spanOf(days)}`}.
      </p>
    );
  // Shorter than the window while the history is: "the last 30 days" over 12 days kept says 12.
  const over =
    days === 0 || h.days < days
      ? `all ${h.days.toLocaleString()} day${h.days === 1 ? "" : "s"} kept`
      : `last ${spanOf(days)}`;
  const callsTop = niceCeil(Math.max(1, ...hours.map((x) => x.calls)));
  const top = niceCeil(Math.max(10, ...hours.map((x) => x.hit2xPct ?? 0)));
  const retTop = niceCeil(Math.max(5, ...hours.map((x) => Math.abs(x.avgReturnPct ?? 0))));
  const busiest = st.busiest ?? hours[0]!;
  const focus = hover !== null ? (hours[hover] ?? busiest) : busiest;
  const thin = (x: { graded: number }) => x.graded < MIN_HOUR_GRADED;
  const col = (i: number) =>
    `${hover === i ? " is-hover" : ""}${thin(hours[i]!) ? " is-thin" : ""}${
      st.best2x?.hour === i ? " is-best" : ""
    }`;
  const hoverProps = (i: number) => ({ onMouseEnter: () => setHover(i), onClick: () => setHover(i) });
  const span = (x: { hour: number }) => hourSpan(x.hour, minutes);
  const callout = (label: string, x: HourRow | null, value: string, sub: string) => (
    <button
      type="button"
      className="lh-kpi lh-hod-kpi"
      disabled={!x}
      onMouseEnter={() => x && setHover(x.hour)}
      onFocus={() => x && setHover(x.hour)}
      onClick={() => x && setHover(x.hour)}
    >
      <span className="lh-kpi-label">{label}</span>
      <span className="lh-kpi-value">{x ? span(x) : "–"}</span>
      <span className="muted small">{x ? `${value} ${sub}` : "Too few graded yet"}</span>
    </button>
  );

  return (
    <div className="lh-hod" onMouseLeave={() => setHover(null)}>
      <div className="lh-hod-head">
        <h4 className="lh-subchart">
          By hour of the day in your local time ({clock.name}), {over}
        </h4>
        <ShareButton
          title={`By hour of the day (${clock.name}), ${over}`}
          fileName={fileFor("hour-of-day", days)}
          caption={
            st.best2x
              ? `TrenchScanner: screened tokens double most often at ${span(st.best2x)} ${clock.name} (${pct(st.best2x.hit2xPct, 1)} hit 2x)`
              : `TrenchScanner: screened tokens by hour of the day (${clock.name})`
          }
          render={() => renderHourOfDayCard(h, clock, over)}
        />
      </div>
      <p className="faint small">
        Every screened token {days === 0 ? "in our history" : `of the last ${spanOf(days)}`} by the hour it
        was decided on, in your time zone ({clock.name}): how many each hour brings, how often they doubled,
        and what they returned on the <ExitPlanInfo text="exit plan" />. Hours with fewer than{" "}
        {MIN_HOUR_GRADED} graded tokens are faded. {RULE_NOTE_UNFILTERED}
      </p>
      <div className="bcn-hod">
        <BeamClock
          hours={hours}
          minutes={minutes}
          label={
            st.best2x
              ? `2x rate by hour of the day on a clock; best ${span(st.best2x)} at ${pct(st.best2x.hit2xPct, 1)}`
              : "2x rate by hour of the day on a clock"
          }
        />
        <div className="lh-kpis lh-hod-kpis">
          {callout("Best hour for 2x", st.best2x, pct(st.best2x?.hit2xPct ?? null, 1), "hit 2x")}
          {callout(
            "Best hour for return",
            st.bestReturn,
            signedPct(st.bestReturn?.avgReturnPct ?? null, 1),
            "average return",
          )}
          {callout("Busiest hour", st.busiest, (st.busiest?.calls ?? 0).toLocaleString(), "screened")}
          <div className="lh-kpi">
            <span className="lh-kpi-label">Whole day</span>
            <span className="lh-kpi-value num">{pct(st.hit2xPct, 1)}</span>
            <span className="muted small">
              hit 2x · <span className={retTone(st.avgReturnPct)}>{signedPct(st.avgReturnPct, 1)}</span> avg
            </span>
          </div>
        </div>
      </div>
      <div className="lh-readout" aria-live="polite">
        <strong>
          {span(focus)} {clock.name}
        </strong>
        <span className="num">{focus.calls.toLocaleString()} screened</span>
        <span className="lh-readout-item">
          <span className="lh-swatch lh-s1" />
          2x <span className="num">{pct(focus.hit2xPct, 1)}</span>
        </span>
        <span className="lh-readout-item">
          avg return{" "}
          <span className={`num ${retTone(focus.avgReturnPct)}`}>{signedPct(focus.avgReturnPct, 1)}</span>
        </span>
        <span className="muted">
          {focus.graded.toLocaleString()} graded{thin(focus) ? " · too few to judge" : ""}
        </span>
      </div>
      <h5 className="lh-subchart">2x rate</h5>
      <div className="lh-rate-chart">
        <span className="lh-yaxis" aria-hidden>
          <span>{top}%</span>
          <span>{top / 2}%</span>
          <span>0%</span>
        </span>
        <div
          className="lh-groups"
          role="img"
          aria-label={`2x rate of screened tokens by hour of the day, local time; ${pct(st.hit2xPct, 1)} over the whole day`}
        >
          {st.hit2xPct !== null && (
            <span className="lh-hod-avg" style={{ bottom: `${(st.hit2xPct / top) * 100}%` }} aria-hidden>
              <span>day {pct(st.hit2xPct, 1)}</span>
            </span>
          )}
          {hours.map((x, i) => (
            <div key={x.hour} className={`lh-group${col(i)}`} {...hoverProps(i)}>
              {x.hit2xPct !== null && (
                <span
                  className="lh-gbar lh-s1"
                  style={{ height: `${Math.max(0.5, (x.hit2xPct / top) * 100)}%` }}
                />
              )}
            </div>
          ))}
        </div>
      </div>
      <h5 className="lh-subchart">Average return</h5>
      <div className="lh-rate-chart">
        <span className="lh-yaxis" aria-hidden>
          <span>+{retTop}%</span>
          <span>0%</span>
          <span>−{retTop}%</span>
        </span>
        <div
          className="lh-ret"
          role="img"
          aria-label="Average exit-plan return of screened tokens by hour of the day, local time"
        >
          {hours.map((x, i) => {
            const v = x.avgReturnPct ?? 0;
            return (
              <div key={x.hour} className={`lh-ret-col${col(i)}`} {...hoverProps(i)}>
                {x.avgReturnPct !== null && (
                  <span
                    className={`lh-ret-bar ${v >= 0 ? "up" : "down"}`}
                    style={{ height: `${Math.max(0.5, (Math.abs(v) / retTop) * 50)}%` }}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      <h5 className="lh-subchart">Tokens screened</h5>
      <div className="lh-rate-chart">
        <span className="lh-yaxis" aria-hidden>
          <span>{callsTop.toLocaleString()}</span>
          <span>{(callsTop / 2).toLocaleString()}</span>
          <span>0</span>
        </span>
        <div className="lh-groups" role="img" aria-label="Tokens screened by hour of the day, local time">
          {hours.map((x, i) => (
            <div key={x.hour} className={`lh-group${hover === i ? " is-hover" : ""}`} {...hoverProps(i)}>
              <span
                className="lh-gbar lh-other"
                style={{ height: `${Math.max(0.5, (x.calls / callsTop) * 100)}%` }}
              />
            </div>
          ))}
        </div>
      </div>
      <div className="lh-axis lh-axis-inset" aria-hidden>
        {hours.map((x) => (
          // Every third hour, every sixth on a phone (styles.css hides the in-between ones).
          <span key={x.hour} className={x.hour % 6 ? "lh-hod-minor" : undefined}>
            {x.hour % 3 === 0 ? clockHour(x.hour, minutes) : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The pre-checks in words, from the numbers the API actually applies. */
function PreChecks({ s }: { s: ScreenedData }) {
  const c = s.checks;
  return (
    <div id="lh-checks" className="lh-checks">
      <div>
        <h4>1. Safety screen</h4>
        <p className="muted small">Every token, before anyone sees it. It can&apos;t be switched off.</p>
        <ul>
          <li>Mint and freeze authority renounced, so supply can&apos;t be inflated or holders frozen.</li>
          <li>Liquidity burned or locked on its own pool, so it can&apos;t be pulled.</li>
          <li>Not a Pump.fun Mayhem Mode token, whose early trading is run by bots.</li>
          <li>
            No more than {c.freshWalletMaxPct}% of the top 25 holders (the top 10 until those are read) on
            fresh wallets: first used, or used again after a week or more idle, in the last day.
          </li>
          <li>Under {c.emptyWalletRejectPct}% of the top 10 holders on otherwise empty wallets.</li>
          <li>
            Block-zero snipers (wallets that bought in the launch&apos;s own slot) holding under{" "}
            {c.blockZeroHeldRejectPct ?? 10}% of supply.
          </li>
          <li>The top 10 holders own under {c.top10HolderRejectPct ?? 40}% of supply, pool aside.</li>
          <li>No single holder owns more than {c.largestHolderMaxPct ?? 10}% of supply, pool aside.</li>
          <li>
            Under {c.linkedRejectCount ?? 20} of the top 25 holders linked (one funder, funded each other, or
            funded the same minute).
          </li>
          <li>Under {c.cexFundedRejectCount ?? 21} of the top 25 holders funded from an exchange.</li>
          {(c.minPreBondSeconds ?? 5) > 0 && (
            <li>
              If graduated, its bonding curve took at least {c.minPreBondSeconds ?? 5}s to fill, so the launch
              wasn&apos;t bundled.
            </li>
          )}
        </ul>
        <p className="faint small">Anything that can&apos;t be checked fails.</p>
      </div>
      <div>
        <h4>2. Ready to decide on</h4>
        <p className="muted small">The moment a token is graded from, once per window.</p>
        <ul>
          <li>
            Market cap between {usd(c.mcapMinUsd)} and {usd(c.mcapMaxUsd)}.
          </li>
          <li>Under {Math.round(c.maxAgeMinutes / 60)} hours old.</li>
          <li>At least {c.minBuySharePct}% of the last hour&apos;s trades are buys.</li>
          <li>
            {c.collapse1mPct !== undefined && c.collapse5mPct !== undefined
              ? `Price not collapsing (down ${c.collapse1mPct}% or more within a minute, or ${c.collapse5mPct}% or more over 5 minutes)`
              : "Price not collapsing"}
            {c.oldCoinMin5mPct !== undefined && c.oldCoinMinAgeMinutes !== undefined
              ? `; instead up at least ${c.oldCoinMin5mPct}% over 5 minutes once it is ${c.oldCoinMinAgeMinutes >= 60 ? `${c.oldCoinMinAgeMinutes / 60} hour${c.oldCoinMinAgeMinutes === 60 ? "" : "s"}` : `${c.oldCoinMinAgeMinutes} minutes`} old`
              : ""}
            .
          </li>
          <li>Holder wallet checks finished.</li>
        </ul>
      </div>
      <p className="faint small lh-checks-foot">
        Average return is what each token would have made on our fixed <ExitPlanInfo text="exit plan" />.{" "}
        {s.exitPlan}
      </p>
    </div>
  );
}
