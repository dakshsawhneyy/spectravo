"use client";

// The hero scroll story (pinned stage, like a short film you scroll through):
//   1. Intro: headline + CTAs, the crew standing in a row at the bottom of the screen.
//   2. Scroll: the intro lifts away, a sentence writes itself word by word, and each crew member hops
//      from the row into its own spot inside the sentence.
//   3. Keep scrolling: the sentence fades, the crew drops into the "Meet the crew" card below and hands
//      off to the card's own (static) characters.
// No animation library: one rAF loop reading scroll position + measured rects, with light smoothing.
// Reduced motion (or no JS): everything renders static and readable.
import { useEffect, useRef } from "react";
import { CREW, Critter, type CritterKind } from "./critter";
import { ArrowRight, BlueskyIcon, GitHubIcon } from "./icons";
import { BUILD_START, REPO_URL } from "~/lib/site";
import type { DemoState } from "~/lib/demo-states";


// The sentence. [kind] marks where that crew member sits.
const SENTENCE =
  "You write it once [vo] and Spectravo takes it from there. It waits for your time [scheduled], retries when a platform says slow down [retrying], checks instead of guessing [unsure], tells you when it's live [live] and tells you why when it isn't [failed]";
type Tok = { w: string } | { slot: CritterKind };
const TOKENS: Tok[] = SENTENCE.split(" ").flatMap((part): Tok[] => {
  const m = part.match(/^\[(\w+)\](.*)$/);
  if (!m) return [{ w: part }];
  return m[2] ? [{ slot: m[1] as CritterKind }, { w: m[2] }] : [{ slot: m[1] as CritterKind }];
});
const N = TOKENS.length;

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const map = (v: number, a: number, b: number) => clamp((v - a) / (b - a));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const BASE = 200; // flyer art box, scaled per frame
const tokStart = (i: number) => 0.1 + (i / N) * 0.5; // when token i appears (runway progress)

export function HeroStory({ states }: { states: DemoState[] }) {
  const block = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = block.current!;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const $ = <T extends Element>(s: string) => Array.from(root.querySelectorAll<T>(s));
    const runway = root.querySelector<HTMLElement>(".hs-runway")!;
    const intro = root.querySelector<HTMLElement>(".hs-intro")!;
    const sentence = root.querySelector<HTMLElement>(".hs-sentence")!;
    const card = root.querySelector<HTMLElement>(".hs-card")!;
    const words = $<HTMLElement>(".hs-tok");
    const rowSlots = $<HTMLElement>(".hs-rowslot");
    const inSlots = $<HTMLElement>(".hs-inslot");
    const targets = $<HTMLElement>(".hs-target");
    const flyers = $<HTMLElement>(".hs-flyer");
    const slotTok = CREW.map((k) => TOKENS.findIndex((t) => "slot" in t && t.slot === k));

    root.dataset.ready = "1";
    const cur = CREW.map(() => ({ x: 0, y: 0, s: 0, r: 0, init: false }));
    let raf = 0;
    let visible = true;

    let lastP = -1;
    let lastQ = -1;
    const frame = () => {
      raf = 0;
      // 1) READ everything (no style writes in between, so the browser lays out once per frame)
      const vh = innerHeight;
      const rr = runway.getBoundingClientRect();
      const p = clamp(-rr.top / Math.max(1, rr.height - vh));
      const q = map(card.getBoundingClientRect().top, vh * 0.92, vh * 0.32); // the drop into the card
      const rects = CREW.map((_, k) => [rowSlots[k].getBoundingClientRect(), inSlots[k].getBoundingClientRect(), targets[k].getBoundingClientRect()]);

      // 2) WRITE
      if (p !== lastP || q !== lastQ) {
        const io = map(p, 0, 0.1);
        intro.style.opacity = String(1 - io);
        intro.style.transform = `translateY(${-70 * io}px)`;
        intro.style.visibility = io >= 1 ? "hidden" : "visible";
        words.forEach((el, i) => {
          const o = map(p, tokStart(i) - 0.05, tokStart(i) + 0.015);
          el.style.opacity = String(o);
          el.style.transform = o >= 1 ? "none" : `translateY(${10 * (1 - o)}px)`;
        });
        sentence.style.opacity = String(1 - map(q, 0, 0.35));
        lastP = p;
        lastQ = q;
      }

      let moving = false;
      CREW.forEach((_, k) => {
        const [A, B, C] = rects[k];
        const t0 = tokStart(slotTok[k]);
        const f1 = ease(map(p, t0 - 0.03, t0 + 0.05));
        const f2 = ease(q);
        // row -> slot (with a little hop), then slot -> card (with a drop arc)
        let x = lerp(A.left, B.left, f1);
        let y = lerp(A.top, B.top, f1) - Math.sin(Math.PI * f1) * 60;
        let s = lerp(A.width, B.width, f1);
        x = lerp(x, C.left, f2);
        y = lerp(y, C.top, f2) - Math.sin(Math.PI * f2) * 40;
        s = lerp(s, C.width, f2) * (1 + Math.sin(Math.PI * f2) * 0.12);
        const tilt = k % 2 ? 7 : -7;
        const r = tilt * (1 - f1) + Math.sin(Math.PI * f2) * tilt * 1.4 + Math.sin(Math.PI * f1) * -tilt;

        const c = cur[k];
        const snap = !c.init || q >= 1 || Math.abs(c.y - y) > vh;
        const a = snap ? 1 : 0.24;
        c.x = lerp(c.x, x, a);
        c.y = lerp(c.y, y, a);
        c.s = lerp(c.s, s, a);
        c.r = lerp(c.r, r, a);
        c.init = true;
        if (Math.abs(c.x - x) + Math.abs(c.y - y) + Math.abs(c.s - s) > 0.5) moving = true;
        // scale + rotate around the centre, so a tilt doesn't shift the character sideways
        const off = (c.s - BASE) / 2;
        flyers[k].style.transform = `translate3d(${(c.x + off).toFixed(1)}px,${(c.y + off).toFixed(1)}px,0) scale(${(c.s / BASE).toFixed(4)}) rotate(${c.r.toFixed(2)}deg)`;
        const landed = q >= 1;
        flyers[k].style.opacity = landed ? "0" : "1";
        targets[k].style.opacity = landed ? "1" : "0";
      });
      // keep animating only while the smoothing is still catching up
      if (visible && moving) raf = requestAnimationFrame(frame);
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    const obs = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      root.dataset.flying = visible ? "1" : "0";
      if (visible) kick();
    });
    obs.observe(root);
    addEventListener("resize", kick);
    addEventListener("scroll", kick, { passive: true });
    kick();
    return () => {
      obs.disconnect();
      removeEventListener("resize", kick);
      removeEventListener("scroll", kick);
      if (raf) cancelAnimationFrame(raf);
      delete root.dataset.ready;
    };
  }, []);

  const label = Object.fromEntries(states.map((s) => [s.critter, s])) as Record<CritterKind, DemoState | undefined>;

  return (
    <div ref={block} className="hs-block">
      <section className="hs-runway" aria-label="Spectravo in one sentence">
        <div className="hs-stage">
          <div className="hs-intro wrap">
            <div className="flex flex-wrap justify-center gap-2">
              <span className="inline-flex h-8 items-center gap-2 rounded-full bg-surface pl-1 pr-3.5 text-[13px] font-medium shadow-[var(--sh-ring)]">
                <span className="rounded-full bg-accent px-2 py-0.5 text-[11.5px] font-semibold text-white">Pre-launch</span>
                Built in public since {BUILD_START}
              </span>
              <span className="hidden h-8 items-center gap-2 rounded-full bg-surface pl-1.5 pr-3.5 text-[13px] font-medium shadow-[var(--sh-ring)] sm:inline-flex">
                <span className="grid size-5 place-items-center rounded-full bg-[#1185fe] text-white">
                  <BlueskyIcon className="size-3" />
                </span>
                Posting to Bluesky today
              </span>
            </div>
            <h1 className="mt-7 text-[clamp(2.6rem,6.4vw,5.2rem)] font-[560] leading-[1.04] tracking-[-0.055em]">
              Write it once.
              <br />
              <span className="dim">Post it</span> <span className="spectrum">everywhere.</span>
            </h1>
            <p className="lead mx-auto mt-6 max-w-[33rem]">
              The open-source social scheduler you run yourself. It posts on time, and tells you when it&apos;s live, or the
              reason it isn&apos;t.
            </p>
            <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <a className="btn btn-primary" href={REPO_URL} target="_blank" rel="noopener noreferrer">
                <GitHubIcon />
                Star it on GitHub
              </a>
              <a className="btn btn-ghost" href="#install">
                Run it in one command
                <ArrowRight />
              </a>
            </div>
          </div>

          <p className="hs-sentence">
            {TOKENS.map((t, i) => {
              if ("w" in t) {
                const tight = /^[,.:]/.test(t.w);
                return (
                  <span key={i} className={`hs-tok ${tight ? "-ml-[.25em]" : ""}`}>
                    {t.w}
                  </span>
                );
              }
              const idx = CREW.indexOf(t.slot);
              return (
                <span key={i} className="hs-tok hs-inslot" data-k={idx}>
                  <Critter kind={t.slot} id={`in-${t.slot}`} className="hs-static block size-full" />
                </span>
              );
            })}
          </p>

          <div className="hs-row" aria-hidden>
            {CREW.map((k) => (
              <span key={k} className="hs-rowslot">
                <Critter kind={k} id={`row-${k}`} className="hs-static block size-full" />
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* the flyers: what you actually see moving */}
      <div className="hs-fly" aria-hidden>
        {CREW.map((k) => (
          <div key={k} className="hs-flyer">
            <Critter kind={k} id={`fly-${k}`} className="block size-full" />
          </div>
        ))}
      </div>

      {/* landing card */}
      <section className="hs-card wrap relative z-10" aria-labelledby="crew-title">
        <div className="rounded-[30px] bg-surface px-4 pb-6 pt-8 shadow-[var(--sh-card)] sm:px-8 sm:pb-8 sm:pt-10">
          <div className="text-center">
            <p className="eyebrow">Meet the crew</p>
            <h2 id="crew-title" className="h2 mx-auto mt-3 max-w-[22ch] !text-[clamp(1.7rem,3.2vw,2.4rem)]">
              The states you&apos;ll see most. <span className="dim">Spectravo tells you which.</span>
            </h2>
          </div>
          <ul className="relative mt-10 grid grid-cols-3 gap-y-8 sm:grid-cols-6">
            <span aria-hidden className="absolute inset-x-[8%] top-[calc(var(--crew)*0.92)] hidden h-px bg-[repeating-linear-gradient(90deg,var(--line-strong)_0_6px,transparent_6px_12px)] sm:block" />
            {CREW.map((k) => {
              const s = label[k];
              const name = s ? s.label : "Your post";
              const line = s ? s.short : "You write it once. Vo carries it out: to Bluesky today, more platforms next.";
              return (
                <li key={k} className="crew-member" tabIndex={0} aria-label={`${name}: ${line}`}>
                  <span className="crew-tip" aria-hidden>
                    <b className="block text-[13px]">{name}</b>
                    <span className="text-[12.5px] leading-snug text-[#555b57]">{line}</span>
                  </span>
                  <span className="hs-target block size-[var(--crew)]">
                    <span className="bob block size-full">
                      <Critter kind={k} id={`t-${k}`} className="block size-full" />
                    </span>
                  </span>
                  <span className="mt-2 inline-flex h-7 items-center rounded-full bg-subtle px-3 text-[12.5px] font-medium">{name}</span>
                </li>
              );
            })}
          </ul>
          <p className="mt-8 text-center text-[13.5px] text-muted">Hover or tap one to read what Spectravo actually says. (There are also Missed and Cancelled.)</p>
        </div>
      </section>
    </div>
  );
}
