import { art } from "~/lib/assets";

// A character scene. Until the rendered art exists, a labelled placeholder holds its place.
export function Art({ name, label, className = "", priority = false, flip = false }: { name: string; label: string; className?: string; priority?: boolean; flip?: boolean }) {
  const src = art(name);
  if (src) {
    return (
      <span aria-hidden className={`grounded ${className}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="" className={`relative h-full w-full select-none object-contain object-bottom ${flip ? "-scale-x-100" : ""}`} loading={priority ? "eager" : "lazy"} decoding="async" draggable={false} />
      </span>
    );
  }
  return (
    <div aria-hidden className={`pointer-events-none grid place-items-center rounded-[28px] border-2 border-dashed border-accent/40 p-4 text-center ${className}`}>
      <span className="font-mono text-[11px] leading-snug text-faint">
        art: {name}
        <br />
        {label}
      </span>
    </div>
  );
}
