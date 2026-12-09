import { describe, expect, it } from "vitest";
import { A_GRADE_MODEL, isAGradeCall } from "./aGrade.js";

describe("A-grade tier", () => {
  it("is Top Slice's calls on fast-path rows only", () => {
    expect(A_GRADE_MODEL).toBe("top-slice");
    expect(isAGradeCall("top-slice", "entry")).toBe(true);
    expect(isAGradeCall("top-slice", "event")).toBe(false);
    expect(isAGradeCall("catcher", "entry")).toBe(false);
    expect(isAGradeCall(null, "entry")).toBe(false);
    expect(isAGradeCall("top-slice", undefined)).toBe(false);
  });
});
