import { useEffect, useState } from "react";
import { usePolling } from "../hooks";
import { Kpi, Load, Panel, Table, Tag, n, when } from "./adminShared";
import {
  ENTRY_EXIT_TABS,
  describePlan,
  describeSavedPlan,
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
  PICK_RULE_LABELS,
  type EntryExitTab,
  type ExitLabResponse,
  type ExitModelRun,
  type StackLayerView,
  type StackSeatView,
} from "./adminEntryExitView";

/**
 * The Admin "Exit model" section (user ask 2026-12-08, project thread "Build a full stack of entry
 * and exit models"; the entry timer was removed 2026-12-09, owner decision "Remove it entirely"):
 * the model that decides when to sell a called coin, apart from the seats that decide which coins
 * to call. Against the ladder is the exit lab's stack exam (core's fdsa/stackExam.ts): every call
 * bought at its alert, sold on the bot's ladder or on the exit model. Exit lab is the lab's runs
 * (fdsaExitLabJob.ts). Read-only: nothing here changes what the bot or FDSA runs.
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
      {tab === "exit" && <ExitTab />}
    </div>
  );
}

const pct1 = (v: number | null | undefined) =>
  v === null || v === undefined ? "–" : `${(v * 100).toFixed(1)}%`;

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
              note="Each plan replayed over every call's recorded price path, each bought at its own alert as the desk would run it: 1% paid each way, priced every 10 s. The figures are on the later coins no plan was picked on. Paths reach about 30 minutes, so a runner held past that is marked where its path ends."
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
              note="Watches an open position tick by tick and scales out as its odds that selling now beats holding climb: a quarter at the sell cut, then a quarter at a time up to everything at the full cut. It rides either the tuned rule or a wider net (break-even from 2x, a 40% trail) it picks on the earlier coins, so it can hold through a pullback in profit; the -50% stop always holds. It reads the position (time held is its only clock), the last two minutes of the tape, and the coin at the buy: its market cap and its run into it. Nothing an alert model said, so it sells the same way whichever model called the coin. Shadow; each run's model is saved below."
            >
              {learned ? (
                <Table
                  head={["Sell cut", "Full cut", "Net", "Trees", "Training ticks", "Ticks it sold on"]}
                  rows={[
                    [
                      <span className="num">
                        {learned.cut === null ? "never (the rule alone was best)" : learned.cut.toFixed(3)}
                      </span>,
                      <span className="num">
                        {learned.cut === null || learned.fullCut === null ? "–" : learned.fullCut.toFixed(3)}
                      </span>,
                      learned.net === "wide" ? "wider net" : "tuned rule",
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
      note="The newest run's rolling exam: for each of the last 14 days, the rule a pick rule chose on every call before that day, replayed on the day's calls beside the bot's ladder. Every pick rule is walked this way, and the lab serves the one whose picks made the most on the days before its own held-out split. The day table is the served rule's. The learned trader isn't refitted per day; this grades the rule."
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
              {rolling.rules && rolling.rules.length > 0 && (
                <Table
                  head={["Pick rule", "Chosen on (days before the split)", "All 14 days", "Plan changes"]}
                  rows={rolling.rules.map((r) => [
                    <span className="small">
                      {PICK_RULE_LABELS[r.rule] ?? r.rule}
                      {r.rule === rolling.chosenRule ? " (served)" : ""}
                    </span>,
                    <span className="num">{returnText(r.selection?.meanReturnPct ?? null)}</span>,
                    <span className="num">{returnText(r.pooled.meanReturnPct)}</span>,
                    <span className="num">{n(r.pooled.planChanges)}</span>,
                  ])}
                />
              )}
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
 * The exit model against the bot's ladder on one exam: every call bought at its alert on the same
 * later coins, sold either way.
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
              title="Exit model against the ladder"
              note="Every call bought at its alert on the same called coins, the later ones the exit model was not fitted on, sold on the bot's ladder or on the exit model. Net return a trade is after the 1% paid each way; the hit rate beside it is the goal (2x the fill within 15 minutes of the alert, before -50%), which the exit does not move. Total is over every coin. Shadow: nothing here trades."
            >
              {latest ? (
                <>
                  <p className="muted small">
                    Run {when(latest.run.trainedAt)}, {n(latest.stack.coins)} coins graded
                    {latest.stack.learnedTrader
                      ? ", exit model with the learned trader"
                      : ", exit model's rule alone"}
                    .
                  </p>
                  <StackLayersTable layers={latest.stack.layers} />
                </>
              ) : (
                <p className="muted small">
                  No exam yet: it lands with the next exit lab run (every 12 hours on the trainer).
                </p>
              )}
            </Panel>

            <SeatStack runs={d.runs} />

            <Panel
              title="Run by run"
              note="Net return a trade on each run's held-out coins, newest run first. Against the ladder is the gap in percentage points."
            >
              <Table
                head={["Run", "Coins", "Ladder", "Exit model", "Against the ladder"]}
                rows={withStack.map((r) => {
                  const ladder = stackLayerReturn(r.stack, "baseline");
                  const exit = stackLayerReturn(r.stack, "exit");
                  return [
                    when(r.trainedAt),
                    <span className="num">{n(r.stack?.coins)}</span>,
                    <span className="num">{returnText(ladder)}</span>,
                    <span className="num">{returnText(exit)}</span>,
                    <span className="num">
                      {pp(ladder === null || exit === null ? null : exit - ladder)}
                    </span>,
                  ];
                })}
                empty="No runs with an exam yet."
              />
            </Panel>
          </div>
        );
      }}
    </Load>
  );
}

/** Each seat's own calls, ladder against exit model, from the newest run. */
function SeatStack({ runs }: { runs: readonly ExitModelRun[] }) {
  const latest = latestSeats(runs);
  const layer = (row: StackSeatView, name: StackLayerView["name"]) => row.layers.find((l) => l.name === name);
  return (
    <Panel
      title="By model"
      note="Every call each alert model made since the run's split, each bought at its own alert, on coins the exit model was not fitted on: the average profit a trade of following that model, sold on the ladder or on the exit model."
    >
      {latest ? (
        <Table
          head={["Model", "Calls", "Ladder", "Exit model"]}
          rows={latest.seats.map((row) => [
            <strong>{row.name ?? row.seat}</strong>,
            <span className="num">{n(row.calls)}</span>,
            ...(["baseline", "exit"] as const).map((name) => (
              <span className="num">
                {returnText(layer(row, name)?.meanReturnPct, layer(row, name)?.returnHalfWidthPct)}
              </span>
            )),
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
      head={["Layer", "How it trades", "Trades", "Net return a trade", "Hit rate", "Total"]}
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
