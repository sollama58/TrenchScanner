import type { ModelProfile } from "./api";

/**
 * Each model's trading style, in plain words (user ask 2026-12-08, Models page redesign: styles
 * and characters "should sound neat and cool but be immediately understandable"). A style is read
 * from the API's profile (what it aims for, then how it decides), so a bred recipe taking a seat
 * lands in its style without a change here. The model's own colour (modelColor.ts) keeps two
 * models of one style apart.
 */
export type StyleKind =
  | "net"
  | "sniper"
  | "hunter"
  | "rocket"
  | "pattern"
  | "crowd"
  | "team"
  | "filter"
  | "rules"
  | "hype"
  | "formula"
  | "safe";

export interface TradingStyle {
  kind: StyleKind;
  name: string;
  /** One line on how it trades. */
  blurb: string;
  /** How it decides, in a sentence or two: the home page's model window (user ask 2026-12-09). */
  decides: string;
}

/** The styles in the order the page shelves them: the goal-led styles first, then by method. */
export const STYLES: readonly TradingStyle[] = [
  {
    kind: "net",
    name: "Wide Net",
    blurb: "Alerts often to catch the most runners",
    decides:
      "Alerts on a wide slice of new coins, to catch as many of the runners as it can while its hit rate holds.",
  },
  {
    kind: "sniper",
    name: "Sharpshooter",
    blurb: "Fewer alerts, aimed at a clean 2x",
    decides: "Waits for the setups that most often reached a clean 2x, and lets the rest go by.",
  },
  {
    kind: "hunter",
    name: "Big Game",
    blurb: "Waits for 4x and 10x runs",
    decides: "Holds out for coins whose signals looked like the ones before past 4x and 10x runs.",
  },
  {
    kind: "rocket",
    name: "Moonshot",
    blurb: "Swings for the biggest runs",
    decides: "Swings for the biggest runs. It accepts more misses for the few coins that moon.",
  },
  {
    kind: "pattern",
    name: "Pattern Finder",
    blurb: "Learns which signals came before past runs",
    decides: "Learns if-then rules from thousands of past coins: which signals, together, came before a run.",
  },
  {
    kind: "crowd",
    name: "Crowd Vote",
    blurb: "Many small models vote on every coin",
    decides: "Hundreds of small decision trees each vote on the coin. It alerts when enough of them agree.",
  },
  {
    kind: "team",
    name: "Team Pick",
    blurb: "Combines the other models' calls",
    decides: "Watches the other models' calls and alerts when they line up on the same coin.",
  },
  {
    kind: "filter",
    name: "Rug Filter",
    blurb: "Screens out rugs first, then picks winners",
    decides:
      "Decides in two steps: first it throws out the coins that look like rugs, then it rates what's left.",
  },
  {
    kind: "rules",
    name: "Checklist",
    blurb: "Simple rules you can read line by line",
    decides: "A short list of rules you can read line by line. A coin has to pass every one.",
  },
  {
    kind: "hype",
    name: "Hype Reader",
    blurb: "Reads the story and the buzz on X",
    decides: "Reads the coin's story and the buzz around it on X, alongside the market signals.",
  },
  {
    kind: "formula",
    name: "Number Cruncher",
    blurb: "One weighted formula over the signals",
    decides: "Weighs every signal in one formula and alerts when the score clears its cutoff.",
  },
  {
    kind: "safe",
    name: "Safe Play",
    blurb: "Avoids rugs before chasing gains",
    decides: "Rules out anything that looks like a rug before it looks at how far a coin could run.",
  },
];

const BY_KIND = new Map(STYLES.map((s) => [s.kind, s]));

/** The style for a profile; a model without one (an older API build) reads as a Pattern Finder. */
export function styleOf(profile: ModelProfile | null | undefined): TradingStyle {
  return BY_KIND.get(styleKind(profile))!;
}

function styleKind(p: ModelProfile | null | undefined): StyleKind {
  if (!p) return "pattern";
  switch (p.goal) {
    case "catch":
      return "net";
    case "2x":
      return "sniper";
    case "4x":
    case "10x":
      return "hunter";
    case "moonshot":
      return "rocket";
    case "safe":
      return "safe";
    case "team":
      return "team";
    case "rules":
      return "rules";
    default:
      break;
  }
  switch (p.method) {
    case "team":
      return "team";
    case "rules":
      return "rules";
    case "story":
      return "hype";
    case "two-step":
      return "filter";
    case "forest":
      return "crowd";
    case "formula":
    case "regression":
    case "scales":
      return "formula";
    default:
      return "pattern";
  }
}
