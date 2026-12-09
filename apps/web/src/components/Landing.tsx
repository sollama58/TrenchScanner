import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Card, Leaderboard, User } from "../api";
import { usePolling, useNow } from "../hooks";
import { kindsOf } from "../modelKinds";
import { modelHue } from "../modelColor";
import { STYLES, type StyleKind, type TradingStyle } from "../modelStyle";
import { MEASURED_GOAL_DAYS } from "../measuredGoals";
import { GUEST_DELAY_MINUTES } from "../session";
import { signedPct, usd } from "../format";
import { isLoginHash, LOGIN_HASH } from "../routes";
import type { GuestPage } from "../tabs/GuestLiveTab";
import { fmt, type ShowcaseBest, useSignInFlow } from "./SignIn";
import { ArcadeCard, ArcadeSteps } from "./ArcadeParts";
import { PixelBot } from "./PixelBot";
import { TrenchScene } from "./TrenchScene";
import { HowItWorks } from "./HowItWorks";
import { InstallAppButton } from "./InstallApp";
import "./arcade.css";

/**
 * The dashboard's signed-out pages in the Arcade look (user picks 2026-12-09: Arcade of four home
 * page styles, then its calmer "Daylight" take, in dark): the home page, with the default models'
 * best alert of the day beside the bot that called it, and #login, where a visitor signs in.
 * Subscribing, for a wallet without access, is the next step (SubscribeScreen.tsx). Text kept to a
 * minimum (user ask). index.html's boot script starts this page's reads (/guest/best, /guest/feed,
 * the sign-in notices) on a first visit.
 */
export function Landing({ onSignedIn, onGuest }: { onSignedIn: (u: User) => void; onGuest: () => void }) {
  // Run here rather than on the login screen: back from Google or X lands wherever Privy returns to,
  // and finishing that sign-in must not wait for someone to open #login.
  const flow = useSignInFlow(onSignedIn);
  const login = useLoginHash() || flow.busy === "privy";
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [login]);
  return (
    <div className="arc arc-landing">
      <nav className="arc-nav">
        <a className="arc-brand" href="#">
          TRENCHSCANNER
        </a>
        {login ? (
          <a className="arc-nav-link" href="#">
            Back
          </a>
        ) : (
          <a className="arc-nav-link" href={`#${LOGIN_HASH}`}>
            Sign in
          </a>
        )}
      </nav>
      {login ? <LoginScreen flow={flow} onGuest={onGuest} /> : <HomeScreen onGuest={onGuest} />}
    </div>
  );
}

/** Whether the address is #login, following it as it changes. */
function useLoginHash(): boolean {
  const [login, setLogin] = useState(isLoginHash);
  useEffect(() => {
    const on = () => setLogin(isLoginHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return login;
}

function HomeScreen({ onGuest }: { onGuest: () => void }) {
  return (
    <main className="arc-home">
      <section className="arc-hero">
        <div className="arc-hero-text">
          <h1>Bots that read the trenches.</h1>
          <p className="arc-lead">Twelve models scan every new Solana coin and alert on a few.</p>
          <div className="arc-cta">
            <a className="arc-btn" href={`#${LOGIN_HASH}`}>
              SIGN IN
            </a>
            <button type="button" className="arc-btn arc-btn-alt" onClick={onGuest}>
              LOOK AROUND
            </button>
          </div>
          {/* Phones and tablets without the app installed only. */}
          <InstallAppButton />
        </div>
        <BestCall />
      </section>
      <Cast />
      <HowItWorks />
      <ArcadeCard title="IN THE TRENCH" className="arc-scene">
        <TrenchScene />
      </ArcadeCard>
    </main>
  );
}

/** "1h 22m", "45m": how long a call took to reach its peak, or null when that isn't known. */
export function peakAfter(card: Pick<Card, "matchedAt" | "curated">): string | null {
  const at = card.curated?.peakAt;
  if (!at) return null;
  const min = Math.round((Date.parse(at) - Date.parse(card.matchedAt)) / 60_000);
  if (!Number.isFinite(min) || min < 0) return null;
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
}

/** A return with its sign and thousands commas: +3,137%. */
export function bigPct(value: number | null | undefined): string {
  return signedPct(value, 0).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }).toUpperCase();

/**
 * The day's best alert beside the pixel bot of the model that called it: the same real alert the
 * old sign-in page showed (GET /guest/best, user decision 2026-10-18), else the latest call as
 * guests see it. Never a made-up one (user ask 2026-10-23).
 */
function BestCall() {
  const best = usePolling<ShowcaseBest>("/guest/best", 60_000);
  const latest = usePolling<GuestPage>("/guest/feed?page=1", 60_000);
  // The caller's bot needs its trading style, read from the guest leaderboard.
  const board = usePolling<Leaderboard>(`/guest/models?days=${MEASURED_GOAL_DAYS}`, 600_000);
  useNow(60_000);
  const top = best.data?.match ?? null;
  const card = top ?? (best.data || best.error ? (latest.data?.matches[0] ?? null) : null);
  const isBest = card !== null && card === top;
  const delay = latest.data?.delayMinutes ?? GUEST_DELAY_MINUTES;

  if (!card) {
    const settled = (best.data || best.error) && (latest.data || latest.error);
    return (
      <ArcadeCard title="BEST ALERT TODAY" className="arc-call arc-call-empty">
        <div className="arc-call-body">
          <PixelBot kind="pattern" name="Pattern Finder" />
          <p className="arc-dim" role="status">
            {!settled
              ? "Loading the day's calls…"
              : best.error && latest.error
                ? "The feed didn't answer. Try again in a minute."
                : "No calls yet today."}
          </p>
        </div>
      </ArcadeCard>
    );
  }

  const model = card.curated?.modelName ?? card.filter?.name ?? "A model";
  const kind: StyleKind =
    (board.data ? kindsOf(board.data).get(model.trim().toLowerCase()) : undefined) ?? "pattern";
  const at = card.alertMcapUsd ?? card.snapshot.marketCapUsd ?? null;
  const peakPct = card.curated?.peakPct ?? card.peakReturnPct;
  const peak = card.curated?.peakMcapUsd ?? (at != null && peakPct != null ? at * (1 + peakPct / 100) : null);
  const after = peakAfter(card);

  return (
    <ArcadeCard
      title={isBest ? "BEST ALERT TODAY" : `LATEST ALERT · ${delay} MIN LATE`}
      aside={dayOf(card.matchedAt)}
      className="arc-call"
    >
      <div className="arc-call-body">
        <PixelBot kind={kind} name={model} />
        <div>
          <div className="arc-pct">{bigPct(peakPct)}</div>
          <div className="arc-sym">${card.token.symbol}</div>
          <div className="arc-dim">
            alerted by <i style={{ color: `hsl(${modelHue(model)} 85% 70%)` }}>{model}</i>
          </div>
        </div>
      </div>
      <dl className="arc-stats">
        <div>
          <dt>Alert</dt>
          <dd>{usd(at)}</dd>
        </div>
        <div>
          <dt>Peak</dt>
          <dd>{usd(peak)}</dd>
        </div>
        {after != null && (
          <div>
            <dt>To peak</dt>
            <dd>{after}</dd>
          </div>
        )}
        {after == null && (
          <div>
            <dt>Now</dt>
            <dd>{usd(card.currentMarketCapUsd)}</dd>
          </div>
        )}
      </dl>
    </ArcadeCard>
  );
}

/**
 * The twelve trading styles' bots, each on its own tile. A tile opens that style's window: its bot,
 * its one line, and how it decides (user ask 2026-12-09).
 */
function Cast() {
  const [open, setOpen] = useState<TradingStyle | null>(null);
  return (
    <>
      <ul className="arc-cast" aria-label="The models' trading styles">
        {STYLES.map((s) => (
          <li key={s.kind}>
            <button type="button" onClick={() => setOpen(s)} aria-haspopup="dialog">
              <PixelBot kind={s.kind} name={s.name} />
              <span>{s.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {open && <ModelWindow style={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** A trading style's window: a smaller, simpler cousin of the Models page's model window. */
export function ModelWindow({ style, onClose }: { style: TradingStyle; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const hue = modelHue(style.name);
  return (
    <dialog
      ref={ref}
      className="arc arc-model"
      aria-labelledby="arc-model-name"
      onClose={onClose}
      // A click on the backdrop (the dialog element itself, outside its card) closes it.
      onClick={(e) => {
        if (e.target === e.currentTarget) ref.current?.close();
      }}
    >
      <div className="arc-card">
        <header className="arc-card-bar">
          <span>MODEL STYLE</span>
          <button
            type="button"
            className="arc-model-x"
            onClick={() => ref.current?.close()}
            aria-label="Close"
          >
            ✕
          </button>
        </header>
        <div className="arc-model-stage" style={{ "--h": hue } as CSSProperties}>
          <PixelBot kind={style.kind} name={style.name} />
        </div>
        <div className="arc-card-body">
          <h2 id="arc-model-name" style={{ color: `hsl(${hue} 85% 70%)` }}>
            {style.name}
          </h2>
          <p className="arc-model-blurb">{style.blurb}.</p>
          <p className="arc-k">HOW IT DECIDES</p>
          <p className="arc-dim">{style.decides}</p>
        </div>
      </div>
    </dialog>
  );
}

function LoginScreen({ flow, onGuest }: { flow: ReturnType<typeof useSignInFlow>; onGuest: () => void }) {
  const { wallets, searching, busy, error, privy, free, connect, emailSignIn } = flow;
  return (
    <main className="arc-login">
      <section className="arc-hero arc-login-grid">
        <div className="arc-hero-text">
          <ArcadeSteps at={1} />
          <h1>Sign in.</h1>
          <p className="arc-lead">
            Your wallet signs a message. It&apos;s free, and nothing is sent on-chain.
          </p>
        </div>
        <div className="arc-login-more">
          <div className="arc-login-guest">
            <button type="button" className="arc-btn arc-btn-alt" disabled={busy !== null} onClick={onGuest}>
              LOOK AROUND
            </button>
            <span className="arc-dim arc-small">as a guest, alerts {GUEST_DELAY_MINUTES} min late</span>
          </div>
          <p className="arc-dim arc-small arc-phone-tip">
            On a phone? Open Settings on your signed-in desktop and scan its QR code.
          </p>
        </div>

        <ArcadeCard title="SELECT WALLET" className="arc-signin" busy={busy !== null}>
          <span className="arc-peek" aria-hidden>
            <PixelBot kind="safe" name="Safe Play" />
          </span>
          {wallets.length === 0 && searching ? (
            <p className="arc-dim arc-pad" role="status">
              Looking for wallets in this browser…
            </p>
          ) : wallets.length === 0 ? (
            <div className="arc-pad" role="status">
              <p>No Solana wallet in this browser.</p>
              <p className="arc-dim arc-small">
                Install{" "}
                <a href="https://phantom.app" target="_blank" rel="noreferrer">
                  Phantom
                </a>{" "}
                or{" "}
                <a href="https://solflare.com" target="_blank" rel="noreferrer">
                  Solflare
                </a>{" "}
                and reload. Already installed? Allow it on this site.
              </p>
            </div>
          ) : (
            <div className="arc-wallets">
              {wallets.map((w) => (
                <button
                  key={w.key}
                  type="button"
                  className="arc-wallet"
                  disabled={busy !== null}
                  onClick={() => void connect(w)}
                >
                  {w.icon ? (
                    <img src={w.icon} alt="" width={28} height={28} />
                  ) : (
                    <span className="arc-wallet-letter" aria-hidden>
                      {w.name.charAt(0)}
                    </span>
                  )}
                  <span className="arc-wallet-name">
                    {busy === w.key ? "Approve in your wallet…" : w.name}
                  </span>
                  <span className="arc-wallet-go" aria-hidden>
                    →
                  </span>
                </button>
              ))}
            </div>
          )}

          {privy?.enabled && (
            <div className="arc-email">
              <button
                type="button"
                className="arc-wallet"
                disabled={busy !== null}
                onClick={() => void emailSignIn()}
              >
                <span className="arc-wallet-letter" aria-hidden>
                  @
                </span>
                <span className="arc-wallet-name">
                  {busy === "privy" ? "Waiting for sign-in…" : "Email, Google or X"}
                </span>
                <span className="arc-wallet-go" aria-hidden>
                  →
                </span>
              </button>
              <p className="arc-dim arc-small">
                {privy.signupsOpen === false
                  ? "New email sign-ups are full; accounts made before still sign in."
                  : "Makes you a new wallet, separate from any wallet sign-in."}
              </p>
            </div>
          )}
          {error && (
            <p className="arc-error" role="alert">
              {error}
            </p>
          )}
          {free && (
            <p className="arc-free" role="status">
              {free.phase === "open"
                ? `Free access is open: sign in before ${fmt(free.signInEndsAt)} to use everything until ${fmt(free.accessEndsAt)}.`
                : `Free access opens ${fmt(free.signInStartsAt)}: sign in then to use everything until ${fmt(free.accessEndsAt)}.`}
            </p>
          )}
        </ArcadeCard>
      </section>
    </main>
  );
}
