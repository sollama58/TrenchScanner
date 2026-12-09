import { useEffect, useState } from "react";
import { usePolling } from "../hooks";
import { Kpi, Load, Panel, Table, Tag, n, when } from "./adminShared";
import {
  ENTRY_EXIT_TABS,
  buysByCheckpoint,
  describePlan,
  describeSavedPlan,
  entryExamRows,
  entryRollingRows,
  entryExitTabFromHash,
  exitMixText,
  exitRunFigures,
  hitText,
  labPlanLines,
  labRunInfo,
  learnedTraderInfo,
  readPlan,
  returnText,
  latestStack,
  latestSeats,
  stackLayerReturn,
  STACK_LAYER_LABEL,
  type EntryExitTab,
  type EntrySide,
  type EntryTimerReport,
  type ExitLabResponse,
  type ExitModelRun,
  type StackLayerView,
  type StackSeatView,
} from "./adminEntryExitView";

/**
 * The Admin "Entry + Exit" section (user ask 2026-12-08, project thread "Build a full stack of
 * entry and exit models"): the models that decide when to buy a called coin and when to sell it,
 * apart from the seats that decide which coins to call. Stack is the two together on one exam (the
 * exit lab's stack exam, core's fdsa/stackExam.ts), then one tab per stage: Entry is the entry
 * timer's shadow record (adminEntryTimer.ts), Exit the exit lab's runs (fdsaExitLabJob.ts). Read-only: nothing here changes what the bot or FDSA runs.
 */
export function EntryExitAdmin() {
  const [tab, setTab] = useState<EntryExitTab>(() => entryExitTabFromHash(window.location.hash));
  useEffect(() => {
    const sync = () => setTab(entryExitTabFromHash(window.location.hash));
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const open = (id: EntryExitTab) => {
    setTab(id);
    history.replaceState(null, "", `#admin/entryexit/${id}`);
  };
  return (
    <div className="stack">
      <div className="segmented" role="tablist" aria-label="Stage">
        {ENTRY_EXIT_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? "on" : ""}
            onClick={() => open(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "stack" && <StackTab />}
      {tab === "entry" && <EntryTab />}
      {tab === "exit" && <ExitTab />}
    </div>
  );
}

function WindowPicker({ days, setDays }: { days: number; setDays: (d: number) => void }) {
  return (
    <div className="segmented small" role="radiogroup" aria-label="Window">
      {[1, 7, 14, 30].map((d) => (
        <button
          key={d}
          role="radio"
          aria-checked={days === d}
          className={days === d ? "on" : ""}
          onClick={() => setDays(d)}
        >
          {d}d
        </button>
      ))}
    </div>
  );
}

function sideRow(label: string, s: EntrySide) {
  return [
    label,
    <span className="num">{n(s.n)}</span>,
    <span className="num">{hitText(s)}</span>,
    <span className="num">{returnText(s.meanReturnPct, s.returnHalfWidthPct)}</span>,
  ];
}

const pct1 = (v: number | null | undefined) =>
  v === null || v === undefined ? "–" : `${(v * 100).toFixed(1)}%`;

function EntryTab() {
  const [days, setDays] = useState(7);
  const q = usePolling<EntryTimerReport>(`/admin/models/entry-timer?days=${days}`, 60_000, String(days));
  return (
    <Load q={q}>
      {(r) => {
        const examRows = entryExamRows(r.model?.exam);
        const live = buysByCheckpoint(r.buysBySec);
        const exam = buysByCheckpoint(r.model?.exam?.buysBySec ?? {});
        const buys = r.byStatus.buy ?? 0;
        const decided = buys + (r.byStatus.skip ?? 0);
        return (
          <div className="stack">
            <div className="kpis">
              <Kpi label="Calls watched" value={n(r.calls)} sub={`last ${r.days} days`} />
              <Kpi
                label="Bought"
                value={decided > 0 ? pct1(buys / decided) : "–"}
                sub={`${n(buys)} of ${n(decided)} decided`}
              />
              <Kpi label="Graded" value={n(r.graded)} sub="30 min after the call" />
              <Kpi
                label="Model"
                value={r.model ? when(r.model.trainedAt) : "none yet"}
                sub={
                  r.model ? `${n(r.model.coins)} coins, cutoff ${r.model.threshold.toFixed(3)}` : undefined
                }
              />
            </div>

            <Panel
              title="Shadow record"
              note="Live calls, graded on the fill target from each entry: 2x within 30 minutes before -30%, 1% paid on the fill. Shadow only: no bot trades on it. The hit rate's range is 95%, the return's ± is its 95% interval."
              actions={<WindowPicker days={days} setDays={setDays} />}
            >
              <Table
                head={["Group", "Trades", "Hit rate", "Net return a trade"]}
                rows={[
                  sideRow("Every call, bought at the alert (baseline)", r.allAtAlert),
                  sideRow("The timer's buys, at its checkpoint", r.timerBuys),
                  sideRow("The same calls, had they been bought at the alert", r.timerBuysAtAlert),
                  sideRow("The calls it skipped, bought at the alert", r.timerSkipsAtAlert),
                ]}
                empty="No graded calls in this window yet."
              />
            </Panel>

            <Panel
              title="When it buys"
              note="The checkpoint each buy landed on, live and in the newest model's exam. Most buys landing at the alert means waiting adds trades, not quality (entry study, 2026-12-08)."
            >
              <Table
                head={["Seconds after the call", "Live buys", "Exam buys"]}
                rows={live.map((c, i) => [
                  <span className="num">{c.sec} s</span>,
                  <span className="num">
                    {n(c.buys)} <span className="faint">({pct1(c.share)})</span>
                  </span>,
                  <span className="num">
                    {n(exam[i]?.buys ?? 0)} <span className="faint">({pct1(exam[i]?.share ?? 0)})</span>
                  </span>,
                ])}
              />
            </Panel>

            <Panel
              title="Newest model's exam"
              note="The newest quarter of the training coins, held out of the fit. Each checkpoint is labelled by what a buy there returns sold on the newest exit model (the ladder before the first), after 1% paid each way; the hit rate is the goal from the fill. Refit every 12 hours on the trainer from the last 90 days of called coins' price paths."
            >
              {r.model ? (
                <Table
                  head={["Group", "Trades", "Hit rate", "Net return a trade"]}
                  rows={examRows.map((e) => [
                    e.label,
                    <span className="num">{n(e.trades)}</span>,
                    <span className="num">{pct1(e.hitRate)}</span>,
                    <span className="num">{returnText(e.returnPct)}</span>,
                  ])}
                  empty="This model's exam has no coins."
                />
              ) : (
                <p className="muted small">
                  No model fitted yet: it needs 300 called coins with a recorded path.
                </p>
              )}
            </Panel>

            <Panel
              title="Day by day"
              note="The newest fit's rolling exam: for each of the last 14 days, a timer fitted on every call before that day, run on the day's calls, as the trainer would have served it that morning. A run of good or bad days shows here where one held-out quarter hides it. Returns are net, sold on the exit model."
            >
              <Table
                head={[
                  "Day",
                  "Fitted on",
                  "Calls",
                  "Every call at the alert",
                  "Timer's buys",
                  "Their hit rate",
                  "Their net return",
                ]}
                rows={entryRollingRows(r.model?.exam).map((row) => [
                  row.trainCoins === null ? <strong>{row.day}</strong> : row.day,
                  <span className="num">{row.trainCoins === null ? "" : n(row.trainCoins)}</span>,
                  <span className="num">{n(row.coins)}</span>,
                  <span className="num">{returnText(row.baseReturnPct)}</span>,
                  <span className="num">{n(row.buys)}</span>,
                  <span className="num">{pct1(row.buyHitRate)}</span>,
                  <span className="num">{returnText(row.buyReturnPct)}</span>,
                ])}
                empty="No rolling exam yet: it lands with the next fit, once 300 calls come before a day."
              />
            </Panel>

            <Panel title="Calls by state" note="A call is watched once, from its first alert.">
              <Table
                head={["State", "Calls"]}
                rows={Object.entries(r.byStatus)
                  .sort((a, b) => b[1] - a[1])
                  .map(([s, c]) => [STATUS_LABEL[s] ?? s, <span className="num">{n(c)}</span>])}
              />
            </Panel>
          </div>
        );
      }}
    </Load>
  );
}

const STATUS_LABEL: Record<string, string> = {
  watching: "Watching",
  buy: "Bought",
  skip: "Skipped",
  no_tape: "No tape at the alert",
  lost: "Lost on a restart",
};

function ExitTab() {
  const q = usePolling<ExitLabResponse>("/admin/fdsa/lab", 5 * 60_000);
  return (
    <Load q={q}>
      {(d) => {
        const run = labRunInfo(d.report);
        const lines = labPlanLines(d.report);
        const learned = learnedTraderInfo(d.report);
        const tuned = describePlan(readPlan(d.report?.tunedPlan));
        return (
          <div className="stack">
            <div className="kpis">
              <Kpi
                label="Last run"
                value={d.ranAt ? when(d.ranAt) : "never"}
                sub="every 12 hours on the trainer"
                tone={d.lastError ? "warn" : undefined}
              />
              <Kpi
                label="Coins replayed"
                value={n((run?.trainTrades ?? 0) + (run?.testTrades ?? 0))}
                sub={run ? `${n(run.trainTrades)} pick, ${n(run.testTrades)} grade` : undefined}
              />
              <Kpi label="Plans tried" value={n(run?.plansTried)} />
              <Kpi
                label="Graded from"
                value={run?.testFrom ? when(run.testFrom) : "–"}
                sub="the held-out later coins"
              />
            </div>
            {d.lastError && <p className="error small">Last run failed: {d.lastError}</p>}
            {run?.skipped && <p className="muted small">Last run skipped: {run.skipped}.</p>}

            <Panel
              title="Exits side by side"
              note="Each plan replayed over the same called coins' recorded price paths, as the desk would run it: filled at the alert, 1% paid each way, priced every 10 s. The figures are on the later coins no plan was picked on. Paths reach about 30 minutes, so a runner held past that is marked where its path ends."
            >
              <Table
                head={[
                  "Plan",
                  "Trades",
                  "Net return a trade",
                  "Median",
                  "Profitable",
                  "Kept of a 2x+ peak",
                  "Median hold",
                  "How they closed",
                ]}
                rows={lines.map((l) => [
                  <span title={l.note}>
                    {l.label}
                    {l.key === "tuned" && <Tag tone="muted">picked</Tag>}
                  </span>,
                  <span className="num">{n(l.test?.trades)}</span>,
                  <span className="num">{returnText(l.test?.meanReturnPct)}</span>,
                  <span className="num">{returnText(l.test?.medianReturnPct)}</span>,
                  <span className="num">{pct1(l.test?.profitable)}</span>,
                  <span className="num">{pct1(l.test?.captureOfPeak)}</span>,
                  <span className="num">
                    {l.test?.medianHoldSec !== null && l.test?.medianHoldSec !== undefined
                      ? `${Math.round(l.test.medianHoldSec / 60)} min`
                      : "–"}
                  </span>,
                  <span className="small">{l.test ? exitMixText(l.test.exits) : "–"}</span>,
                ])}
                empty="The exit lab has not run yet."
              />
            </Panel>

            <Panel
              title="Tuned rule"
              note="The rule plan with the best mean return on the earlier coins. It is the floor the learned trader rides on."
            >
              {tuned ? <p className="num">{tuned}</p> : <p className="muted small">No plan picked yet.</p>}
            </Panel>

            <Panel
              title="Learned trader"
              note="Watches an open position tick by tick and sells everything when its odds that selling now beats holding pass the cut. It reads the position, the last two minutes of the tape and the call: the seat's confidence and odds, the market cap at the call and the coin's run into it. It only ever sells earlier than the tuned rule. Shadow; each run's model is saved below."
            >
              {learned ? (
                <Table
                  head={["Sell cut", "Trees", "Training ticks", "Ticks it sold on"]}
                  rows={[
                    [
                      <span className="num">
                        {learned.cut === null ? "never (the rule alone was best)" : learned.cut.toFixed(3)}
                      </span>,
                      <span className="num">{n(learned.trees)}</span>,
                      <span className="num">{n(learned.rows)}</span>,
                      <span className="num">{pct1(learned.sellShare)}</span>,
                    ],
                  ]}
                />
              ) : (
                <p className="muted small">The last run had too little to train it on.</p>
              )}
            </Panel>

            <ExitRolling />

            <ExitRuns />
          </div>
        );
      }}
    </Load>
  );
}

const pp = (v: number | null) => (v === null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(1)} pts`);

/** The newest exit lab run's rolling exam: the rule picked before each day, graded on the day. */
function ExitRolling() {
  const q = usePolling<{ runs: ExitModelRun[] }>("/admin/models/exit", 5 * 60_000);
  return (
    <Panel
      title="Day by day"
      note="The newest run's rolling exam: for each of the last 14 days, the rule with the best mean return on every call before that day, replayed on the day's calls beside the bot's ladder. It grades a pick a day, so a rule that only fits one week shows. The learned trader isn't refitted per day; this grades the rule."
    >
      <Load q={q}>
        {(d) => {
          const rolling = d.runs[0]?.rolling;
          if (!rolling)
            return <p className="muted small">No rolling exam yet: it lands with the next exit lab run.</p>;
          return (
            <>
              <p className="small">
                All days: <span className="num">{n(rolling.pooled.trades)}</span> trades,{" "}
                <span className="num">{returnText(rolling.pooled.meanReturnPct)}</span> a trade against the
                ladder's <span className="num">{returnText(rolling.pooled.ladderMeanPct)}</span>; the pick
                changed <span className="num">{n(rolling.pooled.planChanges)}</span> times.
              </p>
              <Table
                head={["Day", "Picked on", "Trades", "Picked rule", "Ladder", "Rule picked"]}
                rows={[...rolling.days]
                  .reverse()
                  .map((day) => [
                    day.day,
                    <span className="num">{n(day.trainTrades)}</span>,
                    <span className="num">{n(day.trades)}</span>,
                    <span className="num">{returnText(day.meanReturnPct)}</span>,
                    <span className="num">{returnText(day.ladderMeanPct)}</span>,
                    <span className="small">{describeSavedPlan(day.plan) ?? "–"}</span>,
                  ])}
              />
            </>
          );
        }}
      </Load>
    </Panel>
  );
}

/** The exit model's saved runs: what each run picked and how it did on its held-out coins. */
function ExitRuns() {
  const q = usePolling<{ runs: ExitModelRun[] }>("/admin/models/exit", 5 * 60_000);
  return (
    <Panel
      title="Past runs"
      note="Each exit lab run, saved: the rule it picked, the learned trader's cut, and net return a trade on that run's held-out coins. Against the ladder is the gap to the bot's ladder on the same coins, in percentage points. The newest 30 are kept."
    >
      <Load q={q}>
        {(d) => (
          <Table
            head={[
              "Run",
              "Coins (pick / grade)",
              "Tuned rule",
              "vs ladder",
              "Learned trader",
              "vs ladder",
              "Ladder",
              "Sell cut",
              "Picked rule",
            ]}
            rows={d.runs.map((r) => {
              const f = exitRunFigures(r);
              return [
                when(r.trainedAt),
                <span className="num">
                  {n(r.trainTrades)} / {n(r.testTrades)}
                </span>,
                <span className="num">{returnText(f.tuned)}</span>,
                <span className="num">{pp(f.tunedOverLadder)}</span>,
                <span className="num">{returnText(f.learned)}</span>,
                <span className="num">{pp(f.learnedOverLadder)}</span>,
                <span className="num">{returnText(f.ladder)}</span>,
                <span className="num">
                  {r.learner ? (r.learner.cut === null ? "never" : r.learner.cut.toFixed(2)) : "–"}
                </span>,
                <span className="small">{describeSavedPlan(r.plan) ?? "–"}</span>,
              ];
            })}
            empty="No runs saved yet: the first lands with the next exit lab run (every 12 hours)."
          />
        )}
      </Load>
    </Panel>
  );
}

/**
 * The whole stack on one exam: each layer adds one model to the baseline, on the same later coins,
 * so each model's share of the result shows on its own.
 */
function StackTab() {
  const q = usePolling<{ runs: ExitModelRun[] }>("/admin/models/exit", 5 * 60_000);
  return (
    <Load q={q}>
      {(d) => {
        const latest = latestStack(d.runs);
        const withStack = d.runs.filter((r) => r.stack);
        return (
          <div className="stack">
            <Panel
              title="The stack on one exam"
              note="Every layer on the same called coins, the later ones neither model was fitted on: the entry timer and the exit model are both fitted on the earlier coins of the same run. Net return a trade is after the 1% paid each way; the hit rate beside it is the goal (2x the fill within 15 minutes of the alert, before -50%), which only the entry moves. Total is over every coin, a skipped call counting nothing. Shadow: nothing here trades."
            >
              {latest ? (
                <>
                  <p className="muted small">
                    Run {when(latest.run.trainedAt)}, {n(latest.stack.coins)} coins graded
                    {latest.stack.entryModel ? "" : " (too few coins to fit an entry timer this run)"}
                    {latest.stack.learnedTrader
                      ? ", exit model with the learned trader"
                      : ", exit model's rule alone"}
                    .
                  </p>
                  <StackLayersTable layers={latest.stack.layers} />
                </>
              ) : (
                <p className="muted small">
                  No stack exam yet: it lands with the next exit lab run (every 12 hours on the trainer).
                </p>
              )}
            </Panel>

            <SeatStack runs={d.runs} />

            <LiveStack />

            <Panel title="Run by run" note="Net return a trade of each layer, newest run first.">
              <Table
                head={["Run", "Coins", "Baseline", "+ Entry", "+ Exit", "Full stack"]}
                rows={withStack.map((r) => [
                  when(r.trainedAt),
                  <span className="num">{n(r.stack?.coins)}</span>,
                  ...(["baseline", "entry", "exit", "stack"] as const).map((name) => (
                    <span className="num">{returnText(stackLayerReturn(r.stack, name))}</span>
                  )),
                ])}
                empty="No runs with a stack exam yet."
              />
            </Panel>
          </div>
        );
      }}
    </Load>
  );
}

/** Each seat's own calls on the stack's layers, from the newest run. */
function SeatStack({ runs }: { runs: readonly ExitModelRun[] }) {
  const latest = latestSeats(runs);
  const layer = (row: StackSeatView, name: StackLayerView["name"]) => row.layers.find((l) => l.name === name);
  return (
    <Panel
      title="By model"
      note="Every call each alert model made since the run's split, each at its own alert, on coins neither the entry timer nor the exit model was fitted on: the average profit a trade of following that model, bought at the alert and sold on the ladder, or with the entry timer and the exit model. Calls the entry timer skips count as no trade."
    >
      {latest ? (
        <Table
          head={["Model", "Calls", "Ladder", "+ Entry", "+ Exit", "Full stack", "Stack trades"]}
          rows={latest.seats.map((row) => [
            <strong>{row.name ?? row.seat}</strong>,
            <span className="num">{n(row.calls)}</span>,
            ...(["baseline", "entry", "exit", "stack"] as const).map((name) => (
              <span className="num">
                {returnText(layer(row, name)?.meanReturnPct, layer(row, name)?.returnHalfWidthPct)}
              </span>
            )),
            <span className="num">{n(layer(row, "stack")?.trades ?? 0)}</span>,
          ])}
          empty="No model made calls in this run's window."
        />
      ) : (
        <p className="muted small">It lands with the next exit lab run.</p>
      )}
    </Panel>
  );
}

function StackLayersTable({ layers }: { layers: readonly StackLayerView[] }) {
  return (
    <Table
      head={["Layer", "How it trades", "Bought", "Net return a trade", "Hit rate", "Total"]}
      rows={layers.map((l) => [
        <strong>{STACK_LAYER_LABEL[l.name]?.label ?? l.name}</strong>,
        <span className="small">{STACK_LAYER_LABEL[l.name]?.note ?? ""}</span>,
        <span className="num">
          {n(l.trades)}
          {l.skipped > 0 && <span className="faint"> ({n(l.skipped)} skipped)</span>}
        </span>,
        <span className="num">{returnText(l.meanReturnPct, l.returnHalfWidthPct)}</span>,
        <span className="num">{hitText(l)}</span>,
        <span className="num">{returnText(l.totalReturnPct)}</span>,
      ])}
    />
  );
}

/** The same layers on live calls: the scanner replays each graded call's own tape (shadow). */
function LiveStack() {
  const [days, setDays] = useState(7);
  const q = usePolling<EntryTimerReport>(`/admin/models/entry-timer?days=${days}`, 60_000, String(days));
  return (
    <Panel
      title="On live calls"
      note="The same four layers on the calls the scanner graded live: each call's own tape, half an hour after its alert, bought at the alert or where the entry timer bought, sold on the bot's ladder or on the newest exit model. Positions still open at 30 minutes are marked at the last price. Shadow: no bot trades on it."
      actions={<WindowPicker days={days} setDays={setDays} />}
    >
      <Load q={q}>
        {(r) =>
          r.liveStack ? (
            <>
              <p className="muted small">{n(r.liveStack.calls)} graded calls.</p>
              <StackLayersTable layers={r.liveStack.layers} />
            </>
          ) : (
            <p className="muted small">
              No live call graded with an exit model yet: the first lands half an hour after a call, once an
              exit model is saved.
            </p>
          )
        }
      </Load>
    </Panel>
  );
}
