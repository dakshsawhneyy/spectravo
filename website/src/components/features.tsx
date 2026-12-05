import { Art } from "./art";
import { Shot } from "./shot";

// Each card: a short title, one line, a real screenshot crop of the app, and one character scene.
const CARDS = [
  { title: "On time, in your time zone", body: "Up to 15 minutes late if your machine was asleep. Later than that, it waits for you instead of posting stale.", shot: "crop-scheduled", alt: "A post page showing when the post goes out, in local time and UTC", art: "clock", artLabel: "leaning on a big clock" },
  { title: "Checks before it retries", body: "If Bluesky doesn't answer clearly, Spectravo asks it before trying again, and every retry reuses the same post ID.", shot: "crop-unsure", alt: "A post page in the 'Not sure yet' state", art: "magnifier", artLabel: "holding a magnifier" },
  { title: "Says why it didn't go out", body: "The reason and what to do next, in plain words. Then one click: post it now, or pick a new time.", shot: "crop-failed", alt: "A post page explaining why a post failed", art: "note", artLabel: "holding out a note" },
  { title: "Runs on your machine", body: "The app, a worker and Postgres in Docker. Your logins are encrypted with a key that never leaves your machine.", shot: "posts-list", alt: "The list of recent posts with their statuses", art: "hero-wave", artLabel: "waving" },
];

export function Features() {
  return (
    <section id="features" className="scroll-mt-20 py-24 sm:py-32">
      <div className="wrap">
        <h2 className="h2 max-w-[20ch]">The small things that make it trustworthy.</h2>
        <div className="mt-14 grid gap-5 md:grid-cols-2">
          {CARDS.map((c) => (
            <article key={c.title} className="relative flex flex-col overflow-hidden rounded-[28px] bg-surface p-6 shadow-[var(--sh-card)] sm:p-8">
              <h3 className="max-w-[18ch] text-[22px] font-[640] leading-tight tracking-[-0.015em]">{c.title}</h3>
              <p className="mt-2 max-w-[30rem] text-[15px] leading-relaxed text-muted">{c.body}</p>
              <div className="relative mt-8 pb-16 sm:pb-0 sm:pr-24">
                <Shot name={c.shot} alt={c.alt} crop className="shadow-[0_0_0_1px_var(--line),0_18px_40px_-24px_#00000059]" />
                <Art name={c.art} label={c.artLabel} className="absolute -bottom-6 -right-3 size-[104px] sm:-right-4 sm:size-[160px]" />
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
