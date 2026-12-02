// Turns database state into the words (and the one link) the user sees.
// Pure functions, no database: easy to test, and the ONLY place that decides what
// each state is called, so the wording cannot drift between the dashboard and the status page.
//
//   scheduled                       -> queued
//   publishing                      -> publishing
//   publishing + attempt 'unknown'  -> unknown   ("we're not sure yet, checking...")
//   published                       -> live      (with the link)
//   failed                          -> failed    (plain reason)

export type ShownState = "queued" | "publishing" | "unknown" | "live" | "failed" | "other";

export type VariantView = {
  status: string;
  externalUrl: string | null;
  /** Newest attempt, if any. */
  attempt: { status: string; errorMessage: string | null } | null;
};

export type Shown = {
  state: ShownState;
  label: string;
  detail: string;
  link: string | null;
  /** Keep refreshing the page while this is true. */
  inFlight: boolean;
};

export function describeVariant(v: VariantView): Shown {
  if (v.status === "published") {
    return {
      state: "live",
      label: "Live",
      detail: "Your post is live on Bluesky.",
      link: v.externalUrl,
      inFlight: false,
    };
  }
  if (v.status === "failed") {
    return {
      state: "failed",
      label: "Failed",
      detail:
        v.attempt?.errorMessage ??
        "This post could not be published. Nothing was posted.",
      link: null,
      inFlight: false,
    };
  }
  if (v.status === "publishing" && v.attempt?.status === "unknown") {
    return {
      state: "unknown",
      label: "Not sure yet",
      detail:
        "We're not sure yet whether this went out. Bluesky didn't give us a clear answer, so we're checking. " +
        "This page updates by itself. Please don't post it again until it says Live or Failed.",
      link: null,
      inFlight: true,
    };
  }
  if (v.status === "publishing") {
    return { state: "publishing", label: "Publishing", detail: "Sending it to Bluesky now.", link: null, inFlight: true };
  }
  if (v.status === "scheduled") {
    return { state: "queued", label: "Queued", detail: "Waiting for the worker to pick it up.", link: null, inFlight: true };
  }
  return { state: "other", label: v.status, detail: "", link: null, inFlight: false };
}
