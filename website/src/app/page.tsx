import { Bento } from "~/components/bento";
import { Closing } from "~/components/closing";
import { Compare } from "~/components/compare";
import { CrewStage } from "~/components/crew-stage";
import { Faq } from "~/components/faq";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { Hero } from "~/components/hero";
import { Install } from "~/components/install";
import { Journey } from "~/components/journey";
import { StatusDemo } from "~/components/status-demo";
import { demoStates } from "~/lib/demo-states";

export default function Home() {
  const states = demoStates();
  return (
    <>
      <Header />
      <main id="main" className="overflow-x-clip">
        <Hero />
        <CrewStage states={states} />
        <Bento />
        <StatusDemo />
        <Install />
        <Compare />
        <Journey />
        <Faq />
        <Closing />
      </main>
      <Footer />
    </>
  );
}
