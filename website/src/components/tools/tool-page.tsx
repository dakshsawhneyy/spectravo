import type { ReactNode } from "react";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { withBase } from "~/lib/site";

/**
 * The frame every free tool page shares: site header and footer, ONE H1, a short lead, then the tool.
 * Layout only: the numbers and sentences come from src/lib/tools, so a restyle of the site changes this file and not the logic.
 */
export function ToolPage({ h1, lead, children, after }: { h1: string; lead: string; children: ReactNode; after?: ReactNode }) {
  const home = withBase("/");
  return (
    <>
      <Header home={home} />
      <main id="main" className="overflow-x-clip">
        <div className="wrap pb-16 pt-10 sm:pt-14">
          <p className="eyebrow">Free tool</p>
          <h1 className="mt-3 max-w-[22ch] text-[clamp(2rem,5.2vw,3.6rem)] leading-[1.04]">{h1}</h1>
          <p className="lead mt-4 max-w-[40rem]">{lead}</p>
          <div className="mt-8">{children}</div>
          {after}
        </div>
      </main>
      <Footer home={home} />
    </>
  );
}
