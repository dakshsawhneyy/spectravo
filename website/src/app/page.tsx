import { Closing } from "~/components/closing";
import { Compare } from "~/components/compare";
import { Faq } from "~/components/faq";
import { Features } from "~/components/features";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { HeroStory } from "~/components/hero-story";
import { Install } from "~/components/install";
import { Steps } from "~/components/steps";
import { Told } from "~/components/told";
import { faces } from "~/lib/assets";
import { demoStates } from "~/lib/demo-states";

export default function Home() {
  const states = demoStates();
  const f = faces();
  return (
    <>
      <Header />
      <main id="main" className="overflow-x-clip">
        <HeroStory states={states} faces={{ post: f.post, scheduled: f.scheduled, retrying: f.retrying, unsure: f.unsure, live: f.live, failed: f.failed }} />
        <Steps />
        <Told states={states} faces={f} />
        <Features />
        <Install />
        <Compare />
        <Faq />
        <Closing />
      </main>
      <Footer />
    </>
  );
}
