import { type CSSProperties, useEffect, useRef, useState } from "react";
import { AboutDetails } from "./AboutDetails";
import { BrainIcon, CloseIcon, SlidersIcon } from "./Icons";
import { HoldersScene, RosterScene, ScanScene, TourBot, YoursScene } from "./TourScenes";
import { GUEST_DELAY_MINUTES } from "../session";
import { useWinTarget, winWindowShort } from "../winTarget";
import { type MeasuredGoals, useMeasuredGoals } from "../measuredGoals";
import type { WinTargetView } from "../api";
import type { StyleKind } from "../modelStyle";
import { pct } from "../format";
import { PRO_MODE_PERKS } from "./ProModeCard";
import "./tour.css";

type Targets = { hitRate2xPct: number; hitRate4xPct: number };

/** The tour's three candidate looks (user ask 2026-12-09: "show me 3 different possible styles"). */
export type TourLook = "arcade" | "spotlight" | "guide";

/**
 * The Live tab's "how this works": a four-page tour in plain words starring the models' pixel bots
 * (user ask 2026-12-09: remake it in four pages, with the new model sprites and animation), with
 * the full fine print one tap away (AboutDetails). A native modal dialog, so Escape, focus and the
 * backdrop come with it; the arrow keys page the tour. It opens by itself the first time a wallet
 * (or a guest) lands on the Live tab (see intro.ts) and from the info button by the feed heading
 * after that.
 */
export function AboutModal({
  open,
  onClose,
  targets,
  guest = false,
  look = "arcade",
}: {
  open: boolean;
  onClose: () => void;
  targets: Targets;
  guest?: boolean;
  look?: TourLook;
}) {
  const win = useWinTarget();
  const measured = useMeasuredGoals(guest);
  return (
    <TourDialog
      open={open}
      onClose={onClose}
      targets={targets}
      guest={guest}
      win={win}
      measured={measured}
      look={look}
    />
  );
}

/** The dialog itself, with what it reads passed in (the preview and tests give it their own). */
export function TourDialog({
  open,
  onClose,
  targets,
  guest,
  win,
  measured,
  look,
}: {
  open: boolean;
  onClose: () => void;
  targets: Targets;
  guest: boolean;
  win: WinTargetView;
  measured: MeasuredGoals | null;
  look: TourLook;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState(0);
  const [details, setDetails] = useState(false);
  const pages = tourPages(targets, guest, win, measured);
  const last = pages.length - 1;
  const at = Math.min(step, last);
  const page = pages[at]!;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setStep(0);
      setDetails(false);
      dialog.showModal();
      // Start on Next, not on the first page tab the dialog would focus.
      dialog.querySelector<HTMLButtonElement>(".tour-next")?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Each page starts at its top.
  useEffect(() => {
    ref.current?.scrollTo?.({ top: 0 });
  }, [at, details]);

  const go = (n: number) => setStep(Math.max(0, Math.min(last, n)));

  const title = details ? "The fine print" : "How TrenchScanner works";
  const close = (
    <button className="ghost icon-btn tour-x" onClick={onClose} aria-label="Close">
      <CloseIcon size={16} />
    </button>
  );

  return (
    <dialog
      ref={ref}
      className={`about-modal tour-modal tour-${look}`}
      aria-labelledby="about-title"
      onClose={(e) => {
        // Only this dialog's own close: a nested dialog's close bubbles up through React.
        if (e.target === e.currentTarget) onClose();
      }}
      // A click on the backdrop lands on the dialog element itself; clicks inside land on its content.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (details) return;
        if (e.key === "ArrowRight") go(at + 1);
        if (e.key === "ArrowLeft") go(at - 1);
      }}
    >
      <div className="about-body">
        {details ? (
          <>
            <header className="about-head">
              <h2 id="about-title">{title}</h2>
              {close}
            </header>
            <button type="button" className="ghost tour-back-link" onClick={() => setDetails(false)}>
              ← Back to the tour
            </button>
            <AboutDetails targets={targets} measured={measured} />
          </>
        ) : (
          <>
            <header className="tour-head">
              <h2 id="about-title" className="tour-brand">
                {title}
              </h2>
              <Progress pages={pages} at={at} go={go} look={look} />
              {close}
            </header>
            <div className="tour-page" key={at} aria-live="polite">
              {look === "guide" ? <GuidePage page={page} /> : <StagePage page={page} look={look} />}
            </div>
            <footer className="tour-foot">
              <button type="button" className="ghost tour-fine" onClick={() => setDetails(true)}>
                Fine print
              </button>
              <div className="tour-nav">
                <button
                  type="button"
                  className="ghost tour-prev"
                  disabled={at === 0}
                  onClick={() => go(at - 1)}
                >
                  Back
                </button>
                {at < last ? (
                  <button type="button" className="button primary tour-next" onClick={() => go(at + 1)}>
                    {look === "arcade" ? "Next ▶" : "Next"}
                  </button>
                ) : (
                  <button type="button" className="button primary tour-next" onClick={onClose}>
                    {look === "arcade" ? "Start ▶" : "Let's go"}
                  </button>
                )}
              </div>
            </footer>
          </>
        )}
      </div>
    </dialog>
  );
}

/** Where you are in the tour: a tab per page, so any page is one tap away. */
function Progress({
  pages,
  at,
  go,
  look,
}: {
  pages: TourPage[];
  at: number;
  go: (n: number) => void;
  look: TourLook;
}) {
  return (
    <div className="tour-progress" role="tablist" aria-label="Tour pages">
      {pages.map((p, i) => (
        <button
          key={p.key}
          type="button"
          role="tab"
          aria-selected={i === at}
          aria-label={`${i + 1}. ${p.title}`}
          className={i === at ? "on" : i < at ? "done" : ""}
          onClick={() => go(i)}
        >
          {look === "guide" && <TourBot kind={p.guide} />}
          <span className="tour-tab-label">{p.tab}</span>
        </button>
      ))}
    </div>
  );
}

const n = (i: number) => ({ "--n": i }) as CSSProperties;

/** Arcade and Spotlight: the page's scene up top, then its words. */
function StagePage({ page, look }: { page: TourPage; look: TourLook }) {
  return (
    <>
      <div className="tour-stage">
        {page.scene}
        {look === "arcade" && <span className="tour-crt" aria-hidden />}
      </div>
      <span className="eyebrow tour-kicker num">{page.kicker}</span>
      <h3 className="tour-title">{page.title}</h3>
      <div className="tour-blocks">
        {page.blocks.map((b, i) => (
          <div key={i} className="tour-block" style={n(i)}>
            {b}
          </div>
        ))}
      </div>
    </>
  );
}

/** Guide: the page's bot says the gist, then hands over the scene and the words as messages. */
function GuidePage({ page }: { page: TourPage }) {
  return (
    <div className="tour-chat">
      <div className="tour-host">
        <span className="tour-guide-pad">
          <TourBot kind={page.guide} />
        </span>
        <span className="tour-guide-name">{page.guideName}</span>
      </div>
      <div className="tour-thread">
        <span className="eyebrow tour-kicker num">{page.kicker}</span>
        <h3 className="tour-title">{page.title}</h3>
        <p className="tour-said" style={n(0)}>
          {page.gist}
        </p>
        <div className="tour-stage tour-block" style={n(1)}>
          {page.scene}
        </div>
        {page.blocks.map((b, i) => (
          <div key={i} className="tour-block tour-bubble" style={n(i + 2)}>
            {b}
          </div>
        ))}
      </div>
    </div>
  );
}

interface TourPage {
  key: string;
  /** The short name on its tab. */
  tab: string;
  kicker: string;
  title: string;
  /** The bot that hosts it (Guide look), and what it says first. */
  guide: StyleKind;
  guideName: string;
  gist: string;
  scene: React.ReactNode;
  blocks: React.ReactNode[];
}

const CHECKS = [
  "Mint Authority revoked",
  "Nobody can freeze your coins",
  "Primary LP Locked",
  "Not a Mayhem Mode launch",
  "Top holders aren't mostly fresh wallets (new, or woken after a week idle)",
  "Top holders aren't mostly empty wallets",
  "Early snipers don't own most of the top bags",
  "The top 10 holders own under 40% of the supply",
  "No single holder owns more than 10% of the supply",
  "Under 20 of the top 25 holders share a funder or a funding minute",
  "Under 21 of the top 25 holders were funded from an exchange",
  "The bonding curve wasn't bought out within 5 seconds of launch",
];

function tourPages(
  t: Targets,
  guest: boolean,
  win: WinTargetView,
  measured: MeasuredGoals | null,
): TourPage[] {
  return [
    {
      key: "scan",
      tab: "Scan",
      kicker: "1 · Scan",
      title: "We find the few coins worth a look",
      guide: "safe",
      guideName: "Safe Play",
      gist: "I check every new coin at the door. Most of them don't get in.",
      scene: <ScanScene />,
      blocks: [
        <p key="lead" className="tour-lead">
          Hundreds of meme coins launch on Pump.fun every hour and most go nowhere. TrenchScanner watches
          every one, and a coin has to pass all twelve of these checks before you or the models see it.
        </p>,
        <ul key="checks" className="tour-checks">
          {CHECKS.map((c, i) => (
            <li key={c} style={n(i)}>
              {c}
            </li>
          ))}
        </ul>,
        <p key="note" className="tour-note">
          The wallet checks take a paid lookup each, so some may read &ldquo;Not checked&rdquo; when an alert
          goes out: not looked at yet, not clean. You decide and you trade. We never touch your money, and
          nothing here is financial advice.
        </p>,
      ],
    },
    {
      key: "call",
      tab: "Call",
      kicker: "2 · Call",
      title: "Your filters and the models call the alerts",
      guide: "sniper",
      guideName: "Sharpshooter",
      gist: "We're the models. Twelve trading styles, and each of us calls coins our own way.",
      scene: <RosterScene />,
      blocks: [
        <div key="pair" className="tour-pair">
          <div>
            <span className="pill pill-mine">
              <SlidersIcon size={12} /> Your alert
            </span>
            <p>
              A coin that matches a filter you&apos;ve switched on in the Filters tab. If a rule needs a
              wallet check, it waits for that check before it pings you.
            </p>
          </div>
          <div>
            <span className="pill pill-model">
              <BrainIcon size={12} /> Model
            </span>
            <p>
              A bot that studied thousands of past coins says &ldquo;this one!&rdquo;, with how sure it is
              from 0 to 100. Each has a style: the Sharpshooter aims for a clean 2x, Big Game waits for 10x.
            </p>
          </div>
        </div>,
        <div key="goal" className="tour-goal">
          <ul className="tour-tiers" aria-label="How alerts are graded">
            <li>
              <b className="good">✓</b>
              <b className="tier-x num">2x</b>
              <span>in {winWindowShort(win)}</span>
            </li>
            <li>
              <b className="good">✓✓</b>
              <b className="tier-x num">4x</b>
              <span>in 30 min</span>
            </li>
            <li>
              <b className="good">✓✓✓</b>
              <b className="tier-x num">10x</b>
              <span>in 1 hour</span>
            </li>
          </ul>
          <p>
            Every alert is graded from{" "}
            {win.base === "fill" ? "a price you could really have bought at" : "its price when it alerted"}.{" "}
            {measured && (
              <>
                Over the last {measured.days} days <b>{pct(measured.rate2xPct, 1)}</b> of model alerts doubled
                within {winWindowShort(win)}
                {measured.rate4xPct !== null && (
                  <>
                    {" "}
                    and <b>{pct(measured.rate4xPct, 1)}</b> reached 4x
                  </>
                )}
                .{" "}
              </>
            )}
            Our long-term aim: <b>{t.hitRate2xPct}%</b> of alerts double, <b>{t.hitRate4xPct}%</b> reach 4x,
            and the models catch <b>75%</b> of all the coins that double.
          </p>
        </div>,
      ],
    },
    {
      key: "holders",
      tab: "Holders",
      kicker: "3 · Holders",
      title: "See who really holds the coin",
      guide: "pattern",
      guideName: "Pattern Finder",
      gist: "One buyer can hide behind a dozen wallets. I follow the money back to who paid for them.",
      scene: <HoldersScene />,
      blocks: [
        <p key="lead" className="tour-lead">
          For each top-25 wallet we look up who paid for it, and wallets with the same funder count as one
          buyer.
        </p>,
        <ul key="keys" className="tour-keys">
          <li>
            <b>Linked</b> on each card counts the top 25 that share a funder or a funding minute, as 13/25,
            and turns red at 20/25.
          </li>
          <li>
            <b>The bubble map</b> in the coin window sizes each holder by its share. One colour is one funder,
            a red ring a risky wallet or known dumper, a dotted ring the same funding minute. Tap a cluster to
            list its wallets.
          </li>
          <li>
            <b className="tour-gold">KOLs</b> (the traders people follow) show in gold with every wallet tied
            to them: a Known Side, a wallet the KOL funded, or a Probable side (dotted, &ldquo;side?&rdquo;)
            that keeps buying its coins minutes behind it. That share is the card&apos;s KOL bundled figure.
          </li>
        </ul>,
        ...(guest
          ? [
              <p key="guest" className="tour-note">
                The bubble map comes with a connected wallet.
              </p>,
            ]
          : []),
      ],
    },
    {
      key: "yours",
      tab: guest ? "Join" : "Yours",
      kicker: guest ? "4 · Join" : "4 · Yours",
      title: guest ? "You're looking around as a guest" : "Make the feed yours",
      guide: "team",
      guideName: "Team Pick",
      gist: guest
        ? `You see our calls ${GUEST_DELAY_MINUTES} minutes late. Connect a wallet and we call them to you live.`
        : "Set us up how you like. We'll be watching the trenches.",
      scene: <YoursScene guest={guest} />,
      blocks: [
        guest ? (
          <p key="lead" className="tour-lead">
            You see the top models&apos; alerts {GUEST_DELAY_MINUTES} minutes after they raise them. Connect a
            wallet to get them live, plus your own filters, model picks, alerts and stats, the bubble map and
            the free Side Wallet Checker.
          </p>
        ) : (
          <ul key="keys" className="tour-keys">
            <li>
              <b>Filters</b>: keep up to ten and switch each on or off. Several can alert at once.
            </li>
            <li>
              <b>Customize</b>, beside the feed: hide alerts below a market cap you set, and pick each
              card&apos;s tiles.
            </li>
            <li>
              <b>Telegram</b>: get the Live feed&apos;s alerts, or a set of your own, in a chat.
            </li>
          </ul>
        ),
        <div key="tools" className="tour-duo">
          <div>
            <b>The Lighthouse</b>
            <p>
              In Utilities: how every coin that got past the bouncer did, and its weather gauge, hot or cold
              against the past week. Size up on a hot day, sit out a cold one.
            </p>
          </div>
          <div className="tour-pro-box">
            <b>Pro Mode</b>
            <p>For the 250 largest $ASDFASDFA holders, on by itself within minutes:</p>
            <ul className="tour-chips">
              {PRO_MODE_PERKS.map((p) => (
                <li key={p.title} title={p.text}>
                  {p.title}
                </li>
              ))}
            </ul>
          </div>
        </div>,
        <p key="again" className="tour-note">
          Tap the ⓘ by the feed title to see this tour again.
        </p>,
      ],
    },
  ];
}
