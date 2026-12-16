import type { TooltipPrefs } from "../shared/tooltip";
import type { Site } from "../shared/types";
import { isTokenPage, pageMint } from "./tokenPage";

/**
 * Second Chance's eyes on the page (user ask 2026-12-16): which coin's page the reader has open,
 * told to the worker when it changes and again every TELL_EVERY_MS while the page shows, so the
 * coins followed are read while the reader is on the site. Nothing is sent while Second Chance is
 * off, and nothing but the open coin page's own address.
 */
const LOOK_MS = 2_000;
const TELL_EVERY_MS = 20_000;

export class Viewing {
  private timer: number | undefined;
  private told: string | null | undefined = undefined;
  private toldAt = 0;

  constructor(
    private readonly site: Site,
    private prefs: TooltipPrefs,
    private readonly tell: (mint: string | null) => void,
  ) {}

  start(): void {
    this.timer = window.setInterval(() => this.look(), LOOK_MS);
    this.look();
  }

  stop(): void {
    window.clearInterval(this.timer);
  }

  applyPrefs(prefs: TooltipPrefs): void {
    this.prefs = prefs;
    this.told = undefined;
  }

  /** Exposed for tests. */
  look(now = Date.now()): void {
    if (!this.prefs.chance.enabled || document.visibilityState !== "visible") return;
    const mint = isTokenPage(this.site, location.pathname)
      ? pageMint(document, this.site, location.pathname)
      : null;
    if (mint === this.told && now - this.toldAt < TELL_EVERY_MS) return;
    this.told = mint;
    this.toldAt = now;
    this.tell(mint);
  }
}
