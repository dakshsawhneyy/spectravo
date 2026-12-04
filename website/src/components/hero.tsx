import { ArrowRight, GitHubIcon, PLATFORM_ICON } from "./icons";
import { BUILD_START, PLATFORMS, REPO_URL } from "~/lib/site";

const POINTS = [
  { k: "Free", v: "$0 to run yourself. No per-channel fees, no seats." },
  { k: "Light", v: "One command. The app and a Postgres database. That's it." },
  { k: "Honest", v: "When something breaks, it tells you, in plain words." },
];

// Row centres, in the SVG's 0-400 coordinate space (4 rows, evenly spaced).
const ROW_Y = [50, 150, 250, 350];

export function Hero() {
  return (
    <section id="top" className="relative overflow-x-clip pt-14 pb-20 sm:pt-20 lg:pt-24">
      <div className="wrap grid items-center gap-14 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:gap-12">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full bg-surface py-1 pl-1 pr-3.5 text-[13px] font-medium shadow-[var(--sh-ring)]">
            <span className="badge badge-wip">Pre-launch</span>
            <span className="text-muted">Built in public since {BUILD_START}</span>
          </p>
          <h1 className="mt-6 text-[clamp(2.6rem,4.9vw,3.55rem)] font-[680] leading-[1.02]">
            Write once.
            <br />
            <span className="text-accent">Post everywhere.</span>
          </h1>
          <p className="lead mt-6 max-w-[34rem] !text-[18px]">
            Spectravo is an open-source social scheduler you run on your own machine. Write a post, pick a time, and it
            goes out. Then it tells you it&apos;s live, or exactly why it isn&apos;t.
          </p>

          <ul className="mt-8 grid max-w-[36rem] gap-2.5 sm:grid-cols-3 sm:gap-3">
            {POINTS.map((p) => (
              <li key={p.k} className="rounded-2xl bg-surface p-3.5 shadow-[var(--sh-ring)]">
                <p className="text-[15px] font-semibold">{p.k}.</p>
                <p className="mt-1 text-[13.5px] leading-snug text-muted">{p.v}</p>
              </li>
            ))}
          </ul>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <a className="btn btn-primary" href={REPO_URL} target="_blank" rel="noopener noreferrer">
              <GitHubIcon />
              Star it on GitHub
            </a>
            <a className="btn btn-ghost" href="#install">
              Run it in one command
              <ArrowRight />
            </a>
          </div>
        </div>

        <FanDiagram />
      </div>
    </section>
  );
}

/** One post on the left fans out to each platform on the right, with each platform's real status today. */
function FanDiagram() {
  return (
    <figure className="shell relative" aria-label="One post goes to each platform. Bluesky works today; X, LinkedIn and Threads are in progress.">
      <div className="panel grid gap-5 p-4 sm:p-5 md:grid-cols-[minmax(0,0.82fr)_36px_minmax(0,1.18fr)] md:items-center md:gap-0">
        {/* the one post */}
        <div className="rounded-2xl bg-bg p-4 shadow-[var(--sh-ring)]">
          <div className="flex items-center justify-between">
            <span className="eyebrow !text-[11px]">Your post</span>
            <span className="font-mono text-[11px] text-faint">Fri 22:00 IST</span>
          </div>
          <p className="mt-3 text-[14.5px] leading-relaxed">
            Shipped scheduling today. Pick a time in your own time zone, and even on the night the clocks change, it
            posts once. Not twice. Not never.
          </p>
          <div className="mt-4 flex items-center gap-2 border-t border-line pt-3 text-[12px] text-muted">
            <span className="pulse-dot inline-block size-1.5 rounded-full bg-accent" />
            Written once
          </div>
        </div>

        {/* the fan (desktop only) */}
        <svg viewBox="0 0 100 400" preserveAspectRatio="none" className="hidden h-full min-h-[300px] w-full md:block" aria-hidden>
          {PLATFORMS.map((p, i) => {
            const y = ROW_Y[i];
            const d = `M0 200 C 55 200, 45 ${y}, 100 ${y}`;
            return p.state === "live" ? (
              <path key={p.id} className="fan-line" d={d} pathLength={1} fill="none" stroke="var(--accent)" strokeWidth={2.2} vectorEffect="non-scaling-stroke" />
            ) : (
              <path key={p.id} d={d} fill="none" stroke="var(--line-strong)" strokeWidth={1.6} strokeDasharray="3 5" vectorEffect="non-scaling-stroke" />
            );
          })}
        </svg>

        {/* the platforms */}
        <ul className="grid min-w-0 gap-2.5 md:gap-[14px]">
          {PLATFORMS.map((p) => {
            const Icon = PLATFORM_ICON[p.id];
            return (
              <li key={p.id} className={`flex min-w-0 items-center gap-2.5 rounded-xl p-2 pr-2.5 shadow-[var(--sh-ring)] ${p.state === "live" ? "bg-surface" : "bg-bg"}`}>
                <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${p.state === "live" ? "bg-accent text-white" : "bg-subtle text-muted"}`}>
                  <Icon className="size-[18px]" />
                </span>
                <span className={`min-w-0 flex-1 truncate text-[14px] font-semibold ${p.state === "live" ? "" : "text-muted"}`}>{p.name}</span>
                <span className={`badge ${p.state === "live" ? "badge-live" : "badge-wip"}`}>{p.note}</span>
              </li>
            );
          })}
        </ul>
      </div>
      <figcaption className="px-3 pb-1.5 pt-2.5 text-[12.5px] text-muted">
        Honest status, today: only Bluesky posts for real. The others are being built in the open.
      </figcaption>
    </figure>
  );
}
