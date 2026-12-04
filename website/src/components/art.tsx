import { art } from "~/lib/assets";

// A character scene. Until the rendered art exists, a labelled placeholder holds its place.
export function Art({ name, label, className = "", priority = false, flip = false }: { name: string; label: string; className?: string; priority?: boolean; flip?: boolean }) {
  const src = art(name);
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" aria-hidden className={`select-none object-contain drop-shadow-[0_18px_22px_#00000026] ${flip ? "-scale-x-100" : ""} ${className}`} loading={priority ? "eager" : "lazy"} decoding="async" draggable={false} />;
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
