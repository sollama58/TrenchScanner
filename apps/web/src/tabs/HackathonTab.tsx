import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { ApiError, api } from "../api";
import { usePolling, useNow } from "../hooks";
import { ago, shortAddress, usd } from "../format";
import { openWallet } from "../walletModal";
import { Skeleton } from "../components/Skeleton";
import { TokenImage } from "../components/TokenImage";
import {
  METER_MAX,
  OVERHANG_LEVELS,
  bandLabel,
  bandRate,
  hackathonHash,
  hackathonMint,
  meterPosition,
  overhangDetail,
  overhangLevel,
  overhangScore,
  overhangSentence,
  times,
  type OverhangCoin,
  type OverhangRecent,
  type OverhangRecentRow,
  type OverhangStudy,
  type OverhangWalletRow,
} from "../overhangView";

/**
 * The Long Tail hackathon page (user ask 2026-12-06: Overhang "should only be visible on a
 * specific hackathon page"): Overhang, the profit a coin's largest wallets have not sold yet,
 * measured against the liquidity there to pay for it. It opens at #hackathon for everyone, signed
 * in, guest or signed out, with no tab-bar entry; nothing on the feed's cards or the coin window
 * shows the reading.
 *
 * It reads the public /overhang routes (apps/api/src/routes/overhang.ts). Every figure comes from
 * CoinGecko's Analyst-tier top_holders and top_traders endpoints, which the hackathon key pays
 * for until 2026-12-31: without the key the lookups answer "not available" and the page says so.
 */

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

type Lookup =
  | { state: "idle" }
  | { state: "loading"; mint: string }
  | { state: "done"; coin: OverhangCoin }
  | { state: "error"; mint: string; message: string };

/**
 * `walletWindow`: wallet rows open TrenchScanner's wallet window, which the app draws for signed-in
 * readers and guests. A signed-out visitor's rows link to Solscan instead.
 */
export function HackathonTab({ walletWindow = true }: { walletWindow?: boolean }) {
  const [mint, setMint] = useState(() => hackathonMint(window.location.hash));
  const [typed, setTyped] = useState(mint ?? "");
  const [typedError, setTypedError] = useState<string | null>(null);
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const recent = usePolling<OverhangRecent>("/overhang/recent", 60_000);
  const study = usePolling<OverhangStudy>("/overhang/study", 5 * 60_000);

  // The link carries the coin (#hackathon?mint=...), so a reading can be shared and Back works.
  useEffect(() => {
    const onHash = () => {
      const next = hackathonMint(window.location.hash);
      setMint(next);
      if (next) setTyped(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!mint) {
      setLookup({ state: "idle" });
      return;
    }
    let live = true;
    setLookup({ state: "loading", mint });
    api<OverhangCoin>(`/overhang/coin/${mint}`).then(
      (coin) => live && setLookup({ state: "done", coin }),
      (err: unknown) =>
        live &&
        setLookup({
          state: "error",
          mint,
          message:
            err instanceof ApiError && err.status === 429
              ? "Too many lookups in a minute. Wait a moment and try again."
              : err instanceof Error
                ? err.message
                : "The reading failed.",
        }),
    );
    return () => {
      live = false;
    };
  }, [mint]);

  const open = (next: string) => {
    setTyped(next);
    setTypedError(null);
    window.location.hash = hackathonHash(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = typed.trim();
    if (!MINT_RE.test(value)) {
      setTypedError("That is not a Solana token address.");
      return;
    }
    open(value);
  };

  return (
    <div className="stack hack">
      <section className="panel hero">
        <span className="eyebrow">Long Tail hackathon · built on CoinGecko&apos;s Analyst API</span>
        <h2 className="hero-title">Overhang</h2>
        <p className="hack-lede">
          Every coin has wallets sitting on profit they have not sold. Overhang adds up that unsold profit
          across the coin&apos;s largest wallets and sets it against the liquidity that would have to pay for
          it. A coin at 3x has three dollars waiting to leave for every dollar there to take them.
        </p>
        <form className="hack-form" onSubmit={submit}>
          <label className="sr-only" htmlFor="hack-mint">
            Token address
          </label>
          <input
            id="hack-mint"
            className="num"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setTypedError(null);
            }}
            placeholder="Paste any Solana token address"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={typedError ? true : undefined}
            aria-describedby={typedError ? "hack-mint-error" : undefined}
          />
          <button className="primary" type="submit" disabled={lookup.state === "loading"}>
            {lookup.state === "loading" ? "Reading…" : "Read its overhang"}
          </button>
        </form>
        {typedError && (
          <p id="hack-mint-error" className="hack-error small" role="alert">
            {typedError}
          </p>
        )}
        <p className="muted small hack-credit">
          Data by{" "}
          <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">
            CoinGecko API
          </a>
          : each wallet&apos;s holding, average buy price and realized profit come from its on-chain top
          holders and top traders endpoints for Solana.
        </p>
      </section>

      {lookup.state === "loading" && (
        <section className="panel" aria-busy>
          <Skeleton lines={5} />
        </section>
      )}
      {lookup.state === "error" && (
        <section className="panel">
          <div className="empty-state left" role="alert">
            <p>
              <strong>No reading for {shortAddress(lookup.mint)}.</strong> {lookup.message}
            </p>
          </div>
        </section>
      )}
      {lookup.state === "done" && <Reading coin={lookup.coin} walletWindow={walletWindow} />}

      <Study study={study.data} loading={study.loading} />
      <Recent rows={recent.data?.rows ?? null} loading={recent.loading} open={open} />
    </div>
  );
}

function Reading({ coin, walletWindow }: { coin: OverhangCoin; walletWindow: boolean }) {
  const now = useNow(30_000);
  const { summary, market } = coin;
  const score = overhangScore(summary);
  const level = summary.walletsWithBasis === 0 ? null : overhangLevel(score);
  const detail = overhangDetail(summary);
  const title = coin.symbol ? `$${coin.symbol}` : shortAddress(coin.mintAddress);
  return (
    <>
      <section className="panel hack-reading">
        <div className="hack-reading-head">
          <div>
            <span className="eyebrow">
              {coin.source === "live" ? "Read" : "Recorded"} {ago(coin.readAt, now)}
              {coin.source === "recorded" && " · the live read is not available right now"}
            </span>
            <h3 className="hack-coin">
              {title}
              {coin.name && <span className="muted"> {coin.name}</span>}
            </h3>
          </div>
          {level && (
            <div className={`hack-level tone-${level.tone}`}>
              <span className="hack-level-value num">
                {summary.overhang !== null
                  ? times(summary.overhang)
                  : `${Math.round((summary.overhangToMcap ?? 0) * 100)}%`}
              </span>
              <span className="hack-level-name">{level.name}</span>
            </div>
          )}
        </div>
        {level && <Meter score={score} byMcap={summary.overhang === null} />}
        <p className="hack-sentence">{overhangSentence(summary, market)}</p>
        {detail && <p className="muted">{detail}</p>}
      </section>

      <div className="kpis kpis-five hack-kpis">
        <Tile
          label="Unsold profit"
          value={usd(summary.unsoldProfitUsd)}
          note={`${summary.walletsInProfit} wallets in profit`}
        />
        <Tile
          label="Liquidity"
          value={usd(market.liquidityUsd)}
          note={
            market.marketCapUsd !== null ? `${usd(market.marketCapUsd)} market cap` : "market cap unknown"
          }
        />
        <Tile label="Profit already taken" value={usd(summary.realizedUsd)} note="sold by these wallets" />
        <Tile
          label="Under water"
          value={usd(summary.underwaterUsd)}
          note={`${summary.walletsUnderwater} wallets below their cost`}
        />
        <Tile
          label="Held by five wallets"
          value={summary.top5Share === null ? "–" : `${Math.round(summary.top5Share * 100)}%`}
          note="of the unsold profit"
        />
      </div>

      <section className="panel">
        <div className="section-head">
          <div>
            <h3>Who is holding it</h3>
            <p className="muted small">
              {summary.walletsRead} wallets read, {summary.walletsWithBasis} with a known cost. Largest unsold
              profit first.
            </p>
          </div>
        </div>
        {coin.wallets.length === 0 ? (
          <p className="muted">CoinGecko lists no wallets for this coin yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Wallet</th>
                  <th className="r">Holds</th>
                  <th className="r">Avg buy</th>
                  <th className="r">Unsold profit</th>
                  <th className="r">Already taken</th>
                </tr>
              </thead>
              <tbody>
                {coin.wallets.map((w) => (
                  <tr key={w.address}>
                    <td>
                      {walletWindow ? (
                        <button className="hack-wallet" onClick={() => openWallet(w.address)}>
                          <WalletName wallet={w} />
                        </button>
                      ) : (
                        <a
                          className="hack-wallet"
                          href={`https://solscan.io/account/${w.address}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <WalletName wallet={w} />
                        </a>
                      )}
                    </td>
                    <td className="r num">{w.heldPct === null ? "–" : `${w.heldPct.toFixed(2)}%`}</td>
                    <td className="r num">{price(w.avgBuyUsd)}</td>
                    <td className={`r num ${tone(w.unsoldUsd)}`}>
                      {usd(w.unsoldUsd)}
                      {w.estimated && w.unsoldUsd !== null && (
                        <span
                          className="muted"
                          title="Marked at the current price from the wallet's average buy."
                        >
                          {" "}
                          est.
                        </span>
                      )}
                    </td>
                    <td className={`r num ${tone(w.realizedUsd)}`}>{usd(w.realizedUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function WalletName({ wallet }: { wallet: OverhangWalletRow }) {
  return (
    <>
      <span className="num">{shortAddress(wallet.address)}</span>
      {wallet.label && <span className={`chip${wallet.kol ? " hack-kol" : ""}`}>{wallet.label}</span>}
    </>
  );
}

const tone = (v: number | null) => (v === null || v === 0 ? "" : v > 0 ? "hack-up" : "hack-down");

/** A token price, which for these coins is far below a cent. */
function price(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "–";
  if (v >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toPrecision(3)}`;
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="panel kpi hack-kpi">
      <span className="eyebrow">{label}</span>
      <span className="kpi-value num">{value}</span>
      <span className="muted small">{note}</span>
    </div>
  );
}

/** The four bands on a square-root scale, with a pin at the reading. */
function Meter({ score, byMcap }: { score: number | null; byMcap: boolean }) {
  const at = meterPosition(score);
  return (
    <div className="hack-meter">
      <div
        className="hack-meter-track"
        role="img"
        aria-label={`Overhang ${times(score)} on a scale from 0 to ${METER_MAX}x and over`}
      >
        {OVERHANG_LEVELS.map((l, i) => {
          const from = meterPosition(l.from);
          const to = i + 1 < OVERHANG_LEVELS.length ? meterPosition(OVERHANG_LEVELS[i + 1]!.from) : 1;
          return (
            <span
              key={l.name}
              className={`hack-meter-band tone-${l.tone}`}
              style={{ left: `${from * 100}%`, width: `${(to - from) * 100}%` }}
            />
          );
        })}
        <span className="hack-meter-pin" style={{ left: `${at * 100}%` }} />
      </div>
      <div className="hack-meter-scale" aria-hidden>
        {OVERHANG_LEVELS.map((l, i) => {
          const from = meterPosition(l.from);
          const to = i + 1 < OVERHANG_LEVELS.length ? meterPosition(OVERHANG_LEVELS[i + 1]!.from) : 1;
          return (
            <span key={l.name} style={{ left: `${from * 100}%`, width: `${(to - from) * 100}%` }}>
              <b>{l.name}</b>
              <i className="num">{l.from === 0 ? "0" : `${l.from}x`}</i>
            </span>
          );
        })}
      </div>
      {byMcap && (
        <p className="muted small">
          This coin&apos;s liquidity has not been read, so the meter places it by its unsold profit against
          market cap.
        </p>
      )}
    </div>
  );
}

function Study({ study, loading }: { study: OverhangStudy | null; loading: boolean }) {
  if (!study) {
    return loading ? (
      <section className="panel" aria-busy>
        <Skeleton lines={4} />
      </section>
    ) : null;
  }
  const rates = study.bands.map((b) => bandRate(b));
  const top = Math.max(10, ...rates.map((r) => r ?? 0));
  const overall = study.graded > 0 ? (study.wins / study.graded) * 100 : null;
  return (
    <section className="panel">
      <div className="section-head">
        <div>
          <h3>Does it matter?</h3>
          <p className="muted small">
            TrenchScanner reads the overhang of every coin its models call, at the moment of the call, then
            grades the call: a win is 2x within 15 minutes before a -50% stop. This is how the calls did, by
            the overhang they started with.
          </p>
        </div>
      </div>
      {study.readings === 0 ? (
        <p className="muted">
          No calls have been read yet. The first readings land with the scanner&apos;s next calls.
        </p>
      ) : (
        <>
          <ul className="hack-bands">
            {study.bands.map((b, i) => {
              const rate = rates[i] ?? null;
              const level = overhangLevel(b.from);
              return (
                <li key={b.from}>
                  <span className="hack-band-name">
                    <b>{level?.name}</b>
                    <span className="muted small num">{bandLabel(b)}</span>
                  </span>
                  <span className="hack-band-bar">
                    {rate !== null && (
                      <span
                        className={`hack-band-fill tone-${level?.tone ?? "low"}`}
                        style={{ "--w": `${(rate / top) * 100}%` } as CSSProperties}
                      />
                    )}
                  </span>
                  <span className="hack-band-rate num">
                    {rate !== null ? `${rate.toFixed(0)}%` : b.graded === 0 ? "–" : "too few"}
                  </span>
                  <span className="muted small num hack-band-n">
                    {b.wins} of {b.graded}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="muted small">
            {study.readings} calls read
            {study.since ? ` since ${new Date(study.since).toLocaleDateString()}` : ""}, {study.graded} graded
            {overall !== null ? `, ${overall.toFixed(0)}% reached 2x overall` : ""}. A band shows its rate
            once 20 of its calls are graded.
          </p>
        </>
      )}
    </section>
  );
}

function Recent({
  rows,
  loading,
  open,
}: {
  rows: OverhangRecentRow[] | null;
  loading: boolean;
  open: (mint: string) => void;
}) {
  const now = useNow(30_000);
  if (!rows) {
    return loading ? (
      <section className="panel" aria-busy>
        <Skeleton lines={6} />
      </section>
    ) : null;
  }
  return (
    <section className="panel">
      <div className="section-head">
        <div>
          <h3>Latest calls, read at the call</h3>
          <p className="muted small">
            Each coin&apos;s overhang when a model called it, and again a few minutes on. Pick one to read it
            now.
          </p>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="muted">No calls have been read yet.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Coin</th>
                <th className="r">Called</th>
                <th className="r">Market cap</th>
                <th className="r">Overhang</th>
                <th className="r">Minutes later</th>
                <th className="r">Unsold profit</th>
                <th className="r">2x in 15m</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const basis = r.walletsWithBasis > 0;
                const level = basis ? overhangLevel(r.overhang) : null;
                return (
                  <tr key={`${r.mintAddress}:${r.alertAt}`}>
                    <td>
                      <button className="hack-wallet" onClick={() => open(r.mintAddress)}>
                        <TokenImage
                          url={r.imageUrl}
                          mint={r.mintAddress}
                          size={48}
                          width={24}
                          height={24}
                          className="hack-coin-img"
                          fallback={<span className="hack-coin-img hack-coin-blank" aria-hidden />}
                        />
                        <b>{r.symbol ? `$${r.symbol}` : shortAddress(r.mintAddress)}</b>
                      </button>
                    </td>
                    <td className="r num muted">{ago(r.alertAt, now)}</td>
                    <td className="r num">{usd(r.marketCapUsd)}</td>
                    <td className="r num">
                      {level ? (
                        <span className={`hack-pill tone-${level.tone}`}>
                          {times(r.overhang)} {level.name}
                        </span>
                      ) : (
                        <span className="muted">{basis ? "liquidity not read" : "no cost basis yet"}</span>
                      )}
                    </td>
                    <td className="r num">{times(r.overhangAfter)}</td>
                    <td className="r num">{usd(r.unsoldProfitUsd)}</td>
                    <td className="r">
                      {r.won === null ? (
                        <span className="muted">grading</span>
                      ) : r.won ? (
                        <span className="hack-up">Yes</span>
                      ) : (
                        <span className="muted">No</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
