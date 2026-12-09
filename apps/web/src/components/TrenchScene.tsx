import { useMemo } from "react";
import { PixelBot } from "./PixelBot";
import { buildScene, PICKER_X, SCENE_H, SCENE_W, SHIELD_X, WALK } from "./conveyorScene";
import "./trenchScene.css";

/** The picker models along the catwalk, left to right, and the shield by the scanner. */
const PICKERS = [
  { kind: "sniper", name: "Sharpshooter" },
  { kind: "rocket", name: "Moonshot" },
  { kind: "pattern", name: "Pattern Finder" },
  { kind: "net", name: "Wide Net" },
  { kind: "hunter", name: "Big Game" },
] as const;

/**
 * The home page's moving picture (conveyorScene.ts builds it). Decorative: the captions say the same
 * in words. The markup injected below is built only from that file's constants.
 */
export function TrenchScene() {
  const scene = useMemo(buildScene, []);
  return (
    <figure className="ts-scene">
      <svg
        viewBox={`0 0 ${SCENE_W} ${SCENE_H}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label="Coins roll off a chute onto a belt. A shield bot knocks the rugs into a bin, five model bots each pick a coin, and the picks launch: some stall halfway, others flash 2x to 8x or fly to the moon at 10x."
      >
        <style>{scene.css}</style>
        <g dangerouslySetInnerHTML={{ __html: scene.back }} />
        <g className={scene.shieldHop}>
          <PixelBot
            kind="filter"
            name="Rug Filter"
            box={{ x: SHIELD_X, y: WALK - 18, width: 20, height: 18 }}
          />
        </g>
        {PICKERS.map((p, i) => (
          <g key={p.kind} className={scene.pickerHops[i]}>
            <PixelBot
              kind={p.kind}
              name={p.name}
              box={{ x: PICKER_X[i] ?? 0, y: WALK - 18, width: 20, height: 18 }}
            />
          </g>
        ))}
        <g dangerouslySetInnerHTML={{ __html: scene.mid }} />
        <g dangerouslySetInnerHTML={{ __html: scene.coins }} />
        <g dangerouslySetInnerHTML={{ __html: scene.front }} />
      </svg>
      <figcaption className="ts-captions">
        <span>Every coin scanned</span>
        <span>Rugs knocked out</span>
        <span>Dud to 10x</span>
      </figcaption>
    </figure>
  );
}
