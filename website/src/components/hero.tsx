import { Critter } from "./critter";
import { ArrowRight, BlueskyIcon, GitHubIcon, LinkedInIcon, ThreadsIcon, XIcon } from "./icons";
import { BUILD_START, REPO_URL } from "~/lib/site";

export function Hero() {
  return (
    <section id="top" className="relative pt-12 sm:pt-16">
      {/* soft light from above */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[620px] bg-[radial-gradient(760px_420px_at_50%_0%,color-mix(in_oklab,var(--accent)_10%,transparent),transparent_70%)]" />
      <div className="wrap flex flex-col items-center text-center">
        <div className="flex flex-wrap justify-center gap-2">
          <span className="inline-flex h-8 items-center gap-2 rounded-full bg-surface pl-1 pr-3.5 text-[13px] font-medium shadow-[var(--sh-ring)]">
            <span className="rounded-full bg-accent px-2 py-0.5 text-[11.5px] font-semibold text-white">Pre-launch</span>
            Built in public since {BUILD_START}
          </span>
          <a href="#status" className="hidden h-8 items-center gap-2 rounded-full bg-accent-soft px-3.5 text-[13px] font-medium text-accent-text transition-shadow hover:shadow-[0_0_0_1px_var(--accent)] sm:inline-flex">
            Meet the crew that tells you what happened →
          </a>
        </div>

        <h1 className="mt-8 text-[clamp(2.6rem,6.6vw,5.4rem)] font-[560] leading-[1.06] tracking-[-0.055em]">
          <span className="sm:whitespace-nowrap">
            Write it once
            <span className="tile tilt-l" aria-hidden>
              <Critter kind="vo" id="h-vo" />
            </span>
          </span>
          <br />
          <span className="sm:whitespace-nowrap">
            <span className="dim">post it</span>
            <span className="tile tilt-r" aria-hidden>
              <Critter kind="live" id="h-live" />
            </span>
            <span className="spectrum">everywhere.</span>
          </span>
        </h1>

        <p className="lead mt-7 max-w-[35rem]">
          The open-source social scheduler you run on your own machine. Write a post, pick a time, and it goes out. Then
          it tells you it&apos;s live, or the reason it isn&apos;t.
        </p>

        <ul className="mt-7 flex flex-wrap justify-center gap-2 text-[13.5px] font-medium">
          <li className="inline-flex h-9 items-center gap-2 rounded-full bg-surface pl-1.5 pr-3.5 shadow-[var(--sh-ring)]">
            <span className="grid size-6 place-items-center rounded-full bg-[#1185fe] text-white">
              <BlueskyIcon className="size-3.5" />
            </span>
            Bluesky works today
          </li>
          <li className="inline-flex h-9 items-center gap-2 rounded-full bg-surface pl-1.5 pr-3.5 text-muted shadow-[var(--sh-ring)]">
            <span className="flex -space-x-1.5">
              {[XIcon, LinkedInIcon, ThreadsIcon].map((I, i) => (
                <span key={i} className="grid size-6 place-items-center rounded-full bg-subtle ring-2 ring-surface">
                  <I className="size-3" />
                </span>
              ))}
            </span>
            X, LinkedIn, Threads in progress
          </li>
          <li className="hidden h-9 items-center gap-2 rounded-full bg-surface px-3.5 text-muted shadow-[var(--sh-ring)] md:inline-flex">
            $0 to run yourself · AGPL-3.0
          </li>
        </ul>

        <div className="mt-8 flex w-full flex-col justify-center gap-3 sm:w-auto sm:flex-row">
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
    </section>
  );
}
