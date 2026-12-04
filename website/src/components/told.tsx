// "Get told what happened": the phone shows the app's REAL alert text (buildAlertMessage in ../src/lib/alerts.ts,
// rendered at build time), next to the list of states with the app's real status lines.
import { buildAlertMessage } from "@/lib/alerts";
import { Art } from "./art";
import { CheckIcon } from "./icons";
import { REAL_LOGIN_ERROR, type DemoState } from "~/lib/demo-states";
import type { FaceKind } from "~/lib/assets";
import { Critter, type CritterKind } from "./critter";

const POST = "Shipped scheduling today. Pick a time in your own time zone, and even on the night the clocks change, it posts once.";
const base = {
  platformName: "Bluesky",
  accountLabel: "you.bsky.social",
  postBody: POST,
  scheduledAt: null,
  timeZone: "Asia/Kolkata",
  profileUrl: null,
  statusUrl: "http://localhost:3000/posts/…",
  graceMinutes: 15,
};
const live = buildAlertMessage({ ...base, kind: "live", externalUrl: "https://bsky.app/profile/you.bsky.social/post/…", errorMessage: null, attemptsMade: 1 });
const failed = buildAlertMessage({ ...base, kind: "failed", externalUrl: null, errorMessage: REAL_LOGIN_ERROR, attemptsMade: 1 });

const KIND_TO_FACE: Record<string, FaceKind> = { scheduled: "scheduled", retrying: "retrying", unsure: "unsure", live: "live", failed: "failed" };
const TONE: Record<string, string> = { live: "text-accent-text", failed: "text-fail", unknown: "text-warn", retrying: "text-warn" };

function Notification({ title, body, tone }: { title: string; body: string; tone: "ok" | "bad" }) {
  const lines = body.split("\n").filter((l) => !l.startsWith("Details:") && !l.startsWith("Open it"));
  return (
    <div className="min-w-0 overflow-hidden rounded-[18px] bg-white/85 p-3 text-[#111311] shadow-[0_8px_24px_-10px_#00000059] backdrop-blur">
      <div className="flex items-center gap-2 text-[10.5px] font-medium uppercase tracking-wide text-[#6b716d]">
        <span className={`grid size-4 place-items-center rounded-[5px] ${tone === "ok" ? "bg-[#1f7a52]" : "bg-[#d0473d]"} text-white`}>
          {tone === "ok" ? <CheckIcon className="size-2.5" /> : <span className="text-[9px] font-bold">!</span>}
        </span>
        ntfy · now
      </div>
      <p className="mt-1.5 text-[13px] font-semibold leading-snug">{title}</p>
      {lines.map((l, i) => (
        <p key={i} className="mt-0.5 line-clamp-2 break-all text-[12px] leading-snug text-[#3d423e] [word-break:break-word]">
          {l}
        </p>
      ))}
    </div>
  );
}

export function Told({ states, faces }: { states: DemoState[]; faces: Partial<Record<FaceKind, string | null>> }) {
  return (
    <section className="py-24 sm:py-32">
      <div className="wrap grid items-center gap-16 lg:grid-cols-2 lg:gap-12">
        {/* phone */}
        <div className="relative mx-auto w-full max-w-[400px]">
          <div className="relative mx-auto w-[280px] rounded-[44px] bg-[#111311] p-[10px] shadow-[0_40px_80px_-30px_#00000080]">
            <div className="relative h-[540px] overflow-hidden rounded-[35px] bg-[linear-gradient(160deg,#a6e3c7,#7aa7e8_55%,#b394e8)]">
              <div className="absolute left-1/2 top-2.5 h-6 w-24 -translate-x-1/2 rounded-full bg-[#111311]" />
              <p className="mt-16 text-center text-[54px] font-[300] leading-none tracking-[-0.04em] text-white/95">22:00</p>
              <p className="mt-1 text-center text-[13px] font-medium text-white/85">Friday, 4 December</p>
              <div className="mt-8 grid min-w-0 gap-2 px-3">
                <Notification title={live.title} body={live.body} tone="ok" />
                <Notification title={failed.title} body={failed.body} tone="bad" />
              </div>
            </div>
          </div>
          <Art name="phone" label="holding up a phone" className="absolute -bottom-8 -left-4 size-[170px] sm:-left-16 sm:size-[200px]" />
        </div>

        {/* states */}
        <div>
          <h2 className="h2 max-w-[16ch]">Get told what happened. Every time.</h2>
          <p className="lead mt-5 max-w-[30rem]">
            A ping on your phone (ntfy) or Discord when a post goes live, and the reason when it doesn&apos;t. The notification text is the
            app&apos;s own.
          </p>
          <ul className="mt-9 grid gap-2">
            {states.map((s) => {
              const fk = KIND_TO_FACE[s.critter];
              const src = fk ? faces[fk] : null;
              return (
                <li key={s.key} className="flex items-start gap-3.5 rounded-2xl bg-surface p-3 shadow-[var(--sh-ring)]">
                  {src ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={src} alt="" className="size-11 shrink-0 object-contain" />
                  ) : (
                    <Critter kind={s.critter as CritterKind} id={`told-${s.key}`} className="size-11 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className={`text-[14px] font-semibold ${TONE[s.tone] ?? ""}`}>{s.label}</p>
                    <p className="text-[13.5px] leading-snug text-muted">{s.short}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}
