/**
 * Opens one of the Utilities tab's tool modals from elsewhere (the Utility pullout's "Manage
 * labels"). The tab is lazy, so the ask is kept until it mounts and takes it; a mounted tab hears
 * it at once. Replaced a scroll to the tool rail's anchor, which #1382's tiles removed (audit
 * 2026-12-08).
 */
const EVENT = "ts:utility-tool";
let pending: string | null = null;

export function requestUtilityTool(tool: string): void {
  pending = tool;
  window.dispatchEvent(new Event(EVENT));
}

/** The tool asked for and not yet opened, if any; taking it clears it. */
export function takeUtilityTool(): string | null {
  const tool = pending;
  pending = null;
  return tool;
}

/** Calls `onAsk` whenever a tool is asked for while the tab is mounted; returns the unsubscribe. */
export function onUtilityTool(onAsk: () => void): () => void {
  window.addEventListener(EVENT, onAsk);
  return () => window.removeEventListener(EVENT, onAsk);
}
