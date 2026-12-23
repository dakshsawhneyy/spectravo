// Which of the two products this process is: free self-hosted, or (later, M11) paid hosted (design 16a, tests 57 and 58).
//
// THE ONE PLACE that reads the environment variable for it, and the only non-hosted file that may contain the word for the other
// mode. Nothing else asks "which mode am I"; code asks `modePolicy()` for a capability instead (a field like `credentialSources`), so no
// feature can quietly branch on the mode and a self-hoster can never lose a feature to it (16e).
//
// In this build there is NO hosted code at all (D16): the value `hosted` is refused at start-up, loudly, instead of falling back
// to self-host. An unknown value is refused too (a typo like `selfhsot` must not silently mean something else). Unset or empty is
// self-host. Both the website (src/instrumentation.ts) and the worker call assertBootMode() when they start.
import { spendPolicyFor, type SpendPolicy } from "@/lib/spend-policy";

export type DeploymentMode = "selfhost";

export type ModePolicy = {
  readonly mode: DeploymentMode;
  /** Whose OAuth app credentials may exist. Self-host: only the user's own (platform_apps.credential_source CHECK says the same). */
  readonly credentialSources: readonly ["user"];
  /** The "create your own developer app" wizard is shown. */
  readonly showConnectWizard: true;
  /** Who pays X: used only for the words on screen ("your X credit"). */
  readonly costOwner: "user";
  /** Must a login rate limiter exist before the app may be reachable from the internet? (The limiter exists, src/lib/login-limit.ts; this flag stays false because Connect is blocked on a public address instead, D14.) */
  readonly requireLoginRateLimit: false;
  /** Nothing is sent to Spectravo or anyone else. */
  readonly telemetry: "none";
  readonly spendPolicyFor: (workspaceId: string) => SpendPolicy;
};

const HOSTED = "hosted";
const ALLOWED = ["selfhost"] as const;

/** Pure: reads the value out of `env`. Throws with a plain sentence for `hosted` and for anything else that is not self-host. */
export function readDeploymentMode(env: Record<string, string | undefined>): DeploymentMode {
  const raw = (env.SPECTRAVO_MODE ?? "").trim();
  if (raw === "") return "selfhost";
  if (raw === "selfhost") return "selfhost";
  if (raw === HOSTED) throw new Error("SPECTRAVO_MODE=hosted is not available in this build. Remove the variable (or set SPECTRAVO_MODE=selfhost).");
  throw new Error(`SPECTRAVO_MODE must be one of: ${ALLOWED.join(", ")} (or unset). Got ${JSON.stringify(raw.slice(0, 40))}.`);
}

let cached: DeploymentMode | undefined;

/** The mode of this process, read once. */
export function deploymentMode(): DeploymentMode {
  cached ??= readDeploymentMode(process.env);
  return cached;
}

/** Call first thing when a process starts: refuses to start on a mode this build does not have. */
export function assertBootMode(env: Record<string, string | undefined> = process.env): DeploymentMode {
  return env === process.env ? deploymentMode() : readDeploymentMode(env);
}

const SELFHOST_POLICY: ModePolicy = Object.freeze({
  mode: "selfhost",
  credentialSources: Object.freeze(["user"]) as readonly ["user"],
  showConnectWizard: true,
  costOwner: "user",
  requireLoginRateLimit: false,
  telemetry: "none",
  spendPolicyFor,
});

/** What this process may do, as data. Features ask this, never the mode itself. */
export function modePolicy(): ModePolicy {
  deploymentMode(); // refuses an unavailable mode even when nobody called assertBootMode
  return SELFHOST_POLICY;
}

/** TEST ONLY: forget the cached value so a test can set another environment. */
export function resetDeploymentModeForTests(): void {
  cached = undefined;
}
