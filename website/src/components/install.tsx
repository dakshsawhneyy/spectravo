import { CopyButton } from "./copy-button";
import { SectionHead } from "./section-head";
import { REPO_URL } from "~/lib/site";

const CMD = `git clone ${REPO_URL}.git
cd spectravo
docker compose up --build`;

export function Install() {
  return (
    <section id="install" className="scroll-mt-20 py-20 sm:py-24">
      <div className="wrap grid gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-center lg:gap-16">
        <div>
          <SectionHead center={false} eyebrow="Install" title="One command. Then open localhost." />
          <ul className="mt-8 grid gap-4 text-[15px] leading-relaxed">
            <li className="flex gap-3">
              <span className="mt-0.5 font-mono text-[13px] text-accent">→</span>
              <span>
                <b className="font-semibold">You need Docker</b> (with Compose v2). Nothing else: no Node, no database to set up.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="mt-0.5 font-mono text-[13px] text-accent">→</span>
              <span>
                <b className="font-semibold">It stays on your machine.</b> The app listens on <span className="kbd">localhost</span> only, and your logins are
                encrypted with a key that lives in your own <span className="kbd">.env</span>.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="mt-0.5 font-mono text-[13px] text-accent">→</span>
              <span>
                <b className="font-semibold">Laptop or server.</b> A laptop works while it&apos;s awake. For posts at 3 a.m., use a small always-on server.
              </span>
            </li>
          </ul>
        </div>

        <div className="rounded-[22px] bg-[var(--code-bg)] p-2 shadow-[var(--sh-pop)]">
          <div className="flex items-center justify-between px-3 pb-2 pt-1.5">
            <div className="flex gap-1.5" aria-hidden>
              <span className="size-2.5 rounded-full bg-white/15" />
              <span className="size-2.5 rounded-full bg-white/15" />
              <span className="size-2.5 rounded-full bg-white/15" />
            </div>
            <CopyButton text={CMD} />
          </div>
          <pre className="overflow-x-auto rounded-2xl bg-white/[0.04] p-5 font-mono text-[13.5px] leading-[1.9] text-[var(--code-fg)]">
            <code>
              {CMD.split("\n").map((line) => (
                <span key={line} className="block">
                  <span className="select-none text-[#5fd39a]">$ </span>
                  {line}
                </span>
              ))}
            </code>
          </pre>
          <p className="px-3 pb-2 pt-3 font-mono text-[12px] leading-relaxed text-white/50">
            # then open http://localhost:3000
            <br /># health check: curl localhost:3000/api/health → {"{"}&quot;ok&quot;:true,&quot;db&quot;:&quot;up&quot;{"}"}
          </p>
        </div>
      </div>
    </section>
  );
}
