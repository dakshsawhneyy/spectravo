import { Closing } from "~/components/closing";
import { Compare } from "~/components/compare";
import { Faq } from "~/components/faq";
import { Features } from "~/components/features";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { HeroStory } from "~/components/hero-story";
import { Install } from "~/components/install";
import { Status } from "~/components/status";
import { Steps } from "~/components/steps";
import { Told } from "~/components/told";
import { Waitlist } from "~/components/waitlist";
import { faces, shot } from "~/lib/assets";
import { demoStates } from "~/lib/demo-states";

export default function Home() {
  const states = demoStates();
  const f = faces();
  // the real app with sample data, shown under the headline (left: write + schedule, right: the posts and their states)
  const heroShots = [
    { src: shot("app-schedule"), alt: "Spectravo's schedule page: write a post, then pick a date, time and time zone" },
    { src: shot("app-posts"), alt: "Spectravo's list of recent posts, each with its state: Scheduled, Retrying, Not sure yet, Live" },
  ].filter((s): s is { src: string; alt: string } => !!s.src);
  return (
    <>
      <Header />
      <main id="main" className="overflow-x-clip">
        <HeroStory states={states} faces={{ post: f.post, scheduled: f.scheduled, retrying: f.retrying, unsure: f.unsure, live: f.live, failed: f.failed }} shots={heroShots} />
        <Steps />
        <Told states={states} faces={f} />
        <Features />
        <Status />
        <Install />
        <Compare />
        <Faq />
        <Waitlist />
        <Closing />
      </main>
      <Footer />
    </>
  );
}
