import { Critter, type CritterKind } from "./critter";
import { BlueskyIcon, CheckIcon, LinkedInIcon, ThreadsIcon, XIcon } from "./icons";
import { SectionHead } from "./section-head";
import { REAL_LOGIN_ERROR } from "~/lib/demo-states";

// Minimal cards: a title, one line, and a soft tile with ONE crew member and ONE small piece of real UI.
type Status = "live" | "wip";

const TILE: Record<CritterKind, string> = {
  vo: "bg-[#d9f6f2] [[data-theme=dark]_&]:bg-[#123a36]",
  scheduled: "bg-[#e8e6ff] [[data-theme=dark]_&]:bg-[#262350]",
  retrying: "bg-[#dcf0fd] [[data-theme=dark]_&]:bg-[#13324a]",
  unsure: "bg-[#fff0c7] [[data-theme=dark]_&]:bg-[#3d2f0f]",
  live: "bg-[#d7f5e4] [[data-theme=dark]_&]:bg-[#123824]",
  failed: "bg-[#ffe1dd] [[data-theme=dark]_&]:bg-[#40191a]",
};

const chip = "rounded-2xl bg-white px-3.5 py-2.5 text-[12.5px] text-[#111311] shadow-[0_1px_2px_#0000000d,0_12px_28px_-12px_#0000004d]";

function Card({ title, body, status, kind, tall = false, className = "", children }: { title: string; body: string; status: Status; kind: CritterKind; tall?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <article className={`flex flex-col overflow-hidden rounded-[24px] bg-surface shadow-[var(--sh-card)] ${className}`}>
      <div className={`relative overflow-hidden ${tall ? "min-h-[300px] flex-1" : "h-[210px]"} ${TILE[kind]}`}>
        <Critter kind={kind} id={`bn-${kind}`} className={`absolute -bottom-1 ${tall ? "left-1/2 size-[190px] -translate-x-1/2" : "left-4 size-[128px]"}`} />
        <div className={tall ? "absolute inset-x-6 bottom-[200px] top-6 flex items-center justify-center" : "absolute right-4 top-1/2 -translate-y-1/2"}>{children}</div>
      </div>
      <div className="px-5 pb-5 pt-4">
        <span className={`text-[11.5px] font-medium ${status === "live" ? "text-accent-text" : "text-warn"}`}>{status === "live" ? "● Works today" : "○ Next up"}</span>
        <h3 className="mt-1 text-[16.5px] font-[560] tracking-[-0.02em]">{title}</h3>
        <p className="mt-1 text-[14px] leading-relaxed text-muted">{body}</p>
      </div>
    </article>
  );
}

export function Bento() {
  return (
    <section id="how" className="scroll-mt-20 py-20 sm:py-28">
      <div className="wrap">
        <SectionHead
          title={
            <>
              One idea in. <span className="dim">Each feed, its own way.</span>
            </>
          }
          lead="Each card says whether it works today or is still being built."
        />

        <div className="mt-14 grid gap-4 md:grid-cols-2 lg:grid-cols-[1.1fr_1fr_1fr] lg:grid-rows-2">
          <Card tall className="md:col-span-2 lg:col-span-1 lg:row-span-2" kind="vo" status="wip" title="Write it once" body="One box. A tab per platform, already filled in, with the right limits. This is the next piece being built.">
            <div className={`${chip} w-full max-w-[290px]`}>
              <div className="flex gap-1.5">
                {[BlueskyIcon, XIcon, LinkedInIcon, ThreadsIcon].map((I, i) => (
                  <span key={i} className={`grid size-7 place-items-center rounded-full ${i === 0 ? "bg-[#111311] text-white" : "bg-[#f1f1ef] text-[#6b716d]"}`}>
                    <I className="size-3.5" />
                  </span>
                ))}
              </div>
              <p className="mt-2.5 leading-relaxed">Shipped scheduling today. It posts once, even when the clocks change.</p>
              <p className="mt-2 text-right font-mono text-[10.5px] text-[#6b716d]">69 / 300</p>
            </div>
          </Card>

          <Card kind="scheduled" status="live" title="Goes out on your time" body="Your time zone. The nights the clocks change are handled.">
            <div className={`${chip} w-[178px]`}>
              <p className="text-[11px] font-medium uppercase tracking-wide text-[#6b716d]">Goes out</p>
              <p className="mt-0.5 text-[14.5px] font-[560]">Fri 4 Dec, 22:00</p>
              <p className="font-mono text-[10px] text-[#6b716d]">Asia/Kolkata = 16:30 UTC</p>
            </div>
          </Card>

          <Card kind="live" status="live" title="Tells you it's live" body="Optional ping on Discord or your phone, with the link.">
            <div className={`${chip} flex items-center gap-2`}>
              <span className="grid size-6 place-items-center rounded-full bg-[#1f7a52] text-white">
                <CheckIcon className="size-3.5" />
              </span>
              <span className="font-medium">Live on Bluesky</span>
            </div>
          </Card>

          <Card kind="unsure" status="live" title="One post means one post" body="Not sure it went out? It checks first, and retries reuse the same post ID.">
            <div className={`${chip} grid gap-1.5`}>
              <span className="font-medium">Not sure yet</span>
              <span className="text-[11.5px] text-[#6b716d]">Checking Bluesky…</span>
            </div>
          </Card>

          <Card kind="failed" status="live" title="Says why it broke" body="The reason and what to do next, in the app's own words:">
            <div className={`${chip} w-[168px] border-l-[3px] border-[#e0544a]`}>
              {REAL_LOGIN_ERROR.split(". ")[0]}.
              <span className="mt-1 block text-[11.5px] leading-snug text-[#6b716d]">{REAL_LOGIN_ERROR.split(". ").slice(-1)[0]}</span>
            </div>
          </Card>
        </div>
      </div>
    </section>
  );
}
