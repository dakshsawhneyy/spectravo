import { SectionHead } from "./section-head";

const STEPS = [
  {
    n: "01",
    title: "Run it",
    body: "One command starts the app, the background worker and the database together, on your laptop or a small server.",
    state: "live" as const,
  },
  {
    n: "02",
    title: "Connect your accounts",
    body: "Bluesky takes about a minute with an app password. X and LinkedIn get a step-by-step connect guide that checks your keys for you.",
    state: "partial" as const,
    note: "Bluesky works today. X and LinkedIn are in progress.",
  },
  {
    n: "03",
    title: "Write it once",
    body: "One writing box, a tab for each platform with your text already in it, live previews and the right character counts. Tweak any version on its own.",
    state: "wip" as const,
    note: "This is the next big piece being built.",
  },
  {
    n: "04",
    title: "Schedule it, and hear back",
    body: "Pick a time in your own time zone. It goes out on time, posts once, and you get told when it's live, or what went wrong and what to do.",
    state: "live" as const,
  },
];

const BADGE = {
  live: <span className="badge badge-live">Works today</span>,
  partial: <span className="badge badge-wip">Partly built</span>,
  wip: <span className="badge badge-wip">In progress</span>,
};

export function HowItWorks() {
  return (
    <section id="how" className="scroll-mt-20 py-20 sm:py-24">
      <div className="wrap">
        <SectionHead
          eyebrow="How it works"
          title="From one idea to every feed, in four steps."
          lead="Each step says what works today and what's still being built. No step is hidden behind a demo video."
        />
        <ol className="mt-12 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s) => (
            <li key={s.n} className="shell">
              <div className="panel flex h-full flex-col p-5">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-[13px] text-faint">{s.n}</span>
                  {BADGE[s.state]}
                </div>
                <h3 className="mt-8 text-[20px] font-semibold tracking-[-0.025em]">{s.title}</h3>
                <p className="mt-2.5 text-[14.5px] leading-relaxed text-muted">{s.body}</p>
                {"note" in s && s.note ? <p className="mt-auto border-t border-line pt-3 text-[13px] text-faint">{s.note}</p> : null}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
