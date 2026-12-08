import { useState } from "react";
import { STYLES } from "../modelStyle";
import { PixelBot } from "./PixelBot";

/**
 * The pixel bots on the app's waiting and broken screens (user pick 2026-12-08). Decorative: the
 * screens say in words what is happening.
 */

/** A bot jogging in place while a screen loads: a different style each time one appears. */
export function JoggingBot() {
  const [style] = useState(() => STYLES[Math.floor(Math.random() * STYLES.length)]!);
  return (
    <span className="bot-jog" aria-hidden>
      <PixelBot kind={style.kind} name={style.name} />
    </span>
  );
}

/** A Wide Net bot with smoke curling off its antenna, for "the server didn't answer". */
export function SmokingBot() {
  return (
    <span className="bot-smoke" aria-hidden>
      <PixelBot kind="net" name="Catcher" />
      <i />
      <i />
      <i />
    </span>
  );
}
