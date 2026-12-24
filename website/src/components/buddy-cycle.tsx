"use client";

// The colour-cycling buddy: every few seconds the next buddy of the set pops in (spin + bounce),
// with a burst of dots and a soft glow in its colour. Pauses off screen; static for reduced motion.
import { useEffect, useRef, useState } from "react";

export function BuddyCycle({ buddies, className = "", interval = 2600 }: { buddies: { src: string; color: string }[]; className?: string; interval?: number }) {
  const [i, setI] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (buddies.length < 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(ref.current!);
    let cur = 0;
    const t = setInterval(() => {
      if (!visible || document.hidden) return;
      setPrev(cur);
      cur = (cur + 1) % buddies.length;
      setI(cur);
    }, interval);
    return () => {
      clearInterval(t);
      io.disconnect();
    };
  }, [buddies.length, interval]);

  if (!buddies.length) return null;
  const color = buddies[i].color;
  return (
    <div ref={ref} className={`buddy-cycle grounded relative ${className}`} aria-hidden>
      <div className="absolute inset-[12%] rounded-full blur-3xl transition-[background-color] duration-700" style={{ backgroundColor: color, opacity: 0.35 }} />
      {buddies.map((b, n) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={b.src}
          src={b.src}
          alt=""
          draggable={false}
          className={`absolute inset-0 m-auto h-full w-full select-none object-contain object-bottom ${n === i ? "buddy-in" : n === prev ? "buddy-out" : "opacity-0"}`}
        />
      ))}
      <div key={i} className="buddy-burst pointer-events-none absolute inset-0">
        {Array.from({ length: 10 }, (_, k) => (
          <span key={k} style={{ ["--a" as string]: `${k * 36}deg`, backgroundColor: k % 2 ? color : "#fff" }} />
        ))}
      </div>
    </div>
  );
}
