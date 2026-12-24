import { buddies } from "~/lib/assets";
import { Logo } from "./logo";
import { REPO_URL, repoFile, FIRST_POST_URL, withBase } from "~/lib/site";
import { TOOL_PAGES } from "~/lib/tools/pages";
import { DOCS_HOME, DOC_PAGES } from "~/lib/docs/pages";

/** `home` is the front page's URL (with the base path); leave it out on the front page, where "#how" is enough. */
export function Footer({ home = "" }: { home?: string }) {
  return (
    <footer className="border-t border-line py-12">
      <div className="wrap flex flex-col gap-10 md:flex-row md:items-start md:justify-between">
        <div className="max-w-sm">
          <Logo href={home || "#top"} label={home ? "Spectravo, home" : undefined} />
          <p className="mt-4 text-[14px] leading-relaxed text-muted">
            An open-source social scheduler you run yourself. Bluesky works today; X and LinkedIn are in progress. Built in public by Daksh Sawhney.
          </p>
          <nav aria-label="Free tools" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px]">
            <span className="font-mono text-[12px] uppercase tracking-wider text-faint">Free tools</span>
            {TOOL_PAGES.map((t) => (
              <a key={t.slug} className="py-1 text-muted hover:text-fg" href={withBase(t.path)}>
                {t.linkText}
              </a>
            ))}
          </nav>
          <nav aria-label="Docs" className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px]">
            <a className="font-mono text-[12px] uppercase tracking-wider text-faint hover:text-fg" href={withBase(DOCS_HOME.path)}>
              Docs
            </a>
            {DOC_PAGES.map((p) => (
              <a key={p.slug} className="py-1 text-muted hover:text-fg" href={withBase(p.path)}>
                {p.linkText}
              </a>
            ))}
          </nav>
        </div>
        <div className="grid grid-cols-2 gap-x-14 gap-y-2 text-[14px]">
          <p className="mb-1 font-mono text-[12px] uppercase tracking-wider text-faint">Product</p>
          <p className="mb-1 font-mono text-[12px] uppercase tracking-wider text-faint">Project</p>
          <a className="py-1 text-muted hover:text-fg" href={`${home}#how`}>How it works</a>
          <a className="py-1 text-muted hover:text-fg" href={REPO_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
          <a className="py-1 text-muted hover:text-fg" href={`${home}#install`}>Install</a>
          <a className="py-1 text-muted hover:text-fg" href={repoFile("LICENSE")} target="_blank" rel="noopener noreferrer">Licence (AGPL-3.0)</a>
          <a className="py-1 text-muted hover:text-fg" href={`${home}#compare`}>Compare</a>
          <a className="py-1 text-muted hover:text-fg" href={repoFile("CONTRIBUTING.md")} target="_blank" rel="noopener noreferrer">Contributing</a>
          <a className="py-1 text-muted hover:text-fg" href={`${home}#faq`}>FAQ</a>
          <a className="py-1 text-muted hover:text-fg" href={FIRST_POST_URL} target="_blank" rel="noopener noreferrer">First post it sent</a>
        </div>
      </div>
      <div className="wrap mt-10 flex flex-col gap-2 border-t border-line pt-6 text-[13px] text-faint sm:flex-row sm:justify-between">
        <p>© 2026 Spectravo contributors. Free software under AGPL-3.0.</p>
        <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
          <span className="flex items-end -space-x-2" aria-hidden>
            {buddies().map((b) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={b.src} src={b.src} alt="" loading="lazy" className="h-9 w-auto transition-transform hover:-translate-y-1" />
            ))}
          </span>
          <p>No cookies, no trackers on this page.</p>
        </div>
      </div>
    </footer>
  );
}
