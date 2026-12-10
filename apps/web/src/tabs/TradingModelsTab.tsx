import { AsOf } from "../components/AsOf";
import { usePolling, useNow } from "../hooks";
import { ago } from "../format";
import { TradingModelsGlyph } from "../tradingProfit";
import { Load } from "./adminShared";
import { describeSavedPlan, exitMixText, returnText } from "./adminEntryExitView";
import {
  barSpan,
  centredBar,
  exitHeadline,
  ptsText,
  seatRows,
  sellBars,
  type TradingModels,
} from "./tradingModelsView";

/**
 * The Trading Models page, #tradingmodels (user asks 2026-12-09: "similar to the alert model page,
 * except it is view-only", then exit model only once the entry model was removed). The alert models
 * pick which coins to call; the exit model decides when to sell. Every model's Profit is each alert
 * bought when it fired and sold by it (tradingProfit.tsx), and each Profit links here. Nothing to
 * pick: the trainer refits it twice a day (Admin has the controls).
 */

const POLL_MS = 5 * 60_000;

const tone = (v: number | null | undefined) =>
  v === null || v === undefined ? "" : v < 0 ? "tone-loss" : "tone-gain";

export function TradingModelsTab({ guest = false }: { guest?: boolean }) {
  const now = useNow(60_000);
  const q = usePolling<TradingModels>(`${guest ? "/guest" : "/curated"}/trading-models`, POLL_MS);
  return (
    <div className="tb trm stack">
      <header className="tb-head">
        <div>
          <h2 className="tb-title">The exit model</h2>
          <p className="muted">
            The alert models pick which coins to call. The <strong>exit model</strong> decides when to sell.
            Every model&apos;s Profit is each of its alerts bought the moment it fired and sold by the exit
            model serving then, 1% paid each way. It retrains on its own twice a day, so there is nothing to
            pick here.
          </p>
          {q.data?.exit && (
            <p className={q.stale ? "stale small" : "small"}>
              <AsOf computedAt={q.data.exit.trainedAt} now={now} />
            </p>
          )}
        </div>
        <p className="tb-window" title="Its exam is on calls it was never fitted on">
          <span className="tb-window-dot" aria-hidden />
          Graded on held-out calls
        </p>
      </header>
      <Load q={q}>{(d) => <Body d={d} now={now} />}</Load>
    </div>
  );
}

function Body({ d, now }: { d: TradingModels; now: number }) {
  const x = d.exit;
  const head = exitHeadline(x);
  const bars = x ? sellBars(x.test) : [];
  const span = barSpan(bars.map((b) => b.summary.meanReturnPct));
  return (
    <div className="stack trm-body">
      <section className="trm-hero" aria-label="The exit model's exam">
        <div className="trm-hero-figure">
          <span className="pc-kicker">Exit model, per alert</span>
          {x && head ? (
            <>
              <span className={`trm-big num ${tone(head.exit.meanReturnPct)}`}>
                {returnText(head.exit.meanReturnPct)}
              </span>
              <span className="muted small">
                against{" "}
                <b className={`num ${tone(head.ladder?.meanReturnPct)}`}>
                  {returnText(head.ladder?.meanReturnPct)}
                </b>{" "}
                on the fixed ladder, the same calls bought at the alert
                {head.lift !== null ? (
                  <>
                    {" "}
                    · <b className={`num ${tone(head.lift)}`}>{ptsText(head.lift)}</b>
                  </>
                ) : null}
              </span>
              <span className="faint small">
                {x.testTrades.toLocaleString()} held-out calls, run {ago(x.trainedAt, now)}
                {head.learned ? ", with the learned trader" : ", the rule alone"}.
              </span>
            </>
          ) : (
            <span className="muted">The first exam lands with the next run (every 12 hours).</span>
          )}
        </div>
        {bars.length > 0 && (
          <ul className="trm-layers" aria-label="Net return per call, by way of selling">
            {bars.map((b) => {
              const bar = centredBar(b.summary.meanReturnPct, span);
              const on = b.id === (head?.learned ? "learned" : "rule");
              return (
                <li key={b.id} className={on ? "on" : ""}>
                  <span className="trm-layer-name">
                    <strong>{b.label}</strong>
                    <span className="faint small">{b.note}</span>
                  </span>
                  <span className="trm-track" aria-hidden>
                    <span className="trm-zero" />
                    <span
                      className={`trm-fill${bar.loss ? " loss" : ""}`}
                      style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
                    />
                  </span>
                  <span className={`num trm-layer-value ${tone(b.summary.meanReturnPct)}`}>
                    {returnText(b.summary.meanReturnPct)}
                  </span>
                  <span className="faint small num trm-layer-sub">
                    {b.summary.profitable !== null && b.summary.trades
                      ? `${Math.round((b.summary.profitable / b.summary.trades) * 100)}% in profit`
                      : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {x && (
        <div className="trm-cards">
          <article className="trm-card">
            <header>
              <span className="trm-card-icon exit" aria-hidden>
                <TradingModelsGlyph />
              </span>
              <div>
                <h3>How it sells</h3>
                <p className="muted small">
                  A rule picked from {x.plansTried?.toLocaleString() ?? "every"} tried on{" "}
                  {x.trainTrades.toLocaleString()} recent calls
                  {x.learner?.cut != null
                    ? x.learner.fullCut != null && x.learner.fullCut > x.learner.cut
                      ? `, with a learned trader on top that sells a quarter at a time as its read that the top is in grows${
                          x.learner.net === "wide" ? ", riding pullbacks on a wider safety net" : ""
                        }.`
                      : ", with a learned trader on top that can sell everything early."
                    : ". The learned trader didn't beat it this run, so the rule sells alone."}
                </p>
              </div>
            </header>
            <p className="trm-plan small">
              <span className="muted">The rule:</span> {describeSavedPlan(x.plan) ?? "–"}
            </p>
            {head && Object.keys(head.exit.exits).length > 0 && (
              <p className="faint small">How it sold the held-out calls: {exitMixText(head.exit.exits)}.</p>
            )}
            {x.rolling && (
              <p className="small trm-live">
                Day by day, picked fresh each morning on the days before:{" "}
                <b className={`num ${tone(x.rolling.pooled.meanReturnPct)}`}>
                  {returnText(x.rolling.pooled.meanReturnPct)}
                </b>{" "}
                against the ladder&apos;s{" "}
                <b className={`num ${tone(x.rolling.pooled.ladderMeanPct)}`}>
                  {returnText(x.rolling.pooled.ladderMeanPct)}
                </b>{" "}
                over {x.rolling.days.length} day{x.rolling.days.length === 1 ? "" : "s"}.
              </p>
            )}
          </article>
          <article className="trm-card">
            <header>
              <span className="trm-card-icon" aria-hidden>
                <TradingModelsGlyph />
              </span>
              <div>
                <h3>On live calls</h3>
                <p className="muted small">
                  Every alert of the last {d.days} days, bought when it fired and sold by the exit model
                  serving then. This is what the Profit figures average.
                </p>
              </div>
            </header>
            <dl className="trm-figs">
              <div>
                <dt>Exit model</dt>
                <dd className={`num ${tone(d.live.exitOnComparedPct)}`}>
                  {returnText(d.live.exitOnComparedPct)}
                </dd>
              </div>
              <div>
                <dt>Fixed ladder</dt>
                <dd className={`num ${tone(d.live.ladderOnComparedPct)}`}>
                  {returnText(d.live.ladderOnComparedPct)}
                </dd>
              </div>
              <div>
                <dt>Alerts</dt>
                <dd className="num">{d.live.compared.toLocaleString()}</dd>
              </div>
            </dl>
            <p className="faint small">
              {d.live.priced > 0
                ? `The same alerts on each. ${d.live.priced.toLocaleString()} priced on the exit model so far.`
                : "The first alerts are priced half an hour after they fire."}
            </p>
          </article>
        </div>
      )}

      <SeatTable d={d} />
      <RunHistory d={d} />
    </div>
  );
}

function SeatTable({ d }: { d: TradingModels }) {
  const rows = seatRows(d.exit?.seats);
  return (
    <section className="panel trm-sec">
      <header className="section-head">
        <div>
          <h3>Each alert model on it</h3>
          <p className="muted small">
            Every call each alert model made on the held-out days, each bought at its own alert: sold on the
            fixed ladder against sold by the exit model.
          </p>
        </div>
      </header>
      {rows.length > 0 ? (
        <div className="table-wrap">
          <table className="model-compare">
            <thead>
              <tr>
                <th>Model</th>
                <th className="r">Calls</th>
                <th className="r">Ladder</th>
                <th className="r">Exit model</th>
                <th className="r">Gain</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.seat}>
                  <td>
                    <strong>{r.name}</strong>
                  </td>
                  <td className="r num">{r.calls.toLocaleString()}</td>
                  <td className={`r num ${tone(r.ladder)}`}>{returnText(r.ladder)}</td>
                  <td className={`r num ${tone(r.exit)}`}>
                    <strong>{returnText(r.exit)}</strong>
                    {r.exitHalfWidth !== null && (
                      <span className="faint"> ±{r.exitHalfWidth.toFixed(1)}</span>
                    )}
                  </td>
                  <td className={`r num ${tone(r.lift)}`}>{ptsText(r.lift)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted small">It lands with the next run.</p>
      )}
    </section>
  );
}

function RunHistory({ d }: { d: TradingModels }) {
  if (d.runs.length === 0) return null;
  return (
    <section className="panel trm-sec">
      <header className="section-head">
        <div>
          <h3>Past runs</h3>
          <p className="muted small">
            Each run on its own held-out calls: its rule against the fixed ladder, newest first.
          </p>
        </div>
      </header>
      <div className="table-wrap">
        <table className="model-compare">
          <thead>
            <tr>
              <th>Run</th>
              <th className="r">Exit rule</th>
              <th className="r">Ladder</th>
              <th className="r">Gain</th>
            </tr>
          </thead>
          <tbody>
            {d.runs.map((r) => {
              const gain = r.tuned !== null && r.ladder !== null ? r.tuned - r.ladder : null;
              return (
                <tr key={r.trainedAt}>
                  <td>
                    {new Date(r.trainedAt).toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </td>
                  <td className={`r num ${tone(r.tuned)}`}>{returnText(r.tuned)}</td>
                  <td className={`r num ${tone(r.ladder)}`}>{returnText(r.ladder)}</td>
                  <td className={`r num ${tone(gain)}`}>{ptsText(gain)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
