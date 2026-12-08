import type { CuratedStats, Leaderboard, LeaderboardEntry } from "../api";
import { pct } from "../format";
import { modelColor } from "../modelColor";
import { ArrowRightIcon } from "./Icons";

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

/** The models this reader follows, as the board lists them. */
export function followedModels(board: Leaderboard | null): LeaderboardEntry[] {
  if (!board) return [];
  return board.entries.filter((e) => board.selectedModels.includes(e.id));
}

/** "41% 2x · 24h", or what the model is doing when it has no rate yet. */
export function modelRecordText(e: LeaderboardEntry): string {
  if (e.status === "untrained") return "Training";
  if (e.status === "silent") return "Quiet";
  const day = e.last24h;
  if (day && day.graded > 0 && day.hitRate2xPct !== null) return `${pct(day.hitRate2xPct)} 2x · 24h`;
  return "Calling";
}

export function FeedHeadline({
  stats,
  board,
  modelsOn,
  onModels,
}: {
  stats: CuratedStats | null;
  board: Leaderboard | null;
  modelsOn: boolean;
  onModels: () => void;
}) {
  const figures = headlineFigures(stats, board?.targets.hitRate2xPct ?? 75);
  const models = modelsOn ? followedModels(board) : [];
  if (figures.length === 0 && models.length === 0) return null;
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
      {models.length > 0 && (
        <div className="feed-models" aria-label="Models you follow">
          {models.map((e) => (
            <button
              key={e.id}
              type="button"
              className="feed-model"
              style={{ "--mc": modelColor(e.name) } as React.CSSProperties}
              onClick={onModels}
              title={`${e.name}: ${e.summary ?? e.description}`}
            >
              <span className="model-chip-dot" aria-hidden />
              <span className="feed-model-name">{e.name}</span>
              <span className="feed-model-rec">{modelRecordText(e)}</span>
            </button>
          ))}
          <button
            type="button"
            className="feed-model more"
            onClick={onModels}
            title="Pick the models you follow"
          >
            Models <ArrowRightIcon size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
