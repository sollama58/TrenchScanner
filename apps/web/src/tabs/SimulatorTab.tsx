import { useEffect, useId, useMemo, useState, type CSSProperties, type PointerEvent } from "react";
import { usePolling } from "../hooks";
import { Skeleton } from "../components/Skeleton";
import { useChartWidth } from "../components/useChartWidth";
import { CheckIcon, InfoIcon, LinkIcon, ShareIcon, SlidersIcon } from "../components/Icons";
import { ShareImageDialog } from "../components/ShareImageDialog";
import {
  bandPath,
  cleanMoved,
  clock,
  deltaPts,
  fmtKnob,
  knobSections,
  mult,
  KNOB_COPY,
  knobLabel,
  parseSimHash,
  placeWords,
  settingsQuery,
  simHash,
  simZone,
  smoothPath,
  startPcts,
  valueAt,
  yDomain,
  yTicks,
  ZONE_WORD,
  type SimBandPoint,
  type SimKnob,
  type SimReading,
  type SimSummary,
} from "../simulator";

/**
 * The coin simulator's own page, #simulator (owner ask 2026-12-05: "let's make it have its own
 * page, accessible for users via the Utility page"; the API is apps/api routes/coinSim.ts). A
 * generic coin, every factor at the median of the coins the model was fitted on; each knob moves
 * from the 0th to the 100th percentile of those coins, its track red in the outer quarters, yellow
 * from the 25th to 40th and 60th to 75th, green in the middle fifth. The odds and the look-alikes'
 * 15-minute cloud follow as the knobs move, the URL carries them, and Share draws the path and the
 * knobs moved as an image.
 */

const READ_DEBOUNCE_MS = 220;
const odds = (v: number | null) => (v === null ? "–" : `${v.toFixed(1)}%`);
const share = (v: number) => `${Math.round(v * 100)}%`;
const when = (iso: string) =>
  new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function SimulatorTab() {
  const summary = usePolling<SimSummary>("/coin-sim", 300_000);
  const s = summary.data;
  if (!s)
    return (
      <div className="sim-page">
        <SimHeader />
        {summary.error ? (
          <p className="error small">Couldn&apos;t load the simulator: {summary.error.message}</p>
        ) : (
          <div className="panel">
            <Skeleton lines={6} />
          </div>
        )}
      </div>
    );
  if (!s.model || !s.knobs)
    return (
      <div className="sim-page">
        <SimHeader />
        <div className="empty-state">
          <p>The simulator&apos;s model isn&apos;t ready yet. It is refitted every hour; check back soon.</p>
        </div>
      </div>
    );
  return <SimulatorView summary={s as Required<SimSummary> & { model: NonNullable<SimSummary["model"]> }} />;
}

function SimHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className="sim-hero">
      <div>
        <span className="eyebrow brand-eyebrow">
          <SlidersIcon size={13} /> Coin simulator
        </span>
        <h1>Build a coin. See how it runs.</h1>
        <p className="muted">
          Start from a typical coin and move any knob, from the lowest to the highest we have seen. The odds
          of a 2x within 15 minutes before a -50% stop follow, and the cloud shows where the 150 most similar
          real coins went.
        </p>
      </div>
      {children && <div className="sim-hero-actions">{children}</div>}
    </header>
  );
}

function SimulatorView({
  summary,
}: {
  summary: Required<SimSummary> & { model: NonNullable<SimSummary["model"]> };
}) {
  const knobs = summary.knobs;
  const start = useMemo(() => startPcts(knobs), [knobs]);
  const sections = useMemo(() => knobSections(knobs), [knobs]);
  const [moved, setMoved] = useState<Record<string, number>>(() =>
    cleanMoved(knobs, parseSimHash(window.location.hash)),
  );

  // The URL carries the knobs, so the address bar is always a link to this coin. replaceState
  // fires no hashchange, so the tab stays put.
  useEffect(() => {
    const h = simHash(moved);
    if (window.location.hash !== h) window.history.replaceState(null, "", h);
  }, [moved]);
  // A #simulator link pasted while the page is open.
  useEffect(() => {
    const onHash = () => {
      if (window.location.hash.startsWith("#simulator"))
        setMoved(cleanMoved(knobs, parseSimHash(window.location.hash)));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [knobs]);

  const set = settingsQuery(knobs, moved);
  const [asked, setAsked] = useState(set);
  useEffect(() => {
    const t = window.setTimeout(() => setAsked(set), READ_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [set]);
  const q = usePolling<SimReading>(
    `/coin-sim/generic${asked ? `?set=${encodeURIComponent(asked)}` : ""}`,
    600_000,
  );
  const r = q.data;
  const busy = q.stale || set !== asked;

  const movedCount = Object.keys(moved).length;
  const setKnob = (k: string, p: number) =>
    setMoved((m) => {
      const next = { ...m };
      if (start[k] === p) delete next[k];
      else next[k] = p;
      return next;
    });
  const resetKnob = (k: string) =>
    setMoved((m) => {
      const next = { ...m };
      delete next[k];
      return next;
    });

  const link = `${window.location.origin}/${simHash(moved)}`;
  const [copied, setCopied] = useState(false);
  const copyLink = () => {
    void navigator.clipboard
      ?.writeText(link)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => undefined);
  };
  const [sharing, setSharing] = useState(false);

  const movedList = knobs
    .filter((k) => moved[k.knob] !== undefined)
    .map((k) => ({
      label: knobLabel(k),
      unit: k.unit,
      pct: moved[k.knob]!,
      value: valueAt(k.pcts, moved[k.knob]!),
    }));

  return (
    <div className="sim-page">
      <SimHeader>
        <button type="button" className="ghost" onClick={() => setMoved({})} disabled={movedCount === 0}>
          Reset{movedCount > 0 ? ` ${movedCount} knob${movedCount === 1 ? "" : "s"}` : ""}
        </button>
        <button type="button" className="ghost" onClick={copyLink} title="Copy a link to this coin">
          {copied ? <CheckIcon size={14} /> : <LinkIcon size={14} />} {copied ? "Copied" : "Copy link"}
        </button>
        <button type="button" className="primary" onClick={() => setSharing(true)} disabled={!r}>
          <ShareIcon size={14} /> Share
        </button>
      </SimHeader>

      <div className="sim-layout">
        <section className={`panel sim-stage${busy ? " busy" : ""}`} aria-busy={busy}>
          {r ? (
            <>
              <OddsRow r={r} moved={movedCount > 0} />
              <SimChart r={r} moved={movedCount > 0} />
            </>
          ) : q.error ? (
            <p className="error small">Couldn&apos;t read the coin: {q.error.message}</p>
          ) : (
            <Skeleton lines={8} />
          )}
        </section>

        <section className="sim-knobs" aria-label="Knobs">
          <div className="sim-legend-zones small">
            <span>
              <i className="zone-mid" /> typical: the middle 20% of coins
            </span>
            <span>
              <i className="zone-near" /> less common
            </span>
            <span>
              <i className="zone-edge" /> rare: the lowest or highest quarter
            </span>
            <span>
              <i className="zone-tick" /> where a typical coin sits
            </span>
          </div>
          {sections.map((sec) => (
            <div key={sec.id} className="panel sim-section">
              <header>
                <h2>{sec.title}</h2>
                {sec.note && <p className="faint small">{sec.note}</p>}
              </header>
              {sec.knobs.map((k) => (
                <KnobRow
                  key={k.knob}
                  k={k}
                  start={start[k.knob] ?? null}
                  p={moved[k.knob]}
                  onChange={(p) => setKnob(k.knob, p)}
                  onReset={() => resetKnob(k.knob)}
                />
              ))}
            </div>
          ))}
        </section>
      </div>

      {r && <WhoTraded r={r} groups={summary.groups} />}

      <p className="faint small sim-foot">
        Fitted {when(summary.model.trainedAt)} on {summary.model.rows.toLocaleString("en-US")} coins we called
        between {when(summary.model.windowFrom)} and {when(summary.model.windowTo)}, refitted hourly. Across
        them {odds(summary.model.baseWinPct)} reached 2x within 15 minutes before the stop. A reading aid, not
        a pick: the odds the data supports run from about 2% to 30%, and one knob moved alone moves them a few
        points at most. Percentiles are among the coins with a value.
      </p>

      {sharing && r && (
        <ShareImageDialog
          title="Coin simulator"
          fileName="trenchscanner-coin-simulator"
          caption={
            movedCount > 0
              ? `My coin on the TrenchScanner simulator: ${odds(r.withKnobs.winPct)} to 2x before the stop`
              : `A typical coin on the TrenchScanner simulator: ${odds(r.withKnobs.winPct)} to 2x before the stop`
          }
          link={link.replace(/^https?:\/\//, "")}
          wide
          render={() =>
            import("../simulatorCard").then((m) =>
              m.renderSimCard({
                band: r.withKnobs.lookalikes.band,
                untouched: movedCount > 0 ? r.untouched.lookalikes.band : null,
                winPct: r.withKnobs.winPct,
                untouchedWinPct: r.untouched.winPct,
                stopPct: r.withKnobs.stopPct,
                peak: r.withKnobs.peak,
                moved: movedList,
                lookalikes: r.withKnobs.lookalikes.coins,
              }),
            )
          }
          onClose={() => setSharing(false)}
        />
      )}
    </div>
  );
}

function OddsRow({ r, moved }: { r: SimReading; moved: boolean }) {
  const win = deltaPts(r.withKnobs.winPct, r.untouched.winPct);
  const stop = deltaPts(r.withKnobs.stopPct, r.untouched.stopPct);
  const sign = (a: number | null, b: number | null) =>
    a === null || b === null ? 0 : Math.sign(Math.round((a - b) * 10));
  const la = r.withKnobs.lookalikes;
  return (
    <div className="sim-odds">
      <div className="sim-odd hero">
        <span className="sim-odd-label">2x before the stop</span>
        <span className="sim-odd-value num">{odds(r.withKnobs.winPct)}</span>
        <span className="sim-odd-sub">
          {moved && win ? (
            <em
              className={`sim-delta ${["down", "flat", "up"][sign(r.withKnobs.winPct, r.untouched.winPct) + 1]}`}
            >
              {win}
            </em>
          ) : null}
          {moved ? `typical coin ${odds(r.untouched.winPct)}` : "a typical coin"}
        </span>
      </div>
      <div className="sim-odd">
        <span className="sim-odd-label">Stop first</span>
        <span className="sim-odd-value num">{odds(r.withKnobs.stopPct)}</span>
        <span className="sim-odd-sub">
          {moved && stop ? (
            // More stops is worse: the colours turn round.
            <em
              className={`sim-delta ${["up", "flat", "down"][sign(r.withKnobs.stopPct, r.untouched.stopPct) + 1]}`}
            >
              {stop}
            </em>
          ) : null}
          -50% before any 2x
        </span>
      </div>
      <div className="sim-odd">
        <span className="sim-odd-label">15-minute peak</span>
        <span className="sim-odd-value num">{mult(r.withKnobs.peak.p50)}</span>
        <span className="sim-odd-sub">
          most land {mult(r.withKnobs.peak.p10)} to {mult(r.withKnobs.peak.p90)}
        </span>
      </div>
      <div className="sim-odd">
        <span className="sim-odd-label">Look-alikes</span>
        <span className="sim-odd-value num">
          {Math.round(la.winShare * la.coins)}
          <small> of {la.coins} won</small>
        </span>
        <span className="sim-odd-sub">{share(la.stopShare)} stopped first</span>
      </div>
    </div>
  );
}

/**
 * The prediction: the look-alikes' 15 minutes as a cloud (10-90% faint, 25-75% stronger) around
 * their median path, the typical coin's median as a ghost when knobs are moved, and the 2x and
 * the stop marked. Log scale; the shapes glide to their new place as the knobs move.
 */
function SimChart({ r, moved }: { r: SimReading; moved: boolean }) {
  const [boxRef, W] = useChartWidth(720, 300);
  const id = useId().replace(/:/g, "");
  const H = W < 520 ? 260 : 340;
  const pad = { l: 44, r: 16, t: 16, b: 30 };
  const band = r.withKnobs.lookalikes.band;
  const ghost = moved ? r.untouched.lookalikes.band : null;
  const [hover, setHover] = useState<number | null>(null);
  if (band.length === 0)
    return (
      <p className="muted small">
        None of the look-alikes has a recorded 15-minute path, so there is no chart.
      </p>
    );

  const { lo, hi } = yDomain([band, ...(ghost ? [ghost] : [])]);
  const L = Math.log(lo);
  const Hh = Math.log(hi);
  const x = (sec: number) => pad.l + (sec / 900) * (W - pad.l - pad.r);
  const y = (m: number) => {
    const v = Math.min(Hh, Math.max(L, Math.log(Math.max(m, 1e-3))));
    return H - pad.b - ((v - L) / (Hh - L)) * (H - pad.t - pad.b);
  };
  const pts = (b: SimBandPoint[], k: keyof SimBandPoint) =>
    b.map((p) => [x(p.sec), y(p[k])] as [number, number]);
  const end = band[band.length - 1]!;
  const hp = hover === null ? null : band[hover]!;

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / Math.max(1, rect.width)) * W;
    const sec = ((px - pad.l) / (W - pad.l - pad.r)) * 900;
    const i = Math.round(sec / (band[1]?.sec ?? 10));
    setHover(Math.max(0, Math.min(band.length - 1, i)));
  };

  return (
    <div className="sim-chart" ref={boxRef}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        height={H}
        role="img"
        aria-label={`Prediction path: the look-alikes' median ends at ${mult(end.p50)} after 15 minutes`}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}
      >
        <defs>
          <linearGradient id={`${id}-outer`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--sim-cloud)" stopOpacity="0.26" />
            <stop offset="100%" stopColor="var(--sim-cloud)" stopOpacity="0.06" />
          </linearGradient>
          <linearGradient id={`${id}-inner`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--sim-cloud)" stopOpacity="0.5" />
            <stop offset="100%" stopColor="var(--sim-cloud)" stopOpacity="0.2" />
          </linearGradient>
          <filter id={`${id}-glow`} x="-10%" y="-30%" width="120%" height="160%">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {yTicks(lo, hi).map((m) => (
          <g key={m}>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={y(m)}
              y2={y(m)}
              className={m === 1 ? "sim-grid one" : "sim-grid"}
            />
            <text x={pad.l - 8} y={y(m) + 4} className="sim-tick" textAnchor="end">
              {m}x
            </text>
          </g>
        ))}
        {[0, 300, 600, 900].map((s) => (
          <text
            key={s}
            x={x(s)}
            y={H - 8}
            className="sim-tick"
            textAnchor={s === 0 ? "start" : s === 900 ? "end" : "middle"}
          >
            {s === 0 ? "Decision" : `${s / 60} min`}
          </text>
        ))}
        <path
          className="sim-cloud"
          d={bandPath(pts(band, "p90"), pts(band, "p10"))}
          fill={`url(#${id}-outer)`}
        />
        <path
          className="sim-cloud"
          d={bandPath(pts(band, "p75"), pts(band, "p25"))}
          fill={`url(#${id}-inner)`}
        />
        <line x1={pad.l} x2={W - pad.r} y1={y(2)} y2={y(2)} className="sim-mark win" />
        <text x={pad.l + 8} y={y(2) - 6} className="sim-mark-label win">
          2x target
        </text>
        <line x1={pad.l} x2={W - pad.r} y1={y(0.5)} y2={y(0.5)} className="sim-mark stop" />
        <text x={pad.l + 8} y={y(0.5) - 6} className="sim-mark-label stop">
          -50% stop
        </text>
        {ghost && ghost.length > 0 && <path className="sim-ghost" d={smoothPath(pts(ghost, "p50"))} />}
        <path className="sim-median" d={smoothPath(pts(band, "p50"))} filter={`url(#${id}-glow)`} />
        <circle className="sim-end" cx={x(end.sec)} cy={y(end.p50)} r={5} />
        {hp && (
          <g className="sim-hover">
            <line x1={x(hp.sec)} x2={x(hp.sec)} y1={pad.t} y2={H - pad.b} />
            <circle cx={x(hp.sec)} cy={y(hp.p50)} r={4.5} />
          </g>
        )}
      </svg>
      <div className="sim-endtag" style={{ top: `${(y(end.p50) / H) * 100}%` }}>
        {mult(end.p50)}
      </div>
      {hp && (
        <div
          className={`sim-tip${x(hp.sec) > W * 0.6 ? " left" : ""}`}
          style={{ left: `${(x(hp.sec) / W) * 100}%`, top: `${(Math.min(y(hp.p50), H - 120) / H) * 100}%` }}
        >
          <strong>{clock(hp.sec)} after the decision</strong>
          <span>
            Median <b className="num">{mult(hp.p50)}</b>
          </span>
          <span>
            Half between <b className="num">{mult(hp.p25)}</b> and <b className="num">{mult(hp.p75)}</b>
          </span>
          <span>
            8 in 10 between <b className="num">{mult(hp.p10)}</b> and <b className="num">{mult(hp.p90)}</b>
          </span>
        </div>
      )}
      <p className="sim-chart-legend faint small">
        <span>
          <i className="sw median" /> median path
        </span>
        <span>
          <i className="sw cloud" /> half / 8 in 10 of {r.withKnobs.lookalikes.withPath} look-alikes
        </span>
        {ghost && (
          <span>
            <i className="sw ghost" /> typical coin
          </span>
        )}
      </p>
    </div>
  );
}

function KnobRow({
  k,
  start,
  p,
  onChange,
  onReset,
}: {
  k: SimKnob;
  start: number | null;
  p: number | undefined;
  onChange: (p: number) => void;
  onReset: () => void;
}) {
  const id = useId();
  const unknown = p === undefined && start === null;
  const at = p ?? start ?? 50;
  const zone = simZone(at);
  const value = unknown ? null : valueAt(k.pcts, at);
  const style = { "--start-n": (start ?? 50) / 100 } as CSSProperties;
  return (
    <div className={`sim-knob zone-${zone}${p !== undefined ? " moved" : ""}${unknown ? " unknown" : ""}`}>
      <div className="sim-knob-head">
        <span className="sim-knob-name">
          <label htmlFor={id}>{knobLabel(k)}</label>
          {KNOB_COPY[k.knob] && <HelpTip text={KNOB_COPY[k.knob]!.help} label={knobLabel(k)} />}
        </span>
        <span className="sim-knob-value num">{unknown ? "unknown" : fmtKnob(value, k.unit)}</span>
      </div>
      <div className="sim-range-wrap" style={style}>
        {start !== null && <span className="sim-start" title="Where a typical coin sits" aria-hidden />}
        <input
          id={id}
          type="range"
          className="sim-range"
          min={0}
          max={100}
          step={1}
          value={at}
          onChange={(e) => onChange(Number(e.target.value))}
          aria-valuetext={
            unknown ? "unknown" : `${fmtKnob(value, k.unit)}, ${placeWords(at)}, ${ZONE_WORD[zone]}`
          }
        />
      </div>
      <div className="sim-knob-foot small">
        <span className={`sim-pct zone-${zone}`}>
          {unknown
            ? "not set: drag to set it"
            : `${ZONE_WORD[zone][0]!.toUpperCase()}${ZONE_WORD[zone].slice(1)} · ${placeWords(at)}`}
        </span>
        <span className="faint">
          {fmtKnob(k.pcts[0] ?? null, k.unit)} to {fmtKnob(k.pcts[100] ?? null, k.unit)}
          {k.filled < 0.9 ? ` · read on ${Math.round(k.filled * 100)}% of coins` : ""}
        </span>
        {p !== undefined && (
          <button type="button" className="link sim-reset" onClick={onReset}>
            {start === null ? "clear" : "reset"}
          </button>
        )}
      </div>
    </div>
  );
}

function WhoTraded({ r, groups }: { r: SimReading; groups: { group: string; label: string }[] }) {
  const label = (g: string) => groups.find((x) => x.group === g)?.label ?? g;
  const rows = r.withKnobs.lookalikes.traded
    .map((t) => ({ ...t, bag: r.bags.find((b) => b.group === t.group)?.pct ?? 0 }))
    .filter((t) => t.solIn > 0.05 || t.bag > 0.05)
    .sort((a, b) => b.solIn - a.solIn);
  const max = Math.max(0.1, ...rows.flatMap((t) => [t.solIn, t.solOut]));
  return (
    <section className="panel sim-traders">
      <header className="section-head">
        <div>
          <h2>Who traded the look-alikes</h2>
          <p className="faint small">
            Each wallet group's bag on this coin at the decision, and the SOL it put into and took out of the
            look-alike coins on average.
            {r.preBuyers !== null &&
              ` About ${r.preBuyers.toLocaleString("en-US")} wallets bought before the decision.`}
          </p>
        </div>
      </header>
      <div className="sim-trade-rows">
        {rows.map((t) => (
          <div key={t.group} className="sim-trade">
            <span className="sim-trade-name">{label(t.group)}</span>
            <span className="sim-trade-bag num">{t.bag.toFixed(1)}%</span>
            <span className="sim-trade-bars">
              <i className="in" style={{ width: `${(t.solIn / max) * 100}%` }} />
              <i className="out" style={{ width: `${(t.solOut / max) * 100}%` }} />
            </span>
            <span className="sim-trade-sol num faint">
              {t.solIn.toFixed(1)} in · {t.solOut.toFixed(1)} out
            </span>
          </div>
        ))}
      </div>
      <p className="sim-chart-legend faint small">
        <span>
          <i className="sw in" /> SOL in
        </span>
        <span>
          <i className="sw out" /> SOL out
        </span>
        <span>bag = % of supply held at the decision</span>
      </p>
    </section>
  );
}

/**
 * A knob's explanation: an (i) beside its name that shows the text on hover, on keyboard focus,
 * and on a tap (a tap focuses it), so it works on phones too.
 */
function HelpTip({ text, label }: { text: string; label: string }) {
  return (
    <span className="sim-help" tabIndex={0} role="button" aria-label={`What is "${label}"?`}>
      <InfoIcon size={13} />
      <span className="sim-help-tip" role="tooltip">
        {text}
      </span>
    </span>
  );
}
