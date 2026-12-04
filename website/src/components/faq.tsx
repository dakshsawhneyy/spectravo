import { Critter } from "./critter";
import { PlusIcon } from "./icons";
import { SectionHead } from "./section-head";

const FAQS: { q: string; a: string }[] = [
  {
    q: "Can I use it today?",
    a: "If you're comfortable with Docker and only need Bluesky: yes, and you'd be one of the first. For everyone else, not yet. X, LinkedIn and the write-once composer are still being built, and this page will say so until they work.",
  },
  {
    q: "Is it really free?",
    a: "Yes. Running it yourself costs nothing and nothing is locked away. The only outside cost is X, which charges its own small fee per post through your own X developer account. Spectravo will show that cost before a post is sent. Bluesky and LinkedIn cost nothing to post to.",
  },
  {
    q: "Do I need a server?",
    a: "No. Your laptop works while it's awake. If you want posts to go out at 3 a.m. with the lid closed, run it on a small always-on server.",
  },
  {
    q: "What happens when a post fails?",
    a: "You see the reason in plain words on the post's page (for example \"Bluesky rejected the saved login. Nothing was posted. Reconnect Bluesky...\"), and you can get a ping on Discord or your phone. Problems that are safe to retry, like \"slow down\" limits, are retried for you, up to four tries.",
  },
  {
    q: "Could it post the same thing twice?",
    a: "It's built not to. If Spectravo isn't sure a post went out, it marks it \"not sure yet\" and checks with the platform instead of sending it again. Every retry reuses the same post ID, so the platform rejects a duplicate. We test this by killing the worker mid-post and racing two workers against each other.",
  },
  {
    q: "Where are my logins stored?",
    a: "In your own database, encrypted (AES-256-GCM) with a key that lives in your own .env file. They never leave your machine except to talk to the platform itself.",
  },
  {
    q: "Will there be a paid version?",
    a: "Probably, later: a hosted version for people who don't want to run a server. The plan is that you'd pay for the hosting and convenience, not to unlock features. Details aren't decided, and nothing will be sold before real people are using the free version.",
  },
  {
    q: "What's the licence?",
    a: "AGPL-3.0. You can run it, change it and share it. If you run a changed version as a service for others, you share your changes too.",
  },
];

export function Faq() {
  return (
    <section id="faq" className="scroll-mt-20 py-20 sm:py-24">
      <div className="wrap grid gap-10 lg:grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)] lg:gap-16">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <Critter kind="unsure" id="f-uns" className="mb-4 size-[110px] -rotate-6" />
          <SectionHead align="left" eyebrow="FAQ" title={<>Straight answers. <span className="dim">Even the &ldquo;not yet&rdquo; ones.</span></>} />
        </div>
        <div className="grid gap-2.5">
          {FAQS.map((f) => (
            <details key={f.q} className="faq group rounded-2xl bg-surface shadow-[var(--sh-ring)] open:shadow-[var(--sh-card)]">
              <summary className="flex items-center justify-between gap-6 rounded-2xl px-5 py-[18px] text-[16px] font-medium">
                {f.q}
                <span className="chev grid size-7 shrink-0 place-items-center rounded-full bg-subtle text-muted group-open:bg-accent group-open:text-white">
                  <PlusIcon className="size-4" />
                </span>
              </summary>
              <p className="px-5 pb-5 text-[15px] leading-relaxed text-muted">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
