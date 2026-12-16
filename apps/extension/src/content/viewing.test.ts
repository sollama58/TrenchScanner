// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { cleanTooltip } from "../shared/tooltip";
import { Viewing } from "./viewing";

const A = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";

describe("Second Chance's view of the page", () => {
  it("tells the open coin page when it changes and every 20 s, and nothing while off", () => {
    history.replaceState(null, "", `/sol/token/${A}`);
    const told: (string | null)[] = [];
    const viewing = new Viewing("gmgn", cleanTooltip(undefined), (mint) => told.push(mint));
    viewing.look(0);
    viewing.look(5_000);
    expect(told).toEqual([A]);
    viewing.look(21_000);
    expect(told).toEqual([A, A]);
    history.replaceState(null, "", "/trend");
    viewing.look(22_000);
    expect(told).toEqual([A, A, null]);

    const off = new Viewing("gmgn", cleanTooltip({ chance: { enabled: false } }), (mint) => told.push(mint));
    history.replaceState(null, "", `/sol/token/${A}`);
    off.look(30_000);
    expect(told).toHaveLength(3);
  });
});
