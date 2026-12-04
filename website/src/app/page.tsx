import { Closing } from "~/components/closing";
import { Compare } from "~/components/compare";
import { Faq } from "~/components/faq";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { Hero } from "~/components/hero";
import { HowItWorks } from "~/components/how-it-works";
import { Install } from "~/components/install";
import { Journey } from "~/components/journey";
import { Principles } from "~/components/principles";
import { StatusDemo } from "~/components/status-demo";

export default function Home() {
  return (
    <>
      <Header />
      <main id="main">
        <Hero />
        <StatusDemo />
        <HowItWorks />
        <Principles />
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
