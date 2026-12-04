import { CopyButton } from "./copy-button";
import { Critter } from "./critter";
import { REPO_URL } from "~/lib/site";

const CMD = `git clone ${REPO_URL}.git
cd spectravo
docker compose up --build`;

const POINTS = [
  { k: "Free.", v: "$0 to run yourself. No per-channel fees, no seats, no trial that wants your card." },
  { k: "Light.", v: "The app, one background worker and Postgres. No Redis, no pile of services to babysit." },
  { k: "Yours.", v: "It listens on localhost only, and your logins are encrypted with a key in your own .env." },
];

export function Install() {
  return (
    <section id="install" className="scroll-mt-20 py-20 sm:py-28">
      <div className="wrap grid gap-14 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-center lg:gap-16">
        <div>
          <p className="eyebrow">Install</p>
          <h2 className="h2 mt-4">
            Three commands. <span className="dim">Then open localhost.</span>
          </h2>
          <ul className="mt-8 grid gap-5">
            {POINTS.map((p) => (
              <li key={p.k} className="grid grid-cols-[72px_1fr] gap-3 text-[15px] leading-relaxed">
                <b className="font-[560] text-accent-text">{p.k}</b>
                <span className="text-muted">{p.v}</span>
              </li>
            ))}
          </ul>
          <p className="mt-7 text-[14px] leading-relaxed text-faint">
            Needs Docker with Compose 2.24 or newer. Before you connect an account, you add one generated key to <span className="kbd">.env</span> (one line, see the
            README). A laptop works while it&apos;s awake; if it sleeps through a post by more than 15 minutes, that post is marked Missed, not sent late.
          </p>
        </div>

        <div className="relative pt-[84px]">
          {/* Vo peeking over the terminal */}
          <Critter kind="vo" id="i-vo" className="absolute right-10 top-0 z-0 size-[118px] rotate-[-6deg]" />
          <div className="relative z-10 rounded-[24px] bg-[var(--code-bg)] p-2 shadow-[0_30px_60px_-28px_#000000a0]">
            <div className="flex items-center justify-between px-3 pb-2 pt-1.5">
              <div className="flex gap-1.5" aria-hidden>
                <span className="size-2.5 rounded-full bg-white/15" />
                <span className="size-2.5 rounded-full bg-white/15" />
                <span className="size-2.5 rounded-full bg-white/15" />
              </div>
              <CopyButton text={CMD} />
            </div>
            <pre className="overflow-x-auto rounded-[18px] bg-white/[0.04] p-5 font-mono text-[13.5px] leading-[1.95] text-[var(--code-fg)]">
              <code>
                {CMD.split("\n").map((line) => (
                  <span key={line} className="block">
                    <span className="select-none text-[#5fd39a]">$ </span>
                    {line}
                  </span>
                ))}
              </code>
            </pre>
            <p className="px-3 pb-2 pt-3 font-mono text-[12px] leading-relaxed text-white/45">
              # then open http://localhost:3000
              <br /># check: curl localhost:3000/api/health → {"{"}&quot;ok&quot;:true,&quot;db&quot;:&quot;up&quot;{"}"}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
