import { describe, expect, it } from "vitest";
import { allowedSiteCall, heldBackSiteCall } from "./extensionSite.js";

const MINT = "BVXVMquVbi7CtKVP3nE6TMYHwtTmRo4sQni6omFPpump";

describe("heldBackSiteCall", () => {
  const trades = allowedSiteCall({ method: "GET", path: `/tokens/${MINT}/trades/live?after=0&wait=1` })!;
  const card = allowedSiteCall({ method: "GET", path: `/tokens/${MINT}/card` })!;

  it("replays every map read while the map's live trades are on", () => {
    expect(heldBackSiteCall(trades, { mapLiveTrades: true })).toBeNull();
    expect(heldBackSiteCall(card, { mapLiveTrades: true })).toBeNull();
  });

  it("answers the live-trades read unavailable, not held, when they are off (Helius audit 2026-12-15)", () => {
    const answer = heldBackSiteCall(trades, { mapLiveTrades: false })!;
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({
      status: "unavailable",
      since: null,
      cursor: 0,
      trades: [],
      held: false,
    });
    // The map's other reads go on as before.
    expect(heldBackSiteCall(card, { mapLiveTrades: false })).toBeNull();
  });
});
