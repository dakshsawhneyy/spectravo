// The Spectravo buddies: chubby glossy "gummy mochi" characters, drawn in SVG.
// Cute comes from restraint: a squishy round body, small dark eyes set low and wide, rosy cheeks,
// a tiny mouth, little nub feet, and AT MOST one small accessory each.
// Every buddy sits in a square box and stands on the box's bottom edge, so rendered art can
// replace these later without layout changes.

export type BuddyKind = "post" | "scheduled" | "retrying" | "unsure" | "live" | "failed";
/** The buddies, in story order. */
export const BUDDIES: BuddyKind[] = ["post", "scheduled", "retrying", "unsure", "live", "failed"];

type Palette = { hi: string; base: string; deep: string; foot: string };
const PALETTE: Record<BuddyKind, Palette> = {
  post: { hi: "#e8fffd", base: "#45cfc3", deep: "#169a90", foot: "#12837a" },
  scheduled: { hi: "#f3f1ff", base: "#aaa5f7", deep: "#6e66e0", foot: "#5f57cc" },
  retrying: { hi: "#eaf7ff", base: "#6cc4f5", deep: "#2b8fd0", foot: "#2479b3" },
  unsure: { hi: "#fffbea", base: "#ffcd5c", deep: "#e59a12", foot: "#c9850c" },
  live: { hi: "#eafff2", base: "#4fd48c", deep: "#1c9d5b", foot: "#178650" },
  failed: { hi: "#fff1ef", base: "#ff8f84", deep: "#e0544a", foot: "#c8463d" },
};

export const BUDDY_COLOR = Object.fromEntries(Object.entries(PALETTE).map(([k, p]) => [k, p.base])) as Record<BuddyKind, string>;

const INK = "#2a2233";

// One soft mochi silhouette family; small per-character tweaks.
const BODY: Record<BuddyKind, string> = {
  post: "M60 34 C86 34 102 52 102 76 C102 98 86 108 60 108 C34 108 18 98 18 76 C18 52 34 34 60 34 Z",
  scheduled: "M60 38 C88 38 104 56 104 78 C104 99 88 108 60 108 C32 108 16 99 16 78 C16 56 32 38 60 38 Z",
  retrying: "M60 32 C85 32 100 51 100 75 C100 98 85 108 60 108 C35 108 20 98 20 75 C20 51 35 32 60 32 Z",
  unsure: "M60 36 C87 36 103 54 103 77 C103 99 87 108 60 108 C33 108 17 99 17 77 C17 54 33 36 60 36 Z",
  live: "M60 34 C86 34 102 52 102 76 C102 98 86 108 60 108 C34 108 18 98 18 76 C18 52 34 34 60 34 Z",
  failed: "M60 38 C88 38 104 56 104 78 C104 99 88 108 60 108 C32 108 16 99 16 78 C16 56 32 38 60 38 Z",
};

const Dot = ({ x, y, dx = 0, dy = 0 }: { x: number; y: number; dx?: number; dy?: number }) => (
  <g>
    <ellipse cx={x + dx} cy={y + dy} rx="4.6" ry="5.6" fill={INK} />
    <circle cx={x + dx + 1.5} cy={y + dy - 2} r="1.7" fill="#fff" />
    <circle cx={x + dx - 1.4} cy={y + dy + 2.2} r=".8" fill="#fff" opacity=".8" />
  </g>
);
const Happy = ({ x, y }: { x: number; y: number }) => (
  <path d={`M${x - 5} ${y + 1.5} Q ${x} ${y - 5} ${x + 5} ${y + 1.5}`} fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
);
const Sleepy = ({ x, y }: { x: number; y: number }) => (
  <path d={`M${x - 5} ${y - 1} Q ${x} ${y + 4.5} ${x + 5} ${y - 1}`} fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
);
const Cheek = ({ x, y }: { x: number; y: number }) => <ellipse cx={x} cy={y} rx="6.5" ry="3.8" fill="#ff6f91" opacity=".42" />;

export function BuddySvg({ kind, id, className = "", title }: { kind: BuddyKind; id: string; className?: string; title?: string }) {
  const p = PALETTE[kind];
  const g = (n: string) => `${id}-${n}`;
  const body = BODY[kind];
  const eyeY = kind === "scheduled" || kind === "failed" ? 78 : 75;

  return (
    <svg viewBox="0 0 120 120" className={className} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <defs>
        <radialGradient id={g("fill")} cx="40%" cy="32%" r="78%">
          <stop offset="0%" stopColor={p.hi} />
          <stop offset="42%" stopColor={p.base} />
          <stop offset="100%" stopColor={p.deep} />
        </radialGradient>
        <radialGradient id={g("glow")} cx="55%" cy="92%" r="55%">
          <stop offset="0%" stopColor="#fff" stopOpacity=".45" />
          <stop offset="100%" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={g("spec")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff" stopOpacity=".95" />
          <stop offset="100%" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={g("prism")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="35%" stopColor="#c9f4ff" />
          <stop offset="65%" stopColor="#e2d3ff" />
          <stop offset="100%" stopColor="#ffd9ec" />
        </linearGradient>
        <clipPath id={g("clip")}>
          <path d={body} />
        </clipPath>
      </defs>

      {/* contact shadow */}
      <ellipse cx="60" cy="112" rx="32" ry="4" fill="#000" opacity=".13" />

      {/* arms (raised for Live) */}
      {kind === "live" ? (
        <g fill={p.base}>
          <ellipse cx="19" cy="66" rx="5.5" ry="9.5" transform="rotate(-48 19 66)" />
          <ellipse cx="101" cy="66" rx="5.5" ry="9.5" transform="rotate(48 101 66)" />
        </g>
      ) : (
        <g fill={p.deep}>
          <ellipse cx="19" cy="86" rx="5.5" ry="8" transform="rotate(20 19 86)" />
          <ellipse cx="101" cy="86" rx="5.5" ry="8" transform="rotate(-20 101 86)" />
        </g>
      )}

      {/* feet */}
      <ellipse cx="45" cy="107" rx="9" ry="5" fill={p.foot} />
      <ellipse cx="75" cy="107" rx="9" ry="5" fill={p.foot} />

      {/* body: gummy gloss */}
      <path d={body} fill={`url(#${g("fill")})`} />
      <g clipPath={`url(#${g("clip")})`}>
        <path d={body} fill={`url(#${g("glow")})`} />
        <path d={body} fill="none" stroke="#fff" strokeOpacity=".4" strokeWidth="2.5" />
      </g>
      <ellipse cx="42" cy="50" rx="12" ry="6.5" transform="rotate(-24 42 50)" fill={`url(#${g("spec")})`} />
      <circle cx="31" cy="62" r="2.4" fill="#fff" opacity=".8" />

      <Face kind={kind} eyeY={eyeY} />
      <Accessory kind={kind} g={g} p={p} />
    </svg>
  );
}

function Face({ kind, eyeY: y }: { kind: BuddyKind; eyeY: number }) {
  const L = 46;
  const R = 74;
  const cheeks = (
    <>
      <Cheek x={34} y={y + 9} />
      <Cheek x={86} y={y + 9} />
    </>
  );
  switch (kind) {
    case "post":
      return (
        <g>
          <Dot x={L} y={y} />
          <Dot x={R} y={y} />
          {cheeks}
          <path d={`M55 ${y + 9} Q 60 ${y + 14} 65 ${y + 9}`} fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      );
    case "scheduled":
      return (
        <g>
          <Sleepy x={L} y={y} />
          <Sleepy x={R} y={y} />
          {cheeks}
          <ellipse cx="60" cy={y + 10} rx="2.6" ry="2" fill={INK} opacity=".8" />
        </g>
      );
    case "retrying":
      return (
        <g>
          <Dot x={L} y={y} dx={1} />
          <Dot x={R} y={y} dx={1} />
          <path d={`M${L - 6} ${y - 10} L${L + 5} ${y - 8}`} stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          <path d={`M${R + 6} ${y - 10} L${R - 5} ${y - 8}`} stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          {cheeks}
          <ellipse cx="60" cy={y + 11} rx="3.4" ry="3" fill={INK} />
        </g>
      );
    case "unsure":
      return (
        <g>
          <Dot x={L} y={y} dx={-2} dy={-1} />
          <Dot x={R} y={y} dx={-2} dy={-1} />
          <path d={`M${R - 6} ${y - 11} Q ${R} ${y - 15} ${R + 6} ${y - 11}`} fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          {cheeks}
          <path d={`M55 ${y + 11} Q 57.5 ${y + 8.5} 60 ${y + 11} T 65 ${y + 11}`} fill="none" stroke={INK} strokeWidth="2.4" strokeLinecap="round" />
        </g>
      );
    case "live":
      return (
        <g>
          <Happy x={L} y={y} />
          <Happy x={R} y={y} />
          {cheeks}
          <path d={`M53 ${y + 7} Q 60 ${y + 18} 67 ${y + 7} Z`} fill={INK} />
          <path d={`M56 ${y + 11.5} Q 60 ${y + 15} 64 ${y + 11.5}`} fill="#ff7a8a" />
        </g>
      );
    case "failed":
      return (
        <g>
          <Dot x={L} y={y} dy={1} />
          <Dot x={R} y={y} dy={1} />
          <path d={`M${L - 6} ${y - 8} L${L + 4} ${y - 11}`} stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          <path d={`M${R + 6} ${y - 8} L${R - 4} ${y - 11}`} stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          {cheeks}
          <path d={`M55.5 ${y + 12} Q 60 ${y + 9} 64.5 ${y + 12}`} fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      );
  }
}

function Accessory({ kind, g, p }: { kind: BuddyKind; g: (n: string) => string; p: Palette }) {
  switch (kind) {
    case "post": // a tiny glass prism on its head, splitting light
      return (
        <g>
          <path d="M60 14 L71 34 L49 34 Z" fill={`url(#${g("prism")})`} stroke="#ffffff" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M60 14 L71 34 L49 34 Z" fill="none" stroke="#7fb9c9" strokeOpacity=".5" strokeWidth="1" strokeLinejoin="round" />
          <g strokeLinecap="round" strokeWidth="2.2">
            <path d="M72 22 L80 18" stroke="#5fd6a0" />
            <path d="M74 26 L83 26" stroke="#6cbcf7" />
            <path d="M72 30 L80 34" stroke="#b28cf5" />
          </g>
        </g>
      );
    case "scheduled": // a droopy night cap
      return (
        <g>
          <path d="M36 44 C40 26 62 16 78 22 C88 26 94 36 96 46 C80 40 54 40 36 44 Z" fill="#eef0ff" stroke="#00000022" strokeWidth="1.2" />
          <path d="M78 22 C88 26 94 36 96 46" fill="none" stroke={p.deep} strokeOpacity=".2" strokeWidth="1.5" />
          <path d="M35 44 C54 39 80 39 97 46 L97 50 C80 44 54 43 35 48 Z" fill={p.deep} opacity=".85" />
          <circle cx="98" cy="49" r="5" fill="#eef0ff" stroke="#00000022" strokeWidth="1.2" />
          <text x="98" y="28" fontSize="10" fontWeight="700" fill={p.deep} opacity=".55" fontFamily="system-ui">z</text>
        </g>
      );
    case "retrying": // a sweatband
      return (
        <g>
          <path d="M24 56 Q 60 40 96 56 L 97 63 Q 60 47 23 63 Z" fill="#fff" stroke="#00000022" strokeWidth="1.2" />
          <path d="M25 59.5 Q 60 43.5 95 59.5" fill="none" stroke="#ff7a6e" strokeWidth="2" />
        </g>
      );
    case "unsure": // a little question bubble
      return (
        <g>
          <path d="M86 35 L84 41 L90 36 Z" fill="#fff7e0" stroke="#00000022" strokeWidth="1.2" strokeLinejoin="round" />
          <circle cx="94" cy="28" r="10" fill="#fff7e0" stroke="#00000022" strokeWidth="1.2" />
          <text x="94" y="32.5" textAnchor="middle" fontSize="13" fontWeight="800" fill={p.deep} fontFamily="system-ui">?</text>
        </g>
      );
    case "live": // sparkles
      return (
        <g fill="#ffd34d">
          <path d="M60 10 l2.2 5.2 5.2 2.2 -5.2 2.2 -2.2 5.2 -2.2 -5.2 -5.2 -2.2 5.2 -2.2z" />
          <path d="M33 22 l1.4 3.2 3.2 1.4 -3.2 1.4 -1.4 3.2 -1.4 -3.2 -3.2 -1.4 3.2 -1.4z" opacity=".85" />
          <path d="M88 20 l1.4 3.2 3.2 1.4 -3.2 1.4 -1.4 3.2 -1.4 -3.2 -3.2 -1.4 3.2 -1.4z" opacity=".85" />
        </g>
      );
    case "failed": // a small plaster
      return (
        <g transform="rotate(-24 78 50)">
          <rect x="68" y="45" width="21" height="8.5" rx="4.25" fill="#ffe4c8" />
          <rect x="75.5" y="46.5" width="6" height="5.5" rx="1.4" fill="#f2c99f" />
        </g>
      );
  }
}
