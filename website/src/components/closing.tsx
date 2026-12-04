import { CREW, Critter } from "./critter";
import { ArrowRight, GitHubIcon } from "./icons";
import { REPO_URL } from "~/lib/site";

export function Closing() {
  return (
    <section className="pb-6 pt-16 sm:pt-24">
      <div className="wrap text-center">
        <h2 className="mx-auto max-w-[17ch] text-[clamp(2.3rem,5.6vw,4.4rem)] font-[560] leading-[1.03] tracking-[-0.055em]">
          Write it once. <span className="dim">The crew takes it from there.</span>
        </h2>
        <p className="lead mx-auto mt-5 max-w-[34rem]">
          It&apos;s early and built in the open. A star on GitHub is the simplest way to say &ldquo;I want this&rdquo;, and it tells me
          it&apos;s worth building.
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <a className="btn btn-primary" href={REPO_URL} target="_blank" rel="noopener noreferrer">
            <GitHubIcon />
            Star it on GitHub
          </a>
          <a className="btn btn-ghost" href="#journey">
            Read the build log
            <ArrowRight />
          </a>
        </div>
        {/* the crew, walking along the bottom of the page */}
        <div aria-hidden className="relative mx-auto mt-16 max-w-4xl">
          <div className="flex items-end justify-center gap-[2%]">
            {CREW.map((k, i) => (
              <span key={k} className="crew-walk" style={{ animationDelay: `${-i * 0.35}s` }}>
                <Critter kind={k} id={`c-${k}`} className={k === "vo" ? "size-[clamp(64px,13vw,128px)]" : "size-[clamp(48px,9.5vw,96px)]"} />
              </span>
            ))}
          </div>
          <div className="mt-1 h-px bg-[linear-gradient(90deg,transparent,var(--line-strong)_15%,var(--line-strong)_85%,transparent)]" />
        </div>
      </div>
    </section>
  );
}
