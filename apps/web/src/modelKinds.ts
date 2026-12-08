import type { Leaderboard } from "./api";
import { peek } from "./cache";
import { MEASURED_GOAL_DAYS } from "./measuredGoals";
import { styleOf, type StyleKind } from "./modelStyle";

/**
 * Each model's trading style by name, for the feed's model chips to show its pixel bot (user pick
 * 2026-12-08). Read from the leaderboard the app already loads at boot (measuredGoals.ts), never
 * fetched for this: until a board is cached the chips keep their colour dot.
 */
const memo = new WeakMap<Leaderboard, Map<string, StyleKind>>();

export function kindsOf(board: Pick<Leaderboard, "entries">): Map<string, StyleKind> {
  const kinds = new Map<string, StyleKind>();
  for (const e of board.entries ?? []) kinds.set(e.name.trim().toLowerCase(), styleOf(e.profile).kind);
  return kinds;
}

/** The style of the model with this name, or null when no board is cached or the name isn't on it. */
export function modelKind(name: string | null | undefined): StyleKind | null {
  if (!name) return null;
  for (const scope of ["/curated", "/guest"]) {
    const board = peek<Leaderboard>(`${scope}/models?days=${MEASURED_GOAL_DAYS}`)?.data;
    if (!board || !Array.isArray(board.entries)) continue;
    let kinds = memo.get(board);
    if (!kinds) {
      kinds = kindsOf(board);
      memo.set(board, kinds);
    }
    const kind = kinds.get(name.trim().toLowerCase());
    if (kind) return kind;
  }
  return null;
}
