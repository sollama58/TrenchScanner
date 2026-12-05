import { useState } from "react";
import { usePolling } from "../hooks";
import { pct } from "../format";
import { useChartWidth } from "../components/useChartWidth";
import { Kpi, Load, Panel, Table, Tag, n, when } from "./adminShared";

/**
 * Admin › Coin simulator (owner pick "Admin-only preview first", 2026-12-05; study:
 * notes/coin-simulator-2026-12/README.md section 3). Pick a coin, move its knobs (who holds its
 * supply at the decision, and some of its traits) inside their supported ranges, and read the
 * calibrated odds of a 2x within 15 minutes before the stop and of the stop first, the model's
 * 15-minute peak band, and what the 150 most similar earlier coins really did and who traded them
 * (GET /admin/coin-sim, /admin/coin-sim/coin). Admin only: nothing here reaches readers.
 */

interface Knob {
  knob: string;
  label: string;
  unit: string;
  group: string | null;
  lo: number;
  mid: number;
  hi: number;
  filled: number;
  value?: number | null;
}

interface Summary {
  model: {
    id: string;
    trainedAt: string;
    rows: number;
    windowFrom: string;
    windowTo: string;
    baseWinPct: number;
    baseStopPct: number;
    oof: { aucWin: number | null; aucStop: number | null; top5Win: number | null; folds: number };
    withPath: number;
  } | null;
  knobs?: Knob[];
  groups?: { group: string; label: string }[];
}

interface Reading {
  winPct: number | null;
  stopPct: number | null;
  peak: { p10: number; p50: number; p90: number };
}

interface BandPoint {
  sec: number;
  p10: number;
  p50: number;
  p90: number;
}

interface CoinReading {
  trainedAt: string;
  /** The generic coin's bags and buyers with the knobs set (absent on a real coin's reading). */
  bags?: { group: string; pct: number }[];
  preBuyers?: number | null;
  /** A real coin (absent on the generic coin's reading). */
  coin?: {
    mint: string;
    symbol: string | null;
    name: string | null;
    decisionAt: string;
    mixSource: "live" | "tape" | "tape-partial" | "live-page";
    inLibrary: boolean;
    outcome: { win: boolean; stop: boolean; peak: number | null; path: number[] | null } | null;
    bags: { group: string; pct: number }[];
    preBuyers: number | null;
    webBuyers: number | null;
    webCount: number | null;
    devInWeb: number | null;
  };
  settings: Record<string, number>;
  knobs: Knob[];
  asIs: Reading & {
    lookalikes: {
      winShare: number;
      stopShare: number;
      withPath: number;
      band: BandPoint[];
      peak: Reading["peak"] | null;
    };
  };
  withKnobs: Reading & {
    lookalikes: {
      coins: number;
      winShare: number;
      stopShare: number;
      withPath: number;
      band: BandPoint[];
      peak: Reading["peak"] | null;
      paths: { mint: string; symbol: string | null; win: boolean; stop: boolean; path: number[] }[];
      traded: { group: string; solIn: number; solOut: number; boughtShare: number }[];
    };
  };
}

const SOURCE_NOTE: Record<NonNullable<CoinReading["coin"]>["mixSource"], string> = {
  live: "the live mix recorded at the decision (its page was the coin's whole history)",
  tape: "the stored tape at the decision",
  "tape-partial": "a partial tape: the launch's buyers are missing, so the early bags read low",
  "live-page": "the live page at the decision: its newest trades, not the coin's whole history",
};

const odds = (v: number | null) => (v === null ? "–" : pct(v, 1));
const mult = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${v.toFixed(2)}x`);
const sol = (v: number) => v.toFixed(1);
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function CoinSimAdmin() {
  const summary = usePolling<Summary>("/admin/coin-sim", 300_000);
  const [draft, setDraft] = useState("");
  // Null: the generic coin. A mint: start from that real coin instead.
  const [mint, setMint] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, number>>({});
  const [applied, setApplied] = useState<Record<string, number>>({});

  const start = (m: string | null) => {
    setMint(m);
    setEdits({});
    setApplied({});
  };
  const open = () => {
    const m = draft.trim();
    if (MINT_RE.test(m)) start(m);
  };

  return (
    <>
      <Panel
        title="Coin simulator"
        note="Admin preview. Start from a generic coin (every factor at the median of the coins the model was fitted on), move its knobs and read the calibrated odds of a 2x within 15 minutes before the -50% stop, of the stop first, and what the 150 most similar earlier coins really did. A reading aid, not a pick: the odds the data supports run from about 2% to 30%, and a knob moved alone moves them less than it really does."
      >
        <Load q={summary}>
          {(s) =>
            s.model ? (
              <>
                <div className="kpis">
                  <Kpi
                    label="Fitted"
                    value={when(s.model.trainedAt)}
                    sub={`${n(s.model.rows)} coins with a complete tape`}
                  />
                  <Kpi
                    label="2x base rate"
                    value={pct(s.model.baseWinPct, 1)}
                    sub={`stop first ${pct(s.model.baseStopPct, 1)}`}
                  />
                  <Kpi
                    label="Out-of-fold AUC"
                    value={s.model.oof.aucWin === null ? "–" : s.model.oof.aucWin.toFixed(3)}
                    sub={`stop ${s.model.oof.aucStop === null ? "–" : s.model.oof.aucStop.toFixed(3)}`}
                  />
                  <Kpi
                    label="Top 5% won"
                    value={s.model.oof.top5Win === null ? "–" : pct(s.model.oof.top5Win * 100, 1)}
                    sub={`${n(s.model.withPath)} coins have a 15-minute path`}
                  />
                </div>
                <p className="faint small">
                  Fitted on decisions from {when(s.model.windowFrom)} to {when(s.model.windowTo)}, refitted
                  hourly. Wallet types and webs are the newest hourly book, not as they stood at each
                  decision, so the mix readings lean a little on hindsight.
                </p>
              </>
            ) : (
              <p className="muted small">
                No model yet: the trainer fits one hourly once there are enough graded coins with a complete
                tape.
              </p>
            )
          }
        </Load>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            open();
          }}
        >
          <span className="muted small">Or start from a real coin:</span>
          <input
            type="text"
            placeholder="Coin mint"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Coin mint"
            spellCheck={false}
          />
          <button type="submit" disabled={!MINT_RE.test(draft.trim())}>
            Read coin
          </button>
          {mint !== null && (
            <button type="button" className="ghost" onClick={() => start(null)}>
              Back to the generic coin
            </button>
          )}
        </form>
      </Panel>
      {summary.data?.model && (
        <CoinView
          key={mint ?? "generic"}
          mint={mint}
          edits={edits}
          setEdits={setEdits}
          applied={applied}
          apply={() => setApplied(edits)}
          reset={() => {
            setEdits({});
            setApplied({});
          }}
          groups={summary.data.groups ?? []}
        />
      )}
    </>
  );
}

function CoinView({
  mint,
  edits,
  setEdits,
  applied,
  apply,
  reset,
  groups,
}: {
  mint: string | null;
  edits: Record<string, number>;
  setEdits: (e: Record<string, number>) => void;
  applied: Record<string, number>;
  apply: () => void;
  reset: () => void;
  groups: { group: string; label: string }[];
}) {
  const set = Object.entries(applied)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v}`)
    .join(",");
  const q = usePolling<CoinReading>(
    mint === null
      ? `/admin/coin-sim/generic${set ? `?set=${encodeURIComponent(set)}` : ""}`
      : `/admin/coin-sim/coin?mint=${mint}${set ? `&set=${encodeURIComponent(set)}` : ""}`,
    600_000,
  );
  const label = (g: string) => groups.find((x) => x.group === g)?.label ?? g;
  const dirty = JSON.stringify(edits) !== JSON.stringify(applied);

  return (
    <Load q={q}>
      {(r) => (
        <>
          <Panel
            title={r.coin ? `${r.coin.symbol ?? "Coin"} at its decision` : "Generic coin"}
            note={
              r.coin
                ? `Decision at ${when(r.coin.decisionAt)}. Buyer mix from ${SOURCE_NOTE[r.coin.mixSource]}.${r.coin.inLibrary ? " This coin is one of the model's training coins." : ""}`
                : "A typical coin at its decision: every factor at the median of the coins the model was fitted on, and sparse reads (narrative, KOLs) unknown until you set them. Move the knobs below to build the coin you want to test."
            }
          >
            <div className="kpis">
              <Kpi
                label="2x before the stop"
                value={odds(r.withKnobs.winPct)}
                sub={
                  Object.keys(r.settings).length > 0
                    ? `${r.coin ? "as it was" : "untouched"} ${odds(r.asIs.winPct)}`
                    : r.coin
                      ? "as it was"
                      : "untouched"
                }
                tone={
                  r.withKnobs.winPct !== null && r.asIs.winPct !== null && r.withKnobs.winPct > r.asIs.winPct
                    ? "ok"
                    : undefined
                }
              />
              <Kpi
                label="Stop first"
                value={odds(r.withKnobs.stopPct)}
                sub={
                  Object.keys(r.settings).length > 0
                    ? `${r.coin ? "as it was" : "untouched"} ${odds(r.asIs.stopPct)}`
                    : r.coin
                      ? "as it was"
                      : "untouched"
                }
              />
              <Kpi
                label="15-minute peak"
                value={mult(r.withKnobs.peak.p50)}
                sub={`model's 10-90%: ${mult(r.withKnobs.peak.p10)} to ${mult(r.withKnobs.peak.p90)}`}
              />
              <Kpi
                label="Look-alikes"
                value={`${pct(r.withKnobs.lookalikes.winShare * 100, 0)} won`}
                sub={`${pct(r.withKnobs.lookalikes.stopShare * 100, 0)} stopped first, of ${n(r.withKnobs.lookalikes.coins)}`}
              />
            </div>
            {r.coin?.outcome && (
              <p className="small">
                What really happened:{" "}
                {r.coin.outcome.win ? (
                  <Tag tone="ok">2x before the stop</Tag>
                ) : r.coin.outcome.stop ? (
                  <Tag tone="bad">stopped first</Tag>
                ) : (
                  <Tag tone="muted">neither in 15 minutes</Tag>
                )}
                {r.coin.outcome.peak !== null && ` · 15-minute peak ${mult(r.coin.outcome.peak)}`}
              </p>
            )}
            <PathChart reading={r} />
          </Panel>
          <Panel
            title="Knobs"
            note="Each knob moves only inside the range the model was fitted on (2nd to 98th percentile of its coins); the API refuses anything outside it. A group's bag moves its wallets with it. Late groups (post-call latecomers, slow holders, exit liquidity) and the launchpad are fixed: the data hardly varies them."
            actions={
              <div className="row">
                <button onClick={apply} disabled={!dirty}>
                  Read with these knobs
                </button>
                <button
                  className="ghost"
                  onClick={reset}
                  disabled={Object.keys(edits).length === 0 && Object.keys(applied).length === 0}
                >
                  Reset
                </button>
              </div>
            }
          >
            <div className="input-bars">
              {r.knobs.map((k) => {
                const v = edits[k.knob] ?? k.value ?? k.mid;
                const step =
                  k.hi - k.lo > 50
                    ? Math.max(1, Math.round((k.hi - k.lo) / 200))
                    : (k.hi - k.lo) / 200 || 0.01;
                const outside =
                  k.value !== null && k.value !== undefined && (k.value < k.lo || k.value > k.hi);
                return (
                  <label key={k.knob} className="input-row">
                    <span>
                      {k.label}
                      <span className="faint small"> ({k.unit})</span>
                    </span>
                    <input
                      type="range"
                      min={k.lo}
                      max={k.hi}
                      step={step}
                      value={Math.min(k.hi, Math.max(k.lo, v))}
                      onChange={(e) => setEdits({ ...edits, [k.knob]: Number(e.target.value) })}
                    />
                    <span className="num small">
                      {edits[k.knob] !== undefined ? <strong>{fmt(edits[k.knob]!)}</strong> : fmt(k.value)}
                      <span className="faint">
                        {" "}
                        · {fmt(k.lo)} to {fmt(k.hi)}
                        {k.filled < 0.9 ? ` · read on ${pct(k.filled * 100, 0)}` : ""}
                      </span>
                      {outside && <Tag tone="warn">coin outside range</Tag>}
                    </span>
                  </label>
                );
              })}
            </div>
          </Panel>
          <Panel
            title="Who traded"
            note="The coin's bags at its decision (with the knobs set), and what each wallet group did in the look-alike coins over their stored tapes (mean SOL in and out a coin, and the share of coins the group bought)."
          >
            <Table
              head={["Group", "Coin's bag", "Look-alikes: SOL in", "SOL out", "Bought in"]}
              rows={r.withKnobs.lookalikes.traded.map((t) => [
                label(t.group),
                pct((r.coin?.bags ?? r.bags ?? []).find((b) => b.group === t.group)?.pct ?? 0, 1),
                sol(t.solIn),
                sol(t.solOut),
                pct(t.boughtShare * 100, 0),
              ])}
            />
            <p className="faint small">
              {r.coin ? (
                <>
                  {n(r.coin.preBuyers)} wallets bought before the decision, {n(r.coin.webBuyers)} of them in{" "}
                  {n(r.coin.webCount)} web{r.coin.webCount === 1 ? "" : "s"}.
                  {r.coin.devInWeb === 1 ? " The creator is in a web." : ""}
                </>
              ) : (
                <>About {n(r.preBuyers)} wallets bought before the decision, moving with the bags you set.</>
              )}
            </p>
          </Panel>
        </>
      )}
    </Load>
  );
}

function fmt(v: number | null | undefined): string {
  if (v === null || v === undefined) return "–";
  if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString();
  return Number(v.toFixed(Math.abs(v) >= 10 ? 1 : 2)).toString();
}

/**
 * The look-alikes' real 15-minute paths (faint), their 10-90% band and median, the median as the
 * coin was (dashed) when knobs are set, and the coin's own path when it is a training coin. Log
 * scale, with the 2x and the stop marked.
 */
function PathChart({ reading }: { reading: CoinReading }) {
  const [boxRef, W] = useChartWidth();
  const H = 260;
  const pad = { l: 44, r: 12, t: 10, b: 26 };
  const la = reading.withKnobs.lookalikes;
  if (la.band.length === 0)
    return (
      <p className="muted small">
        None of the look-alikes has a recorded 15-minute path, so there is no chart.
      </p>
    );
  const lo = Math.log(0.25);
  const hi = Math.log(5);
  const x = (sec: number) => pad.l + (sec / 900) * (W - pad.l - pad.r);
  const y = (m: number) => {
    const v = Math.min(hi, Math.max(lo, Math.log(Math.max(m, 1e-3))));
    return H - pad.b - ((v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  };
  const line = (pts: number[], step = 10) =>
    pts.map((m, i) => `${i === 0 ? "M" : "L"}${x(i * step)},${y(m)}`).join(" ");
  const area =
    la.band.map((b, i) => `${i === 0 ? "M" : "L"}${x(b.sec)},${y(b.p90)}`).join(" ") +
    " " +
    [...la.band]
      .reverse()
      .map((b) => `L${x(b.sec)},${y(b.p10)}`)
      .join(" ") +
    " Z";
  const knobbed = Object.keys(reading.settings).length > 0;
  const own = reading.coin?.outcome?.path ?? null;
  return (
    <div className="model-chart" ref={boxRef}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        height={H}
        role="img"
        aria-label="Look-alike coins' price over 15 minutes"
      >
        {[0.25, 0.5, 1, 2, 4].map((m) => (
          <g key={m}>
            <line x1={pad.l} x2={W - pad.r} y1={y(m)} y2={y(m)} className="chart-grid" />
            <text x={pad.l - 6} y={y(m) + 4} className="chart-tick" textAnchor="end">
              {m}x
            </text>
          </g>
        ))}
        {[0, 300, 600, 900].map((s) => (
          <text
            key={s}
            x={x(s)}
            y={H - 8}
            className="chart-tick"
            textAnchor={s === 0 ? "start" : s === 900 ? "end" : "middle"}
          >
            {s / 60} min
          </text>
        ))}
        {la.paths.map((p) => (
          <path
            key={p.mint}
            d={line(p.path)}
            fill="none"
            stroke="var(--muted)"
            strokeWidth={1}
            opacity={0.12}
          />
        ))}
        <path d={area} fill="var(--series-1)" opacity={0.15} />
        <line x1={pad.l} x2={W - pad.r} y1={y(2)} y2={y(2)} className="chart-mark" />
        <line x1={pad.l} x2={W - pad.r} y1={y(0.5)} y2={y(0.5)} className="chart-mark alt" />
        {knobbed && reading.asIs.lookalikes.band.length > 0 && (
          <path
            d={line(reading.asIs.lookalikes.band.map((b) => b.p50))}
            fill="none"
            stroke="var(--ink-2)"
            strokeWidth={1.5}
            strokeDasharray="5 4"
          />
        )}
        <path d={line(la.band.map((b) => b.p50))} className="chart-line" />
        {own && <path d={line(own)} fill="none" stroke="var(--series-2)" strokeWidth={2} />}
      </svg>
      <p className="faint small admin-legend">
        <span>
          <span className="legend-swatch" /> look-alikes' median, shaded 10-90% ({n(la.withPath)} with a path)
        </span>
        {knobbed && (
          <span>
            <span className="legend-swatch alt" /> median as the coin was
          </span>
        )}
        {own && (
          <span>
            <span className="legend-swatch" style={{ borderTopColor: "var(--series-2)" }} /> the coin itself
          </span>
        )}
        <span>Lines at 2x and the -50% stop.</span>
      </p>
    </div>
  );
}
