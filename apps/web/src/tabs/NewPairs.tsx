import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { usePolling } from "../hooks";
import { ago, pct, shortAddress, signedPct, usd } from "../format";
import { TokenImage } from "../components/TokenImage";
import { ChartIcon, CheckIcon, CopyIcon } from "../components/Icons";
import { openWallet } from "../walletModal";
import {
  ageText,
  flagText,
  launchpadName,
  NEW_PAIR_WINDOWS,
  scoreNote,
  type NewPairDetail,
  type NewPairList,
  type NewPairRow,
  type NewPairWindow,
} from "../newPairs";

/**
 * Utilities > New Pairs (moved from HolDEX on 2026-12-07; signed-in users, free): tokens that
 * graduated from Pump.fun, Meteora DBC or LaunchLab in the last days, ranked by holder growth and
 * market quality, with rugs, fake holder books, concentrated supply, live authorities, Jupiter's
 * suspicious flag and blocked names already taken out.
 */
export function NewPairs() {
  const [span, setSpan] = useState<NewPairWindow>("7d");
  const { data, error } = usePolling<NewPairList>(`/new-pairs?window=${span}`, 60_000);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <section className="panel new-pairs">
      <header className="section-head">
        <div>
          <span className="eyebrow">
            <ChartIcon size={13} /> New Pairs · Free
          </span>
          <h2>Fresh graduations, rugs filtered out</h2>
          <p className="faint small">
            Tokens that graduated to a real pool in the last {span}, best first. Ranked on holder growth,
            liquidity and how the supply is held. Rugs, fake holder books, top 10 wallets holding 40% or more,
            live mint or freeze authority and copycat names are left out.
            {data &&
              ` Over ${usd(data.floors.marketCap)} market cap and ${usd(data.floors.liquidity)} liquidity.`}
          </p>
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
      </header>
      {error && !data ? (
        <p className="muted small">New Pairs could not be loaded. It will try again shortly.</p>
      ) : !data ? (
        <p className="muted small">Loading…</p>
      ) : data.tokens.length === 0 ? (
        <p className="muted small">Nothing listed in this window yet.</p>
      ) : (
        <>
          <p className="faint small">
            {data.shown} shown
            {data.scoredAt && ` · scored ${ago(data.scoredAt)}`}
          </p>
          <div className="table-wrap">
            <table className="compact new-pairs-table">
              <thead>
                <tr>
                  <th className="r">#</th>
                  <th>Token</th>
                  <th className="r np-wide">Age</th>
                  <th className="r">Market cap</th>
                  <th className="r np-wide">Liquidity</th>
                  <th className="r">Holders</th>
                  <th className="r np-wide">24h holders</th>
                  <th className="r np-wide">Top 10</th>
                  <th className="r">Score</th>
                </tr>
              </thead>
              <tbody>
                {data.tokens.map((t) => (
                  <NewPairLine
                    key={t.mint}
                    row={t}
                    open={open === t.mint}
                    onToggle={() => setOpen(open === t.mint ? null : t.mint)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function NewPairLine({ row: t, open, onToggle }: { row: NewPairRow; open: boolean; onToggle: () => void }) {
  const label = t.symbol || t.name || shortAddress(t.mint);
  return (
    <>
      <tr className={`new-pair-row${open ? " on" : ""}`} onClick={onToggle} aria-expanded={open}>
        <td className="r faint">{t.rank ?? ""}</td>
        <td>
          <span className="new-pair-token">
            <TokenImage
              url={t.logo}
              mint={t.mint}
              size={48}
              width={22}
              height={22}
              fallback={label.slice(0, 2)}
            />
            <span className="new-pair-name">
              <b>{label}</b>
              {/* A phone puts the name and launchpad under the ticker, cut to the column. */}
              <span className="new-pair-sub faint small">
                {t.name && t.symbol && <span> {t.name}</span>}
                <span> · {launchpadName(t.launchpad)}</span>
              </span>
            </span>
          </span>
        </td>
        <td className="r np-wide">{ageText(t.graduatedAt)}</td>
        <td className="r">{usd(t.marketCap)}</td>
        <td className="r np-wide">{usd(t.liquidity)}</td>
        <td className="r">{t.holders?.toLocaleString() ?? "–"}</td>
        <td className="r np-wide">{signedPct(t.holdersChange24h, 1)}</td>
        <td className="r np-wide">{pct(t.top10Pct, 1)}</td>
        <td className="r" title={scoreNote(t)}>
          <b>{t.score != null ? Math.round(t.score) : "–"}</b>
          {t.scoreState !== "full" && <span className="faint">*</span>}
        </td>
      </tr>
      {open && (
        <tr className="new-pair-detail">
          <td colSpan={9}>
            <NewPairDetailView row={t} />
          </td>
        </tr>
      )}
    </>
  );
}

function NewPairDetailView({ row }: { row: NewPairRow }) {
  const [detail, setDetail] = useState<NewPairDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<NewPairDetail>(`/new-pairs/${row.mint}`)
      .then((d) => live && setDetail(d))
      .catch(
        (e: unknown) =>
          live &&
          setError(
            e instanceof ApiError && e.status === 404 ? "No longer listed." : "Could not load this token.",
          ),
      );
    return () => {
      live = false;
    };
  }, [row.mint]);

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
      {row.flags.length > 0 && (
        <ul className="new-pair-flags">
          {row.flags.map((f) => (
            <li key={f}>{flagText(f)}</li>
          ))}
        </ul>
      )}
      {error ? (
        <p className="muted small">{error}</p>
      ) : !detail ? (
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
