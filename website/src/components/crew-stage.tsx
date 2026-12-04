import { Critter } from "./critter";
import type { DemoState } from "~/lib/demo-states";

/**
 * The crew lineup: you (Vo, the post) and the five states a post can be in, standing on a dark stage.
 * Hover or focus one to read what Spectravo really tells you in that state (real wording from the app).
 */
export function CrewStage({ states }: { states: DemoState[] }) {
  return (
    <section aria-labelledby="crew-title" className="wrap mt-24 sm:mt-28">
      <div className="relative">
        <div className="relative rounded-[30px] bg-[#0d0f0e] px-3 [[data-theme=dark]_&]:bg-[#151a17] [[data-theme=dark]_&]:ring-1 [[data-theme=dark]_&]:ring-white/10 pb-3 pt-[64px] text-white shadow-[0_40px_70px_-34px_#00000080] sm:pt-[100px]">
          {/* the lineup, standing on the stage's top edge */}
          <ul className="absolute inset-x-2 top-0 grid -translate-y-[58%] grid-cols-6 sm:inset-x-6">
            <li className="crew-member" tabIndex={0}>
              <span className="crew-tip">
                <b className="block text-[13px]">You (and Vo)</b>
                <span className="text-[12.5px] text-[#555b57]">You write the post once. Vo carries it to each platform.</span>
              </span>
              <span className="bob block">
                <Critter kind="vo" id="s-vo" className="size-[clamp(56px,13vw,150px)] drop-shadow-[0_18px_18px_#0000004d]" />
              </span>
            </li>
            {states.map((s) => (
              <li key={s.key} className="crew-member" tabIndex={0} aria-label={`${s.label}: ${s.short}`}>
                <span className="crew-tip" aria-hidden>
                  <b className="block text-[13px]">{s.label}</b>
                  <span className="text-[12.5px] leading-snug text-[#555b57]">{s.short}</span>
                </span>
                <span className="bob block">
                  <Critter kind={s.critter} id={`s-${s.key}`} className="size-[clamp(56px,13vw,150px)] drop-shadow-[0_18px_18px_#0000004d]" />
                </span>
              </li>
            ))}
          </ul>

          <div className="hidden grid-cols-6 px-2 pb-6 text-center font-mono text-[12px] text-white/55 sm:grid sm:px-6">
            <span>Your post</span>
            {states.map((s) => (
              <span key={s.key}>{s.label}</span>
            ))}
          </div>

          <div className="flex flex-col items-start justify-between gap-3 border-t border-white/10 px-3 pb-4 pt-5 sm:flex-row sm:items-center sm:px-6">
            <h2 id="crew-title" className="text-[clamp(1.15rem,2.2vw,1.5rem)] font-[540] tracking-[-0.03em]">
              Every post is always one of these. <span className="text-white/50">Spectravo tells you which.</span>
            </h2>
            <span className="inline-flex h-8 shrink-0 items-center gap-2 rounded-full bg-white/[0.07] px-3 text-[12.5px] text-white/70 ring-1 ring-white/10">
              <span className="size-1.5 rounded-full bg-[#45d08c]" /> Hover or tap one to hear it
            </span>
          </div>

          <div className="rounded-[20px] bg-accent px-5 py-4 text-center text-[14.5px] font-medium sm:text-[15px]">
            Not sure isn&apos;t the same as failed: when Spectravo can&apos;t tell if a post went out, it says so and checks before trying again.
          </div>
        </div>
      </div>
    </section>
  );
}
