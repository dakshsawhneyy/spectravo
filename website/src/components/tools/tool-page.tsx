import type { ReactNode } from "react";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { withBase } from "~/lib/site";
import { PRIVACY_TEXT, TOOL_PAGE_POLICY } from "~/lib/tools/privacy";
import type { ToolPage as ToolPageInfo } from "~/lib/tools/pages";
import { SpectravoBand } from "./spectravo-band";

/**
 * The frame every free tool page shares: site header and footer, ONE H1, a short lead, the tool, the one honest Spectravo line, and the
 * privacy note. Layout only: the numbers and sentences come from src/lib/tools, so a restyle of the site changes this file and not the logic.
 */
export function ToolPage({ slug, h1, lead, children }: { slug: ToolPageInfo["slug"]; h1: string; lead: string; children: ReactNode }) {
  const home = withBase("/");
  return (
    <>
      <meta httpEquiv="Content-Security-Policy" content={TOOL_PAGE_POLICY} />
      <Header home={home} />
      <main id="main" className="overflow-x-clip">
        <div className="wrap pb-16 pt-10 sm:pt-14">
          <p className="eyebrow">Free tool</p>
          <h1 className="mt-3 max-w-[22ch] text-[clamp(2rem,5.2vw,3.6rem)] leading-[1.04]">{h1}</h1>
          <p className="lead mt-4 max-w-[40rem]">{lead}</p>
          <div className="mt-8">{children}</div>
          <SpectravoBand slug={slug} />
          <section aria-labelledby="privacy-title" className="mt-10 max-w-[44rem]">
            <h2 id="privacy-title" className="text-[1.15rem] leading-tight">
              What happens to your text
            </h2>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">
              {PRIVACY_TEXT}
            </p>
          </section>
        </div>
      </main>
      <Footer home={home} />
    </>
  );
}
