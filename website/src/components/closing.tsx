import { ArrowRight, GitHubIcon } from "./icons";
import { LogoMark } from "./logo";
import { BLUESKY_PROFILE, REPO_URL } from "~/lib/site";

export function Closing() {
  return (
    <section className="py-16 sm:py-20">
      <div className="wrap">
        <div className="relative overflow-hidden rounded-[28px] bg-accent px-6 py-16 text-center text-white sm:px-12 sm:py-20">
          {/* the spectrum motif, large and quiet */}
          <svg viewBox="0 0 600 300" className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.16]" preserveAspectRatio="xMidYMid slice" aria-hidden>
            <g fill="none" stroke="#fff" strokeWidth="1.5">
              {Array.from({ length: 9 }, (_, i) => (
                <path key={i} d={`M-20 150 C 220 150, 260 ${30 + i * 30}, 640 ${30 + i * 30}`} />
              ))}
            </g>
          </svg>
          <div className="relative">
            <LogoMark className="mx-auto size-12 [&_rect]:fill-white/15" />
            <h2 className="mx-auto mt-6 max-w-3xl text-[clamp(2.1rem,5vw,3.6rem)] font-[680] leading-[1.04]">
              Follow along while it gets built.
            </h2>
            <p className="mx-auto mt-5 max-w-xl text-[17px] leading-relaxed text-white/80">
              A star on GitHub is the simplest way to say &ldquo;I want this&rdquo;. It also tells me which parts to build next.
            </p>
            <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
              <a className="btn bg-white text-[#0f2a1d] hover:bg-white/90" href={REPO_URL} target="_blank" rel="noopener noreferrer">
                <GitHubIcon />
                Star it on GitHub
              </a>
              <a className="btn bg-white/10 text-white shadow-[inset_0_0_0_1px_#ffffff40] hover:bg-white/20" href={BLUESKY_PROFILE} target="_blank" rel="noopener noreferrer">
                Follow the build on Bluesky
                <ArrowRight />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
