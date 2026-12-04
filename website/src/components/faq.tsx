import { Critter } from "./critter";
import { SectionHead } from "./section-head";
import { MAX_ATTEMPTS } from "~/lib/demo-states";

// Every answer starts with an honest one-word verdict, so "not yet" and "undecided" are visible at a glance.
type Verdict = "yes" | "no" | "partly" | "notyet" | "undecided" | "today" | "local" | "agpl";
const CHIP: Record<Verdict, { t: string; c: string }> = {
  yes: { t: "Yes", c: "badge-live" },
  no: { t: "No", c: "badge-live" },
  partly: { t: "Partly", c: "badge-wip" },
  notyet: { t: "Not yet", c: "badge-wip" },
  undecided: { t: "Undecided", c: "badge-idle" },
  today: { t: "Works today", c: "badge-live" },
  local: { t: "On your machine", c: "badge-live" },
  agpl: { t: "AGPL-3.0", c: "badge-idle" },
};

const FAQS: { q: string; v: Verdict; a: string }[] = [
  {
    q: "Can I use it today?",
    v: "partly",
    a: "If you're comfortable with Docker and only need Bluesky, yes, and you'd be one of the first. For everyone else, not yet: X, LinkedIn and the write-once composer aren't built, and this page will say so until they are.",
  },
  {
    q: "Is it free?",
    v: "yes",
    a: "Running it yourself costs $0, and everything that exists today is in the free version. The one outside cost is X: through your own X developer account it charges about $0.015 per post, and $0.20 if the post contains a link (X's price, Dec 2026). Spectravo will show that before an X post is sent. Bluesky costs nothing to post to. LinkedIn's cost depends on how we connect it, which isn't decided yet.",
  },
  {
    q: "Do I need a server?",
    v: "no",
    a: "A laptop works while it's awake. If it sleeps through a post's time by more than 15 minutes, that post is marked Missed and is not sent late; you choose what to do. For posts at 3 a.m. with the lid closed, run it on a small always-on server.",
  },
  {
    q: "What happens when a post fails?",
    v: "today",
    a: `The post's page shows the reason and what to do next, and you can turn on a ping to Discord or your phone. Problems that are safe to retry, like "slow down" limits, are retried for you, up to ${MAX_ATTEMPTS} tries in all.`,
  },
  {
    q: "Can a retry ever create a second copy?",
    v: "no",
    a: "That's the thing it's built around. When Spectravo can't tell whether a post went out, it marks it \"not sure yet\" and asks the platform before doing anything else. Every retry reuses the first try's post ID, so the platform refuses a duplicate. The tests kill the worker mid-post and race two workers against each other to prove it.",
  },
  {
    q: "Where are my logins stored?",
    v: "local",
    a: "In your own database, encrypted (AES-256-GCM) with a key that lives in your own .env file. They only leave your machine to talk to the platform itself.",
  },
  {
    q: "Will there be a paid version?",
    v: "undecided",
    a: "Probably, later: a hosted version for people who don't want to run a server. What exactly is free and what is paid isn't decided yet. What is decided: running it yourself stays free, and any paid plan will have one flat price, one-click cancel, a public refund policy and full export. Nothing will be sold before real people use the free version.",
  },
  {
    q: "What's the licence?",
    v: "agpl",
    a: "AGPL-3.0. You can run it, change it and share it. If you run a changed version as a service for other people, you share your changes too.",
  },
];

export function Faq() {
  return (
    <section id="faq" className="scroll-mt-20 py-20 sm:py-28">
      <div className="wrap max-w-[880px]">
        <div className="flex flex-col items-center text-center">
          <Critter kind="unsure" id="f-uns" className="mb-2 size-[104px] -rotate-6" />
          <SectionHead eyebrow="FAQ" title={<>Before you install it. <span className="dim">The questions people ask first.</span></>} />
        </div>
        <dl className="mt-12 divide-y divide-line border-y border-line">
          {FAQS.map((f) => (
            <div key={f.q} className="grid gap-3 py-6 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.6fr)] sm:gap-10">
              <dt className="text-[17px] font-[560] tracking-[-0.015em]">{f.q}</dt>
              <dd className="text-[15px] leading-relaxed text-muted">
                <span className={`badge ${CHIP[f.v].c} mb-2.5 mr-2 align-[1px]`}>{CHIP[f.v].t}</span>
                <span className="block">{f.a}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
