import { useState } from "react";
import type { LeaderboardEntry } from "../api";
import { ModelBadge } from "../components/ModelBadge";
import { pct, signedPct } from "../format";
import { modelColor } from "../modelColor";
import { styleOf } from "../modelStyle";
import { cardFigures } from "./TeamTab";

/**
 * Browse by performance (user ask 2026-12-13, design D "Rate rail" of four mockups): every model
 * with a graded record ranked on one of its rates, with meters for 2x, 4x, 10x and profit like
 * the old Models tab's leaderboard. It mirrors Browse by style: a rail of the four rates, each
 * with its leader, beside the ranked list.
 */

export type PerfKey = "r2" | "r4" | "r10" | "profit";

export const PERF_METRICS: { key: PerfKey; label: string; long: string }[] = [
  { key: "r2", label: "2x", long: "2x in 15 min" },
  { key: "r4", label: "4x", long: "4x in 30 min" },
  { key: "r10", label: "10x", long: "10x in 1 hour" },
  { key: "profit", label: "Profit", long: "Profit per alert" },
];

/** The top this many show until the reader asks for the rest. */
const SHOWN = 12;

type Figures = ReturnType<typeof cardFigures>;

function valueOf(f: Figures, k: PerfKey): number | null {
  return k === "r2" ? f.r2 : k === "r4" ? f.r4 : k === "r10" ? f.r10 : f.ret;
}

/** The ranked models (those with a graded record) and the rest, which have nothing to sort on yet. */
export function perfOrder(entries: readonly LeaderboardEntry[], k: PerfKey) {
  const rows = entries.map((e) => ({ e, f: cardFigures(e) }));
  const ranked = rows
    .filter((r) => r.f.graded > 0 && valueOf(r.f, k) !== null)
    .sort((a, b) => {
      // Warming-up models (a thin record) sort behind seasoned ones, as on the leaderboard.
      const w = Number(a.e.composite.warmingUp) - Number(b.e.composite.warmingUp);
      return w !== 0 ? w : (valueOf(b.f, k) ?? 0) - (valueOf(a.f, k) ?? 0);
    });
  const rest = rows.filter((r) => !ranked.includes(r));
  return { ranked, rest };
}

/** Each meter's scale: the best on the board for rates, the largest swing either way for profit. */
export function perfScales(entries: readonly LeaderboardEntry[]) {
  const fs = entries.map(cardFigures);
  const top = (pick: (f: Figures) => number | null) => Math.max(1, ...fs.map((f) => pick(f) ?? 0));
  return {
    r2: top((f) => f.r2),
    r4: top((f) => f.r4),
    r10: top((f) => f.r10),
    profit: Math.max(5, ...fs.map((f) => Math.abs(f.ret ?? 0))),
  };
}
type Scales = ReturnType<typeof perfScales>;

/**
 * Where a meter's fill sits, in percent of the bar. Rates fill from the left against the board's
 * best; profit diverges from break-even in the middle: gains fill right, losses fill left.
 */
export function meterFill(
  k: PerfKey,
  v: number | null,
  s: Scales,
): { left: number; width: number; tone: "" | "gain" | "loss" } {
  if (k === "profit") {
    const half = Math.min(50, (Math.abs(v ?? 0) / s.profit) * 50);
    return (v ?? 0) >= 0
      ? { left: 50, width: half, tone: "gain" }
      : { left: 50 - half, width: half, tone: "loss" };
  }
  return { left: 0, width: Math.min(100, Math.max(0, ((v ?? 0) / s[k]) * 100)), tone: "" };
}

function Meter({
  k,
  f,
  s,
  big = false,
  showLabel = true,
}: {
  k: PerfKey;
  f: Figures;
  s: Scales;
  big?: boolean;
  showLabel?: boolean;
}) {
  const v = valueOf(f, k);
  const m = PERF_METRICS.find((x) => x.key === k)!;
  const bar = meterFill(k, v, s);
  return (
    <span className={`bp-meter k-${k}${big ? " big" : ""}`}>
      {showLabel && <i>{m.label}</i>}
      <b className={`num${k === "profit" && v !== null ? (v < 0 ? " tone-loss" : " tone-gain") : ""}`}>
        {k === "profit" ? signedPct(v, 1) : pct(v, 1)}
      </b>
      <span className="bp-bar" aria-hidden>
        {k === "profit" && <span className="bp-zero" />}
        <span
          className={`bp-fill${bar.tone ? ` ${bar.tone}` : ""}`}
          style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
        />
      </span>
    </span>
  );
}

export interface BrowsePerformanceProps {
  entries: readonly LeaderboardEntry[];
  onTeam: ReadonlySet<string>;
  guest: boolean;
  busy: boolean;
  teamSize: number;
  toggle: (id: string) => void;
  openDetail: (id: string) => void;
}

export function BrowsePerformance(props: BrowsePerformanceProps) {
  const [key, setKey] = useState<PerfKey>("r2");
  const [all, setAll] = useState(false);
  const { ranked: full, rest } = perfOrder(props.entries, key);
  const ranked = all ? full : full.slice(0, SHOWN);
  const s = perfScales(props.entries);
  const shared = { ...props, ranked, s, k: key, setKey };
  return (
    <div className="bp">
      <MetricRail {...shared} />
      {full.length > SHOWN && (
        <button type="button" className="bp-more" onClick={() => setAll((v) => !v)}>
          {all ? `Show the top ${SHOWN}` : `Show all ${full.length} ranked models`}
        </button>
      )}
      {all && rest.length > 0 && (
        <p className="bp-rest small muted">No graded alerts yet: {rest.map((r) => r.e.name).join(", ")}</p>
      )}
    </div>
  );
}

type Row = { e: LeaderboardEntry; f: Figures };
type Shared = BrowsePerformanceProps & {
  ranked: Row[];
  s: Scales;
  k: PerfKey;
  setKey: (k: PerfKey) => void;
};

function Who({ e, size, p, sub }: { e: LeaderboardEntry; size: number; p: Shared; sub?: string }) {
  const style = styleOf(e.profile);
  return (
    <button type="button" className="tb-who row bp-who" onClick={() => p.openDetail(e.id)}>
      <ModelBadge kind={style.kind} name={e.name} size={size} />
      <span className="tb-names">
        <strong>{e.name}</strong>
        <span className="tb-style small" style={{ color: modelColor(e.name) }}>
          {style.name}
          {sub ? <span className="muted"> · {sub}</span> : null}
        </span>
      </span>
    </button>
  );
}

function Pill({ e, p }: { e: LeaderboardEntry; p: Shared }) {
  if (p.guest) return null;
  const on = p.onTeam.has(e.id);
  return (
    <button
      type="button"
      className={`tb-pill${on ? " on" : ""}`}
      aria-pressed={on}
      disabled={p.busy || (on && p.teamSize === 1)}
      onClick={() => p.toggle(e.id)}
    >
      {on ? "✓ On team" : "+ Add"}
    </button>
  );
}

function sampleNote(r: Row): string {
  return `${r.f.graded.toLocaleString()} alerts${r.e.composite.warmingUp ? " · warming up" : ""}`;
}

/** The style rail's twin: a rail of the four rates with each one's leader, then the ranking. */
function MetricRail(p: Shared) {
  const all = p.entries;
  return (
    <div className="tb-browse">
      <nav className="tb-rail" aria-label="Rates">
        {PERF_METRICS.map((m) => {
          const lead = perfOrder(all, m.key).ranked[0];
          const v = lead ? valueOf(lead.f, m.key) : null;
          return (
            <button
              type="button"
              key={m.key}
              className={`tb-rail-item bp-rail k-${m.key}${p.k === m.key ? " on" : ""}`}
              aria-pressed={p.k === m.key}
              onClick={() => p.setKey(m.key)}
            >
              <span className="bp-rail-tag num">{m.key === "profit" ? "P/L" : m.label}</span>
              <span className="tb-names">
                <strong>{m.long}</strong>
                <span className="small muted">Best: {lead ? lead.e.name : "–"}</span>
              </span>
              <span className={`tb-rail-best num${m.key === "profit" && (v ?? 0) < 0 ? " tone-loss" : ""}`}>
                {m.key === "profit" ? signedPct(v, 1) : pct(v, 1)}
              </span>
            </button>
          );
        })}
      </nav>
      <div className="tb-pane">
        <ol className="bp-list">
          {p.ranked.map((r, i) => (
            <li
              className={`bp-item${p.onTeam.has(r.e.id) ? " on" : ""}${r.e.composite.warmingUp ? " thin" : ""}`}
              key={r.e.id}
            >
              <span className={`bp-pos num${i < 3 ? ` p${i + 1}` : ""}`}>{i + 1}</span>
              <Who e={r.e} size={36} p={p} sub={sampleNote(r)} />
              <span className="bp-meters">
                {PERF_METRICS.map((x) => (
                  <Meter key={x.key} k={x.key} f={r.f} s={p.s} big={x.key === p.k} />
                ))}
              </span>
              <Pill e={r.e} p={p} />
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
