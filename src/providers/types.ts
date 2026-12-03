// The provider interface (shared/phase-plan.md, Part C): everything that is specific
// to one social platform lives behind these four methods, so when a platform's API
// changes, the damage stays in one file.
//
//   validate()  check credentials the moment the user connects
//   publish()   send one post
//   getStatus() "did this post go out?"  (used to resolve an 'unknown' attempt)
//   refresh()   renew an expiring login
//
// HARD RULE for every provider: ALL network calls go through `providerFetch`
// (src/lib/provider-http.ts, 12 s timeout). A bare `fetch` in src/providers/** is a
// lint error (eslint.config.mjs), so the timeout cannot be skipped by accident.

/** What we keep for one connected account. Decrypted only inside the worker/web process, never logged. */
export type Credentials = {
  accessToken: string;
  refreshToken: string;
  /** The platform's own id for the account (Bluesky: the DID). */
  accountId: string;
  /** Name to show (Bluesky: the handle). */
  accountLabel: string;
};

// ---- the three honest answers publish() can give --------------------------------
//
// This is the error-classification contract (proposed for shared/decisions.md, see
// work/builder/m2-report.md). The only question that matters is:
//   "Could this post be live on the platform right now?"
//     no, for certain  -> failed    (safe to tell the user, safe to retry later)
//     yes or maybe     -> unknown   (NEVER retry blindly; ask the platform first)
// Calling a real success "failed" is how a retry double-posts.

export type PublishOutcome =
  | { outcome: "succeeded"; externalPostId: string; externalUrl: string }
  | { outcome: "failed"; code: string; message: string; retryable: boolean }
  | { outcome: "unknown"; code: string; message: string };

export type StatusResult =
  | { state: "exists"; externalPostId: string; externalUrl: string }
  | { state: "absent" }
  // The platform could not tell us right now (timeout, 5xx...). Keep waiting.
  | { state: "indeterminate"; message: string };

export type ValidateResult =
  | { ok: true; credentials: Credentials }
  | { ok: false; code: string; message: string };

export type RefreshResult =
  | { ok: true; credentials: Credentials }
  | { ok: false; code: string; message: string };

export interface Provider {
  readonly platform: string;

  /** Check what the user typed. Must fail loudly (ok: false + a plain sentence). */
  validate(input: { identifier: string; secret: string }): Promise<ValidateResult>;

  /**
   * Send one post. `platformKey` was chosen BEFORE this call and is already saved on
   * the attempt row; the provider must send it to the platform so getStatus() can
   * later look the post up exactly. `onCredentialsRefreshed` must persist new tokens
   * before the provider uses them.
   */
  publish(input: {
    credentials: Credentials;
    text: string;
    platformKey: string;
    onCredentialsRefreshed: (next: Credentials) => Promise<void>;
  }): Promise<PublishOutcome>;

  /** Does the post we tried to send with this key exist? Needs no login. */
  getStatus(input: {
    accountId: string;
    accountLabel: string;
    platformKey: string;
  }): Promise<StatusResult>;

  refresh(credentials: Credentials): Promise<RefreshResult>;

  /** Pick the id for a new post BEFORE calling publish(). */
  newPlatformKey(): string;
}
