/**
 * One toast per alert across the whole browser (user report 2026-12-17): every open Axiom,
 * Terminal or GMGN tab polls the feed on its own, so each tab that showed toasted the same alert,
 * and a tab left in the background toasted it late, when the reader came back to it. Before a tab
 * shows an alert's toast it claims it from the service worker; only the first claim is granted.
 */

/** Claims kept, by key, with when each was granted. */
export type ToastClaims = Record<string, number>;

/**
 * How long a claim is kept. The feed reaches back 6 hours and a tab forgets an alert 7 hours after
 * the feed stops listing it (content/toasts.ts), so a claim kept 8 hours outlives any tab's memory.
 */
export const CLAIM_KEEP_MS = 8 * 60 * 60_000;

/**
 * How old an alert can be and still toast. A tab only reads the feed while it shows, every 10 s,
 * and the feed is re-read every 10 s: a fresh alert reaches a showing tab well inside a minute.
 * One older than this was missed while no tab showed, and is news only in the side panel.
 */
export const ALERT_TOAST_MAX_AGE_MS = 3 * 60_000;

/** Grants the first claim on `key`, and drops claims older than CLAIM_KEEP_MS. */
export function claimToast(
  claims: ToastClaims,
  key: string,
  now: number,
): { granted: boolean; claims: ToastClaims } {
  const kept: ToastClaims = {};
  for (const [k, at] of Object.entries(claims)) if (now - at <= CLAIM_KEEP_MS) kept[k] = at;
  if (key in kept) return { granted: false, claims: kept };
  kept[key] = now;
  return { granted: true, claims: kept };
}

/** Whether an alert made at `at` (an ISO time) is still fresh enough to toast. */
export function freshAlert(at: string, now: number): boolean {
  const t = Date.parse(at);
  return !Number.isFinite(t) || now - t <= ALERT_TOAST_MAX_AGE_MS;
}

/** What an open Axiom, Terminal or GMGN tab shows, as it tells the service worker. */
export interface PageState {
  tabId: number;
  /** The coin whose page is open, or null on a board. */
  mint: string | null;
  /** The tab is the one showing in its window (and the window isn't minimised). */
  visible: boolean;
  /** The tab's window has the keyboard focus. */
  focused: boolean;
}

/**
 * Where a Second Chance move is told (user report 2026-12-17). Not at all when a tab showing the
 * coin's own page is in front of the reader: they are watching it move. Otherwise its toast goes
 * to one tab only, the showing tab in the focused window, or else any showing tab; none when no
 * tab shows (the notification still tells it).
 */
export function chanceTarget(
  states: readonly PageState[],
  mint: string,
): { watching: boolean; tabId: number | null } {
  const showing = states.filter((s) => s.visible);
  if (showing.some((s) => s.mint === mint)) return { watching: true, tabId: null };
  const pick = showing.find((s) => s.focused) ?? showing[0];
  return { watching: false, tabId: pick?.tabId ?? null };
}
