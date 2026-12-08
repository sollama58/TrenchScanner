import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Card } from "./api";

const api = vi.fn();
vi.mock("./api", async (importOriginal) => ({ ...(await importOriginal<object>()), api }));

const { loadHolderLists, missingHolderLists, resetHolderLists, withHolderLists } =
  await import("./feedHolders");
const { openTokenModal, openTokenModalState, closeTokenModal } = await import("./tokenModal");
const { hasHolderList } = await import("./bubbleMap");

const list = (w: string) => [{ wallet: w, pct: 5 }];

function card(): Card {
  return {
    id: "m1",
    snapshot: { id: "s1", takenAt: "2026-12-08T00:00:00Z", linkedHoldersOmitted: true, linkedClusters: [] },
    latestSnapshot: { id: "s2", takenAt: "2026-12-08T00:05:00Z", linkedHoldersOmitted: true },
  } as unknown as Card;
}

beforeEach(() => {
  resetHolderLists();
  closeTokenModal();
  api.mockReset();
});

describe("feed holder lists", () => {
  it("fetches the left-out lists once and puts them back on the card", async () => {
    api.mockResolvedValue({ holders: { s1: list("a"), s2: list("b") } });
    const c = card();
    expect(missingHolderLists(c)).toEqual(["s1", "s2"]);
    expect(withHolderLists(c)).toBe(c);
    await Promise.all([loadHolderLists(c), loadHolderLists(c)]);
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith("/matches/holders?ids=s1,s2");
    const full = withHolderLists(c);
    expect(full.snapshot.linkedHolders).toEqual(list("a"));
    expect(full.latestSnapshot?.linkedHolders).toEqual(list("b"));
    expect(full.snapshot.linkedHoldersOmitted).toBeUndefined();
    expect(missingHolderLists(c)).toEqual([]);
    await loadHolderLists(c);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("leaves a card that kept its lists alone", () => {
    const c = {
      ...card(),
      snapshot: { id: "s1", takenAt: "x", linkedHolders: list("a") },
    } as unknown as Card;
    const kept = { ...c, latestSnapshot: null } as Card;
    expect(missingHolderLists(kept)).toEqual([]);
    expect(withHolderLists(kept)).toBe(kept);
  });

  it("shows the open token view's card again once its lists land", async () => {
    let answer!: (v: unknown) => void;
    api.mockReturnValue(new Promise((r) => (answer = r)));
    const c = card();
    openTokenModal(c, 1);
    expect(openTokenModalState()?.card.snapshot.linkedHolders).toBeUndefined();
    answer({ holders: { s1: list("a"), s2: list("b") } });
    await vi.waitFor(() =>
      expect(openTokenModalState()?.card.latestSnapshot?.linkedHolders).toEqual(list("b")),
    );
  });

  it("keeps a failed read quiet: the token view falls back to the coin's scans", async () => {
    api.mockRejectedValue(new Error("down"));
    await expect(loadHolderLists(card())).resolves.toBeUndefined();
    expect(missingHolderLists(card())).toEqual(["s1", "s2"]);
  });

  it("doesn't draw from a reading whose list is still on its way", () => {
    expect(
      hasHolderList({ linkedHolders: undefined, linkedClusters: [{}] as never, linkedHoldersOmitted: true }),
    ).toBe(false);
    expect(hasHolderList({ linkedHolders: list("a"), linkedClusters: null })).toBe(true);
  });
});
