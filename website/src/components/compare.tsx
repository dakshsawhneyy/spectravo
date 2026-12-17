import { Art } from "./art";

type Cell = { t: string; good?: boolean };
const COLS = ["Spectravo", "Typical hosted scheduler", "Typical self-hosted scheduler"];
// Every claim about other tools needs evidence (S-147, 17 Dec 2026). `src` is NOT shown on the page: the research notes live in
// the ops workspace (C:\spectravo\work\research\), not in this public repo. It says where each right-hand cell comes from, so a
// reviewer can re-check it. The columns are generalisations ("typical"), never claims about one named product. Where the
// research does not support a word, the cell says "Varies" instead. Research checked 30 Nov - 1 Dec 2026; prices and
// compose files change, so re-check before this table is sharpened. Line numbers refer to those files as read on 17 Dec 2026.
const ROWS: { k: string; cells: [Cell, Cell, Cell]; src: string }[] = [
  {
    k: "What you pay",
    cells: [{ t: "$0 software; a small server if you want it always on. X charges its own per-post fee", good: true }, { t: "Monthly, often per channel or per seat" }, { t: "$0 software; a server if you want it always on", good: true }],
    // hosted: pain-commercial-schedulers.md:26 (Buffer $6/channel/month, Hootsuite $99/user/month), postiz-teardown.md:9 (Cloud $29, 5 channels), skimbly-teardown.md:10 ($21-$99 by account count).
    // self-hosted: postiz-teardown.md:7 (AGPL-3.0, self-host free). X fee: work/research/m5-platform-check.md.
    src: "pain-commercial-schedulers.md:26; postiz-teardown.md:7,9; skimbly-teardown.md:10; m5-platform-check.md",
  },
  {
    k: "Where your posts and logins live",
    cells: [{ t: "Your machine", good: true }, { t: "The provider's servers, because they run the service" }, { t: "Your machine", good: true }],
    // True by definition of "hosted" (someone else runs it), not a researched fact: no research file tests where a hosted tool stores logins.
    src: "definition of hosted vs self-hosted (not researched); hosted-mode-platform-terms.md:200 covers connect flows only",
  },
  {
    k: "Setup",
    cells: [{ t: "Docker; app, worker and Postgres start together", good: true }, { t: "Sign up, nothing to install", good: true }, { t: "Varies; some need many services" }],
    // hosted: skimbly-teardown.md:10 (7-day trial, sign-up), hosted-mode-platform-terms.md:200 (Buffer one-click connect). self-hosted: postiz-teardown.md:17 (9 services on 30 Nov 2026).
    src: "skimbly-teardown.md:10; hosted-mode-platform-terms.md:200; postiz-teardown.md:17",
  },
  {
    k: "When a post fails",
    cells: [{ t: "The reason on the post's page; optional ping to Discord or your phone", good: true }, { t: "Varies" }, { t: "Varies" }],
    // Deliberately vague: research finds failure emails (Skimbly) and public incidents (Buffer, 23,977 posts, Aug 2026) but no pattern to generalise.
    src: "pain-commercial-schedulers.md:35; skimbly-teardown.md:12,29",
  },
  {
    k: "Platforms today",
    cells: [{ t: "Bluesky works today; X and LinkedIn are in progress" }, { t: "Many", good: true }, { t: "Many", good: true }],
    // skimbly-teardown.md:9 (7 networks), postiz-teardown.md:16 (38 provider files). Spectravo cell: this page's own status list (src/lib/site.ts).
    src: "skimbly-teardown.md:9; postiz-teardown.md:16",
  },
  {
    k: "Maturity",
    cells: [{ t: "Pre-launch, built in public" }, { t: "Varies, from brand-new to years old" }, { t: "Varies" }],
    // Was "Mature" (unsupported): the research includes a hosted tool "Crafted in 2026" (skimbly-teardown.md:14) next to Postiz Cloud, created July 2023 (postiz-teardown.md:7).
    src: "skimbly-teardown.md:14; postiz-teardown.md:7",
  },
  {
    k: "Source code",
    cells: [{ t: "Open (AGPL-3.0)", good: true }, { t: "Varies; some hosted tools are open source" }, { t: "Open in the ones we checked", good: true }],
    // Was hosted "Closed" (contradicted): Postiz sells a hosted Cloud and is AGPL-3.0 (postiz-teardown.md:7,9). Skimbly's and Buffer's licences are not in the research (UNKNOWN), so no "Closed".
    src: "postiz-teardown.md:7,9; shared/product.md:53 (Mixpost Lite, MIT)",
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
