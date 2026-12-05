import { shot } from "~/lib/assets";

// A real screenshot of the app, in a quiet window frame.
export function Shot({ name, alt, label, className = "", crop = false }: { name: string; alt: string; label?: string; className?: string; crop?: boolean }) {
  const src = shot(name);
  return (
    <figure className={`overflow-hidden rounded-[18px] bg-[#fff] shadow-[0_0_0_1px_var(--line),0_24px_50px_-28px_#0000005c] ${className}`}>
      {crop ? null : (
        <div className="flex items-center gap-1.5 border-b border-line bg-subtle px-3 py-2" aria-hidden>
          <span className="size-2.5 rounded-full bg-[#ff5f57]" />
          <span className="size-2.5 rounded-full bg-[#febc2e]" />
          <span className="size-2.5 rounded-full bg-[#28c840]" />
          <span className="ml-3 rounded-md bg-surface px-2.5 py-0.5 font-mono text-[11px] text-faint shadow-[var(--sh-ring)]">localhost:3000</span>
        </div>
      )}
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} className="block h-auto w-full" loading="lazy" decoding="async" />
      ) : (
        <div className="grid aspect-[16/10] place-items-center bg-subtle/50 p-6 text-center">
          <span className="font-mono text-[11px] text-faint">
            screenshot: {name}
            <br />
            {label ?? alt}
          </span>
        </div>
      )}
    </figure>
  );
}
