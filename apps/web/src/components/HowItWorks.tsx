import type { CSSProperties } from "react";
import type { StyleKind } from "../modelStyle";
import { useWinTarget, winRuleShort } from "../winTarget";
import { ArcadeCard } from "./ArcadeParts";
import { PixelBot } from "./PixelBot";
import "./howItWorks.css";

/** Where an alert can land. */
export const ALERT_PLACES = ["Live feed", "Telegram", "Chrome extension", "Your AI agent"];

/**
 * The narrowing stairs, widest first: every coin, then fewer at each step. The widths and coin
 * counts are a picture of the narrowing, not measured counts. The last step is "alerted", never
 * "called" (user ask 2026-12-09: the site says alert, not call).
 */
export const STAIRS: {
  w: number;
  head: string;
  line: string;
  kind: StyleKind;
  name: string;
  coins: number;
}[] = [
  {
    w: 100,
    head: "EVERY NEW COIN",
    line: "Pump.fun launches and revivals, every minute",
    kind: "net",
    name: "Wide Net",
    coins: 14,
  },
  {
    w: 74,
    head: "PASSES THE RUG SCREEN",
    line: "Bundles, snipers and traps knocked out",
    kind: "filter",
    name: "Rug Filter",
    coins: 9,
  },
  {
    w: 50,
    head: "SCORED BY 12 MODELS",
    line: "Each reads the chart, holders and the story",
    kind: "crowd",
    name: "Crowd Vote",
    coins: 5,
  },
  {
    w: 30,
    head: "ALERTED",
    line: "Only what clears a model's bar",
    kind: "sniper",
    name: "Sharpshooter",
    coins: 2,
  },
];

/**
 * The home page's "how it works" panel, between the bots and the moving picture (user pick
 * 2026-12-09, "Stairs" of four takes): every new coin in, a few alerts out, each step with a bot,
 * then where alerts land and how they are graded. The win rule is the one the site reports on.
 */
export function HowItWorks() {
  const rule = winRuleShort(useWinTarget());
  return (
    <ArcadeCard title="EVERY COIN IN, A FEW ALERTS OUT" className="hiw">
      <div className="hiw-body">
        <ol className="hiw-steps">
          {STAIRS.map((r) => (
            <li key={r.head} style={{ "--w": `${r.w}%` } as CSSProperties}>
              <div className="hiw-bar">
                <span className="hiw-coins" aria-hidden>
                  {Array.from({ length: r.coins }, (_, i) => (
                    <i key={i} />
                  ))}
                </span>
                <span className="hiw-bar-bot">
                  <PixelBot kind={r.kind} name={r.name} />
                </span>
              </div>
              <div>
                <h3>{r.head}</h3>
                <p>{r.line}</p>
              </div>
            </li>
          ))}
        </ol>
        <aside className="hiw-side">
          <div className="hiw-panel">
            <p className="hiw-k">THEN IT&apos;S YOURS</p>
            <ul className="hiw-list">
              {ALERT_PLACES.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
          <div className="hiw-panel">
            <p className="hiw-k">SCORED IN THE OPEN</p>
            <p>An alert wins at {rule}. Every model&apos;s record is public.</p>
          </div>
        </aside>
      </div>
    </ArcadeCard>
  );
}
