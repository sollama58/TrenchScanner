import { describe, expect, it } from "vitest";
import type { Leaderboard } from "./api";
import { kindsOf, modelKind } from "./modelKinds";

describe("kindsOf", () => {
  it("maps each model's name, any case, to its trading style", () => {
    const board = {
      entries: [
        { name: "Catcher", profile: { goal: "catch", method: "trees" } },
        { name: " Forest ", profile: { goal: "return", method: "forest" } },
      ],
    } as unknown as Leaderboard;
    expect([...kindsOf(board)]).toEqual([
      ["catcher", "net"],
      ["forest", "crowd"],
    ]);
  });
});

describe("modelKind", () => {
  it("is null with no name or no cached board", () => {
    expect(modelKind(null)).toBeNull();
    expect(modelKind("Catcher")).toBeNull();
  });
});
