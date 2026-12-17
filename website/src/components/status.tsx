import { PLATFORM_ICON } from "./icons";
import { AVAILABILITY_LABEL, FEATURES_STATUS, PLATFORMS, type Availability } from "~/lib/site";

// "What works in v0.1": the one place the page says, platform by platform and feature by feature, what exists today.
// The data lives in src/lib/site.ts so a status change is a one-line edit. Every state is a word, never colour alone.
const BADGE: Record<Availability, string> = { live: "badge-live", wip: "badge-wip", coming: "badge-wip", no: "badge-idle" };

export function Status() {
  return (
    <section id="status" className="scroll-mt-20 py-20 sm:py-24" aria-labelledby="status-title">
      <div className="wrap">
        <h2 id="status-title" className="h2 max-w-[20ch]">
          What works today, on the way to v0.1.
        </h2>
        <p className="lead mt-4 max-w-[38rem]">
          v0.1 is the first version you run yourself, and it isn&apos;t released yet. It is early, so here is exactly where each platform and feature stands in the code today. This list changes when the software does.
        </p>

        <ul className="mt-10 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Platforms">
          {PLATFORMS.map((p) => {
            const Icon = p.id in PLATFORM_ICON ? PLATFORM_ICON[p.id as keyof typeof PLATFORM_ICON] : null;
            return (
              <li key={p.id} className="panel flex items-center justify-between gap-3 p-4">
                <span className="flex min-w-0 items-center gap-3 text-[16px] font-[540]">
                  {Icon ? <Icon className="size-5 shrink-0 text-muted" /> : <span aria-hidden className="size-5 shrink-0" />}
                  {p.name}
                </span>
                <span className={`badge ${BADGE[p.state]}`}>{AVAILABILITY_LABEL[p.state]}</span>
              </li>
            );
          })}
        </ul>

        <ul className="mt-6 grid gap-3" aria-label="Features">
          {FEATURES_STATUS.map((f) => (
            <li key={f.name} className="panel flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
              <span className="min-w-0">
                <span className="block text-[16px] font-[540]">{f.name}</span>
                <span className="block text-[14.5px] text-muted">{f.detail}</span>
              </span>
              <span className={`badge self-start sm:self-auto ${BADGE[f.state]}`}>{AVAILABILITY_LABEL[f.state]}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
