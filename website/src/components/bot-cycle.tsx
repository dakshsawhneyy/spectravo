"use client";

// The colour-cycling bot: every few seconds the next bot of the set pops in (spin + bounce),
// with a burst of dots and a soft glow in its colour. Pauses off screen; static for reduced motion.
import { useEffect, useRef, useState } from "react";

export function BotCycle({ bots, className = "", interval = 2600 }: { bots: { src: string; color: string }[]; className?: string; interval?: number }) {
  const [i, setI] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bots.length < 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(ref.current!);
    let cur = 0;
    const t = setInterval(() => {
      if (!visible || document.hidden) return;
      setPrev(cur);
      cur = (cur + 1) % bots.length;
      setI(cur);
    }, interval);
    return () => {
      clearInterval(t);
      io.disconnect();
    };
  }, [bots.length, interval]);

  if (!bots.length) return null;
  const color = bots[i].color;
  return (
    <div ref={ref} className={`bot-cycle relative ${className}`} aria-hidden>
      <div className="absolute inset-[12%] rounded-full blur-3xl transition-[background-color] duration-700" style={{ backgroundColor: color, opacity: 0.35 }} />
      {bots.map((b, n) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={b.src}
          src={b.src}
          alt=""
          draggable={false}
          className={`absolute inset-0 m-auto h-full w-full select-none object-contain drop-shadow-[0_22px_24px_#00000030] ${n === i ? "bot-in" : n === prev ? "bot-out" : "opacity-0"}`}
        />
      ))}
      <div key={i} className="bot-burst pointer-events-none absolute inset-0">
        {Array.from({ length: 10 }, (_, k) => (
          <span key={k} style={{ ["--a" as string]: `${k * 36}deg`, backgroundColor: k % 2 ? color : "#fff" }} />
        ))}
      </div>
    </div>
  );
}
