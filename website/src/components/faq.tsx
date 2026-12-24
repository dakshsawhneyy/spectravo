import { Art } from "./art";
import { PlusIcon } from "./icons";
import { MAX_ATTEMPTS } from "~/lib/demo-states";
import { FAQ_HOSTED } from "~/lib/docs/faq-hosted";

type Verdict = "yes" | "no" | "partly" | "notyet" | "undecided" | "today" | "local" | "agpl";

const FAQS: { q: string; v: Verdict; a: string }[] = [
  {
    q: "Can I use it today?",
    v: "partly",
    a: "If you're comfortable with Docker and only need Bluesky, yes, and you'd be one of the first. For everyone else, not yet: X and LinkedIn are in progress, and Threads, Instagram and YouTube are not part of v0.1, the first release, which isn't out yet. This page will say so until that changes.",
  },
  {
    q: "Is it free?",
    v: "yes",
    a: "Running it yourself costs $0, and everything that exists today is in the free version. The one outside cost is X: through your own X developer account it charges about $0.015 per post, and $0.20 if the post contains a link (X's price, Dec 2026). You have to create that X developer account and buy prepaid credit before anything can post to X (about $5 is the reported minimum; we haven't verified it). Spectravo will show the price before an X post is sent. Bluesky costs nothing to post to. LinkedIn's cost depends on how we connect it, which isn't decided yet.",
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
    q: FAQ_HOSTED.q,
    v: "no",
    a: FAQ_HOSTED.a,
  },
  {
    q: "Will there be a paid version?",
    v: "undecided",
    a: "Maybe, later: a hosted version for people who don't want to run a server. It isn't built or launched, and the first release (v0.1) is self-hosted only; the form further down the page is how you tell us if you'd want one. What exactly is free and what is paid isn't decided yet. What is decided: running it yourself stays free, and any paid plan will have one flat price, one-click cancel, a public refund policy and full export. Nothing will be sold before real people use the free version.",
  },
  {
    q: "What's the licence?",
    v: "agpl",
    a: "AGPL-3.0. You can run it, change it and share it. If you run a changed version as a service for other people, you share your changes too.",
  },
];

export function Faq() {
  return (
    <section id="faq" className="band band-mint scroll-mt-20 py-24 sm:py-28">
      <div className="wrap grid gap-10 lg:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] lg:gap-16">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <Art name="buddy-unsure" label="the ? buddy" className="mb-4 size-[130px] -rotate-6" />
          <h2 className="h2">Questions people ask.</h2>
        </div>
        <div className="border-t border-line">
          {FAQS.map((f) => (
            <details key={f.q} name="faq" className="faq group border-b border-line">
              <summary className="flex items-center justify-between gap-6 py-5 text-[17px] font-[540] tracking-[-0.015em]">
                {f.q}
                <span className="chev grid size-8 shrink-0 place-items-center rounded-full bg-subtle text-muted transition-colors group-open:bg-fg group-open:text-bg">
                  <PlusIcon className="size-4" />
                </span>
              </summary>
              <p className="max-w-[40rem] pb-6 pr-12 text-[15.5px] leading-relaxed text-muted">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
