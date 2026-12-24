import { CopyButton } from "./copy-button";
import { ArrowRight, GitHubIcon } from "./icons";
import { buddies } from "~/lib/assets";
import { REPO_URL } from "~/lib/site";

const ONE_LINE = "curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh";

// The last screen: one bold brand band with the whole crew standing on its floor and the install line right there.
export function Closing() {
  const crew = buddies();
  return (
    <section className="band band-brand relative overflow-hidden" aria-labelledby="closing-title">
      <div className="wrap flex min-h-[min(92svh,960px)] flex-col items-center pt-24 text-center sm:pt-32">
        <h2 id="closing-title" className="text-[clamp(2.6rem,7.6vw,6.4rem)] font-[680] leading-[.98] tracking-[-0.03em]">
          <span className="block">Write it once.</span>
          <span className="block">Let it go out on time.</span>
        </h2>
        <p className="mt-6 max-w-[32rem] text-[clamp(1.05rem,1.6vw,1.25rem)] leading-relaxed text-muted">
          Free, open source, and running on your own machine in a few minutes.
        </p>

        <div className="mt-10 flex w-full max-w-[720px] items-center gap-3 rounded-[20px] bg-[#0b1f16] p-2 pl-5 text-left shadow-[0_30px_60px_-30px_#000000b0]">
          <code tabIndex={0} role="region" aria-label="Install command, closing section (scrolls sideways)" className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-3 font-mono text-[13.5px] text-[#e6efe9] [scrollbar-width:none]">
            <span className="select-none text-[#5fd39a]">$ </span>
            {ONE_LINE}
          </code>
          <CopyButton text={ONE_LINE} />
        </div>

        <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
          <a className="btn btn-light" href={REPO_URL} target="_blank" rel="noopener noreferrer">
            <GitHubIcon />
            Star it on GitHub
          </a>
          <a className="btn btn-glass" href="#install">
            How to install
            <ArrowRight />
          </a>
        </div>

        {/* the whole crew on the floor of the page */}
        <div className="closing-crew mt-auto flex w-full items-end justify-center pt-16" aria-hidden>
          {crew.map((b) => (
            <span key={b.src} className="closing-buddy grounded">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={b.src} alt="" loading="lazy" decoding="async" draggable={false} className="relative block h-full w-full select-none object-contain object-bottom" />
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
