import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../api";
import { usePolling } from "../hooks";
import { ago, pct, shortAddress, signedPct, usd } from "../format";
import { TokenImage } from "../components/TokenImage";
import { CheckIcon, CopyIcon, RocketIcon } from "../components/Icons";
import { openWallet } from "../walletModal";
import {
  ageText,
  BASE_STAGES,
  BASE_TERM_TEXT,
  baseChart,
  baseLength,
  flagText,
  launchpadName,
  NEW_PAIR_WINDOWS,
  outcomeNote,
  scoreNote,
  STAGE_TEXT,
  type BaseStage,
  type BaseTerm,
  type NewPairDetail,
  type NewPairList,
  type NewPairRow,
  type NewPairWindow,
} from "../newPairs";
import "./newPairsTab.css";

type View = "base" | "score";
type StageFilter = "all" | BaseStage;

/**
 * New Pairs, its own tab since 2026-12-11 (user ask: "help users find coins that are consolidating
 * before large runs", mock-up A "Desk"). It used to be a modal on Utilities (moved from HolDEX on
 * 2026-12-07). Signed-in users, free.
 *
 * The default view ranks coins in a base by the Base score (core newPairs/base.ts): graduated, made
 * their launch move, then held a range for a day or more. The other view is the New Pairs list as it
 * was: every fresh graduation by the New Pairs score, rugs, fake holder books, concentrated supply,
 * live authorities, Jupiter's suspicious flag and blocked names taken out.
 */
export function NewPairsTab() {
  const [span, setSpan] = useState<NewPairWindow>("7d");
  const [view, setView] = useState<View>("base");
  const [stage, setStage] = useState<StageFilter>("all");
  const [query, setQuery] = useState("");
  const { data, error } = usePolling<NewPairList>(`/new-pairs?window=${span}&view=${view}`, 60_000);
  const [picked, setPicked] = useState<string | null>(null);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^\$/, "");
    return (data?.tokens ?? []).filter(
      (t) =>
        (view !== "base" || stage === "all" || t.base?.stage === stage) &&
        (!q ||
          t.mint.toLowerCase() === q ||
          (t.symbol ?? "").toLowerCase().includes(q) ||
          (t.name ?? "").toLowerCase().includes(q)),
    );
  }, [data, view, stage, query]);
  const selected = rows.find((t) => t.mint === picked) ?? rows[0] ?? null;
  const stages = data?.stages;
  const inBase = stages ? stages.basing + stages.coiled : null;

  return (
    <section className="np-tab">
      <header className="np-top">
        <div>
          <span className="eyebrow">
            <RocketIcon size={13} /> New Pairs · Free{data?.scoredAt && ` · scored ${ago(data.scoredAt)}`}
          </span>
          <h1>
            Coins building a base <span>before the next leg</span>
          </h1>
          <p className="np-sub">
            Graduated coins that made their launch move, then held a range while holders kept arriving. Ranked
            by Base score: how long, how tight and how quietly they are holding, and who is buying while price
            goes nowhere. Rugs, fake holder books and copycats are left out.
          </p>
        </div>
        <div className="np-controls">
          <div className="segmented small" role="tablist" aria-label="View">
            {(
              [
                ["base", "In a base"],
                ["score", "All new pairs"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={v === view}
                className={v === view ? "on" : ""}
                onClick={() => setView(v)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="segmented small" role="tablist" aria-label="Window">
            {NEW_PAIR_WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                role="tab"
                aria-selected={w === span}
                className={w === span ? "on" : ""}
                onClick={() => setSpan(w)}
              >
                {w}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="np-kpis">
        <Kpi value={data ? data.total.toLocaleString() : "–"} label={`listed in ${span}`} />
        <Kpi value={inBase != null ? String(inBase) : "–"} label="holding a base" tone="ember" />
        <Kpi value={stages ? String(stages.coiled) : "–"} label="coiled tight" tone="ember" />
        <Kpi value={stages ? String(stages.breaking) : "–"} label="breaking out now" tone="good" />
        <Kpi value={stages ? String(stages.ran) : "–"} label="ran 2x off the base" tone="violet" />
      </div>

      <div className="np-grid">
        <section className="np-panel np-list">
          <div className="np-bar">
            {view === "base" && (
              <div className="np-chips" role="tablist" aria-label="Stage">
                {(["all", ...BASE_STAGES] as StageFilter[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={k === stage}
                    className={`np-chip${k === stage ? " on" : ""}`}
                    title={k === "all" ? undefined : STAGE_TEXT[k].note}
                    onClick={() => setStage(k)}
                  >
                    {k === "all" ? "All" : STAGE_TEXT[k].label}
                    <em>{k === "all" ? (data?.shown ?? "") : (stages?.[k] ?? "")}</em>
                  </button>
                ))}
              </div>
            )}
            <input
              className="np-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search $TICKER or CA"
              aria-label="Search New Pairs"
            />
          </div>
          {error && !data ? (
            <p className="muted small np-empty">New Pairs could not be loaded. It will try again shortly.</p>
          ) : !data ? (
            <p className="muted small np-empty">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="muted small np-empty">
              {view === "base"
                ? "No coin in this window has held a range for a day yet."
                : "Nothing listed in this window yet."}
            </p>
          ) : (
            <div className="table-wrap">
              <table className="compact np-table">
                <thead>
                  <tr>
                    <th className="r np-wide">#</th>
                    <th>Token</th>
                    {view === "base" ? (
                      <>
                        <th>Stage</th>
                        <th className="r">
                          M<span className="np-wide">arket </span>cap
                        </th>
                        <th className="r np-wide">Base</th>
                        <th className="r np-wide">Range</th>
                        <th className="r np-wide">Holders in base</th>
                        <th className="r">
                          Base<span className="np-wide"> score</span>
                        </th>
                      </>
                    ) : (
                      <>
                        <th className="r np-wide">Age</th>
                        <th className="r">Market cap</th>
                        <th className="r np-wide">Holders</th>
                        <th className="r np-xwide">24h holders</th>
                        <th className="r np-xwide">Top 10</th>
                        <th className="r">Score</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => (
                    <Line
                      key={t.mint}
                      row={t}
                      view={view}
                      on={selected?.mint === t.mint}
                      onPick={() => {
                        setPicked(t.mint);
                        // One column (a phone, a narrow window): the detail is under the list
                        if (window.matchMedia("(max-width: 1100px)").matches)
                          document
                            .querySelector(".np-detail")
                            ?.scrollIntoView({ behavior: "smooth", block: "start" });
                      }}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <aside className="np-panel np-detail" aria-live="polite">
          {selected ? (
            <Detail key={selected.mint} row={selected} outcomes={data?.outcomes} />
          ) : (
            <p className="muted small">Pick a coin.</p>
          )}
        </aside>
      </div>

      {view === "base" && (
        <section className="np-panel np-how" aria-label="How the Base score works">
          {(Object.keys(BASE_TERM_TEXT) as BaseTerm[]).map((k) => (
            <div key={k}>
              <b>
                {BASE_TERM_TEXT[k].label}{" "}
                {data?.baseWeights && <em>{Math.round(data.baseWeights[k] * 100)}%</em>}
              </b>
              {BASE_TERM_TEXT[k].note}
            </div>
          ))}
        </section>
      )}
    </section>
  );
}

function Kpi({ value, label, tone }: { value: string; label: string; tone?: "ember" | "good" | "violet" }) {
  return (
    <div className="np-kpi">
      <div className={`np-kpi-v${tone ? ` ${tone}` : ""}`}>{value}</div>
      <div className="np-kpi-l">{label}</div>
    </div>
  );
}

function StagePill({ stage }: { stage: BaseStage }) {
  return (
    <span className={`np-stage np-st-${stage}`} title={STAGE_TEXT[stage].note}>
      {STAGE_TEXT[stage].label}
    </span>
  );
}

function ScoreBar({ value }: { value: number | null }) {
  return (
    <span className="np-score">
      <i style={{ "--w": `${Math.max(0, Math.min(100, value ?? 0))}%` } as React.CSSProperties} />
      <b>{value != null ? Math.round(value) : "–"}</b>
    </span>
  );
}

function Line({
  row: t,
  view,
  on,
  onPick,
}: {
  row: NewPairRow;
  view: View;
  on: boolean;
  onPick: () => void;
}) {
  const label = t.symbol || t.name || shortAddress(t.mint);
  const b = t.base;
  return (
    <tr className={`np-row${on ? " on" : ""}`} onClick={onPick} aria-selected={on}>
      <td className="r faint np-wide">{t.rank ?? ""}</td>
      <td>
        <span className="np-token">
          <TokenImage
            url={t.logo}
            mint={t.mint}
            size={48}
            width={26}
            height={26}
            fallback={label.slice(0, 2)}
          />
          <span>
            <b>{label}</b>
            <small className="faint">
              {launchpadName(t.launchpad)} · {ageText(t.graduatedAt)} old
            </small>
          </span>
        </span>
      </td>
      {view === "base" ? (
        <>
          <td>{b && <StagePill stage={b.stage} />}</td>
          <td className="r mono">{usd(t.marketCap)}</td>
          <td className="r np-wide mono">{b ? baseLength(b.hours) : "–"}</td>
          <td className="r np-wide mono">{b ? pct(b.width * 100) : "–"}</td>
          <td className="r np-wide mono">
            <span className={b?.holderGrowth != null && b.holderGrowth > 0 ? "up" : ""}>
              {b?.holderGrowth != null ? signedPct(b.holderGrowth * 100) : "–"}
            </span>
          </td>
          <td className="r">
            <ScoreBar value={b?.score ?? null} />
          </td>
        </>
      ) : (
        <>
          <td className="r np-wide mono">{ageText(t.graduatedAt)}</td>
          <td className="r mono">{usd(t.marketCap)}</td>
          <td className="r np-wide mono">{t.holders?.toLocaleString() ?? "–"}</td>
          <td className="r np-xwide mono">{signedPct(t.holdersChange24h, 1)}</td>
          <td className="r np-xwide mono">{pct(t.top10Pct, 1)}</td>
          <td className="r" title={scoreNote(t)}>
            <ScoreBar value={t.score} />
          </td>
        </>
      )}
    </tr>
  );
}

function BaseChartView({ detail, row }: { detail: NewPairDetail | null; row: NewPairRow }) {
  const W = 380;
  const H = 170;
  const points = (detail?.series ?? [])
    .filter((p) => p.price != null && p.price > 0)
    .map((p) => ({ t: p.t, price: p.price as number, holders: p.holders }));
  if (row.price != null && row.price > 0)
    points.push({ t: Date.now(), price: row.price, holders: row.holders });
  const g = baseChart(points, row.base ?? null, { w: W, h: H });
  if (!g.price)
    return (
      <div className="np-chart np-chart-empty faint small">
        {detail ? "No price history yet." : "Loading the chart…"}
      </div>
    );
  return (
    <svg
      className="np-chart"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="Price and holders, with the base marked"
    >
      {g.box && (
        <rect className="np-chart-box" x={g.box.x} y={g.box.y} width={g.box.w} height={g.box.h} rx={2} />
      )}
      {g.holders && <path className="np-chart-holders" d={g.holders} />}
      <path className="np-chart-price" d={g.price} />
      {g.last && <circle className="np-chart-dot" cx={g.last.x} cy={g.last.y} r={3} />}
    </svg>
  );
}

function Detail({ row, outcomes }: { row: NewPairRow; outcomes: NewPairList["outcomes"] }) {
  const [detail, setDetail] = useState<NewPairDetail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<NewPairDetail>(`/new-pairs/${row.mint}`)
      .then((d) => live && setDetail(d))
      .catch(
        (e: unknown) =>
          live &&
          setFailed(
            e instanceof ApiError && e.status === 404 ? "No longer listed." : "Could not load this token.",
          ),
      );
    return () => {
      live = false;
    };
  }, [row.mint]);
  const b = row.base ?? null;
  const label = row.symbol || row.name || shortAddress(row.mint);
  const terms = b ? (Object.entries(b.terms) as [BaseTerm, number][]).sort((x, y) => y[1] - x[1]) : [];
  const facts: { v: string; l: string; tone?: string }[] = b
    ? [
        { v: baseLength(b.hours), l: "in the base" },
        { v: pct(b.width * 100), l: "range, low to high" },
        {
          v: b.holderGrowth != null ? signedPct(b.holderGrowth * 100) : "–",
          l: "holders in the base",
          tone: "up",
        },
        { v: signedPct((b.move - 1) * 100), l: "off the base's middle" },
        { v: usd(row.marketCap), l: "market cap" },
        { v: pct(row.top10Pct, 0), l: "top 10 hold" },
      ]
    : [];
  return (
    <>
      <div className="np-dh">
        <TokenImage
          url={row.logo}
          mint={row.mint}
          size={64}
          width={40}
          height={40}
          fallback={label.slice(0, 2)}
        />
        <div>
          <h2>
            {label} {b && <StagePill stage={b.stage} />}
          </h2>
          <p className="faint small">
            {row.name && row.symbol ? `${row.name} · ` : ""}
            {launchpadName(row.launchpad)} · graduated {ageText(row.graduatedAt)} ago
          </p>
        </div>
      </div>
      <BaseChartView detail={detail} row={row} />
      <div className="np-legend faint small">
        <span>
          <i className="np-lg-price" /> Price
        </span>
        <span>
          <i className="np-lg-holders" /> Holders
        </span>
        {b && (
          <span>
            <i className="np-lg-base" /> The base
          </span>
        )}
      </div>
      {b && (
        <>
          <div className="np-facts">
            {facts.map((f) => (
              <div key={f.l} className="np-fact">
                <div className={`mono${f.tone ? ` ${f.tone}` : ""}`}>{f.v}</div>
                <span>{f.l}</span>
              </div>
            ))}
          </div>
          <h3 className="np-h3">Base score {Math.round(b.score)} · what it sees</h3>
          {terms.map(([k, v]) => (
            <div key={k} className="np-term" title={BASE_TERM_TEXT[k].note}>
              {BASE_TERM_TEXT[k].label}
              <i style={{ "--w": `${Math.round(v * 100)}%` } as React.CSSProperties} />
              <span className="mono">{Math.round(v * 100)}</span>
            </div>
          ))}
          <h3 className="np-h3">Health {Math.round(b.health * 100)}</h3>
        </>
      )}
      {row.flags.filter((f) => f !== "rugged").length > 0 && (
        <ul className="new-pair-flags">
          {row.flags
            .filter((f) => f !== "rugged")
            .map((f) => (
              <li key={f}>{flagText(f)}</li>
            ))}
        </ul>
      )}
      <p className="np-model faint small">
        <b>Runner model: collecting history.</b> A base plays out when price reaches 2x its middle, falls
        under half its low, or a week passes. {outcomeNote(outcomes)} Odds show here once a model beats the
        Base score.
      </p>
      {failed ? <p className="muted small">{failed}</p> : <NewPairDetailView row={row} detail={detail} />}
    </>
  );
}

/** The contract address, the token's figures and its top holders, under the Base score. */
function NewPairDetailView({ row, detail }: { row: NewPairRow; detail: NewPairDetail | null }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(row.mint).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };
  const top = detail?.topHolders.holders.slice(0, 20) ?? [];
  const topPct = Math.max(0, ...top.map((h) => h.pct ?? 0));
  const priceTone =
    row.priceChange24h == null || row.priceChange24h === 0 ? "" : row.priceChange24h > 0 ? "up" : "down";
  // A phone leaves Age, Liquidity, 24h holders and Top 10 out of the table: the open row shows them.
  const stats: { label: string; value: string; tone?: string; phone?: boolean }[] = [
    { label: "Age", value: ageText(row.graduatedAt), phone: true },
    { label: "Liquidity", value: usd(row.liquidity), phone: true },
    { label: "24h holders", value: signedPct(row.holdersChange24h, 1), phone: true },
    { label: "Top 10", value: pct(row.top10Pct, 1), phone: true },
    { label: "Volume 24h", value: usd(row.volume24h) },
    { label: "Price 24h", value: signedPct(row.priceChange24h, 0), tone: priceTone },
    { label: "Off peak", value: pct(row.drawdown != null ? row.drawdown * 100 : null) },
    { label: "Top 50", value: pct(row.top50Pct, 1) },
    { label: "Dev", value: pct(row.devPct, 1) },
    { label: "Kept 12h", value: pct(row.retention12h != null ? row.retention12h * 100 : null) },
  ];

  return (
    <div className="new-pair-more">
      {/* The whole CA is the copy button (user ask 2026-12-08): one click from the open row. */}
      <button
        type="button"
        className={`new-pair-ca${copied ? " copied" : ""}`}
        onClick={copy}
        title="Copy contract address"
        aria-label={`Copy contract address ${row.mint}`}
      >
        <span className="new-pair-ca-label">CA</span>
        <span className="new-pair-ca-mint mono">{row.mint}</span>
        <span className="new-pair-ca-act">
          {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          {copied ? "Copied" : "Copy"}
        </span>
      </button>
      <dl className="new-pair-stats">
        {stats.map((s) => (
          <div key={s.label} className={`new-pair-stat${s.phone ? " np-phone" : ""}`}>
            <dt>{s.label}</dt>
            <dd className={s.tone}>{s.value}</dd>
          </div>
        ))}
      </dl>
      {!detail ? (
        <p className="muted small">Loading holders…</p>
      ) : detail.topHolders.holders.length === 0 ? (
        <p className="muted small">The top-holder check has not run on this token yet.</p>
      ) : (
        <>
          <p className="new-pair-holders-head faint small">
            Top holders, checked {ago(detail.topHolders.sampledAt)}
            {detail.topHolders.exited.length > 0 &&
              ` · ${detail.topHolders.exited.length} of the last top 10 left`}
          </p>
          <ol
            className="new-pair-holders small"
            style={{ "--rows": Math.ceil(top.length / 2) } as React.CSSProperties}
          >
            {top.map((h, i) => (
              <li key={h.wallet}>
                <span className="new-pair-holder-rank faint">{i + 1}</span>
                <button type="button" className="link mono" onClick={() => openWallet(h.wallet)}>
                  {shortAddress(h.wallet)}
                </button>
                <span className="new-pair-holder-bar" aria-hidden="true">
                  {/* Against the biggest holder shown, so the spread reads at a glance. */}
                  <span
                    style={{ width: `${topPct > 0 ? Math.max(0, ((h.pct ?? 0) / topPct) * 100) : 0}%` }}
                  />
                </span>
                <span className="new-pair-holder-pct">{pct(h.pct, 2)}</span>
                <span className="new-pair-holder-change">
                  {h.isNew ? (
                    <span className="new-pair-tag">new</span>
                  ) : h.changePct != null && h.changePct !== 0 ? (
                    <span className={h.changePct > 0 ? "up" : "down"}>{signedPct(h.changePct, 0)}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
