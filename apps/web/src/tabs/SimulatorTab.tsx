import {
  useEffect,
  useId,
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { usePolling } from "../hooks";
import { Skeleton } from "../components/Skeleton";
import { useChartWidth } from "../components/useChartWidth";
import { CheckIcon, InfoIcon, LinkIcon, ShareIcon, SlidersIcon } from "../components/Icons";
import { ShareImageDialog } from "../components/ShareImageDialog";
import {
  bandPath,
  cleanMoved,
  clock,
  compactUsd,
  deltaPts,
  fmtKnob,
  bagsTotal,
  capBagPct,
  fitSupply,
  inputText,
  knobSections,
  knobValue,
  parseKnobInput,
  pctForValue,
  roundPct,
  wholeKnob,
  mcapTicks,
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
  yDomain,
  yTicks,
  ZONE_WORD,
  TIER_WINDOW,
  type SimBandPoint,
  type SimTier,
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
const VIEW_KEY = "ts.simulator.view";
type SimView = "mcap" | "multiple";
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
    fitSupply(
      knobs,
      cleanMoved(knobs, parseSimHash(window.location.hash)),
      startPcts(knobs),
      summary.fixedBagPct ?? 0,
      summary.maxSupplyPct ?? 100,
    ),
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
        setMoved(
          fitSupply(
            knobs,
            cleanMoved(knobs, parseSimHash(window.location.hash)),
            startPcts(knobs),
            summary.fixedBagPct ?? 0,
            summary.maxSupplyPct ?? 100,
          ),
        );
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
  // The chart reads in market cap by default (user ask 2026-12-06): the generic coin's market cap
  // (the knob's value) times the look-alikes' multiples. The choice is kept on this device.
  const [view, setViewState] = useState<SimView>(() =>
    window.localStorage?.getItem(VIEW_KEY) === "multiple" ? "multiple" : "mcap",
  );
  const setView = (v: SimView) => {
    setViewState(v);
    try {
      window.localStorage?.setItem(VIEW_KEY, v);
    } catch {
      // Storage refused (private mode): the choice lasts this visit.
    }
  };
  const mcapKnob = knobs.find((k) => k.knob === "mcapUsd") ?? null;
  const mcapNow = mcapKnob ? knobValue(mcapKnob.pcts, moved.mcapUsd ?? start.mcapUsd ?? 50) : null;
  // The wallet groups can't hold more than the whole supply together: a bag knob pushed past the
  // room the others leave stops there and says so.
  const fixedBags = summary.fixedBagPct ?? 0;
  const maxSupply = summary.maxSupplyPct ?? 100;
  const [capped, setCapped] = useState<string | null>(null);
  const setKnob = (k: string, want: number) => {
    const { p, capped: hit } = capBagPct(knobs, moved, start, k, want, fixedBags, maxSupply);
    setCapped(hit ? k : null);
    setMoved((m) => {
      const next = { ...m };
      if (start[k] === p) delete next[k];
      else next[k] = p;
      return next;
    });
  };
  const bagsNow = bagsTotal(knobs, moved, start, fixedBags);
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
      value: knobValue(k.pcts, moved[k.knob]!),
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
              <OddsRow r={r} moved={movedCount > 0} base={summary.model} />
              <SimChart
                r={r}
                moved={movedCount > 0}
                view={mcapKnob ? view : "multiple"}
                onView={mcapKnob ? setView : null}
                mcap={mcapNow}
              />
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
                {sec.id === "bags" && (
                  <div
                    className="sim-supply"
                    title="Each wallet is in one group, so together they hold at most the whole supply"
                  >
                    <span className="sim-supply-bar">
                      <i style={{ width: `${Math.min(100, (bagsNow / maxSupply) * 100)}%` }} />
                    </span>
                    <span className="small">
                      <b className="num">{fmtKnob(bagsNow, "% of supply")}</b> held by these groups together
                      {fixedBags > 0.05 ? " (with latecomers)" : ""}, of {maxSupply}% at most
                    </span>
                  </div>
                )}
              </header>
              {sec.knobs.map((k) => (
                <KnobRow
                  key={k.knob}
                  k={k}
                  start={start[k.knob] ?? null}
                  p={moved[k.knob]}
                  onChange={(p) => setKnob(k.knob, p)}
                  onReset={() => resetKnob(k.knob)}
                  limit={
                    capped === k.knob
                      ? `Stopped here: with the other groups this would pass ${maxSupply}% of the supply.`
                      : null
                  }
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
                win4Pct: r.withKnobs.tiers?.["4x"] ?? null,
                win10Pct: r.withKnobs.tiers?.["10x"] ?? null,
                mcap: mcapKnob && view === "mcap" ? mcapNow : null,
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

function OddsRow({
  r,
  moved,
  base,
}: {
  r: SimReading;
  moved: boolean;
  base: NonNullable<SimSummary["model"]>;
}) {
  const sign = (a: number | null, b: number | null) =>
    a === null || b === null ? 0 : Math.sign(Math.round((a - b) * 10));
  const la = r.withKnobs.lookalikes;
  const tile = (
    label: string,
    now: number | null,
    before: number | null,
    sub: string,
    opts: { hero?: boolean; worse?: boolean; missing?: boolean } = {},
  ) => {
    const d = deltaPts(now, before);
    const dir = sign(now, before) * (opts.worse ? -1 : 1);
    return (
      <div className={`sim-odd${opts.hero ? " hero" : ""}`}>
        <span className="sim-odd-label">{label}</span>
        <span className="sim-odd-value num">{opts.missing ? "–" : odds(now)}</span>
        <span className="sim-odd-sub">
          {opts.missing ? (
            "after the next hourly refit"
          ) : (
            <>
              {moved && d ? <em className={`sim-delta ${["down", "flat", "up"][dir + 1]}`}>{d}</em> : null}
              {sub}
            </>
          )}
        </span>
      </div>
    );
  };
  const tier = (t: SimTier) => r.withKnobs.tiers?.[t] ?? null;
  const tierBefore = (t: SimTier) => r.untouched.tiers?.[t] ?? null;
  const typical = (v: number | null) => (moved ? `typical coin ${odds(v)}` : `all coins ${odds(v)}`);
  return (
    <>
      <div className="sim-odds">
        {tile(
          `2x in ${TIER_WINDOW["2x"]}`,
          r.withKnobs.winPct,
          r.untouched.winPct,
          typical(r.untouched.winPct),
          {
            hero: true,
          },
        )}
        {tile(`4x in ${TIER_WINDOW["4x"]}`, tier("4x"), tierBefore("4x"), typical(tierBefore("4x")), {
          missing: tier("4x") === null,
        })}
        {tile(`10x in ${TIER_WINDOW["10x"]}`, tier("10x"), tierBefore("10x"), typical(tierBefore("10x")), {
          missing: tier("10x") === null,
        })}
        {tile("Stop first", r.withKnobs.stopPct, r.untouched.stopPct, "-50% before any 2x", { worse: true })}
      </div>
      <p className="sim-facts small">
        <span>
          Odds of each before a -50% stop. Across all coins: {odds(base.baseWinPct)} 2x
          {base.baseTierPct?.["4x"] != null ? `, ${odds(base.baseTierPct["4x"])} 4x` : ""}
          {base.baseTierPct?.["10x"] != null ? `, ${odds(base.baseTierPct["10x"])} 10x` : ""}.
        </span>
        <span>
          15-minute peak <b className="num">{mult(r.withKnobs.peak.p50)}</b> (most land{" "}
          {mult(r.withKnobs.peak.p10)} to {mult(r.withKnobs.peak.p90)})
        </span>
        <span>
          Look-alikes: <b className="num">{Math.round(la.winShare * la.coins)}</b> of {la.coins} hit 2x,{" "}
          {share(la.stopShare)} stopped first
        </span>
      </p>
    </>
  );
}

/**
 * The prediction: the look-alikes' 15 minutes as a cloud (10-90% faint, 25-75% stronger) around
 * their median path, the typical coin's median as a ghost when knobs are moved, and the 2x and
 * the stop marked. Log scale; the shapes glide to their new place as the knobs move.
 */
function SimChart({
  r,
  moved,
  view,
  onView,
  mcap,
}: {
  r: SimReading;
  moved: boolean;
  view: SimView;
  /** Null hides the toggle (a model without a market cap knob). */
  onView: ((v: SimView) => void) | null;
  /** The coin's market cap at the decision. */
  mcap: number | null;
}) {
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
  const inCap = view === "mcap" && mcap !== null && mcap > 0;
  // A level in the view's terms: a market cap, or a multiple of the decision's price.
  const lv = (m: number) => (inCap ? compactUsd(m * mcap!) : mult(m));
  // The typical coin's median, at its own market cap when this coin's was moved.
  // The typical coin's median from this coin's start, so the two paths compare move for move.
  const ghostPts = ghost;
  const ticks = inCap ? mcapTicks(lo, hi, mcap!) : yTicks(lo, hi);

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / Math.max(1, rect.width)) * W;
    const sec = ((px - pad.l) / (W - pad.l - pad.r)) * 900;
    const i = Math.round(sec / (band[1]?.sec ?? 10));
    setHover(Math.max(0, Math.min(band.length - 1, i)));
  };

  return (
    <div className="sim-chart" ref={boxRef}>
      <div className="sim-chart-head">
        <span className="sim-odd-label">
          {inCap
            ? `Market cap over 15 minutes, from ${compactUsd(mcap!)}`
            : "Price over 15 minutes, as a multiple"}
        </span>
        {onView && (
          <div className="sim-toggle" role="group" aria-label="Chart in">
            <button
              type="button"
              className={view === "mcap" ? "on" : ""}
              aria-pressed={view === "mcap"}
              onClick={() => onView("mcap")}
            >
              Market cap
            </button>
            <button
              type="button"
              className={view === "multiple" ? "on" : ""}
              aria-pressed={view === "multiple"}
              onClick={() => onView("multiple")}
            >
              Multiple
            </button>
          </div>
        )}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        height={H}
        role="img"
        aria-label={`Prediction path: the look-alikes' median ends at ${lv(end.p50)} after 15 minutes`}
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
        {ticks.map((m) => (
          <g key={m}>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={y(m)}
              y2={y(m)}
              className={!inCap && m === 1 ? "sim-grid one" : "sim-grid"}
            />
            <text x={pad.l - 8} y={y(m) + 4} className="sim-tick" textAnchor="end">
              {inCap ? compactUsd(m * mcap!) : `${m}x`}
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
          {inCap ? `2x · ${lv(2)}` : "2x target"}
        </text>
        {hi >= 4 && (
          <>
            <line x1={pad.l} x2={W - pad.r} y1={y(4)} y2={y(4)} className="sim-mark win faint" />
            <text x={pad.l + 8} y={y(4) - 6} className="sim-mark-label win faint">
              {inCap ? `4x · ${lv(4)}` : "4x"}
            </text>
          </>
        )}
        {inCap && <line x1={pad.l} x2={W - pad.r} y1={y(1)} y2={y(1)} className="sim-grid one" />}
        <line x1={pad.l} x2={W - pad.r} y1={y(0.5)} y2={y(0.5)} className="sim-mark stop" />
        <text x={pad.l + 8} y={y(0.5) - 6} className="sim-mark-label stop">
          {inCap ? `-50% stop · ${lv(0.5)}` : "-50% stop"}
        </text>
        {ghostPts && ghostPts.length > 0 && (
          <path className="sim-ghost" d={smoothPath(pts(ghostPts, "p50"))} />
        )}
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
        {lv(end.p50)}
      </div>
      {hp && (
        <div
          className={`sim-tip${x(hp.sec) > W * 0.6 ? " left" : ""}`}
          style={{ left: `${(x(hp.sec) / W) * 100}%`, top: `${(Math.min(y(hp.p50), H - 120) / H) * 100}%` }}
        >
          <strong>{clock(hp.sec)} after the decision</strong>
          <span>
            Median <b className="num">{lv(hp.p50)}</b>
            {inCap && <span className="faint"> ({mult(hp.p50)})</span>}
          </span>
          <span>
            Half between <b className="num">{lv(hp.p25)}</b> and <b className="num">{lv(hp.p75)}</b>
          </span>
          <span>
            8 in 10 between <b className="num">{lv(hp.p10)}</b> and <b className="num">{lv(hp.p90)}</b>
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

const UNIT_SUFFIX: Record<string, string> = {
  "% of supply": "%",
  USD: "$",
  "0 to 1": "",
  wallets: "",
  coins: "",
};

function KnobRow({
  k,
  start,
  p,
  onChange,
  onReset,
  limit,
}: {
  k: SimKnob;
  start: number | null;
  p: number | undefined;
  onChange: (p: number) => void;
  onReset: () => void;
  /** Why the knob stopped short of where it was pushed, if it did. */
  limit: string | null;
}) {
  const id = useId();
  const unknown = p === undefined && start === null;
  const at = p ?? start ?? 50;
  const zone = simZone(at);
  const value = unknown ? null : knobValue(k.pcts, at);
  const style = { "--start-n": (start ?? 50) / 100 } as CSSProperties;
  const name = knobLabel(k);
  const lo = k.pcts[0] ?? 0;
  const hi = k.pcts[100] ?? 0;
  const set = (next: number) => onChange(roundPct(next));

  // The typed value: a draft while the box has focus, the knob's value otherwise.
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const text = draft;
    setDraft(null);
    if (text.trim() === "" || text === inputText(value, k.pcts)) return setNote(null);
    const read = parseKnobInput(text, k);
    if (!read) {
      setNote(`Type a number${wholeKnob(k.pcts) ? "" : " (up to 2 decimals)"}.`);
      return;
    }
    setNote(
      read.clamped
        ? `Kept inside the range we've seen: ${fmtKnob(lo, k.unit)} to ${fmtKnob(hi, k.unit)}.`
        : null,
    );
    set(pctForValue(k.pcts, read.value));
  };
  // Arrow keys move a whole percentile (ten with Shift), Home and End go to the ends.
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const by = e.shiftKey ? 10 : 1;
    const go: Record<string, number> = {
      ArrowRight: at + by,
      ArrowUp: at + by,
      ArrowLeft: at - by,
      ArrowDown: at - by,
      PageUp: at + 10,
      PageDown: at - 10,
      Home: 0,
      End: 100,
    };
    if (go[e.key] === undefined) return;
    e.preventDefault();
    set(go[e.key]!);
  };
  const suffix = UNIT_SUFFIX[k.unit] ?? "";
  return (
    <div className={`sim-knob zone-${zone}${p !== undefined ? " moved" : ""}${unknown ? " unknown" : ""}`}>
      <div className="sim-knob-head">
        <span className="sim-knob-name">
          <label htmlFor={id}>{name}</label>
          {KNOB_COPY[k.knob] && <HelpTip text={KNOB_COPY[k.knob]!.help} label={name} />}
        </span>
        <span className={`sim-input${suffix === "$" ? " pre" : ""}`}>
          {suffix === "$" && <i aria-hidden>$</i>}
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            maxLength={16}
            aria-label={`${name}, exact value${suffix === "%" ? " in % of supply" : suffix === "$" ? " in US dollars" : ""}`}
            placeholder={unknown ? "unknown" : ""}
            value={draft ?? (unknown ? "" : inputText(value, k.pcts))}
            onFocus={(e) => {
              setDraft(unknown ? "" : inputText(value, k.pcts));
              e.currentTarget.select();
            }}
            onChange={(e) => setDraft(e.target.value.slice(0, 16))}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setDraft(null);
                setNote(null);
                e.currentTarget.blur();
              }
            }}
          />
          {suffix && suffix !== "$" && <i aria-hidden>{suffix}</i>}
        </span>
      </div>
      <div className="sim-slider">
        <button
          type="button"
          className="sim-nudge"
          aria-label={`${name}: one percentile lower`}
          disabled={at <= 0}
          onClick={() => set(Math.ceil(at) - 1)}
        >
          −
        </button>
        <div className="sim-range-wrap" style={style}>
          {start !== null && <span className="sim-start" title="Where a typical coin sits" aria-hidden />}
          <input
            id={id}
            type="range"
            className="sim-range"
            min={0}
            max={100}
            step="any"
            value={at}
            onChange={(e) => set(Number(e.target.value))}
            onKeyDown={onKey}
            aria-valuetext={
              unknown ? "unknown" : `${fmtKnob(value, k.unit)}, ${placeWords(at)}, ${ZONE_WORD[zone]}`
            }
          />
        </div>
        <button
          type="button"
          className="sim-nudge"
          aria-label={`${name}: one percentile higher`}
          disabled={at >= 100}
          onClick={() => set(Math.floor(at) + 1)}
        >
          +
        </button>
      </div>
      <div className="sim-knob-foot small">
        <button
          type="button"
          className="sim-end-btn"
          onClick={() => set(0)}
          title="Set to the lowest we've seen"
        >
          {fmtKnob(lo, k.unit)}
        </button>
        <span className={`sim-pct zone-${zone}`}>
          {unknown
            ? "not set: drag or type to set it"
            : `${ZONE_WORD[zone][0]!.toUpperCase()}${ZONE_WORD[zone].slice(1)} · ${placeWords(at)}`}
          {k.filled < 0.9 && <span className="faint"> · read on {Math.round(k.filled * 100)}% of coins</span>}
          {p !== undefined && (
            <button type="button" className="link sim-reset" onClick={() => (setNote(null), onReset())}>
              {start === null ? "clear" : "reset"}
            </button>
          )}
        </span>
        <button
          type="button"
          className="sim-end-btn"
          onClick={() => set(100)}
          title="Set to the highest we've seen"
        >
          {fmtKnob(hi, k.unit)}
        </button>
      </div>
      {(note ?? limit) && <p className="sim-note small">{note ?? limit}</p>}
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
