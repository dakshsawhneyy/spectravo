import { Logo } from "./logo";
import { BLUESKY_PROFILE, REPO_URL, repoFile } from "~/lib/site";

export function Footer() {
  return (
    <footer className="border-t border-line py-12">
      <div className="wrap flex flex-col gap-10 md:flex-row md:items-start md:justify-between">
        <div className="max-w-sm">
          <Logo />
          <p className="mt-4 text-[14px] leading-relaxed text-muted">
            Write once, post everywhere. An open-source social scheduler you run yourself. Built in public by Daksh Sawhney.
          </p>
          <p className="mt-4">
            <span className="badge badge-wip">Pre-launch</span>
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-14 gap-y-2 text-[14px]">
          <p className="mb-1 font-mono text-[12px] uppercase tracking-wider text-faint">Product</p>
          <p className="mb-1 font-mono text-[12px] uppercase tracking-wider text-faint">Project</p>
          <a className="py-1 text-muted hover:text-fg" href="#how">How it works</a>
          <a className="py-1 text-muted hover:text-fg" href={REPO_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
          <a className="py-1 text-muted hover:text-fg" href="#install">Install</a>
          <a className="py-1 text-muted hover:text-fg" href={repoFile("LICENSE")} target="_blank" rel="noopener noreferrer">Licence (AGPL-3.0)</a>
          <a className="py-1 text-muted hover:text-fg" href="#compare">Compare</a>
          <a className="py-1 text-muted hover:text-fg" href={repoFile("CONTRIBUTING.md")} target="_blank" rel="noopener noreferrer">Contributing</a>
          <a className="py-1 text-muted hover:text-fg" href="#faq">FAQ</a>
          <a className="py-1 text-muted hover:text-fg" href={BLUESKY_PROFILE} target="_blank" rel="noopener noreferrer">Bluesky</a>
        </div>
      </div>
      <div className="wrap mt-10 flex flex-col gap-2 border-t border-line pt-6 text-[13px] text-faint sm:flex-row sm:justify-between">
        <p>© 2026 Spectravo contributors. Free software under AGPL-3.0.</p>
        <p>No cookies, no trackers on this page.</p>
      </div>
    </footer>
  );
}
