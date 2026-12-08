// Must precede the @trenchscanner/core import - constructing PrismaClient reads DATABASE_URL.
import "./bootstrap-env.js";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { prisma } from "@trenchscanner/core";
import { quoteImagesByMint } from "./curatedFeed.js";
import { configureQuoteIcons } from "./quoteIcons.js";

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
const TAG = `qimg${process.pid}${Date.now()}`;
const TSLA = `${TAG}tsla`;
const PUMPQ = `${TAG}pumpq`;
const LAUNCH_ART = "https://axiom-sol-v2.sfo3.cdn.digitaloceanspaces.com/launch.webp";
const TESLA_ICON = "https://static.datapi.jup.ag/token-icons/tesla.webp";
const PUMPQ_ART = "https://ipfs.io/ipfs/pumpq";

/**
 * User report 2026-12-08: a pair badge showed a launch's picture for tokenized Tesla, whose Token
 * row carried that launch's artwork. Jupiter's icon for the quote's mint wins over the row.
 */
describe.skipIf(!dbAvailable)("quoteImagesByMint", () => {
  afterEach(() => configureQuoteIcons(null));
  afterAll(async () => {
    await prisma.token.deleteMany({ where: { mintAddress: { startsWith: TAG } } });
  });

  it("takes Jupiter's icon over the quote's Token row, and the row where Jupiter has none", async () => {
    await prisma.token.createMany({
      data: [
        { mintAddress: TSLA, symbol: "TSLAx", imageUrl: LAUNCH_ART },
        { mintAddress: PUMPQ, symbol: "PQ", imageUrl: PUMPQ_ART },
      ],
    });
    configureQuoteIcons(
      async (mints) => new Map(mints.filter((m) => m === TSLA).map((m) => [m, TESLA_ICON])),
    );
    expect(await quoteImagesByMint([TSLA, PUMPQ])).toEqual(
      new Map([
        [TSLA, TESLA_ICON],
        [PUMPQ, PUMPQ_ART],
      ]),
    );
  });

  it("keeps the Token rows' images with no icon reader configured", async () => {
    expect(await quoteImagesByMint([TSLA, "So11111111111111111111111111111111111111112"])).toEqual(
      new Map([[TSLA, LAUNCH_ART]]),
    );
  });
});
