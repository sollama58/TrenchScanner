// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "../bootstrap-env.js";
import { describe, expect, it } from "vitest";
import { creatorOf } from "./scanJob.js";

describe("creatorOf", () => {
  const mint = "Mint1111111111111111111111111111111111pump";

  it("takes RugCheck's creator when the profile names one", () => {
    const profiles = new Map([[mint, { creator: "RugCreator" }]]);
    expect(creatorOf({ mintAddress: mint, creator: "LaunchCreator" }, profiles)).toBe("RugCreator");
  });

  it("falls back to the launch source's creator when the profile is a stub with none", () => {
    // RugCheck's 2026-12-17 stubs: a profile with no creator, the launch feed's name on the candidate.
    const profiles = new Map([[mint, { holderCount: undefined }]]);
    expect(creatorOf({ mintAddress: mint, creator: "LaunchCreator" }, profiles)).toBe("LaunchCreator");
  });

  it("falls back when there is no profile at all, and is undefined with neither", () => {
    expect(creatorOf({ mintAddress: mint, creator: "LaunchCreator" }, new Map())).toBe("LaunchCreator");
    expect(creatorOf({ mintAddress: mint }, new Map([[mint, null]]))).toBeUndefined();
  });
});
