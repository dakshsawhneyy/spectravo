import { BuddyCycle } from "./buddy-cycle";
import { CopyButton } from "./copy-button";
import { buddies } from "~/lib/assets";
import { REPO_URL, repoFile, withBase } from "~/lib/site";

const ONE_LINE = "curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh";
const MANUAL = `git clone ${REPO_URL}.git
cd spectravo
sh install.sh`;

export function Install() {
  return (
    <section id="install" className="band band-ink scroll-mt-20 py-24 sm:py-32">
      <div className="wrap max-w-[920px] text-center">
        <BuddyCycle buddies={buddies()} interval={2200} className="mx-auto mb-4 size-[150px]" />
        <h2 className="h2">Install it with one line.</h2>
        <p className="lead mx-auto mt-4 max-w-[34rem]">Linux, or Windows through WSL (macOS should work, but isn&apos;t tested yet). You need Docker with Compose 2.24 or newer.</p>

        <div className="mt-10 flex items-center gap-3 rounded-[20px] bg-[var(--code-bg)] p-2 pl-5 text-left shadow-[0_30px_60px_-30px_#000000a0]">
          <code tabIndex={0} role="region" aria-label="Install command (scrolls sideways)" className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-3 font-mono text-[13.5px] text-[var(--code-fg)] [scrollbar-width:none]">
            <span className="select-none text-[#5fd39a]">$ </span>
            {ONE_LINE}
          </code>
          <CopyButton text={ONE_LINE} />
        </div>

        <div className="mt-6 flex flex-wrap justify-center gap-x-6 gap-y-2 text-[14px] text-muted">
          <a className="link" href={repoFile("install.sh")} target="_blank" rel="noopener noreferrer">
            Read the script first
          </a>
          <a className="link" href={withBase("/docs/install/")}>
            Step by step for your computer
          </a>
          <span>Never prints or replaces your key</span>
          <span>Safe to run twice</span>
        </div>

        <details className="faq mx-auto mt-8 max-w-[560px] rounded-2xl bg-surface text-left shadow-[var(--sh-ring)]">
          <summary className="flex items-center justify-between px-5 py-4 text-[15px] font-medium">
            Prefer to clone it yourself?
            <span className="chev text-muted">+</span>
          </summary>
          <pre tabIndex={0} aria-label="Clone and install commands (scrolls sideways)" className="mx-3 mb-3 overflow-x-auto rounded-xl bg-[var(--code-bg)] p-4 font-mono text-[13px] leading-[1.9] text-[var(--code-fg)]">{MANUAL}</pre>
        </details>
      </div>
    </section>
  );
}
