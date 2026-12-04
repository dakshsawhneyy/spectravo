import { SectionHead } from "./section-head";
import { REPO_URL, repoFile } from "~/lib/site";

const ITEMS = [
  {
    k: "Free",
    head: "$0 to run it yourself. For good.",
    body: "No per-channel fees, no per-seat pricing, no trial that wants your card. The one real cost is X: it charges its own small fee per post through your own developer account. Spectravo will show you that cost before anything is sent.",
    proof: { label: "AGPL-3.0 licence", href: repoFile("LICENSE") },
  },
  {
    k: "Light",
    head: "One codebase and a database.",
    body: "A web app and a background worker (the same code, run twice) plus Postgres. No Redis, no message broker, no pile of services to keep alive. If it runs Docker, it runs Spectravo.",
    proof: { label: "docker-compose.yml", href: repoFile("docker-compose.yml") },
  },
  {
    k: "Honest",
    head: "Loud when it breaks. Built not to post twice.",
    body: "Every failure comes with a plain reason and what to do next. Retries reuse the same post ID, so a late answer can't turn into a duplicate. We test this by breaking it on purpose: killing the worker mid-post, racing two workers, restarting the database.",
    proof: { label: "the break-it tests", href: repoFile("src/worker/breakit.int.test.ts") },
  },
];

export function Principles() {
  return (
    <section className="py-20 sm:py-24">
      <div className="wrap">
        <SectionHead eyebrow="Free. Light. Honest." title="Three promises, each with its proof." lead={<>Every claim below links to the code that backs it, on <a className="link" href={REPO_URL} target="_blank" rel="noopener noreferrer">GitHub</a>.</>} />
        <div className="mt-12 grid gap-3 lg:grid-cols-3">
          {ITEMS.map((it) => (
            <article key={it.k} className="shell">
              <div className="panel flex h-full flex-col p-6">
                <p className="text-[42px] font-[680] leading-none tracking-[-0.045em] text-accent">{it.k}.</p>
                <h3 className="mt-6 text-[19px] font-semibold tracking-[-0.02em]">{it.head}</h3>
                <p className="mt-3 text-[14.5px] leading-relaxed text-muted">{it.body}</p>
                <p className="mt-auto pt-6 text-[13px]">
                  <span className="font-mono text-faint">Proof: </span>
                  <a className="link font-medium" href={it.proof.href} target="_blank" rel="noopener noreferrer">
                    {it.proof.label}
                  </a>
                </p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
