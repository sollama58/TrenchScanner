import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HowItWorks, STAIRS } from "./HowItWorks";

describe("the home page's how-it-works panel", () => {
  const html = renderToStaticMarkup(<HowItWorks />);
  const text = html.replace(/<[^>]+>/g, " ");

  it("says alert, never call (user ask 2026-12-09)", () => {
    expect(text).toMatch(/ALERTS OUT/);
    expect(text).not.toMatch(/\bcall(s|ed|ing)?\b/i);
  });

  it("narrows at every step and draws a bot on each", () => {
    for (let i = 1; i < STAIRS.length; i++) {
      expect(STAIRS[i]!.w).toBeLessThan(STAIRS[i - 1]!.w);
      expect(STAIRS[i]!.coins).toBeLessThan(STAIRS[i - 1]!.coins);
    }
    expect(html.match(/class="pbot"/g)).toHaveLength(STAIRS.length);
  });

  it("states the win rule the site reports on", () => {
    expect(text).toMatch(/An alert wins at 2x within 15 min of the alert, before a 50% stop/);
  });
});
