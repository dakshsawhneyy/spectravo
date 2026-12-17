"use client";

// The hero scroll story (pinned stage, like a short film you scroll through):
//   1. Intro: headline + CTAs, the buddies standing in a row at the bottom of the screen.
//   2. Scroll: the intro lifts away, a sentence writes itself word by word, and each buddy hops
//      from the row into its own spot inside the sentence.
//   3. Keep scrolling: the sentence fades, the buddies drop into the "Meet the buddies" card below and hands
//      off to the card's own (static) characters.
// No animation library: one rAF loop reading scroll position + measured rects, with light smoothing.
// Reduced motion (or no JS): everything renders static and readable.
import { useEffect, useRef } from "react";
import { BUDDIES, BuddySvg, type BuddyKind } from "./buddy-svg";
import { ArrowRight, GitHubIcon } from "./icons";
import { BUILD_START, REPO_URL } from "~/lib/site";
import type { DemoState } from "~/lib/demo-states";


// The sentence. [kind] marks where that buddy sits.
const SENTENCE =
  "You write it once [post] and Spectravo takes it from there. It waits for your time [scheduled], retries when a platform says slow down [retrying], checks instead of guessing [unsure], tells you when it's live [live] and tells you why when it isn't [failed].";
type Tok = { w: string } | { slot: BuddyKind };
const TOKENS: Tok[] = SENTENCE.split(" ").flatMap((part): Tok[] => {
  const m = part.match(/^\[(\w+)\](.*)$/);
  if (!m) return [{ w: part }];
  return m[2] ? [{ slot: m[1] as BuddyKind }, { w: m[2] }] : [{ slot: m[1] as BuddyKind }];
});
const N = TOKENS.length;
// Groups that must stay on one line: "word [buddy]," never splits.
const GROUPS: number[][] = [];
TOKENS.forEach((t, i) => {
  const prev = TOKENS[i - 1];
  const joinSlot = "slot" in t && GROUPS.length > 0;
  const joinPunct = "w" in t && /^[,.:]/.test(t.w) && prev !== undefined && "slot" in prev;
  if (joinSlot || joinPunct) GROUPS[GROUPS.length - 1].push(i);
  else GROUPS.push([i]);
});

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const map = (v: number, a: number, b: number) => clamp((v - a) / (b - a));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const BASE = 200; // flyer art box, scaled per frame
const tokStart = (i: number) => 0.1 + (i / N) * 0.5; // when token i appears (runway progress)

// face art per buddy (public/art/face-*.webp); falls back to the vector placeholder until it exists
export type FaceMap = Partial<Record<BuddyKind, string | null>>;
function Face({ kind, id, faces, className }: { kind: BuddyKind; id: string; faces: FaceMap; className: string }) {
  const src = faces[kind];
  // eslint-disable-next-line @next/next/no-img-element
  if (src) return <img src={src} alt="" draggable={false} className={`${className} select-none object-contain`} />;
  return <BuddySvg kind={kind} id={id} className={className} />;
}

export type HeroShot = { src: string; alt: string };

export function HeroStory({ states, faces = {}, shots = [] }: { states: DemoState[]; faces?: FaceMap; shots?: HeroShot[] }) {
  const block = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = block.current!;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const $ = <T extends Element>(s: string) => Array.from(root.querySelectorAll<T>(s));
    const runway = root.querySelector<HTMLElement>(".story-track")!;
    const intro = root.querySelector<HTMLElement>(".story-intro")!;
    const sentence = root.querySelector<HTMLElement>(".story-words")!;
    const ctas = root.querySelector<HTMLElement>(".story-ctas")!;
    const words = $<HTMLElement>(".story-tok");
    const rowSlots = $<HTMLElement>(".buddy-spot");
    const inSlots = $<HTMLElement>(".story-inslot");
    const targets = $<HTMLElement>(".buddy-target");
    const flyers = $<HTMLElement>(".buddy-flyer");
    const slotTok = BUDDIES.map((k) => TOKENS.findIndex((t) => "slot" in t && t.slot === k));

    root.dataset.ready = "1";
    const cur = BUDDIES.map(() => ({ x: 0, y: 0, s: 0, r: 0, init: false }));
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
      const q = map(targets[0].getBoundingClientRect().top, vh * 0.95, vh * 0.5); // the drop is keyed to the landing row, so the buddies never cross the card's heading
      const rects = BUDDIES.map((_, k) => [rowSlots[k].getBoundingClientRect(), inSlots[k].getBoundingClientRect(), targets[k].getBoundingClientRect()]);

      // 2) WRITE
      if (p !== lastP || q !== lastQ) {
        const io = map(p, 0, 0.1);
        intro.style.opacity = String(1 - io);
        intro.style.transform = `translateY(${-40 * io}px) scale(${1 - 0.02 * io})`;
        intro.style.pointerEvents = io >= 1 ? "none" : "";
        ctas.inert = io >= 1;
        words.forEach((el, i) => {
          const o = map(p, tokStart(i) - 0.05, tokStart(i) + 0.015);
          el.style.opacity = String(o);
          el.style.transform = o >= 1 ? "none" : `translateY(${14 * (1 - o)}px)`;
          el.style.filter = o >= 1 ? "" : `blur(${(2 * (1 - o)).toFixed(2)}px)`;
        });
        sentence.style.opacity = String(1 - map(q, 0, 0.35));
        lastP = p;
        lastQ = q;
      }

      let moving = false;
      BUDDIES.forEach((_, k) => {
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
        const a = snap ? 1 : 0.12; // softer follow: the buddies glide after the scroll instead of snapping to it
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
    const ro = new ResizeObserver(kick);
    ro.observe(intro);
    document.fonts?.ready.then(kick);
    kick();
    return () => {
      obs.disconnect();
      ro.disconnect();
      removeEventListener("resize", kick);
      removeEventListener("scroll", kick);
      if (raf) cancelAnimationFrame(raf);
      delete root.dataset.ready;
    };
  }, []);

  const label = Object.fromEntries(states.map((s) => [s.buddy, s])) as Record<BuddyKind, DemoState | undefined>;

  return (
    <div ref={block} className="story">
      <section className="story-track" aria-label="Spectravo in one sentence">
        <div className="story-pin">
          <div className="story-intro wrap">
            <p className="text-[13.5px] font-medium text-muted">
              <span className="text-accent-text">●</span> Open source · built in public since {BUILD_START} · v0.1 posts to Bluesky today
            </p>
            <h1 className="mt-7 text-[clamp(2.6rem,6.4vw,5.2rem)] font-[640] leading-[1.04] tracking-[-0.026em]">
              Write it once.
              <br />
              <span className="dim">Post it</span> <span className="spectrum">on time.</span>
            </h1>
            <p className="lead mx-auto mt-6 max-w-[33rem]">
              The open-source social scheduler you run yourself. It posts on time, and tells you when it&apos;s live, or the
              reason it isn&apos;t.
            </p>
            <div className="story-ctas mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <a className="btn btn-primary" href={REPO_URL} target="_blank" rel="noopener noreferrer">
                <GitHubIcon />
                Star it on GitHub
              </a>
              <a className="btn btn-ghost" href="#install">
                Install it
                <ArrowRight />
              </a>
            </div>

            {/* The crew stands on top of the real app (sample data). In the pinned layout the windows run off the bottom of
                the screen; with reduced motion they are a normal, faded-out preview. */}
            <div className="hero-stage">
              <div className="buddy-row" aria-hidden>
                {BUDDIES.map((k) => (
                  <span key={k} className="buddy-spot">
                    <Face faces={faces} kind={k} id={`row-${k}`} className="story-static block size-full" />
                  </span>
                ))}
              </div>
              <div className="hero-shots">
                {shots.map((s, i) => (
                  <figure key={s.src} className={`hero-shot ${i === 0 ? "hero-shot-a" : "hero-shot-b"}`}>
                    <div className="flex items-center gap-1.5 border-b border-line bg-subtle px-3 py-2" aria-hidden>
                      <span className="size-2.5 rounded-full bg-[#ff5f57]" />
                      <span className="size-2.5 rounded-full bg-[#febc2e]" />
                      <span className="size-2.5 rounded-full bg-[#28c840]" />
                      <span className="ml-3 rounded-md bg-surface px-2.5 py-0.5 font-mono text-[11px] text-faint shadow-[var(--sh-ring)]">localhost:3000</span>
                    </div>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.src} alt={s.alt} className="block h-auto w-full" decoding="async" fetchPriority={i === 1 ? "high" : "auto"} />
                  </figure>
                ))}
              </div>
            </div>
          </div>

          <p className="story-words">
            {GROUPS.map((g) => (
              <span key={g[0]} className="story-group">
                {g.map((i) => {
                  const t = TOKENS[i];
                  if ("w" in t) {
                    const tight = /^[,.:]/.test(t.w);
                    return (
                      <span key={i} className={`story-tok ${tight ? "-ml-[.25em]" : ""}`}>
                        {t.w}
                      </span>
                    );
                  }
                  return (
                    <span key={i} className="story-tok story-inslot">
                      <Face faces={faces} kind={t.slot} id={`in-${t.slot}`} className="story-static block size-full" />
                    </span>
                  );
                })}
              </span>
            ))}
          </p>

        </div>
      </section>

      {/* the flyers: what you actually see moving */}
      <div className="buddy-flight" aria-hidden>
        {BUDDIES.map((k) => (
          <div key={k} className="buddy-flyer">
            <div className="buddy-idle">
              <Face faces={faces} kind={k} id={`fly-${k}`} className="block size-full" />
            </div>
          </div>
        ))}
      </div>

      {/* landing card */}
      <section className="buddy-card wrap relative z-10" aria-labelledby="buddy-title">
        <div className="rounded-[30px] bg-surface px-4 pb-6 pt-8 shadow-[var(--sh-card)] sm:px-8 sm:pb-8 sm:pt-10">
          <div className="text-center">
            <h2 id="buddy-title" className="h2 mx-auto max-w-[22ch] !text-[clamp(1.7rem,3.2vw,2.4rem)]">
              The states you&apos;ll see most. <span className="dim">Spectravo tells you which.</span>
            </h2>
          </div>
          <ul className="relative mt-10 grid grid-cols-3 gap-y-8 sm:grid-cols-6">
            <span aria-hidden className="absolute inset-x-[8%] top-[calc(var(--buddy)*0.92)] hidden h-px bg-[repeating-linear-gradient(90deg,var(--line-strong)_0_6px,transparent_6px_12px)] sm:block" />
            {BUDDIES.map((k) => {
              const s = label[k];
              const name = s ? s.label : "Your post";
              const line = s ? s.short : "You write it. Spectravo carries it out: to Bluesky today; X and LinkedIn are in progress.";
              return (
                <li key={k} className="buddy-member" tabIndex={0} aria-label={`${name}: ${line}`}>
                  <span className="buddy-tip" aria-hidden>
                    <b className="block text-[13px]">{name}</b>
                    <span className="text-[12.5px] leading-snug text-[#555b57]">{line}</span>
                  </span>
                  <span className="buddy-target block size-[var(--buddy)]">
                    <span className="bob block size-full">
                      <Face faces={faces} kind={k} id={`t-${k}`} className="block size-full" />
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
