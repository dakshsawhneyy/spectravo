import { Critter, type CritterKind } from "./critter";
import { ArrowRight, GitHubIcon } from "./icons";
import { BLUESKY_PROFILE, REPO_URL } from "~/lib/site";

const LINEUP: CritterKind[] = ["scheduled", "retrying", "vo", "live", "unsure", "failed"];

export function Closing() {
  return (
    <section className="py-12 sm:py-16">
      <div className="wrap">
        <div className="relative overflow-hidden rounded-[32px] bg-[#0d0f0e] px-6 [[data-theme=dark]_&]:bg-[#151a17] [[data-theme=dark]_&]:ring-1 [[data-theme=dark]_&]:ring-white/10 pt-20 text-center text-white sm:px-12 sm:pt-24">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(70%_60%_at_50%_118%,#1f9d6399,transparent_70%),radial-gradient(45%_35%_at_50%_-8%,#4f7cf02e,transparent_70%)]" />
          <div className="relative">
            <h2 className="mx-auto max-w-[16ch] text-[clamp(2.4rem,6.4vw,5rem)] font-[560] leading-[1.02] tracking-[-0.055em]">
              Write it once. <span className="text-white/45">The crew does the rest.</span>
            </h2>
            <p className="mx-auto mt-6 max-w-xl text-[17px] leading-relaxed text-white/65">
              It&apos;s early and built in the open. A star on GitHub is the simplest way to say &ldquo;I want this&rdquo;, and it
              tells me what to build next.
            </p>
            <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
              <a className="btn bg-white text-[#0f2a1d] hover:bg-white/90" href={REPO_URL} target="_blank" rel="noopener noreferrer">
                <GitHubIcon />
                Star it on GitHub
              </a>
              <a className="btn bg-white/[0.07] text-white shadow-[inset_0_0_0_1px_#ffffff2e] hover:bg-white/[0.12]" href={BLUESKY_PROFILE} target="_blank" rel="noopener noreferrer">
                Follow the build on Bluesky
                <ArrowRight />
              </a>
            </div>
            {/* the crew, standing on the bottom edge */}
            <div aria-hidden className="mx-auto mt-14 flex max-w-3xl items-end justify-center gap-1 sm:gap-3">
              {LINEUP.map((k, i) => (
                <span key={k} className="crew-member translate-y-[18%]">
                  <span className="bob block">
                    <Critter kind={k} id={`c-${k}`} className={`${k === "vo" ? "size-[clamp(72px,16vw,150px)]" : "size-[clamp(52px,11vw,112px)]"} ${i % 2 ? "rotate-[5deg]" : "-rotate-[5deg]"}`} />
                  </span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
