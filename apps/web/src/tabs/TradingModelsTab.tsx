import { AsOf } from "../components/AsOf";
import { usePolling, useNow } from "../hooks";
import { ago } from "../format";
import { TradingModelsGlyph } from "../tradingProfit";
import { Load } from "./adminShared";
import {
  ENTRY_CHECKPOINTS_SEC,
  STACK_LAYER_LABEL,
  buysByCheckpoint,
  describeSavedPlan,
  exitMixText,
  hitText,
  readLabSummary,
  returnText,
  type StackLayerView,
} from "./adminEntryExitView";
import {
  entryExamFigures,
  layerBars,
  ptsText,
  seatRows,
  stackHeadline,
  type TradingModels,
} from "./tradingModelsView";

/**
 * The Trading Models page, #tradingmodels (user ask 2026-12-09: "similar to the alert model page,
 * except it is view-only … showing the Entry and Exit models"). The alert models pick which coins
 * to call; these two decide how a call is traded: the entry model when to buy, the exit model when
 * to sell. Every model's Profit is priced on them (tradingProfit.ts), and each Profit links here.
 * Nothing to pick: the trainer refits both twice a day (Admin > Entry + Exit has the controls).
 */

const POLL_MS = 5 * 60_000;

const tone = (v: number | null | undefined) =>
  v === null || v === undefined ? "" : v < 0 ? "tone-loss" : "tone-gain";
const share = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);

export function TradingModelsTab({ guest = false }: { guest?: boolean }) {
  const now = useNow(60_000);
  const q = usePolling<TradingModels>(`${guest ? "/guest" : "/curated"}/trading-models`, POLL_MS);
  return (
    <div className="tb trm stack">
      <header className="tb-head">
        <div>
          <h2 className="tb-title">Trading models</h2>
          <p className="muted">
            The alert models pick which coins to call. These two decide how a call is traded: the{" "}
            <strong>entry model</strong> when to buy, the <strong>exit model</strong> when to sell. Every
            model&apos;s Profit is priced on them, 1% paid each way. They retrain on their own twice a day, so
            there is nothing to pick here.
          </p>
          {q.data && (
            <p className={q.stale ? "stale small" : "small"}>
              <AsOf computedAt={q.data.exit?.trainedAt ?? q.data.entry.model?.trainedAt ?? null} now={now} />
            </p>
          )}
        </div>
        <p className="tb-window" title="Exams are on calls neither model was fitted on">
          <span className="tb-window-dot" aria-hidden />
          Graded on held-out calls
        </p>
      </header>
      <Load q={q}>{(d) => <TradingModelsBody d={d} now={now} />}</Load>
    </div>
  );
}

function TradingModelsBody({ d, now }: { d: TradingModels; now: number }) {
  const head = stackHeadline(d.exit?.stack);
  return (
    <div className="stack trm-body">
      <section className="trm-hero" aria-label="The stack">
        <div className="trm-hero-figure">
          <span className="pc-kicker">Entry + Exit, a trade</span>
          {head ? (
            <>
              <span className={`trm-big num ${tone(head.stack.meanReturnPct)}`}>
                {returnText(head.stack.meanReturnPct)}
              </span>
              <span className="muted small">
                against{" "}
                <b className={`num ${tone(head.ladder.meanReturnPct)}`}>
                  {returnText(head.ladder.meanReturnPct)}
                </b>{" "}
                for every call bought at the alert and sold on the fixed ladder
                {head.lift !== null ? (
                  <>
                    {" "}
                    · <b className={`num ${tone(head.lift)}`}>{ptsText(head.lift)}</b>
                  </>
                ) : null}
              </span>
              <span className="faint small">
                {head.stack.trades.toLocaleString()} trades of {d.exit!.stack!.coins.toLocaleString()} calls
                {head.stack.returnHalfWidthPct !== null
                  ? `, ±${head.stack.returnHalfWidthPct.toFixed(1)} at 95%`
                  : ""}
                , run {ago(d.exit!.trainedAt, now)}
              </span>
            </>
          ) : (
            <span className="muted">The first exam lands with the next run (every 12 hours).</span>
          )}
        </div>
        <LayerBars layers={d.exit?.stack?.layers ?? null} />
      </section>

      <div className="trm-cards">
        <EntryCard d={d} now={now} />
        <ExitCard d={d} now={now} />
      </div>

      <SeatTable d={d} />

      <section className="panel trm-sec">
        <header className="section-head">
          <div>
            <h3>On live calls</h3>
            <p className="muted small">
              The last {d.days} days of calls, each replayed on its own tape half an hour after the alert.
              Shadow: nothing trades on it.
            </p>
          </div>
        </header>
        {d.entry.liveStack ? (
          <>
            <p className="muted small">{d.entry.liveStack.calls.toLocaleString()} graded calls.</p>
            <LayerBars layers={d.entry.liveStack.layers} />
          </>
        ) : (
          <p className="muted small">The first live call is graded half an hour after it fires.</p>
        )}
      </section>

      <RunHistory d={d} />
    </div>
  );
}

function LayerBars({ layers }: { layers: readonly StackLayerView[] | null }) {
  const bars = layerBars(layers);
  if (bars.length === 0) return null;
  return (
    <ul className="trm-layers" aria-label="Net return a trade, by layer">
      {bars.map((b) => (
        <li key={b.layer.name} className={b.layer.name === "stack" ? "on" : ""}>
          <span className="trm-layer-name">
            <strong>{STACK_LAYER_LABEL[b.layer.name]?.label ?? b.layer.name}</strong>
            <span className="faint small">{STACK_LAYER_LABEL[b.layer.name]?.note ?? ""}</span>
          </span>
          <span className="trm-track" aria-hidden>
            <span className="trm-zero" />
            <span
              className={`trm-fill${b.loss ? " loss" : ""}`}
              style={{ left: `${b.left}%`, width: `${b.width}%` }}
            />
          </span>
          <span className={`num trm-layer-value ${tone(b.layer.meanReturnPct)}`}>
            {returnText(b.layer.meanReturnPct)}
          </span>
          <span className="faint small num trm-layer-sub">
            {b.layer.trades.toLocaleString()} trades · 2x {hitText(b.layer).split(" ")[0]}
          </span>
        </li>
      ))}
    </ul>
  );
}

function EntryCard({ d, now }: { d: TradingModels; now: number }) {
  const m = d.entry.model;
  const exam = entryExamFigures(m?.exam);
  const buys = buysByCheckpoint(m?.exam?.buysBySec ?? {}).filter((c) =>
    (ENTRY_CHECKPOINTS_SEC as readonly number[]).includes(c.sec),
  );
  const top = Math.max(0.0001, ...buys.map((c) => c.share));
  const live = d.entry.live;
  return (
    <article className="trm-card">
      <header>
        <span className="trm-card-icon" aria-hidden>
          <TradingModelsGlyph />
        </span>
        <div>
          <h3>Entry model</h3>
          <p className="muted small">
            When to buy: at the alert, a few seconds later, or not at all, from the first five minutes of the
            coin&apos;s tape.
          </p>
        </div>
      </header>
      {m && exam ? (
        <>
          <dl className="trm-figs">
            <div>
              <dt>Its buys</dt>
              <dd className={`num ${tone(exam.buyReturnPct)}`}>{returnText(exam.buyReturnPct)}</dd>
            </div>
            <div>
              <dt>Every call at the alert</dt>
              <dd className={`num ${tone(exam.baseReturnPct)}`}>{returnText(exam.baseReturnPct)}</dd>
            </div>
            <div>
              <dt>Buys</dt>
              <dd className="num">{share(exam.buyShare)}</dd>
            </div>
          </dl>
          <p className="faint small">
            Net a trade on {exam.coins.toLocaleString()} held-out calls, sold on the exit model. Trained{" "}
            {ago(m.trainedAt, now)} on {m.coins.toLocaleString()} calls.
          </p>
          <div className="trm-when" aria-label="When it buys, seconds after the alert">
            {buys.map((c) => (
              <span key={c.sec} title={`${c.buys.toLocaleString()} buys at ${c.sec} s`}>
                <i style={{ height: `${Math.max(4, (c.share / top) * 100)}%` }} />
                <b className="num">{c.sec}s</b>
              </span>
            ))}
          </div>
          {live.timerBuys.n > 0 && (
            <p className="small trm-live">
              Live, last {d.days} days: its buys{" "}
              <b className={`num ${tone(live.timerBuys.meanReturnPct)}`}>
                {returnText(live.timerBuys.meanReturnPct)}
              </b>{" "}
              against{" "}
              <b className={`num ${tone(live.allAtAlert.meanReturnPct)}`}>
                {returnText(live.allAtAlert.meanReturnPct)}
              </b>{" "}
              for every call at the alert, on the fill target.
            </p>
          )}
        </>
      ) : (
        <p className="muted small">No entry model yet: it needs 300 called coins with a recorded path.</p>
      )}
    </article>
  );
}

function ExitCard({ d, now }: { d: TradingModels; now: number }) {
  const x = d.exit;
  const tuned = readLabSummary(x?.test.tuned);
  const ladder = readLabSummary(x?.test.ladder);
  const learned = readLabSummary(x?.test.learned);
  const best =
    learned && (learned.meanReturnPct ?? -Infinity) > (tuned?.meanReturnPct ?? -Infinity) ? learned : tuned;
  return (
    <article className="trm-card">
      <header>
        <span className="trm-card-icon exit" aria-hidden>
          <TradingModelsGlyph />
        </span>
        <div>
          <h3>Exit model</h3>
          <p className="muted small">
            When to sell: a rule picked from hundreds on recent calls, with a learned trader that can sell
            early on top.
          </p>
        </div>
      </header>
      {x ? (
        <>
          <dl className="trm-figs">
            <div>
              <dt>Its sells</dt>
              <dd className={`num ${tone(best?.meanReturnPct)}`}>{returnText(best?.meanReturnPct)}</dd>
            </div>
            <div>
              <dt>Fixed ladder</dt>
              <dd className={`num ${tone(ladder?.meanReturnPct)}`}>{returnText(ladder?.meanReturnPct)}</dd>
            </div>
            <div>
              <dt>Rules tried</dt>
              <dd className="num">{x.plansTried?.toLocaleString() ?? "–"}</dd>
            </div>
          </dl>
          <p className="faint small">
            Net a trade on {x.testTrades.toLocaleString()} held-out calls, all bought at the alert. Picked{" "}
            {ago(x.trainedAt, now)} on {x.trainTrades.toLocaleString()} calls
            {x.learner?.cut != null ? ", with the learned trader" : ", the rule alone"}.
          </p>
          <p className="trm-plan small">
            <span className="muted">The rule:</span> {describeSavedPlan(x.plan) ?? "–"}
          </p>
          {best && Object.keys(best.exits).length > 0 && (
            <p className="faint small">How it sold: {exitMixText(best.exits)}.</p>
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
        </>
      ) : (
        <p className="muted small">No exit model yet: it lands with the next run (every 12 hours).</p>
      )}
    </article>
  );
}

function SeatTable({ d }: { d: TradingModels }) {
  const rows = seatRows(d.exit?.seats);
  return (
    <section className="panel trm-sec">
      <header className="section-head">
        <div>
          <h3>Each alert model on them</h3>
          <p className="muted small">
            Every call each alert model made on the held-out days, each from its own alert: a trade on the
            fixed ladder against a trade on the entry and exit models. Calls the entry model skips count as no
            trade.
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
                <th className="r">Entry + Exit</th>
                <th className="r">Trades</th>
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
                  <td className={`r num ${tone(r.stack)}`}>
                    <strong>{returnText(r.stack)}</strong>
                    {r.stackHalfWidth !== null && (
                      <span className="faint"> ±{r.stackHalfWidth.toFixed(1)}</span>
                    )}
                  </td>
                  <td className="r num">{r.stackTrades.toLocaleString()}</td>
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
            Each exit model run on its own held-out calls: its rule against the fixed ladder, newest first.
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
            {d.runs.map((r) => (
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
                <td
                  className={`r num ${tone(r.tuned !== null && r.ladder !== null ? r.tuned - r.ladder : null)}`}
                >
                  {ptsText(r.tuned !== null && r.ladder !== null ? r.tuned - r.ladder : null)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
