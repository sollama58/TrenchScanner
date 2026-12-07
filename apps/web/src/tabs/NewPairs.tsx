import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { usePolling } from "../hooks";
import { ago, pct, shortAddress, signedPct, usd } from "../format";
import { TokenImage } from "../components/TokenImage";
import { ChartIcon } from "../components/Icons";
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
 * suspicious flag and blocked names already taken out. Renders nothing while the API answers 404
 * (NEWPAIRS_ENABLED off).
 */
export function NewPairs() {
  const [span, setSpan] = useState<NewPairWindow>("7d");
  const { data, error } = usePolling<NewPairList>(`/new-pairs?window=${span}`, 60_000);
  const [open, setOpen] = useState<string | null>(null);

  if (error instanceof ApiError && error.status === 404) return null;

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
                  <th className="r">Age</th>
                  <th className="r">Market cap</th>
                  <th className="r">Liquidity</th>
                  <th className="r">Holders</th>
                  <th className="r">24h holders</th>
                  <th className="r">Top 10</th>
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
            <span>
              <b>{label}</b>
              {t.name && t.symbol && <span className="faint small"> {t.name}</span>}
              <span className="faint small"> · {launchpadName(t.launchpad)}</span>
            </span>
          </span>
        </td>
        <td className="r">{ageText(t.graduatedAt)}</td>
        <td className="r">{usd(t.marketCap)}</td>
        <td className="r">{usd(t.liquidity)}</td>
        <td className="r">{t.holders?.toLocaleString() ?? "–"}</td>
        <td className="r">{signedPct(t.holdersChange24h, 1)}</td>
        <td className="r">{pct(t.top10Pct, 1)}</td>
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

  return (
    <div className="new-pair-more">
      <p className="small">
        <span className="mono">{row.mint}</span>{" "}
        <button
          type="button"
          className="link small"
          onClick={() => void navigator.clipboard?.writeText(row.mint)}
        >
          Copy
        </button>
      </p>
      <p className="small">
        Volume 24h {usd(row.volume24h)} · Price 24h {signedPct(row.priceChange24h, 0)} · Off peak{" "}
        {pct(row.drawdown != null ? row.drawdown * 100 : null)}
        {" · "}Top 50 {pct(row.top50Pct, 1)} · Dev {pct(row.devPct, 1)} · Kept 12h{" "}
        {pct(row.retention12h != null ? row.retention12h * 100 : null)}
      </p>
      {row.flags.length > 0 && <p className="small warn">{row.flags.map(flagText).join(" · ")}</p>}
      {error ? (
        <p className="muted small">{error}</p>
      ) : !detail ? (
        <p className="muted small">Loading holders…</p>
      ) : detail.topHolders.holders.length === 0 ? (
        <p className="muted small">The top-holder check has not run on this token yet.</p>
      ) : (
        <>
          <p className="faint small">
            Top holders, checked {ago(detail.topHolders.sampledAt)}
            {detail.topHolders.exited.length > 0 &&
              ` · ${detail.topHolders.exited.length} of the last top 10 left`}
          </p>
          <ol className="new-pair-holders small">
            {detail.topHolders.holders.slice(0, 20).map((h) => (
              <li key={h.wallet}>
                <button type="button" className="link mono" onClick={() => openWallet(h.wallet)}>
                  {shortAddress(h.wallet)}
                </button>{" "}
                {pct(h.pct, 2)}
                {h.isNew ? (
                  <span className="faint"> new</span>
                ) : h.changePct != null && h.changePct !== 0 ? (
                  <span className="faint"> {signedPct(h.changePct, 0)}</span>
                ) : null}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
