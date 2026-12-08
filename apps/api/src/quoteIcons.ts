/**
 * The pair badge's picture for a coin that trades against another coin, from Jupiter's token list
 * (user report 2026-12-08: "sometimes the paired token is the wrong image").
 *
 * The badge used to show the quote coin's own Token row image, and some of those rows carry the
 * artwork of a launch paired with that coin: tokenized Tesla (TSLAx), Cloudflare (NET) and Gold
 * (GLDx) each showed a Pump.fun launch's picture, NET's being Cyber Security Inu's, a coin that
 * trades against NET. Jupiter keys each icon by the mint it answered for, so it is asked first
 * and the Token row is the fallback for a quote it doesn't know.
 *
 * Quote coins are few (fifteen on the guest feed's five pages on 2026-12-08, one search call for
 * all of them), and their icons rarely change: an answer is kept for a day, a quote Jupiter has no
 * icon for is asked again after an hour, and one whose read failed or ran late after a minute.
 * One read at a time per mint, shared by every reader.
 */

/** Reads icons for mints; adds to `failed` the mints it could not ask about (an error, the deadline). */
export type QuoteIconReader = (mints: string[], failed: Set<string>) => Promise<ReadonlyMap<string, string>>;

export const QUOTE_ICON_HIT_MS = 24 * 60 * 60_000;
export const QUOTE_ICON_MISS_MS = 60 * 60_000;
export const QUOTE_ICON_FAILED_MS = 60_000;
/** Quote coins held: far more than are ever in use. */
const MAX_QUOTE_ICONS = 2_000;

interface Entry {
  icon: string | null;
  until: number;
}

export class QuoteIcons {
  private readonly entries = new Map<string, Entry>();
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly read: QuoteIconReader,
    private readonly now: () => number = Date.now,
  ) {}

  /** The icons known for `mints`; a mint left out has none (yet). Never throws. */
  async get(mints: readonly string[]): Promise<Map<string, string>> {
    const unique = [...new Set(mints)];
    const at = this.now();
    const ask = unique.filter((m) => !this.inFlight.has(m) && (this.entries.get(m)?.until ?? 0) <= at);
    if (ask.length > 0) {
      const read = this.fetch(ask);
      for (const m of ask) this.inFlight.set(m, read);
      void read.finally(() => {
        for (const m of ask) if (this.inFlight.get(m) === read) this.inFlight.delete(m);
      });
    }
    await Promise.all(unique.flatMap((m) => this.inFlight.get(m) ?? []));
    const out = new Map<string, string>();
    for (const m of unique) {
      const icon = this.entries.get(m)?.icon;
      if (icon) out.set(m, icon);
    }
    return out;
  }

  private async fetch(mints: string[]): Promise<void> {
    const failed = new Set<string>();
    let found: ReadonlyMap<string, string>;
    try {
      found = await this.read(mints, failed);
    } catch {
      found = new Map();
      for (const m of mints) failed.add(m);
    }
    const at = this.now();
    for (const m of mints) {
      const icon = found.get(m) ?? null;
      const until =
        at + (icon ? QUOTE_ICON_HIT_MS : failed.has(m) ? QUOTE_ICON_FAILED_MS : QUOTE_ICON_MISS_MS);
      // A failed read keeps an icon already known rather than blanking it for the retry minute.
      const kept = icon ?? (failed.has(m) ? (this.entries.get(m)?.icon ?? null) : null);
      this.entries.delete(m);
      this.entries.set(m, { icon: kept, until });
    }
    while (this.entries.size > MAX_QUOTE_ICONS) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

let shared: QuoteIcons | null = null;

/** Sets the reader the feeds use (server.ts); null turns it off, leaving the Token rows' images. */
export function configureQuoteIcons(read: QuoteIconReader | null): void {
  shared = read ? new QuoteIcons(read) : null;
}

/** The configured icons for `mints`, or none when no reader is configured. */
export function quoteIconsFor(mints: readonly string[]): Promise<Map<string, string>> {
  return shared ? shared.get(mints) : Promise.resolve(new Map());
}
