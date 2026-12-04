// Every word in the status box comes from the app's own code (see ~/lib/demo-states.ts), rendered at build time.
import { StatusSwitcher } from "./status-switcher";
import { demoStates } from "~/lib/demo-states";
import { repoFile } from "~/lib/site";

export function StatusDemo() {
  const states = demoStates();
  return (
    <section id="status" className="scroll-mt-20 py-20 sm:py-28">
      <div className="wrap grid gap-12 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:items-center lg:gap-16">
        <div>
          <p className="eyebrow">Try it</p>
          <h2 className="h2 mt-4">
            Every post tells you <span className="dim">where it is.</span>
          </h2>
          <p className="lead mt-5">
            Flip through the states a real post goes through. This isn&apos;t a mockup: the words come from the same code the
            app runs, so when the app&apos;s wording changes, this page changes with it on the next build.
          </p>
          <p className="mt-6 flex flex-wrap gap-2 text-[13px]">
            <a className="inline-flex h-8 items-center rounded-full bg-surface px-3 font-mono shadow-[var(--sh-ring)] hover:bg-subtle" href={repoFile("src/lib/status.ts")} target="_blank" rel="noopener noreferrer">
              src/lib/status.ts ↗
            </a>
            <a className="inline-flex h-8 items-center rounded-full bg-surface px-3 font-mono shadow-[var(--sh-ring)] hover:bg-subtle" href={repoFile("src/providers/bluesky-errors.ts")} target="_blank" rel="noopener noreferrer">
              bluesky-errors.ts ↗
            </a>
          </p>
        </div>
        <StatusSwitcher states={states} />
      </div>
    </section>
  );
}
