import { BuddyCycle } from "./buddy-cycle";
import { buddies } from "~/lib/assets";
import { ArrowRight, GitHubIcon } from "./icons";
import { REPO_URL } from "~/lib/site";

export function Closing() {
  return (
    <section className="pb-12 pt-10 sm:pt-16">
      <div className="wrap">
        <div className="relative overflow-hidden rounded-[36px] bg-[linear-gradient(165deg,#e7f7ef,#eef1ff_60%,#fbeef6)] px-6 pb-0 pt-16 text-center [[data-theme=dark]_&]:bg-[linear-gradient(165deg,#12251c,#171a2e_60%,#271725)] sm:px-12 sm:pt-20">
          <h2 className="mx-auto max-w-[16ch] text-[clamp(2.3rem,5.4vw,4.2rem)] font-[640] leading-[1.03] tracking-[-0.024em]">Write it once. Let it go out on time.</h2>
          <p className="lead mx-auto mt-5 max-w-[32rem]">Free, open source, and running on your own machine in a few minutes.</p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <a className="btn btn-primary" href="#install">
              Install it
              <ArrowRight />
            </a>
            <a className="btn btn-ghost" href={REPO_URL} target="_blank" rel="noopener noreferrer">
              <GitHubIcon />
              Star it on GitHub
            </a>
          </div>
          <BuddyCycle buddies={buddies()} className="mx-auto mt-10 size-[240px] sm:size-[300px]" />
        </div>
      </div>
    </section>
  );
}
