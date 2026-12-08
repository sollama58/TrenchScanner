import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setProState } from "../proTrade";
import { TradeWindow } from "./TradeWindow";

const A = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";
const W = "7xQ1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaak2Ab";

afterEach(() => setProState(null));

describe("the extension's Pro trade window (user ask 2026-12-08)", () => {
  it("offers Pro Mode to a wallet without it, and trades nothing", () => {
    const html = renderToStaticMarkup(
      <TradeWindow link={{ mint: A, expect: null, fill: null }} wallet={W} />,
    );
    expect(html).toContain("Trading here needs Pro Mode");
    expect(html).not.toContain("trade-window-body");
  });

  it("names the Pro wallet that must sign, and warns when the extension is another account", () => {
    setProState({ wallet: W, pro: true, graceEndsAt: null, graceUnconfirmed: false });
    const same = renderToStaticMarkup(
      <TradeWindow link={{ mint: A, expect: "7xQ1…k2Ab", fill: null }} wallet={W} />,
    );
    // No wallet extension in this test's browser: nothing can sign for it.
    expect(same).toContain("No wallet in this browser can sign for 7xQ1…k2Ab");
    expect(same).not.toContain("The extension is connected to");
    const other = renderToStaticMarkup(
      <TradeWindow link={{ mint: A, expect: "9zzz…zzzz", fill: null }} wallet={W} />,
    );
    expect(other).toContain("The extension is connected to 9zzz…zzzz");
  });
});
