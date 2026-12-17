import { Art } from "./art";

type Cell = { t: string; good?: boolean };
const COLS = ["Spectravo", "Typical hosted scheduler", "Typical self-hosted scheduler"];
// Every claim about other tools needs evidence (S-147, 17 Dec 2026). `src` is NOT shown on the page: it lists PUBLIC links a
// reviewer can re-check. The columns are generalisations ("typical"), never claims about one named product. Where we cannot
// back a word up, the cell says "Varies". Prices and compose files change, so re-check before this table is sharpened.
// (The line-by-line research notes behind these cells are kept privately, outside this repo.)
const ROWS: { k: string; cells: [Cell, Cell, Cell]; src: string }[] = [
  {
    k: "What you pay",
    cells: [{ t: "$0 software; a small server if you want it always on. X charges its own per-post fee", good: true }, { t: "Monthly, often per channel or per seat" }, { t: "$0 software; a server if you want it always on", good: true }],
    // hosted: Buffer Essentials is $5 per channel per month billed yearly (buffer.com/pricing, checked 17 Dec 2026) and Hootsuite Standard $99 per user per month on their public pricing pages.
    // self-hosted: Postiz is AGPL-3.0 and free to self-host. The X fee is X's own pay-per-use price.
    src: "https://buffer.com/pricing; https://www.hootsuite.com/plans; https://github.com/gitroomhq/postiz-app; https://docs.x.com/x-api/getting-started/pricing",
  },
  {
    k: "Where your posts and logins live",
    cells: [{ t: "Your machine", good: true }, { t: "The provider's servers, because they run the service" }, { t: "Your machine", good: true }],
    // True by definition of "hosted" (someone else runs it), not a researched fact: we have not tested where any hosted tool stores logins.
    src: "definition of hosted vs self-hosted (not researched)",
  },
  {
    k: "Setup",
    cells: [{ t: "Docker; app, worker and Postgres start together", good: true }, { t: "Sign up, nothing to install", good: true }, { t: "Varies; some need many services" }],
    // hosted: signing up with nothing to install is what a hosted service is. self-hosted: Postiz's docker-compose.yaml starts 9 services (counted 17 Dec 2026).
    src: "https://github.com/gitroomhq/postiz-app/blob/main/docker-compose.yaml",
  },
  {
    k: "When a post fails",
    cells: [{ t: "The reason on the post's page; optional ping to Discord or your phone", good: true }, { t: "Varies" }, { t: "Varies" }],
    // Deliberately vague: public incident write-ups exist (e.g. Buffer's status page) but there is no pattern to generalise.
    src: "https://status.buffer.com/incidents/01KZM8N79JRJ6F7RVZBJKSCZYG/write-up",
  },
  {
    k: "Platforms today",
    cells: [{ t: "Bluesky works today; X and LinkedIn are in progress" }, { t: "Many", good: true }, { t: "Many", good: true }],
    // Postiz's repo has dozens of provider files (hosted Cloud and self-host share them). Spectravo cell: this page's own status list (src/lib/site.ts).
    src: "https://github.com/gitroomhq/postiz-app/tree/main/libraries/nestjs-libraries/src/integrations/social",
  },
  {
    k: "Maturity",
    cells: [{ t: "Pre-launch, built in public" }, { t: "Varies, from brand-new to years old" }, { t: "Varies" }],
    // Was "Mature" (unsupported): Postiz's repo was created in July 2023 while other hosted tools are brand-new, so no single word fits.
    src: "https://github.com/gitroomhq/postiz-app (created July 2023)",
  },
  {
    k: "Source code",
    cells: [{ t: "Open (AGPL-3.0)", good: true }, { t: "Varies; some hosted tools are open source" }, { t: "Open in the ones we checked", good: true }],
    // Was hosted "Closed" (contradicted): Postiz sells a hosted Cloud and is AGPL-3.0. Other hosted tools' licences are UNKNOWN to us, so no "Closed".
    src: "https://github.com/gitroomhq/postiz-app (AGPL-3.0); https://github.com/inovector/mixpost (MIT)",
  },
];

export function Compare() {
  return (
    <section id="compare" className="scroll-mt-20 py-20 sm:py-24">
      <div className="wrap">
        <h2 className="h2 max-w-[22ch]">How it compares.</h2>
        <p className="lead mt-4 max-w-[38rem]">If you&apos;d rather someone else ran it and you&apos;re happy paying monthly, a hosted tool is a fine choice. If you want it free and on your own machine, that&apos;s Spectravo.</p>

        <div className="relative mt-20">
          <Art name="buddy-scheduled" label="sleepy buddy" className="absolute -top-[92px] right-8 z-10 size-[110px]" />
          <div role="region" aria-label="Comparison table (scrolls sideways on small screens)" tabIndex={0} className="panel overflow-x-auto !rounded-[22px]">
            <table className="w-full min-w-[720px] border-collapse text-left text-[14.5px]">
              <caption className="sr-only">Spectravo compared with typical hosted and self-hosted schedulers</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="w-[22%] p-4 font-medium text-muted">
                    <span className="sr-only">Question</span>
                  </th>
                  {COLS.map((c, i) => (
                    <th key={c} scope="col" className={`p-4 text-[15px] font-semibold ${i === 0 ? "bg-accent-soft/60 text-accent-text" : ""}`}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ROWS.map((r) => (
                  <tr key={r.k} className="border-b border-line last:border-0">
                    <th scope="row" className="p-4 align-top font-medium">
                      {r.k}
                    </th>
                    {r.cells.map((c, i) => (
                      <td key={i} className={`p-4 align-top ${i === 0 ? "bg-accent-soft/60" : ""}`}>
                        <span className="relative flex gap-2.5">
                          <span aria-hidden className={`mt-[7px] size-2 shrink-0 rounded-full ${c.good ? "bg-accent" : "bg-line-strong"}`} />
                          <span className={c.good ? "" : "text-muted"}>
                            {c.t}
                            {c.good ? <span className="sr-only"> (the better answer)</span> : null}
                          </span>
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <p className="mt-4 text-[13px] text-faint">
          The two right-hand columns describe common patterns, not any one product, checked against our own research on 30 Nov - 1 Dec
          2026; prices and setups change. Where we couldn&apos;t back a word up, the cell says &quot;Varies&quot;. A green dot means that answer is the better one
          for most people, including where it isn&apos;t ours.
        </p>
      </div>
    </section>
  );
}
