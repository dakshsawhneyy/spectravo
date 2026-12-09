import { overBy, platformName } from "@/lib/composer-model";
import type { PlatformId } from "@/platforms/rules/common";
import type { CounterState } from "@/platforms/rules/counter";

// Small helpers of the composer screen (moved out of composer.tsx, S-124 step 0: same code, no change in behaviour).

export const fmtN = (n: number) => n.toLocaleString("en-US");
export const noSub = () => () => {};
export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
export const pad = (n: number) => String(n).padStart(2, "0");
export const HM = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const zoneShort = (z: string) => (z ? z.split("/").pop()!.replace(/_/g, " ") : "");

/** "X is over by 15." or, when it is not about length, the platform's own reason ("Threads allows 5 different links ..."). */
export function blockerText(p: PlatformId, c: CounterState): string {
  const n = overBy(c);
  if (n > 0) return `${platformName(p)} is over by ${fmtN(n)}.`;
  return c.problems.find((x) => x.severity === "error")?.message ?? `${platformName(p)} needs a change.`;
}
