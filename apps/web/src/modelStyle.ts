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
}

/** The styles in the order the page shelves them: the goal-led styles first, then by method. */
export const STYLES: readonly TradingStyle[] = [
  { kind: "net", name: "Wide Net", blurb: "Alerts often to catch the most runners" },
  { kind: "sniper", name: "Sharpshooter", blurb: "Fewer alerts, aimed at a clean 2x" },
  { kind: "hunter", name: "Big Game", blurb: "Waits for 4x and 10x runs" },
  { kind: "rocket", name: "Moonshot", blurb: "Swings for the biggest runs" },
  { kind: "pattern", name: "Pattern Finder", blurb: "Learns which signals came before past runs" },
  { kind: "crowd", name: "Crowd Vote", blurb: "Many small models vote on every coin" },
  { kind: "team", name: "Team Pick", blurb: "Combines the other models' calls" },
  { kind: "filter", name: "Rug Filter", blurb: "Screens out rugs first, then picks winners" },
  { kind: "rules", name: "Checklist", blurb: "Simple rules you can read line by line" },
  { kind: "hype", name: "Hype Reader", blurb: "Reads the story and the buzz on X" },
  { kind: "formula", name: "Number Cruncher", blurb: "One weighted formula over the signals" },
  { kind: "safe", name: "Safe Play", blurb: "Avoids rugs before chasing gains" },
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
