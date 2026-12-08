import { describe, expect, it, vi } from "vitest";
import {
  QUOTE_ICON_FAILED_MS,
  QUOTE_ICON_HIT_MS,
  QUOTE_ICON_MISS_MS,
  QuoteIcons,
  type QuoteIconReader,
} from "./quoteIcons.js";

const TESLA = "https://static.datapi.jup.ag/token-icons/tesla.webp";

describe("QuoteIcons", () => {
  it("asks once for the mints it doesn't hold and keeps an icon for a day", async () => {
    let now = 0;
    const read = vi.fn<QuoteIconReader>(
      async (mints) => new Map(mints.filter((m) => m === "tsla").map((m) => [m, TESLA])),
    );
    const icons = new QuoteIcons(read, () => now);
    expect(await icons.get(["tsla", "net"])).toEqual(new Map([["tsla", TESLA]]));
    expect(read).toHaveBeenCalledTimes(1);

    now = QUOTE_ICON_MISS_MS;
    expect(await icons.get(["tsla", "net"])).toEqual(new Map([["tsla", TESLA]]));
    // Only the quote Jupiter had no icon for is asked again after the hour.
    expect(read).toHaveBeenLastCalledWith(["net"], expect.any(Set));

    now = QUOTE_ICON_HIT_MS;
    await icons.get(["tsla"]);
    expect(read).toHaveBeenLastCalledWith(["tsla"], expect.any(Set));
  });

  it("shares a read in flight between readers", async () => {
    let release!: () => void;
    const read = vi.fn<QuoteIconReader>(
      () => new Promise((resolve) => (release = () => resolve(new Map([["tsla", TESLA]])))),
    );
    const icons = new QuoteIcons(read);
    const first = icons.get(["tsla"]);
    const second = icons.get(["tsla"]);
    release();
    expect(await first).toEqual(new Map([["tsla", TESLA]]));
    expect(await second).toEqual(new Map([["tsla", TESLA]]));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("retries a failed read after a minute and keeps an icon it already had meanwhile", async () => {
    let now = 0;
    let fail = false;
    const read = vi.fn<QuoteIconReader>(async (mints, failed) => {
      if (fail) {
        for (const m of mints) failed.add(m);
        return new Map();
      }
      return new Map([["tsla", TESLA]]);
    });
    const icons = new QuoteIcons(read, () => now);
    await icons.get(["tsla"]);
    fail = true;
    now = QUOTE_ICON_HIT_MS;
    expect(await icons.get(["tsla"])).toEqual(new Map([["tsla", TESLA]]));
    now += QUOTE_ICON_FAILED_MS - 1;
    await icons.get(["tsla"]);
    expect(read).toHaveBeenCalledTimes(2);
    now += 1;
    await icons.get(["tsla"]);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("answers nothing, never throws, when the reader throws", async () => {
    const icons = new QuoteIcons(async () => {
      throw new Error("down");
    });
    expect(await icons.get(["tsla"])).toEqual(new Map());
  });
});
