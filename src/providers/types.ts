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
  // `estCostMicroUsd` (M5, optional): what this post cost in millionths of a dollar, for a platform that charges per post (X).
  // Bluesky never sets it.
  | { outcome: "succeeded"; externalPostId: string; externalUrl: string; estCostMicroUsd?: number }
  | { outcome: "failed"; code: string; message: string; retryable: boolean }
  | { outcome: "unknown"; code: string; message: string };

/** Who may see a post (LinkedIn's two values that A0 sent). The default everywhere is "PUBLIC". */
export type PostVisibility = "PUBLIC" | "CONNECTIONS";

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

// ---- M5 additions (all optional for a provider; defaults live in capabilities.ts) ---------------------------------------------

/** The user's OWN developer app, as returned by getAppCredentials (the only reader of platform_apps). Never logged, never sent to a browser. */
export type AppCredentials = { clientId: string; clientSecret: string; redirectUri: string; source: "user" };

/** What `getStatus` may need besides the platform key: a login, and the words that were sent (X looks for them in the timeline). */
export type StatusContext = { credentials?: Credentials; text?: string; notBefore?: Date };

export type ProviderCapabilities = {
  /** How an `unknown` can be settled: with a key we chose (Bluesky), by finding the text (X), or not at all (LinkedIn). */
  idempotency: "client-key" | "content-lookup" | "none";
  /** Bluesky renews a session, X rotates a single-use refresh token, LinkedIn has none. */
  refresh: "session" | "rotating" | "none";
  /** true: an expired login PAUSES posts (X, LinkedIn). false: it fails them loudly (Bluesky, as M3 approved). */
  pausesOnExpiry: boolean;
  /** Bluesky: how long "not found" is not yet proof (M3). */
  notFoundGraceMs?: number;
  /** X only: appointments after an attempt turned unknown. */
  lookupScheduleMs?: number[];
  /** When to ask the person to check by hand. */
  humanCheckAfterMs?: number;
  /** After a proven-absent unknown, may the worker send again by itself? true only for a platform with a client key. */
  autoResendAfterAbsent: boolean;
  /** "free" = today's every-round getStatus (Bluesky). "paid-scheduled" = appointments + caps (X). "human-only" = no lookup at all. */
  lookupPolicy: "free" | "paid-scheduled" | "human-only";
};

/** One step of the connect round trip, as the shared engine drives it (src/lib/oauth). The provider supplies facts and two calls. */
export type OAuthTokens = {
  accessToken: string;
  /** null = the platform gave none (LinkedIn). */
  refreshToken: string | null;
  /** Seconds the access token lives, as the platform said. */
  expiresInSec: number | null;
  /** The scopes granted, space separated, when the platform says. */
  scope: string | null;
};
export type OAuthIdentity = { accountId: string; accountLabel: string };
/** Why a code exchange did not work: each maps to one fixed message and one fixed address code, never to platform text. */
export type ExchangeFailure = "code_expired" | "keys" | "unreachable" | "rejected";

export interface OAuthHooks {
  /** Scopes to ask for, exactly. */
  readonly scopes: readonly string[];
  /** PKCE (S256)? X yes, LinkedIn no (the native flow is not available to a self-serve app). */
  readonly usesPkce: boolean;
  /** The platform's authorize page. Must come from PLATFORM_HOSTS (src/lib/oauth/hosts.ts); a lint checks it. */
  readonly authorizeUrl: string;
  /** Trade the one-time code for tokens. This is the FIRST outbound call of the callback (X's code lives 30 s). */
  exchangeCode(input: { app: AppCredentials; code: string; codeVerifier: string | null }): Promise<{ ok: true; tokens: OAuthTokens } | { ok: false; failure: ExchangeFailure }>;
  /** Who did the person sign in as? */
  fetchIdentity(input: { accessToken: string }): Promise<{ ok: true; identity: OAuthIdentity } | { ok: false; failure: ExchangeFailure }>;
  /** Optional "does this login work" lines, shown after connecting (plain ✓/✗ sentences, no secrets). */
  selfTest?(input: { accessToken: string; app: AppCredentials }): Promise<Array<{ ok: boolean; text: string }>>;
}

export interface Provider {
  readonly platform: string;

  /**
   * M5 (all optional: Bluesky declares none of the M5 members, so it behaves exactly as before). What this platform can and
   * cannot do about a lost answer, an expiring login and a paid lookup. Read ONLY through `capabilitiesOf(provider)`, which
   * fills the defaults, so a missing or mistyped field can never switch a paid lookup on (design 1b, A6).
   */
  readonly capabilities?: Partial<ProviderCapabilities>;

  /** M5: how to connect (X, LinkedIn). Absent on Bluesky, which uses an app password and `validate()`. */
  readonly oauth?: OAuthHooks;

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
    /** M5: the user's own developer app (X, LinkedIn), for a platform that needs the Client ID/Secret to publish or refresh. */
    app?: AppCredentials;
    /** M5: run `fn` while holding the one per-connection refresh lock (X's single-use refresh token). */
    withRefreshLock?: <T>(fn: () => Promise<T>) => Promise<T>;
    /**
     * M5 (LinkedIn only; other providers ignore it): who may see the post. Default "PUBLIC", what a scheduler normally posts. There is NO
     * user-facing option for it yet and nothing in the product may promise restricted visibility (A0: CONNECTIONS was accepted and
     * looked connections-only on 5 posts, but LinkedIn cannot be read back to confirm it).
     */
    visibility?: PostVisibility;
  }): Promise<PublishOutcome>;

  /** Does the post we tried to send with this key exist? Needs no login (Bluesky). `ctx` is for platforms that DO need one. */
  getStatus(
    input: {
      accountId: string;
      accountLabel: string;
      platformKey: string;
    },
    ctx?: StatusContext,
  ): Promise<StatusResult>;

  refresh(credentials: Credentials): Promise<RefreshResult>;

  /** Pick the id for a new post BEFORE calling publish(). */
  newPlatformKey(): string;
}
