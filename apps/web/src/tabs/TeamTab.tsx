import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { GradedRates, Leaderboard, LeaderboardEntry, ModelInsights } from "../api";
import { AsOf } from "../components/AsOf";
import { coverageView, mixRates, type MixRate } from "../components/CoverageMeter";
import { ModelBadge } from "../components/ModelBadge";
import { PixelBot } from "../components/PixelBot";
import { saveFeedSettings, toggledModels } from "../components/ModelPicker";
import { Skeleton } from "../components/Skeleton";
import { pct, signedPct } from "../format";
import { useNow, usePolling } from "../hooks";
import { modelColor, modelHue } from "../modelColor";
import { STYLES, styleOf, type StyleKind, type TradingStyle } from "../modelStyle";
import { GUEST_DELAY_MINUTES } from "../session";
import { ModelDetailModal } from "./ModelDetail";
import { BOARD_DAYS, PAGE_DAYS, windowLong } from "./modelShared";
import { exitProfit, exitProfitNote } from "../tradingProfit";
import { BrowsePerformance, type PerfVariant } from "./BrowsePerformance";

/**
 * The Models tab as a team builder (user decision 2026-12-08, design E of two rounds of mockups):
 * the reader picks the models for their feed (as many as they like: user ask 2026-12-08). The team
 * stands on a stage, its characters bobbing, beside a ring of the share of the window's runners it
 * would have caught and its pooled 2x / 4x / 10x rates and profit (user pick 2026-12-08, "Squad
 * stage", to make the team box smaller); the top three stand on a podium; and every model sits
 * under its trading style in a rail of styles with compact cards (user pick 2026-12-08, "Style
 * rail", a more efficient list). The page it replaced, with the leaderboard chart, KOL rates, the
 * week and the winners, lives on in Admin as "Models page (old)" (ModelsClassic).
 */

/** A model's live record, in the figures a card shows. */
export function cardFigures(e: LeaderboardEntry) {
  const live = e.composite.live;
  return {
    r2: live.winRatePct,
    r4: live.goalRatePct,
    r10: live.tenXRatePct ?? null,
    catches: e.liveCatch?.pct ?? null,
    // Profit on the exit model, per alert (tradingProfit.ts; display only, ranking stays on the ladder).
    ret: live.avgExitReturnPct ?? null,
    exit: exitProfit(live),
    graded: live.graded,
  };
}

/**
 * A cast this size gets bots this big (px), so a big team still fits the stage. The bots stand
 * free on the stage, with no tile behind them (user ask 2026-12-08: "float on its own and be larger").
 */
export function castSize(n: number): number {
  return n <= 5 ? 112 : n <= 8 ? 96 : 76;
}

type Figures = ReturnType<typeof cardFigures>;

/** The best of each rate on the board: a style card's meters are scaled to it. */
export function meterScale(entries: readonly LeaderboardEntry[]) {
  const top = (pick: (f: Figures) => number | null) =>
    Math.max(1, ...entries.map((e) => pick(cardFigures(e)) ?? 0));
  return {
    r2: top((f) => f.r2),
    r4: top((f) => f.r4),
    r10: top((f) => f.r10),
    catches: top((f) => f.catches),
  };
}

/** A style card's four meters: 2x, 4x, 10x and catch, each filled against the board's best. */
export function metersOf(f: Figures, scale: ReturnType<typeof meterScale>) {
  const fill = (v: number | null, max: number) => Math.min(100, Math.max(0, ((v ?? 0) / max) * 100));
  return [
    { id: "r2", label: "2x", value: pct(f.r2, 1), fill: fill(f.r2, scale.r2) },
    { id: "r4", label: "4x", value: pct(f.r4, 1), fill: fill(f.r4, scale.r4) },
    { id: "r10", label: "10x", value: pct(f.r10, 1), fill: fill(f.r10, scale.r10) },
    { id: "catch", label: "Catch", value: pct(f.catches, 0), fill: fill(f.catches, scale.catches) },
  ];
}

/** The podium: the board's order (vs market) among models with a seasoned, scored record. */
export function topPicks(entries: readonly LeaderboardEntry[], n = 3): LeaderboardEntry[] {
  return entries
    .filter((e) => e.composite.score !== null && !e.composite.warmingUp && e.composite.live.graded > 0)
    .slice(0, n);
}

/** Every style that has a model, with its models in board order. */
export function shelvesOf(
  entries: readonly LeaderboardEntry[],
): { style: TradingStyle; items: LeaderboardEntry[] }[] {
  return STYLES.map((style) => ({
    style,
    items: entries.filter((e) => styleOf(e.profile).kind === style.kind),
  })).filter((s) => s.items.length > 0);
}

export function ModelTab({ guest = false }: { guest?: boolean }) {
  const now = useNow(60_000);
  const days = BOARD_DAYS;
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [rail, setRail] = useState<StyleKind | null>(null);
  // Mockup switch (2026-12-13): ?perf=a|b|c|d opens Browse by performance in that design.
  const perfVariant = (new URLSearchParams(window.location.search).get("perf") ?? "a") as PerfVariant;
  const [browse, setBrowse] = useState<"style" | "perf">(
    new URLSearchParams(window.location.search).has("perf") ? "perf" : "style",
  );
  const api = guest ? "/guest" : "/curated";
  const board = usePolling<Leaderboard>(`${api}/models?days=${days}`, 120_000, String(pick));
  // Only the model window reads it (the random-pick baseline and the training runs).
  const insights = usePolling<ModelInsights>(`${api}/insights?days=${PAGE_DAYS}`, 120_000);
  // The phone's team bar shows only once the team panel has scrolled out of view.
  const hero = useRef<HTMLElement>(null);
  const [heroGone, setHeroGone] = useState(false);
  const hasBoard = board.data !== null;
  useEffect(() => {
    const el = hero.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver(([e]) => setHeroGone(!!e && !e.isIntersecting));
    seen.observe(el);
    return () => seen.disconnect();
  }, [hasBoard]);

  if (board.error && !board.data)
    return <p className="error">Couldn't load model data: {board.error.message}</p>;
  if (!board.data)
    return (
      <div className="stack">
        <div className="panel">
          <Skeleton lines={6} height={18} />
        </div>
        <div className="panel">
          <Skeleton lines={8} />
        </div>
      </div>
    );

  const lb = board.data;
  const byId = new Map(lb.entries.map((e) => [e.id, e]));
  const team = lb.selectedModels.map((id) => byId.get(id)).filter((e): e is LeaderboardEntry => !!e);
  const onTeam = new Set(lb.selectedModels);
  const cov = coverageView(lb);
  const adds = new Map((lb.coverage?.additions ?? []).map((a) => [a.id, a]));

  const save = async (models: string[] | null) => {
    if (guest || busy) return;
    setBusy(true);
    setSaveError(null);
    try {
      await saveFeedSettings({ models });
      setPick((n) => n + 1);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Couldn't save your team");
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: string) => {
    // An empty list means "follow the default" to the API: the last model stays until another joins.
    if (onTeam.has(id) && team.length === 1) return;
    void save(toggledModels(lb, id));
  };
  const button = (e: LeaderboardEntry) =>
    guest ? null : (
      <button
        type="button"
        className={`tb-add${onTeam.has(e.id) ? " on" : ""}`}
        aria-pressed={onTeam.has(e.id)}
        disabled={busy || (onTeam.has(e.id) && team.length === 1)}
        onClick={() => toggle(e.id)}
      >
        {onTeam.has(e.id) ? "On your team" : "Add to team"}
      </button>
    );
  const openDetail = (id: string) => setDetail(id);
  const best = cov?.best && !guest ? cov.best : null;
  const bestEntry = best ? byId.get(best.id) : undefined;
  const shelves = shelvesOf(lb.entries);
  // The rail opens on the style with the most models (the fullest pane) until the reader picks one.
  const shelf =
    shelves.find((s) => s.style.kind === rail) ??
    shelves.reduce<(typeof shelves)[number] | undefined>(
      (a, s) => (!a || s.items.length > a.items.length ? s : a),
      undefined,
    );
  const scale = meterScale(lb.entries);
  const base: GradedRates | null =
    lb.baseline ?? insights.data?.samples.byKind.find((k) => k.kind === "event") ?? null;

  return (
    <div className="tb stack">
      <header className="tb-head">
        <div>
          <h2 className="tb-title">Build your team</h2>
          <p className="muted">
            {guest
              ? `As a guest you see the default team's alerts, ${GUEST_DELAY_MINUTES} minutes late. Connect a wallet to pick your own.`
              : `Pick as many models as you like. Your feed shows their alerts, and the gauge shows how many of the tokens that doubled your team would have caught.`}
          </p>
          <p className={board.stale ? "stale small" : "small"}>
            <AsOf computedAt={lb.computedAt} now={now} />
          </p>
        </div>
        <p className="tb-window" title="Every figure on this page is over the same window">
          <span className="tb-window-dot" aria-hidden />
          Stats averaged from the last {windowLong(days)}
        </p>
      </header>

      <section className="tb-hero" aria-label="Your team" ref={hero}>
        <div className="tb-stage">
          <div className="tb-row">
            <h3>
              {guest ? "The default team" : "Your team"}{" "}
              <span className="muted small">
                ·{" "}
                {lb.followsDefault || lb.followBest
                  ? "the top picks, updated automatically"
                  : `${team.length} picked`}
              </span>
            </h3>
            {!guest && !(lb.followsDefault || lb.followBest) && (
              <button type="button" className="link small" disabled={busy} onClick={() => void save(null)}>
                Go back to the top picks
              </button>
            )}
          </div>
          <div className="tb-cast" style={{ "--bs": `${castSize(team.length)}px` } as CSSProperties}>
            {team.map((e, i) => {
              const f = cardFigures(e);
              const style = styleOf(e.profile);
              return (
                <div className="tb-actor" key={e.id}>
                  {!guest && (
                    <button
                      type="button"
                      className="tb-x"
                      aria-label={`Remove ${e.name} from your team`}
                      disabled={busy || team.length === 1}
                      onClick={() => toggle(e.id)}
                    >
                      <svg viewBox="0 0 10 10" aria-hidden>
                        <path
                          d="M2 2l6 6M8 2l-6 6"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  )}
                  <button
                    type="button"
                    className="tb-who col"
                    title={`2x ${pct(f.r2, 1)} · ${signedPct(f.ret, 1)} per alert`}
                    onClick={() => openDetail(e.id)}
                  >
                    <span
                      className="tb-bob"
                      style={
                        { animationDelay: `${(i * 0.37) % 2.2}s`, "--h": modelHue(e.name) } as CSSProperties
                      }
                    >
                      <span className="tb-sprite">
                        <PixelBot kind={style.kind} name={e.name} />
                      </span>
                    </span>
                    <span className="tb-floor" aria-hidden />
                    <strong>{e.name}</strong>
                    <span className="tb-style" style={{ color: modelColor(e.name) }}>
                      {style.name}
                    </span>
                  </button>
                </div>
              );
            })}
            {!guest && (
              // A button, not a #link: the hash is the app's tab route.
              <button
                type="button"
                className="tb-actor tb-join"
                onClick={() => document.getElementById("tb-styles")?.scrollIntoView({ behavior: "smooth" })}
              >
                <span className="tb-join-tile" aria-hidden>
                  +
                </span>
                <span className="small muted">Add a model</span>
              </button>
            )}
          </div>
        </div>
        <TeamGauge board={lb} days={days} />
      </section>
      {best && bestEntry && (
        <div className="tb-next">
          <ModelBadge kind={styleOf(bestEntry.profile).kind} name={bestEntry.name} size={36} />
          <span>
            <span className="tb-next-label">Best next pick:</span> <strong>{best.name}</strong>{" "}
            <span className="muted">
              adds {best.adds.toLocaleString()} runner{best.adds === 1 ? "" : "s"}
              {best.winRatePct !== null ? `, hits 2x on ${pct(best.winRatePct)}` : ""}
              {bestEntry.composite.live.avgExitReturnPct != null
                ? `, ${signedPct(bestEntry.composite.live.avgExitReturnPct)} per alert`
                : ""}
            </span>
          </span>
          <button type="button" disabled={busy} onClick={() => toggle(best.id)}>
            Add
          </button>
        </div>
      )}
      {saveError && <p className="error small">{saveError}</p>}
      {!lb.showModelAlerts && !guest && (
        <p className="small muted">
          Model alerts are switched off in Settings, so your feed doesn't show them.
        </p>
      )}

      <section aria-label="Top picks">
        <h3 className="tb-h">Top picks, last {windowLong(days)}</h3>
        <div className="tb-podium">
          {topPicks(lb.entries).map((e, i) => {
            const f = cardFigures(e);
            const style = styleOf(e.profile);
            return (
              <article className={`tb-top p${i + 1}${onTeam.has(e.id) ? " on" : ""}`} key={e.id}>
                <span className="tb-medal">#{i + 1}</span>
                <button type="button" className="tb-who row" onClick={() => openDetail(e.id)}>
                  <ModelBadge kind={style.kind} name={e.name} size={i === 0 ? 92 : 76} />
                  <span className="tb-names">
                    <strong>{e.name}</strong>
                    <span className="tb-style" style={{ color: modelColor(e.name) }}>
                      {style.name}
                    </span>
                    <span className="small muted">{style.blurb}</span>
                  </span>
                </button>
                <dl className="tb-figs">
                  <div>
                    <dt>2x hit</dt>
                    <dd className="num">{pct(f.r2, 1)}</dd>
                  </div>
                  <div>
                    <dt>Catches</dt>
                    <dd className="num">{pct(f.catches, 1)}</dd>
                  </div>
                  <div>
                    <dt>Profit</dt>
                    <dd className="num" title={exitProfitNote(f.exit)}>
                      <Profit value={f.ret} />
                    </dd>
                  </div>
                </dl>
                {button(e)}
              </article>
            );
          })}
        </div>
      </section>

      {shelf && (
        <section aria-label="Models by style" className="tb-shelves" id="tb-styles">
          <div className="tb-row">
            <div className="bp-switch" role="tablist" aria-label="Browse models">
              <h3 className="tb-h">Browse by</h3>
              <button
                type="button"
                role="tab"
                aria-selected={browse === "style"}
                className={browse === "style" ? "on" : ""}
                onClick={() => setBrowse("style")}
              >
                Style
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={browse === "perf"}
                className={browse === "perf" ? "on" : ""}
                onClick={() => setBrowse("perf")}
              >
                Performance
              </button>
            </div>
            <span className="muted small">
              {browse === "style" ? `${shelves.length} styles · ` : ""}
              {lb.entries.length} models
            </span>
          </div>
          {browse === "perf" ? (
            <BrowsePerformance
              entries={lb.entries}
              variant={perfVariant}
              onTeam={onTeam}
              guest={guest}
              busy={busy}
              teamSize={team.length}
              toggle={toggle}
              openDetail={openDetail}
            />
          ) : (
            <div className="tb-browse">
              <nav className="tb-rail" aria-label="Trading styles">
                {shelves.map(({ style, items }) => {
                  const picked = items.filter((e) => onTeam.has(e.id)).length;
                  const best2 = Math.max(...items.map((e) => cardFigures(e).r2 ?? 0));
                  return (
                    <button
                      type="button"
                      key={style.kind}
                      className={`tb-rail-item${style.kind === shelf.style.kind ? " on" : ""}`}
                      aria-pressed={style.kind === shelf.style.kind}
                      onClick={() => setRail(style.kind)}
                    >
                      <ModelBadge kind={style.kind} name={items[0]!.name} size={30} />
                      <span className="tb-names">
                        <strong>{style.name}</strong>
                        <span className="small muted">
                          {items.length} model{items.length === 1 ? "" : "s"}
                          {picked > 0 ? ` · ${picked} on team` : ""}
                        </span>
                      </span>
                      <span className="tb-rail-best num">{pct(best2, 1)}</span>
                    </button>
                  );
                })}
              </nav>
              <div className="tb-pane">
                <header className="tb-pane-head">
                  <ModelBadge kind={shelf.style.kind} name={shelf.items[0]!.name} size={52} />
                  <span className="tb-names">
                    <strong>{shelf.style.name}</strong>
                    <span className="small muted">{shelf.style.blurb}</span>
                  </span>
                  <span className="small muted">
                    {shelf.items.length} model{shelf.items.length === 1 ? "" : "s"}
                  </span>
                </header>
                <div className="tb-cards">
                  {shelf.items.map((e) => {
                    const add = adds.get(e.id);
                    const on = onTeam.has(e.id);
                    const f = cardFigures(e);
                    return (
                      <article className={`tb-card${on ? " on" : ""}`} key={e.id}>
                        <div className="tb-card-top">
                          <button type="button" className="tb-who row" onClick={() => openDetail(e.id)}>
                            <ModelBadge kind={shelf.style.kind} name={e.name} size={40} />
                            <span className="tb-names">
                              <strong>{e.name}</strong>
                              <span className="tb-rank num">
                                #{e.rank} overall{e.composite.warmingUp ? " · warming up" : ""}
                              </span>
                            </span>
                          </button>
                          {!guest && (
                            <button
                              type="button"
                              className={`tb-pill${on ? " on" : ""}`}
                              aria-pressed={on}
                              aria-label={
                                on ? `Remove ${e.name} from your team` : `Add ${e.name} to your team`
                              }
                              disabled={busy || (on && team.length === 1)}
                              onClick={() => toggle(e.id)}
                            >
                              {on ? "✓ On team" : "+ Add"}
                            </button>
                          )}
                        </div>
                        <div className="tb-meters" title={`${f.graded.toLocaleString()} graded alerts`}>
                          {metersOf(f, scale).map((m) => (
                            <span className={`tb-meter m-${m.id}`} key={m.id}>
                              <i>{m.label}</i>
                              <b className="num">{m.value}</b>
                              <span className="tb-meter-bar" aria-hidden>
                                <span style={{ width: `${m.fill}%` }} />
                              </span>
                            </span>
                          ))}
                        </div>
                        <div className="tb-card-foot small">
                          <span className="muted" title={exitProfitNote(f.exit)}>
                            Profit per alert <Profit value={f.ret} />
                          </span>
                          {add?.adds && !on ? (
                            <span className="tb-gain">
                              +{add.adds} runner{add.adds === 1 ? "" : "s"} if added
                            </span>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {team.length > 0 && (
        <div className={`tb-dock${heroGone ? " show" : ""}`} aria-hidden>
          <span className="tb-dock-team">
            {team.map((e) => (
              <ModelBadge key={e.id} kind={styleOf(e.profile).kind} name={e.name} size={28} />
            ))}
          </span>
          <span className="tb-dock-cov">
            <b className="num">{cov?.coverage.pct === null || !cov ? "–" : pct(cov.coverage.pct, 1)}</b>
            <span className="small muted"> coverage · goal {cov?.goal ?? 75}%</span>
          </span>
        </div>
      )}

      <ModelDetailModal
        entry={detail ? (byId.get(detail) ?? null) : null}
        board={lb}
        base={base}
        runs={insights.data?.runs ?? []}
        days={days}
        api={api}
        guest={guest}
        now={now}
        onClose={() => setDetail(null)}
        onSetModels={save}
        refreshing={board.stale}
      />
    </div>
  );
}

function Profit({ value }: { value: number | null }) {
  return (
    <b className={`num ${value === null ? "" : value < 0 ? "tone-loss" : "tone-gain"}`}>
      {signedPct(value, 1)}
    </b>
  );
}

/** Where a share of the ring lands (from 12 o'clock, clockwise), for the goal and every-model marks. */
function ringPoint(share: number, r: number): [number, number] {
  const a = 2 * Math.PI * Math.min(1, Math.max(0, share)) - Math.PI / 2;
  return [50 + r * Math.cos(a), 50 + r * Math.sin(a)];
}

/**
 * The team's gauge, beside the stage: coverage as a ring against the catch goal (with every model
 * together marked, the most any team could reach), and the team's pooled rates under it.
 */
function TeamGauge({ board, days }: { board: Leaderboard; days: number }) {
  const v = coverageView(board);
  const rates = mixRates(board)?.rates ?? null;
  const share = v ? Math.min(100, Math.max(0, v.share)) : 0;
  const goal = v?.goal ?? board.scoring.catchTargetPct ?? 75;
  const field = v?.field ?? null;
  const len = 2 * Math.PI * 42;
  const [g1x, g1y] = ringPoint(goal / 100, 35);
  const [g2x, g2y] = ringPoint(goal / 100, 49);
  const [fx, fy] = ringPoint((field ?? 0) / 100, 42);
  const runners = v?.coverage.runners ?? board.runners?.runners ?? 0;
  return (
    <div className="tb-gauge">
      <div className="tb-cover">
        <span className="tb-ring">
          <svg viewBox="0 0 100 100" aria-hidden>
            <circle className="tb-ring-track" cx="50" cy="50" r="42" />
            {share > 0 && (
              <circle
                className={`tb-ring-fill${v?.early ? " early" : ""}`}
                transform="rotate(-90 50 50)"
                cx="50"
                cy="50"
                r="42"
                strokeDasharray={`${(share / 100) * len} ${len}`}
              />
            )}
            {field !== null && field > share && <circle className="tb-ring-field" cx={fx} cy={fy} r={3.2} />}
            <line className="tb-ring-goal" x1={g1x} y1={g1y} x2={g2x} y2={g2y} />
          </svg>
          <span
            className="tb-ring-value num"
            role="meter"
            aria-label="Share of runners your team would have caught"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={v?.coverage.pct ?? 0}
          >
            {v?.coverage.pct === null || !v ? "–" : pct(v.coverage.pct, 1)}
          </span>
        </span>
        <span className="small muted">
          <strong className="tb-cover-name">Team coverage</strong>
          <br />
          of the {runners.toLocaleString()} tokens that doubled in the last {windowLong(days)} · goal {goal}%
          {field !== null && field > share ? ` · every model together ${pct(field)}` : ""}
          {v?.early && runners > 0 ? " · still early" : ""}
        </span>
      </div>
      {rates ? (
        <div className="tb-rates">
          {rates.map((r) => (
            <RateTile key={r.id} r={r} />
          ))}
        </div>
      ) : (
        <p className="small muted">The team's pooled 2x, 4x, 10x and profit show once you're signed in.</p>
      )}
    </div>
  );
}

const RATE_LABEL: Record<MixRate["id"], string> = {
  "2x": "2x in 15 min",
  "4x": "4x in 30 min",
  "10x": "10x in 1 hour",
  profit: "Profit per alert",
};

function RateTile({ r }: { r: MixRate }) {
  const profit = r.id === "profit";
  const left = profit ? Math.min(r.fill, 50) : 0;
  const width = profit ? Math.abs(r.fill - 50) : r.fill;
  return (
    <div className={`tb-rate r-${r.id}`}>
      <div className="tb-row">
        <span className="small muted">{RATE_LABEL[r.id]}</span>
        <span
          className={`num${profit && r.value !== null ? (r.value < 0 ? " tone-loss" : " tone-gain") : ""}`}
        >
          {profit ? signedPct(r.value, 1) : pct(r.value, 1)}
        </span>
      </div>
      <span className="tb-bar" aria-hidden>
        <span
          className={`tb-bar-fill${profit && r.value !== null && r.value < 0 ? " loss" : ""}`}
          style={{ left: `${left}%`, width: `${width}%` }}
        />
        {r.mark !== null && <span className="tb-bar-goal" style={{ left: `${r.mark}%` }} />}
      </span>
      <span className="tb-goal small muted">
        {profit ? "break-even" : r.goal !== null ? `goal ${r.goal}%` : `bar to ${r.scale}%`}
      </span>
    </div>
  );
}
