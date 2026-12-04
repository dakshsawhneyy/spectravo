import { SectionHead } from "./section-head";
import { BLUESKY_PROFILE, FIRST_POST_URL, REPO_URL } from "~/lib/site";

type Entry = { when: string; title: string; body: string; link?: { label: string; href: string }; done: boolean };

// Dated entries are real (git history + the verified first post). Undated ones are the plan, in order.
const LOG: Entry[] = [
  { when: "1 Dec 2026", title: "Day 1: the plan, in public", body: "First commit: the licence (AGPL-3.0), the stack, and the promise: free, light, honest.", done: true },
  { when: "2 Dec 2026", title: "It runs with one command", body: "App, worker and database start together. Every change is checked on a fresh machine before it lands.", done: true },
  {
    when: "3 Dec 2026",
    title: "First real post, sent by Spectravo",
    body: "A real post on Bluesky, sent end to end, then checked against Bluesky's own public API.",
    link: { label: "See the post", href: FIRST_POST_URL },
    done: true,
  },
  { when: "3 Dec 2026", title: "Scheduling you can trust", body: "Your time zone, clock changes, retries that can't double-post, and a ping on Discord or your phone.", done: true },
  { when: "Next", title: "Write once, one tab per platform", body: "The writing box with per-platform versions, live previews and correct character counts.", done: false },
  { when: "Then", title: "X and LinkedIn, with a guided setup", body: "Step-by-step connect guides that check your keys, and the X cost shown before you post.", done: false },
  { when: "Then", title: "Threads, and the public launch", body: "Once it's something people can rely on every day.", done: false },
];

export function Journey() {
  return (
    <section id="journey" className="scroll-mt-20 py-20 sm:py-24">
      <div className="wrap grid gap-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-16">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <SectionHead align="left" eyebrow="Build log" title={<>Built in public, <span className="dim">one day at a time.</span></>} />
          <p className="lead mt-5">
            Every step gets shipped, tested, and posted about: what worked, what broke, what I got wrong. No user counts or star
            counts here until they&apos;re real.
          </p>
          <div className="mt-7 flex flex-wrap gap-2.5">
            <a className="btn btn-ghost btn-sm" href={REPO_URL} target="_blank" rel="noopener noreferrer">
              Read the code
            </a>
            <a className="btn btn-ghost btn-sm" href={BLUESKY_PROFILE} target="_blank" rel="noopener noreferrer">
              Follow on Bluesky
            </a>
          </div>
        </div>

        <ol className="relative grid gap-3 before:absolute before:bottom-6 before:left-[19px] before:top-6 before:w-px before:bg-line-strong">
          {LOG.map((e, i) => (
            <li key={i} className="relative grid grid-cols-[40px_1fr] gap-4">
              <span
                aria-hidden
                className={`relative z-10 mt-5 grid size-[10px] place-self-start justify-self-center rounded-full ring-4 ring-bg ${e.done ? "bg-accent" : "border border-line-strong bg-bg"}`}
              />
              <div className={`rounded-2xl p-4 sm:p-5 ${e.done ? "bg-surface shadow-[var(--sh-ring)]" : "border border-dashed border-line-strong"}`}>
                <p className={`font-mono text-[12px] ${e.done ? "text-accent" : "text-faint"}`}>{e.when}</p>
                <h3 className="mt-1.5 text-[17px] font-semibold tracking-[-0.02em]">{e.title}</h3>
                <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">{e.body}</p>
                {e.link ? (
                  <a className="link mt-2.5 inline-block text-[14px] font-medium" href={e.link.href} target="_blank" rel="noopener noreferrer">
                    {e.link.label} ↗
                  </a>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
