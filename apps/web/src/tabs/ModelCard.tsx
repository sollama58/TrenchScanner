import type { CSSProperties } from "react";
import type { KolTypical, Leaderboard, LeaderboardEntry, ModelWeights } from "../api";
import { CloseIcon } from "../components/Icons";
import { ModelCharacter } from "../components/ModelCharacter";
import { pct, signedPct } from "../format";
import { modelColor } from "../modelColor";
import { styleOf } from "../modelStyle";
import { windowLong } from "./modelShared";
import {
  TRADING_MODELS_HREF,
  TRADING_MODELS_TITLE,
  TradingModelsGlyph,
  stackProfit,
  stackProfitNote,
} from "../tradingProfit";

/**
 * The top of a model's window, as a player card (user decision 2026-12-08, design H): its animated
 * character, style and how it trades on the left; a one-line verdict, four dials and the bigger-run
 * rates on the right, then the model against the average KOL over the same window (user ask
 * 2026-12-09). Everything else about the model sits below it under "Under the hood"
 * (ModelDetail.tsx).
 */

/** The model's record in one plain sentence, from its live figures over the window. */
export function verdictOf(
  e: Pick<LeaderboardEntry, "composite" | "liveCatch" | "vsMarket">,
  days: number,
): string {
  const live = e.composite.live;
  if (live.graded === 0) return `No graded alerts yet in the last ${windowLong(days)}.`;
  const parts: string[] = [];
  const caught = e.liveCatch?.pct ?? null;
  if (caught !== null) parts.push(`Catches ${Math.round(caught)}% of the runners`);
  const lift = e.vsMarket?.lift ?? null;
  if (lift !== null) {
    parts.push(
      lift >= 1.1
        ? `hits 2x ${lift.toFixed(1)} times as often as the market`
        : lift <= 0.9
          ? "hits 2x less often than the market"
          : "hits 2x about as often as the market",
    );
  } else if (live.winRatePct !== null) {
    parts.push(`hits 2x on ${pct(live.winRatePct)} of its alerts`);
  }
  let text = parts.length > 0 ? parts.join(" and ") : `${live.graded.toLocaleString()} graded alerts`;
  // Profit on the trading models (tradingProfit.ts), a trade of the alerts the entry model bought.
  const ret = live.avgStackReturnPct ?? null;
  if (ret !== null) {
    text +=
      ret >= 0
        ? `, and its trades make ${pct(ret)} on average`
        : `, but its trades lose ${pct(-ret)} on average`;
  }
  text = text.charAt(0).toUpperCase() + text.slice(1);
  return `${text}.`;
}

interface Dial {
  label: string;
  value: string;
  sub: string;
  /** The label links here (Profit: the Trading Models page). */
  href?: string;
  /** How full the ring is, 0 to 1. */
  fill: number;
  tone: "rate" | "catch" | "gain" | "loss";
}

/** The four dials: 2x rate and catches against their goals, the lift over the market, and profit. */
export function dialsOf(e: LeaderboardEntry, board: Leaderboard): Dial[] {
  const live = e.composite.live;
  const goal2x = board.targets.hitRate2xPct;
  const catchGoal = board.scoring.catchTargetPct ?? 75;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const lift = e.vsMarket?.lift ?? null;
  const market = e.vsMarket?.marketRatePct ?? null;
  const stack = stackProfit(live);
  const ret = stack.value;
  const c = e.liveCatch;
  return [
    {
      label: "2x hit rate",
      value: pct(live.winRatePct, 1),
      sub: `goal ${goal2x}%${market !== null ? ` · market ${pct(market, 1)}` : ""}`,
      fill: clamp((live.winRatePct ?? 0) / goal2x),
      tone: "rate",
    },
    {
      label: "Catches",
      value: pct(c?.pct ?? null, 1),
      sub: c ? `${c.caught.toLocaleString()} of ${c.runners.toLocaleString()} runners` : `goal ${catchGoal}%`,
      fill: clamp((c?.pct ?? 0) / catchGoal),
      tone: "catch",
    },
    {
      label: "vs market",
      value: lift === null ? "–" : `${lift.toFixed(2)}x`,
      sub: "2x hits against a random pick",
      // A lift of 2 (twice the market) fills the ring.
      fill: clamp((lift ?? 0) / 2),
      tone: lift !== null && lift < 1 ? "loss" : "gain",
    },
    {
      label: "Profit",
      value: signedPct(ret, 1),
      sub: `a trade on Entry + Exit · ${stackProfitNote(stack)}`,
      href: TRADING_MODELS_HREF,
      // 50% either way fills the ring.
      fill: clamp(Math.abs(ret ?? 0) / 50),
      tone: ret !== null && ret < 0 ? "loss" : "gain",
    },
  ];
}

/** One line of the KOL comparison: the model's figure, the average KOL's, and the gap in points. */
export interface KolCompareRow {
  label: string;
  model: number | null;
  kol: number | null;
  /** model - kol, in percentage points; null when either side has none. */
  gap: number | null;
}

/**
 * The model's 2x, 4x and 10x rates and return per alert beside the average KOL's over the same
 * window. The mean KOL, as the Models tab's head to head shows it (apps/api modelsVsKols.ts).
 */
export function kolCompareRows(e: LeaderboardEntry, kol: KolTypical): KolCompareRow[] {
  const live = e.composite.live;
  const rows: [string, number | null, number | null][] = [
    ["2x in 15 min", live.winRatePct, kol.mean.r2x],
    ["4x in 30 min", live.goalRatePct, kol.mean.r4x],
    ["10x in an hour", live.tenXRatePct ?? null, kol.mean.r10x],
    ["Return per alert", live.avgSimReturnPct ?? null, kol.mean.ret ?? null],
  ];
  return rows.map(([label, model, k]) => ({
    label,
    model,
    kol: k,
    gap: model === null || k === null ? null : Math.round((model - k) * 10) / 10,
  }));
}

export function PlayerCard({
  entry: e,
  board,
  kol,
  weights,
  days,
  guest,
  mine,
  busy,
  onlyOne,
  error,
  onToggle,
  onClose,
}: {
  entry: LeaderboardEntry;
  board: Leaderboard;
  /** The average KOL over the same window; null while it loads or when the API has none for it. */
  kol: KolTypical | null;
  weights: ModelWeights | null;
  days: number;
  guest: boolean;
  mine: boolean;
  busy: boolean;
  onlyOne: boolean;
  error: string | null;
  onToggle: () => void;
  onClose: () => void;
}) {
  const style = styleOf(e.profile);
  const live = e.composite.live;
  const p = e.profile;
  const callsPct = weights?.cutoff.callsTopPct || p?.aimsToCallPct || null;
  const how: [string, string][] = [];
  if (p) {
    how.push(["Aims for", p.goalText], ["Looks at", p.reads], ["Decides", p.decides]);
  }
  if (callsPct) how.push(["Alerts on", `About ${Math.round(callsPct)} of every 100 chances`]);
  const C = 2 * Math.PI * 42;
  const day = e.last24h;
  const perHour = weights?.callsPerHour24h ?? null;
  return (
    <section className="pc" aria-labelledby="model-detail-title">
      <div className="pc-bar">
        <span className="pc-tags">
          <span className="pc-rank">
            #{e.rank} of {board.entries.length}
          </span>
          <span className="muted small">Live, last {windowLong(days)}</span>
          {e.status !== "calling" && (
            <span className="badge">{e.status === "silent" ? "not alerting now" : "not trained yet"}</span>
          )}
          {e.composite.warmingUp && <span className="badge">warming up</span>}
        </span>
        <button className="ghost icon-btn" onClick={onClose} aria-label="Close">
          <CloseIcon size={16} />
        </button>
      </div>
      <div className="pc-main">
        <div className="pc-who">
          <ModelCharacter kind={style.kind} name={e.name} size={190} />
          <h2 id="model-detail-title">{e.name}</h2>
          <span className="pc-style" style={{ color: modelColor(e.name) } as CSSProperties}>
            {style.name}
          </span>
          <p className="muted small">{e.summary ?? e.description}</p>
          {how.length > 0 && (
            <dl className="pc-how">
              {how.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {!guest && (
            <button
              type="button"
              className={`pc-team${mine ? " on" : ""}`}
              aria-pressed={mine}
              disabled={busy || onlyOne}
              title={onlyOne ? "Your team needs at least one model" : undefined}
              onClick={onToggle}
            >
              {mine ? "✓ On your team" : "Add to team"}
            </button>
          )}
          {error && <p className="error small">Couldn&apos;t change your team: {error}</p>}
        </div>
        <div className="pc-stats">
          <div>
            <span className="pc-kicker">The short version</span>
            <h3 className="pc-verdict">{verdictOf(e, days)}</h3>
          </div>
          <div className="pc-dials">
            {dialsOf(e, board).map((d) => (
              <div className={`pc-dial t-${d.tone}`} key={d.label}>
                <span className="pc-ring">
                  <svg viewBox="0 0 100 100" aria-hidden>
                    <circle className="pc-ring-track" cx="50" cy="50" r="42" />
                    {d.fill > 0 && (
                      <circle
                        className="pc-ring-fill"
                        cx="50"
                        cy="50"
                        r="42"
                        strokeDasharray={`${d.fill * C} ${C}`}
                      />
                    )}
                  </svg>
                  <span className="pc-ring-value num">{d.value}</span>
                </span>
                {d.href ? (
                  <a className="trm-link" href={d.href} title={TRADING_MODELS_TITLE}>
                    <strong>{d.label}</strong>
                    <span className="trm-chip compact" aria-hidden>
                      <TradingModelsGlyph />
                    </span>
                  </a>
                ) : (
                  <strong>{d.label}</strong>
                )}
                <span className="muted small">{d.sub}</span>
              </div>
            ))}
          </div>
          <div className="pc-runs">
            <div className="tb-row">
              <strong>Bigger runs</strong>
              <span className="muted small">share of its alerts</span>
            </div>
            <RunBar
              label="4x in 30 min"
              value={live.goalRatePct}
              goal={board.targets.hitRate4xPct}
              tone="r4"
            />
            <RunBar
              label="10x in an hour"
              value={live.tenXRatePct ?? null}
              goal={board.scoring.tenXTargetPct ?? 25}
              tone="r10"
            />
          </div>
          {kol && <KolCompare entry={e} kol={kol} days={days} />}
          <div className="pc-chips">
            {day && day.graded > 0 && (
              <span>
                Last 24h: 2x on <b className="num">{pct(day.hitRate2xPct, 1)}</b>
                {day.avgReturnPct !== null && (
                  <>
                    {" · "}
                    <b className={`num ${day.avgReturnPct < 0 ? "tone-loss" : "tone-gain"}`}>
                      {signedPct(day.avgReturnPct, 1)}
                    </b>{" "}
                    per alert
                  </>
                )}
              </span>
            )}
            {perHour !== null && perHour > 0 && (
              <span>About {perHour < 10 ? perHour.toFixed(1) : Math.round(perHour)} alerts an hour</span>
            )}
            <span>{live.graded.toLocaleString()} graded alerts</span>
          </div>
        </div>
      </div>
    </section>
  );
}

/** A bigger-run rate as a bar scaled to its goal, with the goal marked. */
function RunBar({
  label,
  value,
  goal,
  tone,
}: {
  label: string;
  value: number | null;
  goal: number;
  tone: string;
}) {
  // The track spans 1.2x the goal, so the goal mark sits inside it.
  const span = goal * 1.2;
  return (
    <div className="pc-run">
      <span className="muted small">{label}</span>
      <span className="tb-bar" aria-hidden>
        <span
          className={`tb-bar-fill pc-${tone}`}
          style={{ left: 0, width: `${Math.min(100, ((value ?? 0) / span) * 100)}%` }}
        />
        <span className="tb-bar-goal" style={{ left: `${(goal / span) * 100}%` }} />
      </span>
      <span className="num">{pct(value, 1)}</span>
      <span className="muted small pc-goal">goal {goal}%</span>
    </div>
  );
}

/** The model against the average KOL over the same window: each figure, the KOL's, and the gap. */
function KolCompare({ entry, kol, days }: { entry: LeaderboardEntry; kol: KolTypical; days: number }) {
  const gapText = (g: number) => `${g > 0 ? "+" : g < 0 ? "−" : "±"}${Math.abs(g).toFixed(1)} pts`;
  return (
    <div className="pc-runs pc-kol">
      <div className="tb-row">
        <strong>vs the average KOL</strong>
        <span className="muted small">last {windowLong(days)}</span>
      </div>
      {kol.kols === 0 ? (
        <p className="muted small">
          Not enough KOL picks in the last {windowLong(days)} yet: a KOL counts once it has {kol.minPicks}{" "}
          graded picks in the window.
        </p>
      ) : (
        <>
          <div className="pc-kol-row pc-kol-head muted small" aria-hidden>
            <span />
            <span>This model</span>
            <span>Avg KOL</span>
            <span>Edge</span>
          </div>
          {kolCompareRows(entry, kol).map((r) => (
            <div className="pc-kol-row" key={r.label}>
              <span className="muted small">{r.label}</span>
              <span className="num">{signedOrPct(r.label, r.model)}</span>
              <span className="num">{signedOrPct(r.label, r.kol)}</span>
              <span
                className={`num ${r.gap === null ? "" : r.gap < 0 ? "tone-loss" : r.gap > 0 ? "tone-gain" : ""}`}
              >
                {r.gap === null ? "–" : gapText(r.gap)}
              </span>
            </div>
          ))}
          <p className="muted small pc-kol-note">
            The mean of {kol.kols.toLocaleString()} KOL{kol.kols === 1 ? "" : "s"} with at least{" "}
            {kol.minPicks} graded picks ({kol.picks.toLocaleString()} in all). A KOL&apos;s pick is a coin it
            bought before our clock started on it, graded and traded the same way as this model&apos;s alerts.
          </p>
        </>
      )}
    </div>
  );
}

/** A return reads signed, a rate plain. */
const signedOrPct = (label: string, v: number | null) =>
  label.startsWith("Return") ? signedPct(v, 1) : pct(v, 1);
