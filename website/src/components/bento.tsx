import { Critter, type CritterKind } from "./critter";
import { BlueskyIcon, CheckIcon, LinkedInIcon, ThreadsIcon, XIcon } from "./icons";
import { SectionHead } from "./section-head";
import { REAL_LOGIN_ERROR } from "~/lib/demo-states";

type Status = "live" | "wip";
const Badge = ({ s }: { s: Status }) => <span className={`badge ${s === "live" ? "badge-live" : "badge-wip"}`}>{s === "live" ? "Works today" : "In progress"}</span>;

// Tinted "scene" tiles, one colour per crew member (not one brand colour everywhere).
const TINT: Record<CritterKind, string> = {
  vo: "bg-[linear-gradient(160deg,#e3f8ec,#c9efd9)] [[data-theme=dark]_&]:bg-[linear-gradient(160deg,#173326,#10241b)]",
  scheduled: "bg-[linear-gradient(160deg,#eeedff,#dcdaff)] [[data-theme=dark]_&]:bg-[linear-gradient(160deg,#25233f,#1b1a30)]",
  retrying: "bg-[linear-gradient(160deg,#e3f4ff,#cbe8fb)] [[data-theme=dark]_&]:bg-[linear-gradient(160deg,#152c3b,#0f202c)]",
  unsure: "bg-[linear-gradient(160deg,#fff5d9,#ffe6a8)] [[data-theme=dark]_&]:bg-[linear-gradient(160deg,#352a12,#261e0c)]",
  live: "bg-[linear-gradient(160deg,#ddf7e9,#bdeed4)] [[data-theme=dark]_&]:bg-[linear-gradient(160deg,#143324,#0e2419)]",
  failed: "bg-[linear-gradient(160deg,#ffe8e5,#ffd0ca)] [[data-theme=dark]_&]:bg-[linear-gradient(160deg,#3a1a17,#2a1210)]",
};

function Card({ title, body, status, tint, className = "", children }: { title: string; body: string; status: Status; tint: CritterKind; className?: string; children: React.ReactNode }) {
  return (
    <article className={`shell ${className}`}>
      <div className="panel flex h-full flex-col overflow-hidden">
        <div className="p-5 pb-4">
          <Badge s={status} />
          <h3 className="mt-3 text-[17px] font-[560] tracking-[-0.02em]">{title}</h3>
          <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{body}</p>
        </div>
        <div className={`relative mx-1.5 mb-1.5 mt-auto min-h-[250px] overflow-hidden rounded-[14px] ${TINT[tint]}`}>{children}</div>
      </div>
    </article>
  );
}

const mini = "rounded-xl bg-white text-[#111311] shadow-[0_1px_2px_#0000000f,0_10px_24px_-10px_#0000003d]";

export function Bento() {
  return (
    <section id="how" className="scroll-mt-20 py-20 sm:py-28">
      <div className="wrap">
        <SectionHead
          eyebrow="How it works"
          title={
            <>
              One idea in. <span className="dim">Every feed out.</span>
            </>
          }
          lead="Each card says plainly whether it works today or is still being built. Nothing here is a promise dressed up as a feature."
        />

        <div className="mt-14 grid gap-3 md:grid-cols-2 lg:grid-cols-6">
          {/* 1. write once */}
          <Card className="lg:col-span-3" tint="vo" status="wip" title="Write it once" body="One writing box, a tab for each platform with your text already in it, live previews and the right character counts.">
            <div className={`absolute left-5 right-5 top-6 ${mini} p-3.5 sm:left-6 sm:right-32 sm:top-7`}>
              <div className="flex gap-1">
                {[
                  { I: BlueskyIcon, n: "Bluesky", on: true },
                  { I: XIcon, n: "X" },
                  { I: LinkedInIcon, n: "LinkedIn" },
                  { I: ThreadsIcon, n: "Threads" },
                ].map(({ I, n, on }) => (
                  <span key={n} className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium ${on ? "bg-[#111311] text-white" : "text-[#6b716d]"}`}>
                    <I className="size-3" />
                    <span className="hidden sm:inline">{n}</span>
                  </span>
                ))}
              </div>
              <p className="mt-3 text-[13px] leading-relaxed">Shipped scheduling today. It posts once, even on the night the clocks change.</p>
              <div className="mt-3 flex items-center justify-between border-t border-black/5 pt-2.5 text-[11px] text-[#6b716d]">
                <span>Linked to the main text</span>
                <span className="font-mono">77 / 300</span>
              </div>
            </div>
            <Critter kind="vo" id="b-vo" className="absolute -bottom-3 right-2 size-[96px] rotate-[8deg] sm:right-5 sm:size-[132px]" />
          </Card>

          {/* 2. schedule */}
          <Card className="lg:col-span-3" tint="scheduled" status="live" title="Goes out on your time" body="Pick a time in your own time zone. The nights the clocks change are handled: one post, on time.">
            <div className={`absolute left-6 top-7 w-[min(78%,330px)] ${mini} p-3.5`}>
              <p className="text-[11px] font-medium uppercase tracking-wide text-[#6b716d]">Goes out</p>
              <p className="mt-1 text-[15px] font-[560] tracking-[-0.01em]">Fri, 4 Dec 2026, 22:00</p>
              <p className="mt-0.5 font-mono text-[11.5px] text-[#6b716d]">Asia/Kolkata = 2026-12-04 16:30 UTC</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <span className="rounded-full bg-[#ecebff] px-2.5 py-1 text-[11px] font-medium text-[#4b45c4]">Clocks change? Still once.</span>
                <span className="rounded-full bg-[#f1f1ef] px-2.5 py-1 text-[11px] font-medium text-[#555b57]">Up to 15 min late, never later</span>
              </div>
            </div>
            <Critter kind="scheduled" id="b-sch" className="absolute -bottom-2 right-3 size-[96px] sm:right-8 sm:size-[130px]" />
          </Card>

          {/* 3. live ping */}
          <Card className="lg:col-span-2" tint="live" status="live" title="Tells you when it's live" body="Optional: a ping on Discord or your phone (ntfy) the moment the post is up, with the link.">
            <div className={`absolute left-5 right-5 top-6 ${mini} p-3`}>
              <div className="flex items-center gap-2.5">
                <span className="grid size-8 place-items-center rounded-lg bg-[#1f7a52] text-white">
                  <CheckIcon className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex justify-between text-[12.5px] font-semibold">
                    Live on Bluesky <span className="font-normal text-[#8a8f8b]">now</span>
                  </p>
                  <p className="truncate text-[12px] text-[#6b716d]">&ldquo;Shipped scheduling today. It posts once…&rdquo;</p>
                </div>
              </div>
            </div>
            <Critter kind="live" id="b-live" className="absolute -bottom-3 left-1/2 size-[128px] -translate-x-1/2" />
          </Card>

          {/* 4. never twice */}
          <Card className="lg:col-span-2" tint="unsure" status="live" title="One post means one post" body="Not sure it went out? It asks the platform before trying again, and every retry reuses the same post ID, so a second copy is refused.">
            <div className="absolute left-5 right-5 top-6 grid gap-1.5">
              <div className={`${mini} flex items-center justify-between px-3 py-2 text-[12px]`}>
                <span>Try 1 · post ID <span className="font-mono">…kjt</span></span>
                <span className="rounded-full bg-[#fff1cc] px-2 py-0.5 text-[10.5px] font-semibold text-[#9a5f0b]">Not sure yet</span>
              </div>
              <div className={`${mini} flex items-center justify-between px-3 py-2 text-[12px]`}>
                <span>Try 2 · same ID <span className="font-mono">…kjt</span></span>
                <span className="rounded-full bg-[#e3f2e9] px-2 py-0.5 text-[10.5px] font-semibold text-[#1f7a52]">One post</span>
              </div>
            </div>
            <Critter kind="unsure" id="b-uns" className="absolute -bottom-3 left-1/2 size-[124px] -translate-x-1/2" />
          </Card>

          {/* 5. says why */}
          <Card className="md:col-span-2 lg:col-span-2" tint="failed" status="live" title="When it breaks, it says why" body="The reason and what to do next, instead of an error code. This is the app's real message:">
            <div className={`absolute left-5 right-5 top-6 ${mini} border-l-[3px] border-[#d0473d] p-3 text-[12.5px] leading-relaxed`}>{REAL_LOGIN_ERROR}</div>
            <Critter kind="failed" id="b-fail" className="absolute -bottom-3 left-1/2 size-[124px] -translate-x-1/2" />
          </Card>
        </div>
      </div>
    </section>
  );
}
