import type { CSSProperties } from "react";
import { STYLES, type StyleKind } from "../modelStyle";
import { modelHue } from "../modelColor";
import { PixelBot } from "./PixelBot";

/**
 * The four moving pictures of the Live tab's tour (AboutModal), each starring the models' arcade
 * pixel bots (botSprites.ts). Plain HTML and CSS sized off the scene's own width (container query
 * units in tour.css), so they scale from a phone to the widest tour. Decorative: every page says
 * in words what its picture shows. tour.css moves them and stills them under reduced motion.
 */

const NAME = new Map(STYLES.map((s) => [s.kind, s.name]));

/** One style's bot, in the hue its style name gives it (as on the sign-in parade). */
export function TourBot({
  kind,
  className,
  style,
}: {
  kind: StyleKind;
  className?: string;
  style?: CSSProperties;
}) {
  const name = NAME.get(kind) ?? kind;
  return (
    <span
      className={`ts-bot ${className ?? ""}`}
      style={{ "--h": modelHue(name), ...style } as CSSProperties}
    >
      <PixelBot kind={kind} name={name} />
    </span>
  );
}

const v = (vars: Record<string, string | number>) => vars as CSSProperties;

/** Page 1: launches roll down a belt to the bouncer; the risky ones drop in the bin, the rest ring the bell. */
export function ScanScene() {
  // Which of the coins on the loop fail the door (fixed, so the picture is the same each time).
  const fails = [false, true, true, false, true, true];
  return (
    <div className="ts-scene ts-scan" aria-hidden>
      <div className="ts-floor" />
      <div className="ts-belt" />
      {fails.map((bad, i) => (
        <span key={i} className={`ts-coin ${bad ? "bad" : "good"}`} style={v({ "--i": i })}>
          <i>$</i>
        </span>
      ))}
      <div className="ts-gate">
        <span className="ts-gate-light" />
      </div>
      <TourBot kind="safe" className="ts-bouncer" />
      <div className="ts-alerts">
        <span className="ts-bell">
          <svg viewBox="0 0 24 24">
            <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z" />
            <path d="M10 20a2 2 0 0 0 4 0" />
          </svg>
        </span>
        <span className="ts-alert-card a" />
        <span className="ts-alert-card b" />
      </div>
      <span className="ts-cap l">Every launch</span>
      <span className="ts-cap m">12 checks</span>
      <span className="ts-cap r">Your feed</span>
    </div>
  );
}

/** Page 2: the squad on stage, every style hopping in a wave and calling "!" in turn. */
export function RosterScene() {
  return (
    <div className="ts-scene ts-roster" aria-hidden>
      <div className="ts-spot" />
      <div className="ts-floor" />
      <ul className="ts-squad">
        {STYLES.map((s, i) => (
          <li key={s.kind} style={v({ "--i": i, "--h": modelHue(s.name) })}>
            <span className="ts-call">!</span>
            <TourBot kind={s.kind} />
            <span className="ts-tag">{s.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Bubbles of a made-up holder map: [x%, y%, size, kind]. */
const BUBBLES: [number, number, number, string][] = [
  [30, 30, 15, "c1"],
  [21, 50, 10, "c1"],
  [36, 55, 9, "c1"],
  [24, 72, 7, "c1"],
  [58, 26, 12, "c2"],
  [69, 40, 8, "c2"],
  [52, 66, 11, "kol"],
  [66, 75, 8, "side"],
  [41, 82, 7, "side probable"],
  [80, 62, 9, "risk"],
  [86, 28, 7, "plain"],
  [12, 26, 6, "plain"],
  [92, 80, 6, "plain"],
  [47, 40, 6, "minute"],
  [57, 46, 6, "minute"],
];
const LINKS: [number, number, string][] = [
  [0, 1, "c1"],
  [0, 2, "c1"],
  [1, 3, "c1"],
  [4, 5, "c2"],
  [6, 7, "gold"],
  [6, 8, "gold dotted"],
  [13, 14, "minute"],
];

/** Page 3: a bubble map draws itself while the Pattern Finder sweeps a lens over it. */
export function HoldersScene() {
  return (
    <div className="ts-scene ts-holders" aria-hidden>
      <svg className="ts-links" viewBox="0 0 100 100" preserveAspectRatio="none">
        {LINKS.map(([a, b, k], i) => (
          <line
            key={i}
            className={k}
            pathLength={1}
            x1={BUBBLES[a]![0]}
            y1={BUBBLES[a]![1]}
            x2={BUBBLES[b]![0]}
            y2={BUBBLES[b]![1]}
            style={v({ "--i": i })}
          />
        ))}
      </svg>
      {BUBBLES.map(([x, y, s, k], i) => (
        <span
          key={i}
          className={`ts-bubble ${k}`}
          style={v({ left: `${x}%`, top: `${y}%`, "--s": s, "--i": i })}
        >
          {k === "kol" && <b>KOL</b>}
        </span>
      ))}
      <span className="ts-lens" />
      <TourBot kind="pattern" className="ts-sleuth" />
      <span className="ts-readout">
        Linked <b>13/25</b>
      </span>
    </div>
  );
}

/** Page 4: Team Pick and its mates, with the things you set floating round them. */
export function YoursScene({ guest }: { guest: boolean }) {
  const tiles = guest
    ? ["Connect a wallet", "Live alerts", "Bubble map", "Lighthouse"]
    : ["Filters", "Customize", "Telegram", "Lighthouse"];
  return (
    <div className="ts-scene ts-yours" aria-hidden>
      <div className="ts-floor" />
      <div className="ts-rings">
        <i />
        <i />
      </div>
      <TourBot kind="team" className="ts-captain" />
      {tiles.map((t, i) => (
        <span key={t} className={`ts-tile t${i}`} style={v({ "--i": i })}>
          <TileIcon n={i} guest={guest} />
          {t}
        </span>
      ))}
      <span className="ts-pro">
        <svg viewBox="0 0 24 24">
          <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" />
        </svg>
        PRO
      </span>
    </div>
  );
}

function TileIcon({ n, guest }: { n: number; guest: boolean }) {
  const paths = guest
    ? [
        "M3 7h18v12H3zM16 13h2",
        "M12 3v4M5 12a7 7 0 0 0 14 0",
        "M8 9a3 3 0 1 0 0.1 0M16 14a2 2 0 1 0 0.1 0",
        SUN,
      ]
    : [
        "M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4",
        "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
        "M3 11l18-7-3 16-6-5-3 4v-6z",
        SUN,
      ];
  return (
    <svg viewBox="0 0 24 24">
      <path d={paths[n]} />
    </svg>
  );
}

const SUN =
  "M12 8a4 4 0 1 0 0.1 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5";
