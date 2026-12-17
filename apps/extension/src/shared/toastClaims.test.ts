import { describe, expect, it } from "vitest";
import { ALERT_TOAST_MAX_AGE_MS, CLAIM_KEEP_MS, chanceTarget, claimToast, freshAlert } from "./toastClaims";

describe("toast claims", () => {
  it("grant a key once, and forget it after the keep time", () => {
    let claims = {};
    const first = claimToast(claims, "alert:A", 0);
    expect(first.granted).toBe(true);
    claims = first.claims;
    expect(claimToast(claims, "alert:A", 1_000).granted).toBe(false);
    expect(claimToast(claims, "alert:B", 1_000).granted).toBe(true);
    const later = claimToast(claims, "alert:A", CLAIM_KEEP_MS + 1);
    expect(later.granted).toBe(true);
    expect(Object.keys(later.claims)).toEqual(["alert:A"]);
  });

  it("toast only fresh alerts", () => {
    const now = Date.parse("2026-12-17T05:00:00Z");
    expect(freshAlert("2026-12-17T04:59:00Z", now)).toBe(true);
    expect(freshAlert(new Date(now - ALERT_TOAST_MAX_AGE_MS - 1).toISOString(), now)).toBe(false);
    expect(freshAlert("not a time", now)).toBe(true);
  });
});

describe("a Second Chance move's target", () => {
  const state = (tabId: number, mint: string | null, visible: boolean, focused = false) => ({
    tabId,
    mint,
    visible,
    focused,
  });

  it("is nobody while the coin's page shows", () => {
    expect(chanceTarget([state(1, "A", true), state(2, null, true, true)], "A")).toEqual({
      watching: true,
      tabId: null,
    });
    // Open in a background tab only: still told.
    expect(chanceTarget([state(1, "A", false), state(2, null, true)], "A")).toEqual({
      watching: false,
      tabId: 2,
    });
  });

  it("is one showing tab, the focused window's first", () => {
    expect(
      chanceTarget([state(1, null, true), state(2, "B", true, true), state(3, null, false)], "A").tabId,
    ).toBe(2);
    expect(chanceTarget([state(1, null, false), state(3, "B", true)], "A").tabId).toBe(3);
    expect(chanceTarget([state(1, null, false)], "A")).toEqual({ watching: false, tabId: null });
  });
});
