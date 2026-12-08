import type { CSSProperties } from "react";
import { STYLES } from "../modelStyle";
import { modelHue } from "../modelColor";
import { PixelBot } from "./PixelBot";

/**
 * The sign-in page's "meet the models" row (user pick 2026-12-08): one arcade pixel bot for each
 * trading style, marching across in a loop, each with its style's name. The row is drawn twice so
 * the loop has no seam; the copy is hidden from screen readers. Still under reduced motion.
 */
export function BotParade() {
  const row = (copy: boolean) => (
    <ul className="parade-row" aria-hidden={copy || undefined}>
      {STYLES.map((s, i) => (
        <li key={s.kind} style={{ "--d": `${(i * 0.17) % 1.2}s` } as CSSProperties}>
          <span className="parade-bot">
            <PixelBot kind={s.kind} name={s.name} />
          </span>
          <span className="parade-name" style={{ color: `hsl(${modelHue(s.name)} 85% 70%)` }}>
            {s.name}
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="parade" aria-label="The models' trading styles">
      <p className="eyebrow">Meet the models</p>
      <p className="parade-lead">Twelve trading styles. Pick the team that calls your alerts.</p>
      <div className="parade-window">
        <div className="parade-track">
          {row(false)}
          {row(true)}
        </div>
      </div>
    </section>
  );
}
