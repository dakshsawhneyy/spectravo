import { Art } from "./art";

type Cell = { t: string; good?: boolean };
const COLS = ["Spectravo", "Typical hosted scheduler", "Typical self-hosted scheduler"];
const ROWS: { k: string; cells: [Cell, Cell, Cell] }[] = [
  { k: "What you pay", cells: [{ t: "$0 software; a small server if you want it always on. X charges its own per-post fee", good: true }, { t: "Monthly, often per channel or per seat" }, { t: "$0 software; a server if you want it always on", good: true }] },
  { k: "Where your posts and logins live", cells: [{ t: "Your machine", good: true }, { t: "Their servers" }, { t: "Your machine", good: true }] },
  { k: "Setup", cells: [{ t: "Docker; app, worker and Postgres start together", good: true }, { t: "Sign up, nothing to install", good: true }, { t: "Varies; some need many services" }] },
  { k: "When a post fails", cells: [{ t: "The reason on the post's page; optional ping to Discord or your phone", good: true }, { t: "Varies" }, { t: "Varies" }] },
  { k: "Platforms today", cells: [{ t: "Bluesky only, for now" }, { t: "Many", good: true }, { t: "Many", good: true }] },
  { k: "Maturity", cells: [{ t: "Pre-launch, built in public" }, { t: "Mature", good: true }, { t: "Varies" }] },
  { k: "Source code", cells: [{ t: "Open (AGPL-3.0)", good: true }, { t: "Closed" }, { t: "Open", good: true }] },
];

export function Compare() {
  return (
    <section id="compare" className="scroll-mt-20 py-20 sm:py-24">
      <div className="wrap">
        <h2 className="h2 max-w-[22ch]">How it compares.</h2>
        <p className="lead mt-4 max-w-[38rem]">If you&apos;d rather someone else ran it and you&apos;re happy paying monthly, a hosted tool is a fine choice. If you want it free and on your own machine, that&apos;s Spectravo.</p>

        <div className="relative mt-20">
          <Art name="buddy-scheduled" label="sleepy buddy" className="absolute -top-[92px] right-8 z-10 size-[110px]" />
          <div className="panel overflow-x-auto !rounded-[22px]">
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
          The two right-hand columns describe common patterns, not any one product. A green dot means that answer is the better one
          for most people, including where it isn&apos;t ours.
        </p>
      </div>
    </section>
  );
}
