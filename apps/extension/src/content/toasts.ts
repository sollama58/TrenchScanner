import { avatar, siteUrl, trenchUrl, usd } from "../panel/card";
import { pillSegments, type PillSegment } from "../shared/pill";
import {
  colorsOf,
  colorVars,
  snoozed,
  toastPartOn,
  type ToastLook,
  type TooltipPrefs,
} from "../shared/tooltip";
import { hitWords } from "../shared/chance";
import { freshAlert } from "../shared/toastClaims";
import type {
  ChanceHit,
  FeedAnswer,
  OverlayBubbleTotals,
  OverlaySettings,
  OverlayToken,
  Site,
} from "../shared/types";
import { verdictFor } from "../shared/verdict";

/**
 * The on-page alert (user asks 2026-10-25): a toast on the board when a new alert lands in the
 * reader's feed, read from the side panel's own feed through the service worker. Off until turned
 * on in Settings; which alerts, where, how long, what it says, the sound and the click are all the
 * reader's. Alerts already in the feed when the page opens are taken as seen, so a reload never
 * replays them. An alert toasts once across every open tab and window, and only while it is fresh
 * (user report 2026-12-17: each tab toasted it, a background tab when it was next opened). Token
 * text is written with textContent only. It comes in the reader's pick of looks (user ask
 * 2026-12-18), Ticket by default.
 */

/** How often the feed is asked about while toasts are on and the page shows. */
const POLL_MS = 10_000;
/**
 * How long a call, match or coin no longer in the feed is remembered (bug scan 2026-12-16: the
 * sets grew for the life of a tab). The feed reaches back 6 hours, so one gone that long can't
 * come back with the same alert; an hour more is margin.
 */
const FORGET_MS = 7 * 60 * 60_000;
const PRUNE_EVERY_MS = 10 * 60_000;
/** How long a toast waits on its coin's map totals, when it shows any. */
const TOTALS_WAIT_MS = 1_500;

const CSS = `
:host { all: initial; position: fixed; z-index: 2147483001; display: flex; flex-direction: column; gap: 8px; width: 300px; pointer-events: none; }
:host(.top-right) { top: 16px; right: 16px; } :host(.top-left) { top: 16px; left: 16px; }
:host(.bottom-right) { bottom: 16px; right: 16px; flex-direction: column-reverse; }
:host(.bottom-left) { bottom: 16px; left: 16px; flex-direction: column-reverse; }
.toast { pointer-events: auto; position: relative; background: var(--c-tipBg); color: var(--c-tipText); border-radius: 10px; padding: 9px 30px 9px 12px;
  border: 1px solid color-mix(in srgb, var(--a) 60%, transparent); box-shadow: 0 14px 40px -12px rgba(0,0,0,.8), 0 0 18px -6px var(--a);
  font: 12.5px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; animation: in .18s ease-out; }
.toast.click { cursor: pointer; }
.toast.model { --a: var(--c-model); } .toast.filter { --a: var(--c-filter); }
.head { display: flex; gap: 8px; align-items: baseline; min-width: 0; }
.tag { font: 600 10px/1.5 ui-monospace, Menlo, monospace; padding: 1px 6px; border-radius: 4px; flex: none;
  background: color-mix(in srgb, var(--a) 18%, transparent); color: var(--a); }
.name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sym { color: color-mix(in srgb, var(--c-tipText) 55%, var(--c-tipBg)); font: 500 11px ui-monospace, Menlo, monospace; flex: none; }
.parts { margin-top: 3px; font: 500 11px/1.5 ui-monospace, Menlo, monospace; }
.sep { color: color-mix(in srgb, var(--c-tipText) 35%, var(--c-tipBg)); }
.ok { color: var(--c-ok); } .mid { color: var(--c-mid); } .hi { color: var(--c-hi); }
.x { all: unset; position: absolute; top: 6px; right: 8px; cursor: pointer; font-size: 15px; line-height: 1; padding: 1px 4px; border-radius: 4px;
  color: color-mix(in srgb, var(--c-tipText) 55%, var(--c-tipBg)); }
.x:hover { color: var(--c-tipText); }
.toast.chance { --a: #f2b233; background: linear-gradient(135deg, #2a2008, var(--c-tipBg) 60%); border-width: 2px; border-style: dashed; }
.toast.chance.down { --a: var(--c-hi); background: linear-gradient(135deg, #2a0d14, var(--c-tipBg) 60%); }
.toast.chance .tag { font-weight: 800; letter-spacing: .08em; background: var(--a); color: #120d02; }
.big { font: 800 18px/1.2 ui-monospace, Menlo, monospace; color: var(--a); margin-top: 4px; }
.line2 { margin-top: 2px; font: 500 11px/1.5 ui-monospace, Menlo, monospace; opacity: .85; }
.toast .avatar { position: relative; display: grid; place-items: center; overflow: hidden; flex: none; color: #fff;
  font: 800 12px ui-monospace, Menlo, monospace; background: radial-gradient(circle at 35% 30%, color-mix(in srgb, var(--a) 70%, white), color-mix(in srgb, var(--a) 45%, black)); }
.toast .avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; }
.toast .avatar.loaded img { opacity: 1; }
.dim { color: color-mix(in srgb, var(--c-tipText) 55%, var(--c-tipBg)); }
.tk { font-weight: 800; flex: none; } .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.row { display: flex; gap: 6px; align-items: baseline; min-width: 0; }
.main { display: flex; gap: 10px; align-items: center; min-width: 0; }
.grow { flex: 1; min-width: 0; }
.cap { font: 800 15px/1.2 ui-monospace, Menlo, monospace; color: var(--c-ok); }
.toast.ticket { border-radius: 12px; padding: 10px 26px 10px 10px; }
.toast.ticket .avatar { width: 44px; height: 44px; border-radius: 10px; }
.toast.ticket .tk { font-size: 14px; }
.toast.ticket .tag { display: inline-block; margin-top: 3px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-transform: uppercase; vertical-align: top; }
.toast.ticket .at { text-align: right; flex: none; }
.toast.ticket .at .cap { display: block; }
.toast.ticket .at .dim { font-size: 9.5px; text-transform: uppercase; letter-spacing: .06em; }
.toast.hud { border-radius: 12px; padding: 10px 26px 10px 10px; border-color: color-mix(in srgb, var(--a) 30%, var(--c-tipBg)); box-shadow: 0 14px 40px -12px rgba(0,0,0,.8);
  background: linear-gradient(135deg, color-mix(in srgb, var(--a) 12%, var(--c-tipBg)), var(--c-tipBg) 55%); }
.toast.hud .main { align-items: stretch; gap: 11px; }
.toast.hud .por { width: 58px; flex: none; border: 1px solid color-mix(in srgb, var(--a) 45%, var(--c-tipBg)); border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; }
.toast.hud .avatar { width: 100%; height: 46px; }
.toast.hud .plate { font: 700 7.5px/1 ui-monospace, Menlo, monospace; letter-spacing: .08em; text-transform: uppercase; text-align: center; padding: 4px 2px;
  color: var(--a); border-top: 1px solid color-mix(in srgb, var(--a) 45%, var(--c-tipBg)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toast.hud .tk { font-size: 15px; }
.toast.hud .cap { font-size: 20px; letter-spacing: .04em; margin-top: 2px; }
.toast.hud .sub { font: 500 10.5px ui-monospace, Menlo, monospace; }
.toast.pill { border-radius: 999px; padding: 5px 28px 5px 5px; }
.toast.pill.more { border-radius: 16px; }
.toast.pill .main { gap: 8px; }
.toast.pill .avatar { width: 30px; height: 30px; border-radius: 50%; font-size: 11px; }
.toast.pill .nm { max-width: 80px; }
.toast.pill .by { color: var(--a); font: 600 11px ui-monospace, Menlo, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.toast.pill .cap { margin-left: auto; font-size: 12px; flex: none; }
.toast.pill .parts { padding: 2px 0 3px 8px; }
.toast.pill .x { top: 50%; transform: translateY(-50%); }
.toast.pill.more .x { top: 11px; transform: none; }
.toast.banner { display: flex; padding: 0; overflow: hidden; border-color: color-mix(in srgb, var(--c-tipText) 12%, var(--c-tipBg)); box-shadow: 0 14px 40px -12px rgba(0,0,0,.8); }
.toast.banner::before { content: ""; width: 4px; flex: none; background: var(--a); }
.toast.banner .avatar { width: 68px; font-size: 16px; }
.toast.banner .body { flex: 1; min-width: 0; padding: 8px 26px 8px 11px; }
.toast.banner .by { font: 700 9.5px/1.5 ui-monospace, Menlo, monospace; letter-spacing: .1em; text-transform: uppercase; color: var(--a);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toast.banner .tk { font-size: 15px; }
.toast.banner .at { display: flex; justify-content: space-between; align-items: baseline; margin-top: 4px; padding-top: 4px;
  border-top: 1px dashed color-mix(in srgb, var(--c-tipText) 18%, var(--c-tipBg)); font: 500 10.5px ui-monospace, Menlo, monospace; }
.toast.banner .at .cap { color: var(--c-tipText); font-size: 14px; }
@keyframes in { from { opacity: 0; transform: translateY(-4px); } }
@media (prefers-reduced-motion: reduce) { .toast { animation: none; } }
`;

export interface ToastDeps {
  alerts(): Promise<FeedAnswer | null>;
  totals(mint: string): Promise<OverlayBubbleTotals | null>;
  /**
   * Claims a coin's toast from the service worker: true for the first tab to ask only, so one
   * alert toasts once across every open tab and window (shared/toastClaims.ts). Absent: always.
   */
  claim?(key: string): Promise<boolean>;
}

/** One alert to toast: the coin, who called it and the market cap when it did. */
export interface Alert {
  token: OverlayToken;
  kind: "model" | "filter";
  label: string;
  mcap: number | null;
}

interface Shown {
  node: HTMLElement;
  timer: number | undefined;
}

export class Toasts {
  private readonly host = document.createElement("trench-overlay-toasts");
  private readonly root: ShadowRoot;
  private readonly vars = document.createElement("style");
  /** Calls and matches already seen, each with when the feed last listed it. */
  private readonly seen = new Map<string, number>();
  /** Coins already toasted (or in the feed when toasts started): each is toasted once. */
  private readonly toasted = new Map<string, number>();
  private prunedAt = 0;
  private readonly shown: Shown[] = [];
  private primed = false;
  private timer: number | undefined;
  private polling = false;

  constructor(
    private readonly site: Site,
    private readonly deps: ToastDeps,
    private prefs: TooltipPrefs,
    private settings: OverlaySettings,
  ) {
    this.root = this.host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    this.root.append(style, this.vars);
  }

  start(): void {
    this.timer = window.setInterval(() => void this.poll(), POLL_MS);
    void this.poll();
  }

  stop(): void {
    window.clearInterval(this.timer);
    for (const s of this.shown.splice(0)) window.clearTimeout(s.timer);
    this.host.remove();
  }

  apply(prefs: TooltipPrefs, settings: OverlaySettings): void {
    const wasOn = this.on;
    this.prefs = prefs;
    this.settings = settings;
    // Turned on now: what is already in the feed counts as seen.
    if (!wasOn && this.on) {
      this.primed = false;
      this.seen.clear();
      this.toasted.clear();
    }
    if (!this.on) for (const s of [...this.shown]) this.dismiss(s);
    else void this.poll();
  }

  private get on(): boolean {
    return this.prefs.toast.enabled && this.prefs.toast.sites[this.site];
  }

  /** Exposed for tests. */
  async poll(): Promise<void> {
    if (!this.on || this.polling || document.visibilityState !== "visible") return;
    this.polling = true;
    try {
      const answer = await this.deps.alerts();
      if (!answer || answer.problem !== null) return;
      this.receive(answer.tokens);
    } finally {
      this.polling = false;
    }
  }

  /**
   * Exposed for tests: each new call or match not seen before, toasted when it passes. A coin is
   * toasted once (user ask 2026-10-25): its first passing call or match, and no later one, whichever
   * models or filters call it after. Coins already in the feed when toasts start count as toasted.
   */
  receive(tokens: readonly OverlayToken[], now = Date.now()): void {
    const fresh: Alert[] = [];
    for (const token of tokens) {
      let pick: (typeof fresh)[number] | null = null;
      for (const call of token.modelCalls) {
        const key = `m:${token.mint}:${call.model}`;
        const known = this.seen.has(key);
        this.seen.set(key, now);
        if (known) continue;
        if (!pick && freshAlert(call.at, now) && this.passes(token, call.calibratedPct))
          pick = { token, kind: "model", label: call.name ?? call.model, mcap: call.mcapUsd };
      }
      for (const match of token.filterMatches) {
        const key = `f:${token.mint}:${match.filterId}`;
        const known = this.seen.has(key);
        this.seen.set(key, now);
        if (known) continue;
        if (!pick && freshAlert(match.at, now) && this.prefs.toast.filters)
          pick = { token, kind: "filter", label: match.filterName, mcap: match.mcapUsd };
      }
      const wasToasted = this.toasted.has(token.mint);
      if (wasToasted) this.toasted.set(token.mint, now);
      if (!this.primed) this.toasted.set(token.mint, now);
      // A snoozed coin's alert is taken as toasted: it doesn't pop up when the snooze ends.
      else if (pick && snoozed(this.prefs, token.mint)) this.toasted.set(token.mint, now);
      else if (pick && !wasToasted) {
        this.toasted.set(token.mint, now);
        fresh.push(pick);
      }
    }
    this.primed = true;
    this.prune(now);
    for (const f of fresh) void this.show(f);
  }

  /** Forgets what the feed stopped listing long enough ago that it can't come back. */
  private prune(now: number): void {
    if (now - this.prunedAt < PRUNE_EVERY_MS) return;
    this.prunedAt = now;
    for (const list of [this.seen, this.toasted])
      for (const [key, at] of list) if (now - at > FORGET_MS) list.delete(key);
  }

  /** Exposed for tests: how many calls, matches and coins are remembered. */
  get remembered(): number {
    return this.seen.size + this.toasted.size;
  }

  private passes(token: OverlayToken, odds: number | null): boolean {
    const t = this.prefs.toast;
    if (!t.models) return false;
    if (t.minOdds > 0 && (odds === null || odds < t.minOdds)) return false;
    if (t.aiBuyOnly && token.ai?.decision !== "buy") return false;
    return true;
  }

  private async show(alert: Alert): Promise<void> {
    const { token } = alert;
    // Another tab (or window) already toasted this coin: it isn't shown twice.
    if (this.deps.claim && !(await this.deps.claim(`alert:${token.mint}`))) return;
    const t = this.prefs.toast;
    const parts = t.parts.order.filter((p) => toastPartOn(p, t.parts));
    let totals: OverlayBubbleTotals | null | undefined;
    if (parts.some((p) => p.startsWith("map:"))) {
      totals = await Promise.race([
        this.deps.totals(token.mint),
        new Promise<undefined>((r) => setTimeout(() => r(undefined), TOTALS_WAIT_MS)),
      ]);
    }
    const segments = pillSegments(parts, token, verdictFor(token, this.settings), this.settings, totals);

    this.host.className = t.position;
    this.vars.textContent = `:host { ${colorVars(colorsOf(this.prefs))} }`;
    if (!this.host.isConnected) document.documentElement.append(this.host);

    const node = toastNode(alert, t.look, segments);
    if (t.click !== "none") node.classList.add("click");
    const x = document.createElement("button");
    x.className = "x";
    x.type = "button";
    x.textContent = "×";
    x.setAttribute("aria-label", "Dismiss");
    node.append(x);

    const entry: Shown = { node, timer: undefined };
    x.addEventListener("click", (e) => {
      e.stopPropagation();
      this.dismiss(entry);
    });
    if (t.click !== "none") {
      node.addEventListener("click", () => {
        this.dismiss(entry);
        if (t.click === "site") location.assign(siteUrl(this.site, token.mint));
        else window.open(trenchUrl(token.mint), "_blank", "noopener");
      });
    }
    if (t.seconds > 0) entry.timer = window.setTimeout(() => this.dismiss(entry), t.seconds * 1000);
    this.root.append(node);
    this.shown.push(entry);
    while (this.shown.length > t.maxShown) this.dismiss(this.shown[0]!);
    if (t.sound) chime();
  }

  /**
   * Second Chance's toast (user ask 2026-12-16): its own look (gold, dashed, a big multiple) so it
   * isn't taken for a new alert. Shown whether or not alert toasts are on, where they would show;
   * a click opens the coin on this site.
   */
  chance(hit: ChanceHit): void {
    const t = this.prefs.toast;
    this.host.className = t.position;
    this.vars.textContent = `:host { ${colorVars(colorsOf(this.prefs))} }`;
    if (!this.host.isConnected) document.documentElement.append(this.host);
    const { title, message } = hitWords(hit, Date.now());
    const node = document.createElement("div");
    node.className = `toast chance click${hit.level === 0 ? " down" : ""}`;
    const head = document.createElement("div");
    head.className = "head";
    head.append(span("tag", "SECOND CHANCE"), span("sym", hit.symbol ?? `${hit.mint.slice(0, 4)}…`));
    node.append(
      head,
      span("big", hit.level > 0 ? `${hit.x.toFixed(1)}x` : `${Math.round((hit.x - 1) * 100)}%`),
    );
    node.append(Object.assign(document.createElement("div"), { className: "line2", textContent: title }));
    node.append(Object.assign(document.createElement("div"), { className: "line2", textContent: message }));
    const x = document.createElement("button");
    x.className = "x";
    x.type = "button";
    x.textContent = "×";
    x.setAttribute("aria-label", "Dismiss");
    node.append(x);
    const entry: Shown = { node, timer: undefined };
    x.addEventListener("click", (e) => {
      e.stopPropagation();
      this.dismiss(entry);
    });
    node.addEventListener("click", () => {
      this.dismiss(entry);
      location.assign(siteUrl(this.site, hit.mint));
    });
    // Stays a little longer than an alert's: it is the reader's own coin coming back.
    entry.timer = window.setTimeout(() => this.dismiss(entry), Math.max(t.seconds, 15) * 1000);
    this.root.append(node);
    this.shown.push(entry);
    while (this.shown.length > Math.max(t.maxShown, 1)) this.dismiss(this.shown[0]!);
    if (t.sound) chime();
  }

  private dismiss(entry: Shown): void {
    window.clearTimeout(entry.timer);
    entry.node.remove();
    const i = this.shown.indexOf(entry);
    if (i >= 0) this.shown.splice(i, 1);
    if (this.shown.length === 0) this.host.remove();
  }
}

function span(className: string, text: string): HTMLSpanElement {
  const s = document.createElement("span");
  s.className = className;
  s.textContent = text;
  return s;
}

/** An alert's toast in the reader's look, without its close button. */
export function toastNode(alert: Alert, look: ToastLook, segments: readonly PillSegment[]): HTMLElement {
  const { token, kind, label } = alert;
  const node = document.createElement("div");
  node.className = `toast ${kind} ${look}`;
  const ticker = token.symbol ?? `${token.mint.slice(0, 4)}…`;
  const cap = usd(alert.mcap);
  const title = (dollar: boolean) => {
    const row = div("row", span("tk", dollar ? `$${ticker}` : ticker));
    if (token.name) row.append(span("nm dim", token.name));
    return row;
  };
  const extra = segments.length > 0 ? partsLine(segments) : null;
  if (look === "classic") {
    node.append(
      div(
        "head",
        span("tag", kind === "model" ? "MODEL" : "FILTER"),
        span("name", label),
        span("sym", ticker),
      ),
    );
  } else if (look === "ticket") {
    node.append(
      div(
        "main",
        avatar(token, 44),
        div("grow", title(true), span("tag", label)),
        div("at", span("cap", cap), span("dim", "at alert")),
      ),
    );
  } else if (look === "hud") {
    node.append(
      div(
        "main",
        div("por", avatar(token, 58), span("plate", label)),
        div("grow", title(false), div("cap", cap), div("sub dim", "mcap at alert")),
      ),
    );
  } else if (look === "pill") {
    if (extra) node.classList.add("more");
    node.append(
      div("main", avatar(token, 30), title(false), span("sep", "·"), span("by", label), span("cap", cap)),
    );
  } else {
    const body = div(
      "body",
      div("by", `▲ ${label} ${kind === "model" ? "called it" : "matched"}`),
      title(false),
      div("at", span("dim", "mcap at alert"), span("cap", cap)),
    );
    if (extra) body.append(extra);
    node.append(avatar(token, 68), body);
    return node;
  }
  if (extra) node.append(extra);
  return node;
}

function div(className: string, ...children: (Node | string)[]): HTMLDivElement {
  const d = document.createElement("div");
  d.className = className;
  d.append(...children);
  return d;
}

function partsLine(segments: readonly PillSegment[]): HTMLElement {
  const line = document.createElement("div");
  line.className = "parts";
  segments.forEach((seg, i) => {
    if (i > 0) line.append(span("sep", " · "));
    line.append(span(seg.level ?? "", seg.text));
  });
  return line;
}

/** A short two-note chime, made here (no sound file); silent where the page may not play audio. */
function chime(): void {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.12 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.12);
      osc.stop(now + i * 0.12 + 0.2);
    }
    setTimeout(() => void ctx.close(), 600);
  } catch {
    // No audio here: the toast still shows.
  }
}
