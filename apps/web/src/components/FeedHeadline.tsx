import type { CuratedStats, Leaderboard } from "../api";
import { pct } from "../format";

/** One figure in the Live feed's headline row. */
export interface HeadlineFigure {
  label: string;
  value: string;
  /** How the value is drawn: the ember gradient, the win green, or plain. */
  tone?: "ember" | "good" | "bad";
  title?: string;
}

/**
 * The headline figures over the feed (Ember redesign, user ask 2026-12-08), all from GET
 * /curated/stats and the models board the Live tab already reads: the pace, the 2x rate against
 * the goal, and how the market is running. Figures the API hasn't sent are left out.
 */
export function headlineFigures(stats: CuratedStats | null, goalPct: number): HeadlineFigure[] {
  if (!stats) return [];
  const f = stats.feed;
  const out: HeadlineFigure[] = [
    { label: "Alerts 24h", value: f.pace.alerts24h.toLocaleString("en-US") },
    { label: "Alerts 7d", value: f.alerts7d.toLocaleString("en-US") },
  ];
  if (f.hitRatePct !== null)
    out.push({
      label: "2x rate",
      value: pct(f.hitRatePct),
      tone: f.hitRatePct >= goalPct ? "good" : "ember",
      title: `${f.wins.toLocaleString("en-US")} of ${f.graded.toLocaleString("en-US")} graded alerts reached 2x. The goal is ${goalPct}%.`,
    });
  out.push({ label: "Goal", value: `${goalPct}%`, title: "The 2x hit rate TrenchScanner is working toward" });
  const market = stats.market;
  if (market && market.condition !== "unknown")
    out.push({
      label: "Market",
      value: market.condition === "hot" ? "Hot" : market.condition === "cold" ? "Cold" : "Normal",
      tone: market.condition === "hot" ? "good" : market.condition === "cold" ? "bad" : undefined,
      title:
        market.recentRatePct !== null && market.trailingRatePct !== null
          ? `Launches doubling ${pct(market.recentRatePct)} of the time in the last ${market.recentHours}h, against ${pct(market.trailingRatePct)} over ${market.trailingDays} days`
          : undefined,
    });
  return out;
}

/**
 * The figures row over the feed. The models strip that sat under it is gone (user ask
 * 2026-12-08: with every model followed it ran to four rows); the Models tab has them.
 */
export function FeedHeadline({ stats, board }: { stats: CuratedStats | null; board: Leaderboard | null }) {
  const figures = headlineFigures(stats, board?.targets.hitRate2xPct ?? 75);
  if (figures.length === 0) return null;
  return (
    <div className="feed-headline">
      {figures.length > 0 && (
        <dl className="feed-figures">
          {figures.map((f) => (
            <div key={f.label} className="feed-figure" title={f.title}>
              <dt>{f.label}</dt>
              <dd className={`num${f.tone ? ` tone-${f.tone}` : ""}`}>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
