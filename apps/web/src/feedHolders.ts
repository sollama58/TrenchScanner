import { api, type Card, type Snapshot } from "./api";

/*
 * The holder lists a signed-in feed card leaves out (the API's withoutHolderLists, owner pick
 * 2026-12-08): they were about two thirds of every feed page and only the token view reads them.
 * It reads them here, by scan id, when a card is opened or hovered (GET /matches/holders), and puts
 * them back on the card it shows. A scan's list doesn't change once written, so each is kept.
 */

type HolderList = NonNullable<Snapshot["linkedHolders"]>;

/** Lists kept, by scan id; the oldest go past this many (a page of cards holds 24 at most). */
const MAX_KEPT = 200;
const kept = new Map<string, HolderList | null>();
const inFlight = new Map<string, Promise<void>>();

function omittedId(s: Snapshot | null): string | null {
  return s?.linkedHoldersOmitted && s.id ? s.id : null;
}

/** The scans of this card whose lists were left out and aren't kept yet. */
export function missingHolderLists(card: Card): string[] {
  return [
    ...new Set([omittedId(card.snapshot), omittedId(card.latestSnapshot)].filter((id): id is string => !!id)),
  ].filter((id) => !kept.has(id));
}

function filled(s: Snapshot): Snapshot {
  const id = omittedId(s);
  if (!id || !kept.has(id)) return s;
  const { linkedHoldersOmitted: _omitted, ...rest } = s;
  return { ...rest, linkedHolders: kept.get(id) ?? null };
}

/** The card with every list kept put back; the same object when there is nothing to put back. */
export function withHolderLists(card: Card): Card {
  const snapshot = filled(card.snapshot);
  const latestSnapshot = card.latestSnapshot && filled(card.latestSnapshot);
  return snapshot === card.snapshot && latestSnapshot === card.latestSnapshot
    ? card
    : { ...card, snapshot, latestSnapshot };
}

/**
 * Fetches the card's left-out lists. Resolves once they are kept, or when the read fails: the
 * token view then reads the coin's scans for its holders, as it does for any card without a list.
 */
export function loadHolderLists(card: Card): Promise<void> {
  const ids = missingHolderLists(card);
  if (ids.length === 0) return Promise.resolve();
  const key = ids.join(",");
  let pending = inFlight.get(key);
  if (!pending) {
    pending = api<{ holders: Record<string, HolderList | null> }>(`/matches/holders?ids=${key}`)
      .then((r) => {
        for (const id of ids) {
          kept.delete(id);
          kept.set(id, r.holders?.[id] ?? null);
        }
        while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
      })
      .catch(() => {})
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  return pending;
}

/** For tests. */
export function resetHolderLists(): void {
  kept.clear();
  inFlight.clear();
}
