import { useState, type CSSProperties } from "react";
import { TrendChart } from "../components/TrendChart";
import { usePolling } from "../hooks";
import type { Series } from "../lighthouseMetrics";
import { pct, until } from "../format";
import { adminCall } from "../tradeConfirm";
import { Kpi, Load, Panel, Table, Tag, ms, n, when } from "./adminShared";
import { formatAdminTime } from "./adminTime";

/**
 * Admin > Helius (user ask 2026-12-16): every Helius credit the API, the scanner and the trainer
 * spend, on one page and against what governs it: the billing cycle and its ceiling, the usual
 * day, the governor's shed level and the credits-out stand-down. API usage keeps Helius beside the
 * other providers; this page is Helius alone. Served by /admin/api-usage/helius-meter
 * (api's heliusMeter.ts). Credits are the meter's estimates from Helius's per-method prices.
 */

type UsageWindow = "1h" | "24h" | "7d";
type Kind = "rpc" | "das" | "rest" | "stream";
type Tier = "keep" | "training" | "display";

interface Totals {
  calls: number;
  requests: number;
  errors: number;
  rateLimited: number;
  credits: number;
  avgMs: number | null;
}

interface HeliusMeter {
  window: UsageWindow;
  since: string;
  stepMs: number;
  generatedAt: string;
  countingSince: string | null;
  plan: {
    planCredits: number;
    cycleStart: string;
    cycleEnd: string;
    countedSince: string | null;
    cycleCredits: number;
    last24h: number;
    projectedCycle: number;
    projectedRunOutAt: string | null;
    ceilingCredits: number | null;
    shedLevel: number;
    checkedAt: string;
  } | null;
  config: { monthlyCredits: number | null; cycleStartDay: number; ceilingCredits: number | null };
  burn: { last24h: number; baselineDaily: number | null; baselineDays: number; checkedAt: string } | null;
  governor: { level: number; setAt: string | null; expiresAt: string | null };
  creditsOut: { active: boolean; since: string | null; until: string | null; clearedAt: string | null };
  pace: { lastHour: number; last24h: number; last7d: number; dailyAvg7d: number; projected30d: number };
  total: Totals;
  kinds: ({ kind: Kind } & Totals)[];
  tiers: { tier: Tier; credits: number; calls: number }[];
  features: ({
    feature: string;
    tier: Tier;
    methods: { method: string; calls: number; credits: number }[];
  } & Totals)[];
  methods: ({ method: string; kind: Kind; unitCredits: number | null } & Totals)[];
  processes: { process: string; calls: number; credits: number }[];
  buckets: number[];
  creditsByFeature: { feature: string; values: number[] }[];
  creditsByKind: { kind: Kind; values: number[] }[];
  errorsByBucket: number[];
  daily: { day: string; credits: number; calls: number; errors: number }[];
  heatmap: { days: string[]; cells: (number | null)[][] };
}

interface TokenSageUsage {
  configured: boolean;
  error: string | null;
  helius: {
    lastHour: number;
    last24h: number;
    last7d: number;
    cycleToDate: number;
    planCredits: number;
    projectedCycle: number;
    projectedPct: number;
  } | null;
}

const WINDOWS: { id: UsageWindow; label: string }[] = [
  { id: "1h", label: "Last hour" },
  { id: "24h", label: "24 hours" },
  { id: "7d", label: "7 days" },
];

/** Each kind keeps its colour slot whatever its rank, so a quiet window never repaints the rest. */
const KIND: Record<Kind, { label: string; slot: number; note: string }> = {
  rpc: { label: "RPC", slot: 1, note: "Standard JSON-RPC: 1 credit, 10 for getTransactionsForAddress" },
  das: { label: "DAS", slot: 3, note: "Digital Asset Standard reads: 10 credits a call" },
  rest: { label: "REST APIs", slot: 2, note: "Wallet and Enhanced Transactions APIs: 100 credits a request" },
  stream: { label: "Websockets", slot: 4, note: "Streams bill by bytes: about 2 credits per 100 kB" },
};
const KIND_ORDER: Kind[] = ["rpc", "das", "rest", "stream"];

/** The governor's tiers (core's heliusGovernor.ts): what each shed level stops. */
const TIER: Record<Tier, { label: string; slot: number; note: string }> = {
  keep: { label: "Decisions", slot: 1, note: "Never shed: the scan's reads that decide alerts" },
  training: { label: "Training", slot: 2, note: "Shed at level 2: the trade tape and the wallet backfill" },
  display: {
    label: "Display",
    slot: 3,
    note: "Shed at level 1: chart fill, wallet names, live views, New Pairs",
  },
};
const TIER_ORDER: Tier[] = ["keep", "training", "display"];

const GOVERNOR_TEXT = ["Nothing is shed", "Display reads are shed", "Display and training reads are shed"];

/** A compact count: 1,234 / 12.3k / 1.2M. */
function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(a >= 1e8 ? 0 : a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(a >= 1e5 ? 0 : 1)}k`;
  return Math.round(v).toLocaleString();
}
/** "scan/linkedWallets" -> "scan › linkedWallets"; an API route ("api /tokens/:mint") stays as it is. */
const featureName = (f: string) => (f.startsWith("api ") ? f : f.split("/").join(" › "));
const share = (part: number, whole: number) => (whole > 0 ? (100 * part) / whole : 0);
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const day = (iso: string) =>
  new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });

/** Bar labels for the window: clock times for the hour and the day, day + time for the week. */
function bucketLabels(buckets: number[], stepMs: number): { short: string; full: string }[] {
  const hm = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return buckets.map((t) => {
    const d = new Date(t);
    const wd = d.toLocaleDateString([], { weekday: "short" });
    const hour = `${String(d.getHours()).padStart(2, "0")}h`;
    return {
      short: stepMs >= 6 * 3_600_000 ? `${wd} ${hour}` : stepMs >= 3_600_000 ? hour : hm(d),
      full: `${wd} ${hm(d)}–${hm(new Date(t + stepMs))}`,
    };
  });
}

function featureSeries(rows: HeliusMeter["creditsByFeature"]): Series[] {
  let slot = 0;
  return rows.map((r) => ({
    id: r.feature,
    label: r.feature === "other" ? "Other" : featureName(r.feature),
    unit: "count",
    values: r.values,
    slot: r.feature === "other" ? 0 : (slot += 1),
  }));
}

const kindSeries = (rows: HeliusMeter["creditsByKind"]): Series[] =>
  rows.map((r) => ({
    id: r.kind,
    label: KIND[r.kind].label,
    unit: "count",
    values: r.values,
    slot: KIND[r.kind].slot,
  }));

/** A swatch in a categorical slot (lh-s1..5), beside a name: identity is never colour alone. */
const Swatch = ({ slot }: { slot: number }) => (
  <span className={`helius-swatch ${slot === 0 ? "lh-other" : `lh-s${slot}`}`} aria-hidden="true" />
);

/** One whole split into labelled parts: a 100% bar and its legend. */
function SplitBar({
  parts,
  label,
}: {
  parts: { id: string; label: string; slot: number; value: number; note?: string }[];
  label: string;
}) {
  const whole = sum(parts.map((p) => p.value));
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div className="helius-split">
      <div className="helius-split-bar" role="img" aria-label={label}>
        {whole === 0 ? (
          <span className="helius-split-empty" />
        ) : (
          shown.map((p) => (
            <span
              key={p.id}
              className={`lh-s${p.slot}`}
              style={{ flexGrow: p.value }}
              title={`${p.label}: ${n(p.value)} credits (${pct(share(p.value, whole), 1)})`}
            />
          ))
        )}
      </div>
      <ul className="helius-legend">
        {parts.map((p) => (
          <li key={p.id} title={p.note}>
            <Swatch slot={p.slot} />
            <span>{p.label}</span>
            <b className="num">{compact(p.value)}</b>
            <span className="muted num">{whole > 0 ? pct(share(p.value, whole), 0) : "–"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A thin share bar for a table row, in the neutral ink: the number beside it carries the value. */
const ShareBar = ({ value, max }: { value: number; max: number }) => (
  <span className="helius-share" aria-hidden="true">
    <span style={{ width: `${max > 0 ? Math.max(1.5, share(value, max)) : 0}%` }} />
  </span>
);

/**
 * The billing cycle as one meter: spent so far, where the last day's rate takes it by the cycle's
 * end, and the plan and ceiling as lines across it, with today's place in the cycle marked.
 */
function CycleMeter({ m }: { m: HeliusMeter }) {
  const p = m.plan;
  if (!p) {
    return (
      <Panel
        title="Billing cycle"
        note="pipeline-watch works the cycle out about hourly once HELIUS_MONTHLY_CREDITS or HELIUS_CYCLE_CEILING_CREDITS is set."
      >
        <div className="helius-cycle-empty">
          <div>
            <span className="eyebrow">No plan set</span>
            <p className="small muted">
              Without a plan the budget alarm, the 75 / 90 / 97% notices and the governor are off. At the last
              day's rate this deployment spends about <b>{compact(m.pace.projected30d)}</b> credits a 30-day
              month.
            </p>
          </div>
        </div>
      </Panel>
    );
  }
  const start = Date.parse(p.cycleStart);
  const end = Date.parse(p.cycleEnd);
  const now = Date.parse(m.generatedAt);
  const elapsed = Math.min(1, Math.max(0, (now - start) / (end - start)));
  const daysLeft = Math.max(0, (end - now) / 86_400_000);
  const plan = m.config.monthlyCredits ?? p.planCredits;
  const ceiling = p.ceilingCredits;
  const scale = Math.max(plan, ceiling ?? 0, p.projectedCycle, p.cycleCredits) * 1.06;
  const at = (v: number) => `${Math.min(100, (100 * v) / scale)}%`;
  const usedPct = share(p.cycleCredits, plan);
  const projPct = share(p.projectedCycle, plan);
  const overPlan = p.projectedCycle > plan;
  const overCeiling = ceiling !== null && p.projectedCycle > ceiling;
  const runOut = p.projectedRunOutAt && Date.parse(p.projectedRunOutAt) < end ? p.projectedRunOutAt : null;
  const tone = overCeiling ? "bad" : overPlan ? "warn" : "ok";
  return (
    <Panel
      title="Billing cycle"
      note={
        <>
          {day(p.cycleStart)} to {day(p.cycleEnd)} UTC, {daysLeft.toFixed(1)} days left. Worked out by
          pipeline-watch {when(p.checkedAt)}
          {p.countedSince && Date.parse(p.countedSince) > start + 3_600_000
            ? `; counted since ${day(p.countedSince)}, when the meter's rows start`
            : ""}
          .
        </>
      }
      actions={
        <Tag tone={tone}>
          {overCeiling ? "⛔ Over the ceiling" : overPlan ? "⚠ Past the plan" : "✓ Inside the plan"}
        </Tag>
      }
    >
      <div className="helius-cycle">
        <div className="helius-cycle-figures">
          <div>
            <span className="eyebrow">Spent this cycle</span>
            <span className="helius-hero num">{compact(p.cycleCredits)}</span>
            <span className="muted small">
              {pct(usedPct, 1)} of the {compact(plan)} plan
            </span>
          </div>
          <div>
            <span className="eyebrow">Projected at cycle end</span>
            <span className={`helius-hero num helius-tone-${tone}`}>{compact(p.projectedCycle)}</span>
            <span className="muted small">
              {pct(projPct, 0)} of plan at the last day's {compact(p.last24h)}
            </span>
          </div>
          <div>
            <span className="eyebrow">{runOut ? "Plan runs out" : "Plan left"}</span>
            <span className={`helius-hero num${runOut ? " helius-tone-warn" : ""}`}>
              {runOut ? day(runOut) : compact(Math.max(0, plan - p.cycleCredits))}
            </span>
            <span className="muted small">
              {runOut
                ? `${until(runOut)} at this rate${ceiling ? "; overage is paid up to the ceiling" : ""}`
                : `${compact(Math.max(0, (plan - p.cycleCredits) / Math.max(daysLeft, 0.01)))} a day to land on plan`}
            </span>
          </div>
        </div>
        <div
          className="helius-meter"
          role="img"
          aria-label={`${compact(p.cycleCredits)} spent, ${compact(p.projectedCycle)} projected, plan ${compact(plan)}`}
        >
          <div className="helius-meter-track">
            <span
              className={`helius-meter-proj helius-tone-${tone}`}
              style={{ width: at(p.projectedCycle) }}
            />
            <span className="helius-meter-fill" style={{ width: at(p.cycleCredits) }} />
          </div>
          <span className="helius-meter-line" style={{ left: at(plan) } as CSSProperties}>
            <span>Plan {compact(plan)}</span>
          </span>
          {ceiling !== null && (
            <span className="helius-meter-line helius-meter-ceiling" style={{ left: at(ceiling) }}>
              <span>Ceiling {compact(ceiling)}</span>
            </span>
          )}
          <span
            className="helius-meter-today"
            style={{ left: at(plan * elapsed) }}
            title="Today's place in the cycle, on the plan's scale"
          >
            <span>Today</span>
          </span>
        </div>
        <ul className="helius-legend helius-meter-key">
          <li>
            <span className="helius-swatch helius-key-fill" aria-hidden="true" /> Spent
          </li>
          <li>
            <span className="helius-swatch helius-key-proj" aria-hidden="true" /> Projected by the cycle's end
          </li>
          <li>
            <span className="helius-key-tick" aria-hidden="true" /> Today: a straight-line pace on the plan
          </li>
        </ul>
      </div>
    </Panel>
  );
}

/** Credits per UTC hour, a row a day: when in the day the spend lands, and the days it ran away. */
function Heatmap({ m }: { m: HeliusMeter }) {
  const { days, cells } = m.heatmap;
  const max = Math.max(1, ...cells.flat().map((v) => v ?? 0));
  const [hover, setHover] = useState<{ d: number; h: number } | null>(null);
  const hv = hover ? cells[hover.d]?.[hover.h] : undefined;
  if (days.length === 0) return <p className="muted small">No Helius calls counted yet.</p>;
  return (
    <div className="helius-heat-wrap">
      <div
        className="helius-heat"
        style={{ "--cols": 24 } as CSSProperties}
        onMouseLeave={() => setHover(null)}
      >
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="helius-heat-hour">
            {h % 3 === 0 ? String(h).padStart(2, "0") : ""}
          </span>
        ))}
        {days.map((d, di) => (
          <div key={d} className="helius-heat-row">
            <span className="helius-heat-day">
              {new Date(`${d}T00:00:00Z`).toLocaleDateString([], {
                weekday: "short",
                day: "numeric",
                timeZone: "UTC",
              })}
            </span>
            {cells[di]!.map((v, h) => (
              <span
                key={h}
                className={`helius-heat-cell${v === null ? " none" : ""}${hover?.d === di && hover.h === h ? " on" : ""}`}
                style={
                  v === null
                    ? undefined
                    : ({ "--heat": `${Math.round(8 + 92 * Math.sqrt(v / max))}%` } as CSSProperties)
                }
                onMouseEnter={() => setHover({ d: di, h })}
                onClick={() => setHover({ d: di, h })}
                title={`${d} ${String(h).padStart(2, "0")}:00 UTC: ${v === null ? "not counted" : `${n(v)} credits`}`}
              />
            ))}
            <span className="helius-heat-total num">{compact(sum(cells[di]!.map((v) => v ?? 0)))}</span>
          </div>
        ))}
      </div>
      <div className="helius-heat-foot small muted">
        <span>
          {hover && hv !== undefined
            ? `${days[hover.d]} ${String(hover.h).padStart(2, "0")}:00–${String(hover.h + 1).padStart(2, "0")}:00 UTC · ${hv === null ? "not counted" : `${n(hv)} credits`}`
            : "Hover or tap an hour for its credits. Hours are UTC, as Helius bills."}
        </span>
        <span className="helius-heat-scale" aria-hidden="true">
          0 <i /> {compact(max)}
        </span>
      </div>
    </div>
  );
}

function StatusStrip({ m, onRestored }: { m: HeliusMeter; onRestored: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const restore = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await adminCall("/admin/api-usage/helius-credits-restored", "POST", {});
      setMsg("Stand-down ended in every process.");
      onRestored();
    } catch (err) {
      setMsg(`Couldn't end it: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const g = m.governor;
  const burnRatio =
    m.burn?.baselineDaily && m.burn.baselineDaily > 0 ? m.pace.last24h / m.burn.baselineDaily : null;
  return (
    <div className="helius-status">
      <div className={`helius-status-item ${m.creditsOut.active ? "bad" : "ok"}`}>
        <span className="eyebrow">Credits</span>
        <b>{m.creditsOut.active ? "⛔ Out: standing down" : "✓ Answering"}</b>
        <span className="small muted">
          {m.creditsOut.active ? (
            `Since ${formatAdminTime(m.creditsOut.since) ?? "–"}; retries ${until(m.creditsOut.until)}`
          ) : m.creditsOut.since ? (
            <>Last stand-down {when(m.creditsOut.since)}</>
          ) : (
            "No stand-down on record"
          )}
        </span>
        {m.creditsOut.active && (
          <button className="small" disabled={busy} onClick={() => void restore()}>
            {busy ? "Ending…" : "Helius topped up"}
          </button>
        )}
        {msg && <span className="small">{msg}</span>}
      </div>
      <div className={`helius-status-item ${g.level === 0 ? "ok" : g.level === 1 ? "warn" : "bad"}`}>
        <span className="eyebrow">Governor</span>
        <b>
          {g.level === 0 ? "✓" : "⚠"} Level {g.level}
        </b>
        <span className="small muted">
          {GOVERNOR_TEXT[g.level] ?? GOVERNOR_TEXT[0]}
          {!m.config.ceilingCredits
            ? " · no ceiling set, so it never sheds"
            : g.level > 0 && g.expiresAt
              ? ` · lapses ${until(g.expiresAt)} unless renewed`
              : ` · ceiling ${compact(m.config.ceilingCredits)}`}
        </span>
      </div>
      <div className={`helius-status-item ${burnRatio !== null && burnRatio >= 1.5 ? "warn" : "ok"}`}>
        <span className="eyebrow">Burn vs usual day</span>
        <b>{burnRatio === null ? "–" : `${burnRatio >= 1.5 ? "⚠ " : ""}${burnRatio.toFixed(2)}×`}</b>
        <span className="small muted">
          {m.burn?.baselineDaily
            ? `Median day ${compact(m.burn.baselineDaily)} over ${m.burn.baselineDays} days; alarm at 1.5×`
            : "Too few full days counted for a usual day"}
        </span>
      </div>
    </div>
  );
}

function TokenSageHelius() {
  const ts = usePolling<TokenSageUsage>("/admin/api-usage/tokensage?window=24h", 120_000);
  return (
    <Panel
      title="TokenSage's Helius"
      note="TokenSage's own key and meter, read from its monitor. Not in the figures above."
    >
      <Load q={ts}>
        {(t) =>
          !t.configured ? (
            <p className="small muted">
              Not connected. Set TOKENSAGE_MONITOR_KEY on the API service to show TokenSage's Helius credits
              here.
            </p>
          ) : !t.helius ? (
            <p className="small muted">
              TokenSage didn't send its Helius meter{t.error ? `: ${t.error}` : "."}
            </p>
          ) : (
            <div className="kpis">
              <Kpi
                label="Last 24h"
                value={compact(t.helius.last24h)}
                sub={`${compact(t.helius.lastHour)} last hour`}
              />
              <Kpi label="Last 7 days" value={compact(t.helius.last7d)} />
              <Kpi
                label="Its billing cycle"
                value={compact(t.helius.cycleToDate)}
                sub={`of ${compact(t.helius.planCredits)} · on pace for ${pct(t.helius.projectedPct, 0)}`}
                tone={t.helius.projectedPct >= 90 ? "warn" : undefined}
              />
            </div>
          )
        }
      </Load>
    </Panel>
  );
}

export function HeliusAdmin() {
  const [win, setWin] = useState<UsageWindow>("24h");
  const [chart, setChart] = useState<"feature" | "kind">("feature");
  const [allFeatures, setAllFeatures] = useState(false);
  const q = usePolling<HeliusMeter>(`/admin/api-usage/helius-meter?window=${win}`, 60_000);
  return (
    <div className="stack helius-page">
      <Load q={q}>
        {(m) => {
          const labels = bucketLabels(m.buckets, m.stepMs);
          const series =
            chart === "feature" ? featureSeries(m.creditsByFeature) : kindSeries(m.creditsByKind);
          const totalCredits = m.total.credits;
          const maxFeature = Math.max(0, ...m.features.map((f) => f.credits));
          const maxMethod = Math.max(0, ...m.methods.map((x) => x.credits));
          const features = allFeatures ? m.features : m.features.slice(0, 15);
          const usual = m.burn?.baselineDaily ?? null;
          const partial = m.countingSince !== null && Date.parse(m.countingSince) > Date.parse(m.since);
          return (
            <div className="stack">
              <StatusStrip m={m} onRestored={q.reload} />
              <CycleMeter m={m} />
              <div className="kpis">
                <Kpi
                  label="Last hour"
                  value={compact(m.pace.lastHour)}
                  sub={`≈ ${compact(m.pace.lastHour * 24)} a day at this rate`}
                />
                <Kpi
                  label="Last 24 hours"
                  value={compact(m.pace.last24h)}
                  sub={usual ? `usual day ${compact(usual)}` : "credits"}
                  tone={usual && m.pace.last24h >= 1.5 * usual ? "warn" : undefined}
                />
                <Kpi
                  label="7-day average"
                  value={compact(m.pace.dailyAvg7d)}
                  sub={`a day · ${compact(m.pace.last7d)} in 7 days`}
                />
                <Kpi label="30-day pace" value={compact(m.pace.projected30d)} sub="the last 24 hours × 30" />
              </div>
              <Panel
                title="Spend by day"
                note={`Every UTC day the meter still keeps (8). Today is still filling.${usual ? ` The usual day is ${compact(usual)}.` : ""}`}
              >
                {m.daily.length === 0 ? (
                  <p className="muted small">No Helius calls counted yet.</p>
                ) : (
                  <TrendChart
                    labels={m.daily.map((d) => ({
                      short: new Date(`${d.day}T00:00:00Z`).toLocaleDateString([], {
                        weekday: "short",
                        timeZone: "UTC",
                      }),
                      full: `${day(`${d.day}T00:00:00Z`)} UTC · ${n(d.calls)} calls${d.errors ? ` · ${n(d.errors)} failed` : ""}`,
                    }))}
                    series={[
                      {
                        id: "credits",
                        label: "Credits",
                        unit: "count",
                        values: m.daily.map((d) => d.credits),
                        slot: 1,
                      },
                    ]}
                    kind="bars"
                    height={180}
                    partialLast
                  />
                )}
              </Panel>
              <Panel
                title="When it's spent"
                note="Credits per UTC hour over the kept days: the stronger the blue, the more."
              >
                <Heatmap m={m} />
              </Panel>

              <div className="helius-window-bar">
                <h2>In the window</h2>
                <div className="segmented" role="tablist" aria-label="Window">
                  {WINDOWS.map((w) => (
                    <button
                      key={w.id}
                      role="tab"
                      aria-selected={win === w.id}
                      className={win === w.id ? "on" : ""}
                      onClick={() => setWin(w.id)}
                    >
                      {w.label}
                    </button>
                  ))}
                </div>
              </div>
              {partial && (
                <p className="small muted">
                  Counting started {when(m.countingSince)}, so this window is partial.
                </p>
              )}
              <div className="kpis">
                <Kpi
                  label="Credits"
                  value={compact(totalCredits)}
                  sub={`${n(m.total.calls)} calls in ${n(m.total.requests)} requests`}
                />
                <Kpi
                  label="Credits a call"
                  value={m.total.calls > 0 ? (totalCredits / m.total.calls).toFixed(2) : "–"}
                  sub="blended over every method"
                />
                <Kpi
                  label="Failed"
                  value={m.total.calls > 0 ? pct(share(m.total.errors, m.total.calls), 2) : "–"}
                  sub={`${n(m.total.errors)} calls · ${n(m.total.rateLimited)} rate-limited (429)`}
                  tone={m.total.calls > 0 && m.total.errors / m.total.calls >= 0.02 ? "warn" : undefined}
                />
                <Kpi
                  label="Avg request"
                  value={ms(m.total.avgMs)}
                  sub={`${m.methods.length} methods · ${m.features.length} features`}
                />
              </div>
              <Panel
                title={chart === "feature" ? "Credits by feature" : "Credits by kind of call"}
                note="Stacked per bar; the last bar is still filling. Hover or tap a bar for its numbers."
                actions={
                  <div className="segmented small" role="tablist" aria-label="Split by">
                    <button
                      role="tab"
                      aria-selected={chart === "feature"}
                      className={chart === "feature" ? "on" : ""}
                      onClick={() => setChart("feature")}
                    >
                      Feature
                    </button>
                    <button
                      role="tab"
                      aria-selected={chart === "kind"}
                      className={chart === "kind" ? "on" : ""}
                      onClick={() => setChart("kind")}
                    >
                      Kind
                    </button>
                  </div>
                }
              >
                {series.length === 0 ? (
                  <p className="muted small">No Helius credits in this window.</p>
                ) : (
                  <TrendChart labels={labels} series={series} kind="stacked" partialLast />
                )}
              </Panel>
              <div className="helius-two">
                <Panel title="By kind of call" note="How Helius prices them. Hover a name for its price.">
                  <SplitBar
                    label="Credits by kind of call"
                    parts={KIND_ORDER.map((k) => ({
                      id: k,
                      label: KIND[k].label,
                      slot: KIND[k].slot,
                      note: KIND[k].note,
                      value: m.kinds.find((x) => x.kind === k)?.credits ?? 0,
                    }))}
                  />
                </Panel>
                <Panel title="By governor tier" note="What the governor sheds first when the cycle runs hot.">
                  <SplitBar
                    label="Credits by governor tier"
                    parts={TIER_ORDER.map((t) => ({
                      id: t,
                      label: TIER[t].label,
                      slot: TIER[t].slot,
                      note: TIER[t].note,
                      value: m.tiers.find((x) => x.tier === t)?.credits ?? 0,
                    }))}
                  />
                </Panel>
              </div>
              <Panel
                title="By feature"
                note="The job that made the call, and for the scan its stage; API routes count under the route. Costliest first, with each one's top methods."
                actions={
                  m.features.length > 15 ? (
                    <button className="small" onClick={() => setAllFeatures((v) => !v)}>
                      {allFeatures ? "Top 15" : `All ${m.features.length}`}
                    </button>
                  ) : undefined
                }
              >
                <Table
                  head={["Feature", "Tier", "Credits", "Share", "Calls", "Per call", "Failed"]}
                  rows={features.map((f) => [
                    <div className="helius-feature">
                      <code>{featureName(f.feature)}</code>
                      <span className="small muted">
                        {f.methods.map((x) => `${x.method} ${compact(x.credits)}`).join(" · ")}
                      </span>
                    </div>,
                    <span className="helius-tier">
                      <Swatch slot={TIER[f.tier].slot} />
                      {TIER[f.tier].label}
                    </span>,
                    <b className="num">{n(f.credits)}</b>,
                    <span className="helius-share-cell">
                      <ShareBar value={f.credits} max={maxFeature} />
                      <span className="num small muted">{pct(share(f.credits, totalCredits), 1)}</span>
                    </span>,
                    n(f.calls),
                    f.calls > 0 ? (f.credits / f.calls).toFixed(1) : "–",
                    f.errors === 0 ? (
                      "0"
                    ) : (
                      <Tag tone={f.errors / Math.max(1, f.calls) >= 0.05 ? "bad" : "warn"}>{n(f.errors)}</Tag>
                    ),
                  ])}
                  empty="No Helius calls in this window."
                />
              </Panel>
              <Panel
                title="By method"
                note="The RPC method, REST route or websocket. Per call is the price the meter charged; streams bill by bytes."
              >
                <Table
                  head={["Method", "Kind", "Credits", "Share", "Calls", "Per call", "Failed", "Avg request"]}
                  rows={m.methods.map((x) => [
                    <code>{x.method}</code>,
                    <span className="helius-tier">
                      <Swatch slot={KIND[x.kind].slot} />
                      {KIND[x.kind].label}
                    </span>,
                    <b className="num">{n(x.credits)}</b>,
                    <span className="helius-share-cell">
                      <ShareBar value={x.credits} max={maxMethod} />
                      <span className="num small muted">{pct(share(x.credits, totalCredits), 1)}</span>
                    </span>,
                    n(x.calls),
                    x.unitCredits === null ? <span className="faint">bytes</span> : x.unitCredits,
                    x.errors === 0 ? (
                      "0"
                    ) : (
                      <Tag tone={x.errors / Math.max(1, x.calls) >= 0.05 ? "bad" : "warn"}>
                        {n(x.errors)}
                        {x.rateLimited > 0 ? ` (${n(x.rateLimited)} 429)` : ""}
                      </Tag>
                    ),
                    ms(x.avgMs),
                  ])}
                  empty="No Helius calls in this window."
                />
              </Panel>
              {m.processes.length > 0 && (
                <Panel title="By service">
                  <SplitBar
                    label="Credits by service"
                    parts={[...m.processes]
                      .sort((a, b) => a.process.localeCompare(b.process))
                      .slice(0, 5)
                      .map((p, i) => ({
                        id: p.process,
                        label: `${p.process} · ${compact(p.calls)} calls`,
                        // By name, so a service keeps its colour whichever spends most.
                        slot: i + 1,
                        value: p.credits,
                      }))}
                  />
                </Panel>
              )}
              <p className="small muted">
                Credits are the meter's estimates from Helius's per-method prices; the Helius dashboard has
                the billed figure. Updated {when(m.generatedAt)}.
              </p>
            </div>
          );
        }}
      </Load>
      <TokenSageHelius />
    </div>
  );
}
