import { ArrowRight } from "~/components/icons";
import { withBase } from "~/lib/site";
import type { ToolPage } from "~/lib/tools/pages";
import { spectravoLine, spectravoStatus } from "~/lib/tools/spectravo";

/** The only mention of Spectravo on a tool page: one honest line, what is true today, one link. No sign-up, no form. */
export function SpectravoBand({ slug }: { slug: ToolPage["slug"] }) {
  return (
    <section aria-labelledby="spectravo-line" className="mt-14">
      <div className="shell">
        <div className="panel flex flex-col gap-5 p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
          <div className="max-w-[34rem]">
            <h2 id="spectravo-line" className="text-[1.5rem] leading-tight sm:text-[1.75rem]">
              {spectravoLine(slug)}
            </h2>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">
              Spectravo is free, open-source software that you run yourself. {spectravoStatus()}
            </p>
          </div>
          <a href={withBase("/")} className="btn btn-primary shrink-0 self-start sm:self-center">
            See Spectravo
            <ArrowRight />
          </a>
        </div>
      </div>
    </section>
  );
}
