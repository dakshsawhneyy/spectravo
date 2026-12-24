import type { Metadata } from "next";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { faces } from "~/lib/assets";
import { withBase } from "~/lib/site";

// Shown for every unknown URL (GitHub Pages serves out/404.html). It may be served from any depth
// (/spectravo/a/b/c), so every link here is absolute and carries the base path.
export const metadata: Metadata = {
  title: "Page not found | Spectravo",
  // The site-wide canonical points at the front page; a 404 is not the front page. Next adds noindex on its own.
  alternates: { canonical: null },
};

export default function NotFound() {
  const home = withBase("/");
  const face = faces().unsure;
  return (
    <>
      <Header home={home} />
      <main id="main" className="wrap grid min-h-[60vh] place-items-center py-20 text-center">
        <div className="flex flex-col items-center gap-6">
          {face && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={face} alt="" width={160} height={160} className="size-32 select-none sm:size-40" draggable={false} />
          )}
          <h1 className="text-[clamp(1.8rem,4vw,2.6rem)] leading-[1.1]">There&apos;s nothing at this address.</h1>
          <a href={home} className="btn btn-primary">
            Back to the front page
          </a>
        </div>
      </main>
      <Footer home={home} />
    </>
  );
}
