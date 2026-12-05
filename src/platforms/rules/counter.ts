// The live counter's logic (no screen yet): what the number next to a tab says, and how loud it is.
// Pure, so the composer (browser) and a test run exactly the same code.
import { checkText, type PlatformId, type Problem } from "./index";

export type CounterLevel = "empty" | "ok" | "near" | "over" | "blocked";

export type CounterState = {
  platform: PlatformId;
  used: number;
  limit: number;
  /** limit - used; negative when over. */
  remaining: number;
  /**
   * empty   - nothing typed
   * ok      - fits comfortably
   * near    - at or above 90% of the limit
   * over    - past the limit
   * blocked - within the limit but another error blocks it (e.g. 6 links on Threads)
   */
  level: CounterLevel;
  /** "123 / 280" */
  label: string;
  /** Everything wrong or worth knowing, errors first. */
  problems: Problem[];
  /** True when this tab can be scheduled as it is. */
  ok: boolean;
};

export const NEAR_FRACTION = 0.9;

export function counterState(platform: PlatformId, text: string): CounterState {
  const r = checkText(platform, text);
  const isEmpty = r.problems.some((p) => p.code === "empty");
  const problems = [...r.problems].sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error"));
  let level: CounterLevel;
  if (isEmpty) level = "empty";
  else if (r.used > r.limit) level = "over";
  else if (!r.ok) level = "blocked";
  else if (r.used >= r.limit * NEAR_FRACTION) level = "near";
  else level = "ok";
  return { platform, used: r.used, limit: r.limit, remaining: r.limit - r.used, level, label: `${r.used} / ${r.limit}`, problems, ok: r.ok };
}
