import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { cardHideSet, changedSettings, DEFAULT_APPEARANCE, defaultLook } from "../appearance";
import { previewCards } from "../customizeSample";
import { AlertCard } from "./AlertCard";

// Alert cards read appearance and trade settings through stores that have no server snapshot.
vi.mock("../appearance", async () => {
  const actual = await vi.importActual<typeof import("../appearance")>("../appearance");
  return { ...actual, useAppearance: () => actual.DEFAULT_APPEARANCE };
});

vi.mock("../proTrade", async () => {
  const actual = await vi.importActual<typeof import("../proTrade")>("../proTrade");
  return { ...actual, useTradeSettings: () => actual.DEFAULT_TRADE_SETTINGS };
});

describe("Customize's live preview (user ask 2026-12-08)", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");

  it("draws the example card with a reading on every tile, so switching one on shows it", () => {
    const [card] = previewCards(now);
    const everything = cardHideSet({
      ...DEFAULT_APPEARANCE,
      hidden: [],
      volume: true,
      reasons: true,
      sniperTop10: true,
      devTile: true,
      largest: true,
      kolBundled: true,
      transferred: true,
      feesBadge: true,
    });
    const html = renderToStaticMarkup(
      <AlertCard card={card!} now={now} labelSource hide={everything} detail={false} links={false} />,
    );
    expect(html).not.toContain("Not checked");
    expect(html).toContain("card-stats");
    expect(html).toContain('class="reasons"');
  });

  it("has four distinct coins for the feed view", () => {
    const cards = previewCards(now);
    expect(cards).toHaveLength(4);
    expect(new Set(cards.map((c) => c.id)).size).toBe(4);
    expect(new Set(cards.map((c) => c.token.symbol)).size).toBe(4);
  });

  it("counts the settings changed from the default look, the hidden list in any order", () => {
    const base = defaultLook(DEFAULT_APPEARANCE);
    expect(changedSettings(base, base)).toBe(0);
    expect(changedSettings({ ...base, hidden: [...base.hidden].reverse() }, base)).toBe(0);
    expect(changedSettings({ ...base, density: "compact", volume: true }, base)).toBe(2);
    expect(changedSettings({ ...base, hidden: [...base.hidden, "age"] }, base)).toBe(1);
  });
});
