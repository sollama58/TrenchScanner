import type { Card } from "./api";
import { loadHolderLists, missingHolderLists, withHolderLists } from "./feedHolders";

/**
 * The open token modal, held above the feed rather than inside the card that opened it. A card
 * leaves the feed for many reasons while its modal is open (the visibility cutoff in Customize, the
 * feed's length cap, a filter or model toggled off), and the modal stays until its reader closes
 * it. The card keeps the modal's copy fresh while it's still on screen; once it's gone, the last
 * copy it sent stays up.
 */
export type OpenTokenModal = { card: Card; now: number };

let current: OpenTokenModal | null = null;
/** The card as it was handed in, before its left-out holder lists were put back (feedHolders.ts). */
let given: Card | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

export function subscribeTokenModal(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openTokenModalState(): OpenTokenModal | null {
  return current;
}

/** Opens the modal on this card, replacing any other. */
export function openTokenModal(card: Card, now: number): void {
  given = card;
  current = { card: withHolderLists(card), now };
  emit();
  fillHolderLists(card);
}

/** A newer copy of the card whose modal is open; a no-op for any other card. */
export function refreshTokenModal(card: Card, now: number): void {
  if (!current || current.card.id !== card.id) return;
  if (given === card && current.now === now) return;
  given = card;
  current = { ...current, card: withHolderLists(card), now };
  emit();
  fillHolderLists(card);
}

export function closeTokenModal(): void {
  if (!current) return;
  current = null;
  given = null;
  emit();
}

/** Reads the open card's left-out holder lists, then shows the card again with them. */
function fillHolderLists(card: Card): void {
  if (missingHolderLists(card).length === 0) return;
  void loadHolderLists(card).then(() => {
    if (!current || given !== card) return;
    const card2 = withHolderLists(card);
    if (card2 === current.card) return;
    current = { ...current, card: card2 };
    emit();
  });
}
