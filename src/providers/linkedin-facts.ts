// What Spectravo's LinkedIn code relies on, and how sure each fact is (design section 14; one list so nothing unproven reads like a fact).
//
// status:
//   VERIFIED-A0  executed against the real LinkedIn by Daksh on 18 Dec 2026 (work/builder/a0-facts.md); nothing else counts as verified
//   DOCS         read in LinkedIn's documentation (S-074 or earlier) but never executed by us
//   ASSUMED      our own choice or inference; said so on purpose
//   UNKNOWN      nobody has seen it; the code must be safe whichever way it turns out
// `FakeLinkedIn` (src/test-support/fake-linkedin.ts) lists in FAKE_LINKEDIN_WIRES the facts it hard-wires, so a passing test against the fake
// can never be mistaken for evidence about LinkedIn. linkedin-facts.test.ts pins both lists.

export type FactStatus = "VERIFIED-A0" | "DOCS" | "ASSUMED" | "UNKNOWN";

export type LinkedInFact = {
  readonly id: string;
  readonly status: FactStatus;
  readonly statement: string;
  readonly source: string;
  /** What breaks, and where it is fixed, if the statement is wrong. */
  readonly ifWrong: string;
};

export const LINKEDIN_FACTS: readonly LinkedInFact[] = [
  { id: "LA-01", status: "VERIFIED-A0", statement: "POST /rest/posts works for our self-serve app: HTTP 201, empty body, the post id in the x-restli-id header, form urn:li:share:<id>; https://www.linkedin.com/feed/update/<urn>/ opens the post.", source: "a0-facts F22/F20 (6 posts, all deleted)", ifWrong: "classifyCreatePost: a 201 without a readable id is already `unknown`, never `succeeded`." },
  { id: "LA-02", status: "VERIFIED-A0", statement: "GET /v2/userinfo with the token answers a usable `sub` (the person id): the author is urn:li:person:<sub>.", source: "a0-facts F26", ifWrong: "fetchIdentity refuses the connect (nothing saved); nothing is ever posted without a member id." },
  { id: "LA-03", status: "VERIFIED-A0", statement: "Reading our own posts is refused (HTTP 403 ACCESS_DENIED, r_member_social is not available), so a post can NOT be verified by reading it.", source: "a0-facts F21", ifWrong: "Only then could a resolver exist (a getStatus that looks the post up). Until then getStatus makes no request and never answers 'absent'." },
  { id: "LA-04", status: "VERIFIED-A0", statement: "Escaping: all 15 reserved characters escaped with a backslash display correctly, a fully escaped URL shows no backslash and stays clickable, emoji/CRLF/trailing newline/@name/C#/'(' display correctly, and the 3,000 limit is counted on the RAW text (2,990 raw = 4,202 escaped accepted).", source: "a0-facts F25 + test 29 (posts L3, L4, L6, L7)", ifWrong: "linkedin-text.ts and its golden vectors are the one place to change." },
  { id: "LA-05", status: "ASSUMED", statement: "Hashtags: `#devlog #my_tag #coding` sent raw became links (A0). Corners A0 did not send (#123, #_x, #tag_, a # after a bracket or inside a word) are ESCAPED on purpose, i.e. plain text, never a link.", source: "a0-facts F24 for the proven shape; the corners are our conservative choice", ifWrong: "Worst case a hashtag is not a link. isProvenHashtag() in linkedin-text.ts widens it once someone has looked." },
  { id: "LA-06", status: "VERIFIED-A0", statement: "visibility CONNECTIONS is accepted (201) and looked connections-only on 5 of 5 posts Daksh checked (L2-L7; his L1 answer was a mistake). PUBLIC sent explicitly was NOT tested. Not verifiable by API read-back (LA-03).", source: "a0-facts F35 (updated 18 Dec)", ifWrong: "The default is PUBLIC and nothing in code, UI text or docs promises restricted visibility." },
  { id: "LA-07", status: "UNKNOWN", statement: "What LinkedIn does with an identical second POST (a duplicate): refuses it, or creates a second post. A0 skipped this test.", source: "a0-facts: F20 duplicate NOT TESTED", ifWrong: "Nothing depends on it: after an unknown outcome Spectravo NEVER sends again by itself; only a person's click can." },
  { id: "LA-08", status: "DOCS", statement: "400, 401, 403, 422, 426 and 429 on POST /rest/posts are complete refusals: nothing was written (failed). 401 = login expired or revoked; 429 = daily limit (resets 00:00 UTC) and the only retryable one.", source: "design 6b (LinkedIn error table, S-074). A0 never saw one on POST.", ifWrong: "A refusal that did create a post would be a double-post risk: the table is one function (classifyCreatePost) with a test row per status." },
  { id: "LA-09", status: "ASSUMED", statement: "Every other answer is `unknown`: 409, 500, 502, 503, 504, any other 4xx or 2xx, any 3xx, timeouts and broken connections. LinkedIn's docs say to retry 409/500/503; we deliberately do not (no idempotency key exists, LA-07).", source: "design 6b; our decision", ifWrong: "Costs a person one look at LinkedIn. It can never cost a double post." },
  { id: "LA-10", status: "UNKNOWN", statement: "The shape of LinkedIn's ERROR bodies on /rest/posts ({status, code, message} as documented). A0 recorded no body. Classification uses the status only; the `code` word only picks one of our own sentences, and only if it is on a fixed list.", source: "docs; not recorded", ifWrong: "Sentences fall back to the generic one for the status. Nothing else changes." },
  { id: "LA-11", status: "ASSUMED", statement: "Token endpoint failures: 401 or error invalid_client = wrong Client ID/Secret; 400 with invalid_grant or invalid_request = the one-time code is used up or expired; other 4xx = refused; 429, 5xx, timeout = unreachable.", source: "OAuth 2.0 convention; LinkedIn's exact error names were not recorded", ifWrong: "A person sees a slightly different plain sentence; nothing is saved either way (callback.ts)." },
  { id: "LA-12", status: "VERIFIED-A0", statement: "The token endpoint answers access_token and a numeric expires_in (5,184,000 s = 60 days) and NO refresh token. Spectravo refuses an answer without a numeric expires_in, because without it the 60-day pause could never fire.", source: "scripts/m5-token.mjs refuses without both (executed by Daksh); no refresh token: docs S-074", ifWrong: "If a refresh token ever appears it is ignored (not stored): the decision is 'no refresh token'." },
  { id: "LA-13", status: "ASSUMED", statement: "userinfo also answers `name` (OpenID `profile` scope). Not recorded. If it is missing the account is labelled 'LinkedIn member'.", source: "OpenID Connect standard claims", ifWrong: "Only the label shown to the person changes." },
  { id: "LA-14", status: "DOCS", statement: "The API version header: 202611 worked in A0. LinkedIn retires versions about a year after release (202601 ends 15 Jan 2027), so the version is one constant, overridable with LINKEDIN_API_VERSION; a 426 means 'retired'.", source: "a0-facts (script ran with 202611); design 4b", ifWrong: "426 answers: 'update or set LINKEDIN_API_VERSION'. Nothing is posted." },
  { id: "LA-15", status: "UNKNOWN", statement: "The UNIT of the 3,000 limit. A0's 2,990-character test text was plain ASCII, so code points, UTF-16 units and graphemes all agree there. We count code points (what the composer shows). For emoji-heavy text LinkedIn may count UTF-16 units (an emoji = 2).", source: "a0-facts F25 tested ASCII only", ifWrong: "An emoji-heavy text near 3,000 could be refused by LinkedIn (a 400/422 is a proven refusal: `failed`, nothing posted). Never a double post." },
  { id: "LA-16", status: "UNKNOWN", statement: "Whether LinkedIn ever answers HTTP 421 (Misdirected Request). The tool we send with would have re-sent the POST once on a 421 and shown us only the second answer (executed on a local server, S-159 F3: 2 POSTs received). providerFetch now refuses to replay a 421 on any request with a method other than GET/HEAD: it throws, which is `unknown`.", source: "S-159 F3 (Skeptic p421 run + our provider-http test); nothing is known about LinkedIn itself", ifWrong: "A 421 from LinkedIn is shown as unknown ('the connection broke'), one POST, the post may or may not exist: a person looks. It can never cost a double post." },
];

export const factById = (id: string) => LINKEDIN_FACTS.find((f) => f.id === id);
