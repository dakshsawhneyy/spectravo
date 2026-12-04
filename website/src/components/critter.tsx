// The Spectravo crew: soft, glossy "gummy" characters, drawn in SVG.
// One hero (Vo, the prism that turns one post into many) and one character per post state.
// These are vector placeholders built to be swapped for rendered art later without layout changes:
// every critter sits in a square box and stands on the box's bottom edge.

export type CritterKind = "vo" | "scheduled" | "retrying" | "unsure" | "live" | "failed";

type Palette = { light: string; base: string; deep: string; rim: string };
const PALETTE: Record<CritterKind, Palette> = {
  vo: { light: "#dffbe9", base: "#3ccf8e", deep: "#11804f", rim: "#a6f0c9" },
  scheduled: { light: "#ecebff", base: "#9b98f5", deep: "#5650cf", rim: "#d4d2ff" },
  retrying: { light: "#d9f2ff", base: "#4cb6f2", deep: "#1677b8", rim: "#b5e4ff" },
  unsure: { light: "#fff0c4", base: "#f6b73c", deep: "#c47c06", rim: "#ffe29a" },
  live: { light: "#d6f8e6", base: "#33c27f", deep: "#0f8048", rim: "#a9eecb" },
  failed: { light: "#ffe0dc", base: "#f2685e", deep: "#bd342b", rim: "#ffc3bd" },
};

export const CRITTER_COLOR = Object.fromEntries(Object.entries(PALETTE).map(([k, p]) => [k, p.base])) as Record<CritterKind, string>;

// Body silhouettes (viewBox 0 0 120 120, feet on y=112).
const BODY: Record<CritterKind, string> = {
  // a rounded prism / triangle with soft corners
  vo: "M60 14 C66 14 70 18 74 25 L106 86 C111 96 106 110 94 110 L26 110 C14 110 9 96 14 86 L46 25 C50 18 54 14 60 14 Z",
  scheduled: "M60 22 C90 22 104 44 104 70 C104 98 86 111 60 111 C34 111 16 98 16 70 C16 44 30 22 60 22 Z",
  retrying: "M60 18 C84 18 98 36 99 62 C100 92 88 111 60 111 C32 111 20 92 21 62 C22 36 36 18 60 18 Z",
  unsure: "M30 30 C40 22 80 22 90 30 C102 40 104 62 102 84 C100 104 86 111 60 111 C34 111 20 104 18 84 C16 62 18 40 30 30 Z",
  live: "M60 20 C86 20 102 40 102 66 C102 96 84 111 60 111 C36 111 18 96 18 66 C18 40 34 20 60 20 Z",
  failed: "M60 24 C92 24 106 46 106 74 C106 100 88 111 60 111 C32 111 14 100 14 74 C14 46 28 24 60 24 Z",
};

function Eye({ x, y, r = 9, look = [1.5, 1], lid = 0, closed = false, color }: { x: number; y: number; r?: number; look?: [number, number] | number[]; lid?: number; closed?: boolean; color: string }) {
  if (closed) {
    // happy closed eye: an upward arc
    return <path d={`M${x - r * 0.8} ${y + 2} Q ${x} ${y - r * 0.9} ${x + r * 0.8} ${y + 2}`} fill="none" stroke="#1d1a24" strokeWidth={3} strokeLinecap="round" />;
  }
  return (
    <g>
      <ellipse cx={x} cy={y} rx={r} ry={r * 1.08} fill="#fff" />
      <ellipse cx={x} cy={y} rx={r} ry={r * 1.08} fill="none" stroke="#00000014" strokeWidth={1} />
      <circle cx={x + look[0]} cy={y + look[1]} r={r * 0.52} fill="#1d1a24" />
      <circle cx={x + look[0] + r * 0.2} cy={y + look[1] - r * 0.24} r={r * 0.17} fill="#fff" />
      {lid > 0 ? <path d={`M${x - r - 1} ${y - r * 1.2} H${x + r + 1} V${y - r * 1.08 + r * 2.16 * lid} Q ${x} ${y - r * 1.08 + r * 2.16 * lid + 3} ${x - r - 1} ${y - r * 1.08 + r * 2.16 * lid} Z`} fill={color} /> : null}
      {lid > 0 ? <path d={`M${x - r} ${y - r * 1.08 + r * 2.16 * lid} Q ${x} ${y - r * 1.08 + r * 2.16 * lid + 3} ${x + r} ${y - r * 1.08 + r * 2.16 * lid}`} fill="none" stroke="#1d1a2466" strokeWidth={1.6} strokeLinecap="round" /> : null}
    </g>
  );
}

export function Critter({ kind, id, className = "", title }: { kind: CritterKind; id: string; className?: string; title?: string }) {
  const p = PALETTE[kind];
  const g = (n: string) => `${id}-${n}`;
  const body = BODY[kind];

  return (
    <svg viewBox="0 0 120 120" className={className} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <defs>
        <radialGradient id={g("fill")} cx="38%" cy="30%" r="80%">
          <stop offset="0%" stopColor={p.light} />
          <stop offset="38%" stopColor={p.base} />
          <stop offset="100%" stopColor={p.deep} />
        </radialGradient>
        <radialGradient id={g("glow")} cx="62%" cy="78%" r="45%">
          <stop offset="0%" stopColor={p.rim} stopOpacity=".75" />
          <stop offset="100%" stopColor={p.rim} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={g("spec")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff" stopOpacity=".95" />
          <stop offset="100%" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        {kind === "vo" ? (
          <linearGradient id={g("prism")} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#7ef0b5" stopOpacity="0" />
            <stop offset="45%" stopColor="#7fd8ff" stopOpacity=".55" />
            <stop offset="70%" stopColor="#b99bff" stopOpacity=".55" />
            <stop offset="100%" stopColor="#ffb3d9" stopOpacity="0" />
          </linearGradient>
        ) : null}
        <clipPath id={g("clip")}>
          <path d={body} />
        </clipPath>
      </defs>

      {/* ground shadow */}
      <ellipse cx="60" cy="113" rx="34" ry="4.5" fill="#000" opacity=".14" />

      {/* arms behind the body */}
      {kind === "live" ? (
        <g fill={p.base}>
          <rect x="10" y="44" width="15" height="38" rx="7.5" transform="rotate(-32 18 80)" />
          <rect x="95" y="44" width="15" height="38" rx="7.5" transform="rotate(32 102 80)" />
        </g>
      ) : null}

      {/* body */}
      <path d={body} fill={`url(#${g("fill")})`} />
      <g clipPath={`url(#${g("clip")})`}>
        <path d={body} fill={`url(#${g("glow")})`} />
        {kind === "vo" ? <path d="M20 112 L60 40 L100 112 Z" fill={`url(#${g("prism")})`} opacity=".9" /> : null}
        {/* inner rim light */}
        <path d={body} fill="none" stroke="#fff" strokeOpacity=".35" strokeWidth="3" />
      </g>
      {/* specular highlights: what makes it read as glossy gummy */}
      <ellipse cx={kind === "vo" ? 50 : 42} cy={kind === "vo" ? 52 : 40} rx={kind === "vo" ? 7 : 13} ry={kind === "vo" ? 12 : 7} transform={`rotate(${kind === "vo" ? 28 : -28} ${kind === "vo" ? 50 : 42} ${kind === "vo" ? 52 : 40})`} fill={`url(#${g("spec")})`} opacity=".9" />
      <circle cx={kind === "vo" ? 56 : 33} cy={kind === "vo" ? 36 : 50} r="2.6" fill="#fff" opacity=".85" />

      <Face kind={kind} color={p.base} deep={p.deep} />
      <Prop kind={kind} id={id} p={p} />
    </svg>
  );
}

function Face({ kind, color, deep }: { kind: CritterKind; color: string; deep: string }) {
  const cheek = (x: number, y: number) => <ellipse cx={x} cy={y} rx="6" ry="3.6" fill="#ff7a9a" opacity=".38" />;
  switch (kind) {
    case "vo":
      return (
        <g>
          <Eye x={50} y={74} r={8} look={[1.5, 1]} color={color} />
          <Eye x={71} y={74} r={8} look={[1.5, 1]} color={color} />
          {cheek(42, 88)}
          {cheek(80, 88)}
          <path d="M55 89 Q 61 95 67 89" fill="none" stroke="#1d1a24" strokeWidth="2.8" strokeLinecap="round" />
        </g>
      );
    case "scheduled": // sleepy, calm: closed, drooping eyes
      return (
        <g>
          <path d="M39 64 Q 47 70 55 64" fill="none" stroke="#1d1a24" strokeWidth="3" strokeLinecap="round" />
          <path d="M65 64 Q 73 70 81 64" fill="none" stroke="#1d1a24" strokeWidth="3" strokeLinecap="round" />
          {cheek(37, 78)}
          {cheek(83, 78)}
          <ellipse cx="60" cy="82" rx="3.4" ry="2.6" fill="#1d1a24" opacity=".85" />
        </g>
      );
    case "retrying": // determined
      return (
        <g>
          <path d="M38 49 L54 51" stroke="#1d1a24" strokeWidth="3" strokeLinecap="round" />
          <path d="M82 49 L66 51" stroke="#1d1a24" strokeWidth="3" strokeLinecap="round" />
          <Eye x={46} y={62} r={8.5} look={[2.5, 0.5]} color={color} />
          <Eye x={72} y={62} r={8.5} look={[2.5, 0.5]} color={color} />
          {cheek(36, 78)}
          {cheek(84, 78)}
          <path d="M53 82 L67 82" stroke="#1d1a24" strokeWidth="2.8" strokeLinecap="round" />
        </g>
      );
    case "unsure": // one brow up, glancing sideways
      return (
        <g>
          <path d="M36 44 Q 45 38 54 44" fill="none" stroke="#1d1a24" strokeWidth="3" strokeLinecap="round" />
          <path d="M66 49 L84 49" stroke="#1d1a24" strokeWidth="3" strokeLinecap="round" />
          <Eye x={45} y={60} r={9.5} look={[-3, -1]} color={color} />
          <Eye x={75} y={62} r={7.5} look={[-2.5, -0.5]} color={color} />
          {cheek(35, 78)}
          <path d="M52 84 Q 57 80 62 84 T 72 84" fill="none" stroke="#1d1a24" strokeWidth="2.6" strokeLinecap="round" />
        </g>
      );
    case "live": // cheering
      return (
        <g>
          <Eye x={47} y={60} r={8} closed color={color} />
          <Eye x={73} y={60} r={8} closed color={color} />
          {cheek(37, 74)}
          {cheek(83, 74)}
          <path d="M50 76 Q 60 92 70 76 Z" fill="#1d1a24" />
          <path d="M54 82 Q 60 87 66 82" fill="#ff7a8a" />
        </g>
      );
    case "failed": // a little sheepish, but honest
      return (
        <g>
          <path d="M37 57 L52 52" stroke="#1d1a24" strokeWidth="3" strokeLinecap="round" />
          <path d="M81 57 L66 52" stroke="#1d1a24" strokeWidth="3" strokeLinecap="round" />
          <Eye x={45} y={68} r={8.5} look={[1, 2]} color={color} />
          <Eye x={73} y={68} r={8.5} look={[1, 2]} color={color} />
          {cheek(34, 84)}
          {cheek(84, 84)}
          <path d="M53 90 Q 60 85 67 90" fill="none" stroke="#1d1a24" strokeWidth="2.8" strokeLinecap="round" />
          {/* a plaster on the forehead */}
          <g transform="rotate(-22 80 38)">
            <rect x="69" y="33" width="22" height="9" rx="4.5" fill="#ffe1c2" stroke={deep} strokeOpacity=".25" />
            <rect x="77" y="34.5" width="6" height="6" rx="1.5" fill="#f3c9a0" />
          </g>
        </g>
      );
  }
}

function Prop({ kind, id, p }: { kind: CritterKind; id: string; p: Palette }) {
  switch (kind) {
    case "vo": // three little beams of light leaving the prism
      return (
        <g strokeLinecap="round" strokeWidth="3.2">
          <path d="M100 64 L116 56" stroke="#5fd6a0" />
          <path d="M103 72 L118 72" stroke="#6cbcf7" />
          <path d="M100 80 L116 88" stroke="#a98bf5" />
        </g>
      );
    case "scheduled": // holds a small alarm clock + floating z
      return (
        <g>
          <text x="88" y="30" fontSize="13" fontWeight="700" fill={p.deep} opacity=".7" fontFamily="system-ui">z</text>
          <text x="97" y="20" fontSize="9" fontWeight="700" fill={p.deep} opacity=".5" fontFamily="system-ui">z</text>
          <g transform="translate(78 82)">
            <circle cx="0" cy="0" r="13" fill="#fff" stroke="#d8d6e8" strokeWidth="2" />
            <circle cx="-8" cy="-12" r="3.6" fill="#ff8f7a" />
            <circle cx="8" cy="-12" r="3.6" fill="#ff8f7a" />
            <path d="M0 0 V-7 M0 0 L5 3" stroke="#3c3858" strokeWidth="2.2" strokeLinecap="round" />
          </g>
          <ellipse cx="68" cy="88" rx="6" ry="5" fill={p.base} />
        </g>
      );
    case "retrying": // sweatband + speed lines + circular arrow
      return (
        <g>
          <path d="M24 44 Q 60 30 96 44 L 96 51 Q 60 37 24 51 Z" fill="#fff" stroke="#00000018" />
          <path d="M27 47 Q 60 35 93 47" fill="none" stroke="#ff7a6e" strokeWidth="2" />
          <g stroke={p.deep} strokeOpacity=".45" strokeWidth="2.6" strokeLinecap="round">
            <path d="M6 70 H14" />
            <path d="M3 80 H13" />
            <path d="M7 90 H15" />
          </g>
          <g transform="translate(101 24)">
            <circle r="11" fill="#fff" stroke="#00000014" />
            <path d="M-5 2 A6 6 0 1 0 -1 -5.5" fill="none" stroke={p.deep} strokeWidth="2.4" strokeLinecap="round" />
            <path d="M-4 -9 L0 -5.5 L-4.5 -2" fill="none" stroke={p.deep} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </g>
      );
    case "unsure": // magnifying glass
      return (
        <g>
          <path d="M88 92 L104 108" stroke="#6b4b2a" strokeWidth="6" strokeLinecap="round" />
          <circle cx="80" cy="82" r="14" fill={`url(#${id}-lens)`} stroke="#4a4458" strokeWidth="3.4" />
          <defs>
            <radialGradient id={`${id}-lens`} cx="35%" cy="30%" r="80%">
              <stop offset="0%" stopColor="#fff" stopOpacity=".9" />
              <stop offset="100%" stopColor="#cfefff" stopOpacity=".45" />
            </radialGradient>
          </defs>
          <text x="20" y="34" fontSize="18" fontWeight="800" fill={p.deep} opacity=".55" fontFamily="system-ui">?</text>
        </g>
      );
    case "live": // little sparkles
      return (
        <g fill="#ffd34d">
          <path d="M10 18 l2.4 5.6 5.6 2.4 -5.6 2.4 -2.4 5.6 -2.4 -5.6 -5.6 -2.4 5.6 -2.4z" />
          <path d="M108 14 l1.8 4.2 4.2 1.8 -4.2 1.8 -1.8 4.2 -1.8 -4.2 -4.2 -1.8 4.2 -1.8z" />
          <path d="M100 40 l1.3 3 3 1.3 -3 1.3 -1.3 3 -1.3 -3 -3 -1.3 3 -1.3z" opacity=".8" />
        </g>
      );
    case "failed": // holds a note: here's why
      return (
        <g transform="rotate(8 92 86)">
          <rect x="78" y="70" width="30" height="34" rx="4" fill="#fff" stroke="#00000018" />
          <path d="M84 80 H102 M84 87 H100 M84 94 H96" stroke="#b9b4c8" strokeWidth="2.2" strokeLinecap="round" />
          <ellipse cx="80" cy="92" rx="6" ry="5" fill={p.base} />
        </g>
      );
  }
}
