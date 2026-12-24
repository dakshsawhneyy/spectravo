import { Art } from "./art";
import { Shot } from "./shot";

// Each feature: a short title and line next to a large, real post page from the app (sample data), with the buddy for
// that state doing something with the window: sitting on it, peeking over it, standing in front of it, cheering.
type Pose = "sit" | "peek" | "front" | "cheer";
const ROWS: { title: string; body: string; state: string; shot: string; alt: string; buddy: string; pose: Pose }[] = [
  {
    title: "On time, in your time zone",
    body: "Pick a time in your own zone. Up to 15 minutes late if your machine was asleep; later than that, it waits for you instead of posting stale.",
    state: "Scheduled",
    shot: "page-scheduled",
    alt: "A scheduled post's page: when it goes out, in local time and UTC, with Cancel and Change the time",
    buddy: "buddy-scheduled",
    pose: "sit",
  },
  {
    title: "Checks before it retries",
    body: "If Bluesky doesn't answer clearly, Spectravo asks it first, and only then tries again. Every retry reuses the same post ID, so nothing goes out twice.",
    state: "Not sure yet",
    shot: "page-unsure",
    alt: "A post's page in the 'Not sure yet' state, explaining that Spectravo is checking",
    buddy: "buddy-unsure",
    pose: "peek",
  },
  {
    title: "Says why it didn't go out",
    body: "The reason and what to do next, in plain words. Then one click: post it now, or pick a new time.",
    state: "Failed",
    shot: "page-failed",
    alt: "A failed post's page: Bluesky rejected the saved login, with Post it now and Schedule it again",
    buddy: "buddy-failed",
    pose: "front",
  },
  {
    title: "Tells you when it's live",
    body: "The post's page says Live and links you straight to it on Bluesky. With ntfy or Discord set up, your phone gets a ping too.",
    state: "Live",
    shot: "page-live",
    alt: "A live post's page with a link to view it on Bluesky",
    buddy: "buddy-live",
    pose: "cheer",
  },
];

const POSE: Record<Pose, string> = {
  // sits on the window's top edge, right side
  sit: "absolute right-[6%] top-0 z-20 size-[96px] -translate-y-[78%] sm:size-[150px]",
  // behind the window: only the top half shows over the edge
  peek: "absolute left-[10%] top-0 z-0 size-[110px] -translate-y-[66%] sm:size-[170px]",
  // stands in front of the window's bottom-left corner
  front: "absolute -bottom-[84px] left-0 z-20 size-[110px] sm:-bottom-[112px] sm:size-[150px] lg:-left-12",
  // cheers at the right edge, half over the window
  cheer: "absolute -bottom-[84px] right-0 z-20 size-[110px] sm:-bottom-[112px] sm:size-[150px] lg:-right-12",
};

export function Features() {
  return (
    <section id="features" className="band band-warm scroll-mt-20 py-24 sm:py-32">
      <div className="wrap">
        <h2 className="h2 max-w-[20ch]">The small things that make it trustworthy.</h2>
        <div className="mt-16 grid gap-24 sm:mt-20 sm:gap-32">
          {ROWS.map((r, i) => (
            <article key={r.title} className="grid items-start gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
              <div className={`lg:pt-28 ${i % 2 ? "lg:order-2" : ""}`}>
                <span className="inline-flex h-7 items-center rounded-full bg-surface px-3 text-[12.5px] font-medium shadow-[var(--sh-ring)]">{r.state}</span>
                <h3 className="mt-4 max-w-[16ch] text-[clamp(1.7rem,3vw,2.4rem)] font-[640] leading-[1.08] tracking-[-0.02em]">{r.title}</h3>
                <p className="mt-4 max-w-[30rem] text-[16px] leading-relaxed text-muted">{r.body}</p>
              </div>
              <div className={`relative ${r.pose === "sit" || r.pose === "peek" ? "mt-14 sm:mt-20" : "mb-20 sm:mb-24"} ${i % 2 ? "lg:order-1" : ""}`}>
                <Art name={r.buddy} label={r.state} className={POSE[r.pose]} />
                <Shot name={r.shot} alt={r.alt} className="relative z-10 shadow-[var(--sh-pop)]" />
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
