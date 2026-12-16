import { describe, expect, it } from "vitest";
import { ACTIVE_CONTESTANT_IDS, contestantSpec } from "./contestants.js";
import { modelProfile, modelStyleOf } from "./modelProfile.js";

const profile = (id: string) => modelProfile(contestantSpec(id)!, 14);

describe("modelProfile", () => {
  it("draws every active seat with a goal, what it reads and how it decides", () => {
    for (const id of ACTIVE_CONTESTANT_IDS) {
      const p = profile(id);
      expect(p.goalText, id).toBeTruthy();
      expect(p.reads, id).toBeTruthy();
      expect(p.decides, id).toBeTruthy();
    }
  });

  it("reads each seat's recipe: goal, method, pickiness and memory", () => {
    expect(profile("trees")).toMatchObject({
      goal: "return",
      method: "trees",
      aimsToCallPct: null,
      memoryDays: 14,
    });
    expect(profile("linear-recent")).toMatchObject({ method: "formula", memoryDays: 3 });
    expect(profile("order-flow").reads).toBe("The last few minutes of trading");
    expect(profile("sharp-survivor")).toMatchObject({ goal: "2x", method: "two-step", aimsToCallPct: 8 });
    expect(profile("catcher")).toMatchObject({ goal: "catch", aimsToCallPct: 35 });
    expect(profile("return-regression")).toMatchObject({ method: "regression", aimsToCallPct: 8 });
    expect(profile("profit-factor")).toMatchObject({ goal: "return", method: "scales", aimsToCallPct: 8 });
    expect(profile("runner").goal).toBe("moonshot");
    expect(profile("trees-no-tokensage").reads).toBe("Every signal except TokenSage's read");
    expect(profile("gems").waitsFor).toBe("the Gemerald filter's go-ahead");
    expect(profile("narrative")).toMatchObject({
      method: "story",
      waitsFor: "TokenSage's deep read of the coin",
    });
  });

  it("draws the combiners and Rules as a team and a checklist, with no memory", () => {
    expect(profile("trader")).toMatchObject({
      goal: "team",
      method: "team",
      aimsToCallPct: 10,
      memoryDays: null,
    });
    expect(profile("consensus")).toMatchObject({ goal: "team", aimsToCallPct: null });
    expect(profile("rules")).toMatchObject({ goal: "rules", method: "rules", memoryDays: null });
  });
});

describe("Wide Net's profile", () => {
  it("reads as a catcher that alerts when any of its members alerts", () => {
    const p = modelProfile(contestantSpec("wide-net")!, 14);
    expect(p.goal).toBe("catch");
    expect(p.method).toBe("team");
    expect(p.reads).toBe("Catcher, Wide Forest, Wide Fresh's alerts");
    expect(p.decides).toBe("Alerts when any of them alerts");
    // Sharp Agreement keeps the team profile.
    expect(modelProfile(contestantSpec("sharp-agreement")!, 14).goal).toBe("team");
  });
});

describe("modelStyleOf", () => {
  it("names each call's style from its model, as the site's styleKind does", () => {
    expect(modelStyleOf("catcher")).toBe("net");
    expect(modelStyleOf("sharp-survivor")).toBe("sniper");
    expect(modelStyleOf("runner")).toBe("rocket");
    expect(modelStyleOf("narrative")).toBe("hype");
    expect(modelStyleOf("trader")).toBe("team");
    expect(modelStyleOf(null)).toBe("rules");
    expect(modelStyleOf("no-such-seat")).toBe("pattern");
  });

  it("gives every active seat a style", () => {
    for (const id of ACTIVE_CONTESTANT_IDS) expect(modelStyleOf(id), id).toMatch(/^[a-z]+$/);
  });
});
