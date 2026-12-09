import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { bigPct, peakAfter } from "./Landing";
import { ArcadeSteps } from "./ArcadeParts";

describe("the landing's best call", () => {
  it("says how long the call took to peak", () => {
    const matchedAt = "2026-12-08T21:44:42.834Z";
    const call = (peakAt: string | null) =>
      peakAfter({ matchedAt, curated: { peakAt } as Parameters<typeof peakAfter>[0]["curated"] });
    expect(call("2026-12-08T23:07:05.303Z")).toBe("1h 22m");
    expect(call("2026-12-08T22:29:42.834Z")).toBe("45m");
    // Unknown, or before the call (a bad row): nothing rather than a made-up time.
    expect(call(null)).toBeNull();
    expect(call("2026-12-08T21:00:00.000Z")).toBeNull();
    expect(peakAfter({ matchedAt, curated: null })).toBeNull();
  });

  it("writes a big return with its sign and thousands commas", () => {
    expect(bigPct(3136.57)).toBe("+3,137%");
    expect(bigPct(502.1)).toBe("+502%");
    expect(bigPct(-42)).toBe("-42%");
    expect(bigPct(1234567)).toBe("+1,234,567%");
    expect(bigPct(null)).toBe("–");
  });
});

describe("the sign-in steps", () => {
  it("light the step this screen is on and tick the ones before it", () => {
    const html = renderToStaticMarkup(<ArcadeSteps at={2} />);
    expect(html).toContain('class="done"');
    expect(html).toContain('class="on" aria-current="step"');
    expect(html.match(/<li/g)).toHaveLength(3);
  });
});

describe("the trench scene", () => {
  it("draws pixel rows as one path per colour, skipping the empty cells", async () => {
    const { pixels } = await import("./TrenchScene");
    const paints = pixels(["ab", ".a"], { a: "#111", b: "#222" }, 10, 20);
    expect(paints).toEqual([
      { fill: "#111", d: "M10 20h1v1h-1zM11 21h1v1h-1z" },
      { fill: "#222", d: "M11 20h1v1h-1z" },
    ]);
  });
});

describe("the styles' windows", () => {
  it("say how every style decides", async () => {
    const { STYLES } = await import("../modelStyle");
    for (const s of STYLES) expect(s.decides.length).toBeGreaterThan(20);
  });
});
