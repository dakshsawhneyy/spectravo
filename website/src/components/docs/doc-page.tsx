import type { ReactNode } from "react";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { DOCS_WRITTEN_AGAINST } from "~/lib/docs/app-facts";
import { DOCS_HOME, DOC_PAGES } from "~/lib/docs/pages";
import { withBase } from "~/lib/site";
import { TOOL_PAGE_POLICY } from "~/lib/tools/privacy";

/**
 * The frame every docs page shares: site header and footer, ONE H1, a short lead, the page, the other docs pages, and the line that says
 * what the pages were checked against. Layout only: the words come from src/lib/docs. The same browser policy as the tool pages (no form,
 * no request or image to another site); a docs page has nothing to submit.
 */
export function DocPage({ current, h1, lead, children }: { current: string; h1: string; lead: string; children: ReactNode }) {
  const home = withBase("/");
  return (
    <>
      <meta httpEquiv="Content-Security-Policy" content={TOOL_PAGE_POLICY} />
      <Header home={home} />
      <main id="main" className="overflow-x-clip">
        <div className="wrap pb-16 pt-10 sm:pt-14">
          <div className="max-w-[44rem]">
            <p className="eyebrow">
              <a href={withBase(DOCS_HOME.path)} className="link">
                Docs
              </a>
            </p>
            <h1 className="mt-3 max-w-[22ch] text-[clamp(2rem,5.2vw,3.4rem)] leading-[1.04]">{h1}</h1>
            <p className="lead mt-4">{lead}</p>
            {children}
            <nav aria-label="Docs pages" className="mt-14 border-t border-line pt-6">
              <p className="font-mono text-[12px] uppercase tracking-wider text-faint">All docs pages</p>
              <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[15px]">
                {DOC_PAGES.map((p) => (
                  <li key={p.slug}>
                    {p.path === current ? (
                      <span aria-current="page" className="py-1 font-medium text-fg">
                        {p.linkText}
                      </span>
                    ) : (
                      <a className="inline-block py-1 text-muted hover:text-fg" href={withBase(p.path)}>
                        {p.linkText}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
            <p className="mt-6 text-[13px] leading-relaxed text-faint">
              Written against Spectravo&apos;s code on the {DOCS_WRITTEN_AGAINST.branch} branch at commit {DOCS_WRITTEN_AGAINST.commit} ({DOCS_WRITTEN_AGAINST.date}). Spectravo changes, and a page can fall behind.
              If a sentence here and the app disagree, please open an issue in the project&apos;s repository.
            </p>
          </div>
        </div>
      </main>
      <Footer home={home} />
    </>
  );
}
