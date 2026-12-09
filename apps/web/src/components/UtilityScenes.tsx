/**
 * The little animated pictures on the Utilities tiles (user pick 2026-12-08, mock-up E: large Bento
 * tiles for the four main tools, illustrated cards for the rest). Decoration only: every scene is
 * aria-hidden and draws no data. Each plays a few times and rests, loops while the pointer is on its
 * tile, and holds still under prefers-reduced-motion (styles.css).
 */

/** Candles climbing through the 2x line, a price line drawing over them: the Coin lookup. */
export function CoinScene() {
  // [wick top, wick bottom, body top, body height, up]
  const candles: [number, number, number, number, boolean][] = [
    [118, 140, 124, 12, false],
    [108, 132, 112, 14, true],
    [100, 126, 104, 16, true],
    [102, 124, 108, 10, false],
    [84, 112, 88, 18, true],
    [70, 100, 74, 20, true],
    [76, 96, 80, 10, false],
    [52, 84, 56, 22, true],
    [40, 70, 44, 20, true],
    [46, 66, 50, 10, false],
    [22, 52, 26, 22, true],
    [12, 40, 16, 18, true],
  ];
  return (
    <svg className="uscene uscene-coin" viewBox="0 0 400 150" aria-hidden="true">
      {candles.map(([y1, y2, top, h, up], i) => (
        <g key={i} className={up ? "up" : "down"}>
          <line x1={20 + i * 30} x2={20 + i * 30} y1={y1} y2={y2} />
          <rect x={14 + i * 30} y={top} width={12} height={h} rx={2} />
        </g>
      ))}
      <line className="target" x1={0} x2={400} y1={46} y2={46} />
      <text className="target-label" x={396} y={40} textAnchor="end">
        2x
      </text>
      <path
        className="draw"
        d="M20 130 L50 120 L80 112 L110 116 L140 98 L170 86 L200 88 L230 68 L260 56 L290 58 L320 36 L350 26 L400 18"
      />
    </svg>
  );
}

/** A radar sweeping over a few blips: the Wallet lookup. */
export function WalletScene() {
  return (
    <svg className="uscene uscene-wallet" viewBox="0 0 120 120" aria-hidden="true">
      <circle className="ring" cx={60} cy={60} r={54} />
      <circle className="ring" cx={60} cy={60} r={34} />
      <circle className="ring" cx={60} cy={60} r={14} />
      <path className="sweep" d="M60 60 L60 6 A54 54 0 0 1 106 32 Z" />
      <circle className="blip warm" cx={84} cy={40} r={4} />
      <circle className="blip good" cx={36} cy={78} r={3.5} style={{ animationDelay: "0.6s" }} />
      <circle className="blip warm" cx={76} cy={90} r={3} style={{ animationDelay: "1.2s" }} />
      <circle className="blip good" cx={30} cy={38} r={2.5} style={{ animationDelay: "0.3s" }} />
    </svg>
  );
}

/** A KOL with two wallets trading alongside it, links flowing: the Side Wallet Checker. */
export function SidesScene() {
  return (
    <svg className="uscene uscene-sides" viewBox="0 0 240 130" aria-hidden="true">
      <path className="flow warm" d="M120 30 L60 70" />
      <path className="flow warm" d="M120 30 L180 70" />
      <path className="flow good" d="M60 70 L120 108" />
      <path className="flow good" d="M180 70 L120 108" />
      <line className="tie" x1={60} y1={70} x2={180} y2={70} />
      <circle className="node warm" cx={120} cy={30} r={14} />
      <circle className="node good" cx={60} cy={70} r={13} />
      <circle className="node good" cx={180} cy={70} r={13} />
      <circle className="node warm pulse" cx={120} cy={108} r={10} />
    </svg>
  );
}

/** Rows ticking up like a launch feed (bars, not names: nothing here is a real coin). */
export function NewPairsScene() {
  const rows = [62, 44, 70, 52, 38, 58];
  const list = (copy: number) =>
    rows.map((w, i) => (
      <span key={`${copy}-${i}`} className="uscene-row">
        <i className={i % 2 ? "good" : "warm"} />
        <b style={{ width: `${w}%` }} />
        <em>+0:{String(4 + i * 8).padStart(2, "0")}</em>
      </span>
    ));
  return (
    <div className="uscene uscene-pairs" aria-hidden="true">
      <div className="uscene-tick">
        {list(0)}
        {list(1)}
      </div>
    </div>
  );
}

/**
 * A lighthouse on its rock, its beam turning over a night sea: the Market Lighthouse's card (user ask
 * 2026-12-09). The beam is one cone scaled from right to left and back, so it reads as turning, and
 * the lamp flares as the beam faces the reader.
 */
function LighthouseScene() {
  // A swell 40 wide, repeated past both edges, so sliding it one swell along loops without a seam.
  const waves = (y: number) => `M-40 ${y}${" q10 -5 20 0 t20 0".repeat(8)} V112 H-40Z`;
  return (
    <svg className="uscene uscene-small uscene-lighthouse" viewBox="0 0 240 112" aria-hidden="true">
      <defs>
        <linearGradient id="uscene-lh-beam" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" className="beam-stop-near" />
          <stop offset="1" className="beam-stop-far" />
        </linearGradient>
      </defs>
      <circle className="star" cx={34} cy={18} r={1.6} />
      <circle className="star" cx={198} cy={14} r={1.4} style={{ animationDelay: "0.7s" }} />
      <circle className="star" cx={70} cy={40} r={1.2} style={{ animationDelay: "1.3s" }} />
      <circle className="star" cx={214} cy={52} r={1.2} style={{ animationDelay: "0.4s" }} />
      <polygon className="beam" points="120,27 236,8 236,46" fill="url(#uscene-lh-beam)" />
      <circle className="glow" cx={120} cy={27} r={11} />
      <path className="rock" d="M84 96 Q92 80 108 82 L134 80 Q150 80 158 96Z" />
      <path className="tower" d="M110 84 L113 38 H127 L130 84Z" />
      <path className="band" d="M111.2 70 L111.8 62 H128.2 L128.8 70Z" />
      <path className="band" d="M112.4 54 L113 46 H127 L127.6 54Z" />
      <rect className="gallery" x={109} y={35} width={22} height={3} rx={1} />
      <rect className="lantern" x={113} y={22} width={14} height={13} rx={1.5} />
      <circle className="lamp" cx={120} cy={28.5} r={3.2} />
      <path className="tower" d="M111 22 L120 13 L129 22Z" />
      <g className="sea">
        <path className="wave" d={waves(94)} />
        <path className="wave wave-front" d={waves(101)} />
      </g>
    </svg>
  );
}

/** The small scenes on the illustrated cards. */
export function SmallScene({
  kind,
}: {
  kind: "sim" | "watchlist" | "watch" | "labels" | "recent" | "lighthouse";
}) {
  if (kind === "lighthouse") return <LighthouseScene />;
  return (
    <svg className={`uscene uscene-small uscene-${kind}`} viewBox="0 0 240 112" aria-hidden="true">
      {kind === "sim" && (
        <>
          <path className="area" d="M10 80 C60 74 100 50 140 38 C180 28 210 20 230 16 L230 100 L10 100Z" />
          <path className="draw" d="M10 82 C60 78 100 66 140 60 C180 54 210 52 230 50" />
          <line className="target" x1={10} x2={230} y1={26} y2={26} />
        </>
      )}
      {kind === "watchlist" && (
        <g className="spin">
          <path className="shape" d="M120 22l9 18 20 3-14 14 3 20-18-9-18 9 3-20-14-14 20-3z" />
        </g>
      )}
      {kind === "watch" && (
        <>
          <path className="outline" d="M40 56 Q120 0 200 56 Q120 112 40 56Z" />
          <circle className="shape pulse" cx={120} cy={56} r={16} />
        </>
      )}
      {kind === "labels" && (
        <g className="float">
          <path className="shape pro" d="M70 40h60l30 22-30 22H70z" />
          <circle className="dot pro" cx={86} cy={62} r={5} />
        </g>
      )}
      {kind === "recent" && (
        <>
          <circle className="ring" cx={120} cy={56} r={36} />
          <g className="spin">
            <line className="hand" x1={120} y1={56} x2={120} y2={26} />
          </g>
          <circle className="dot" cx={120} cy={56} r={4} />
        </>
      )}
    </svg>
  );
}
