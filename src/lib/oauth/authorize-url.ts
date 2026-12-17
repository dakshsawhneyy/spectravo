// Builds the address the browser is sent to on the platform (design 4a step 2, f11d, test 44).
//
// `client_id` is typed by the user, so the address is made with URLSearchParams and never by gluing strings together: a Client ID of
// `a&b c#` must arrive as ONE value (`a%26b%20c%23`), not as a second parameter or a fragment. Spaces are written %20 (not "+"),
// which every OAuth server reads the same way.
export type AuthorizeInput = {
  /** The platform's authorize address, from PLATFORM_HOSTS. */
  base: string;
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
  state: string;
  /** PKCE challenge (S256), or null for a platform without PKCE (LinkedIn). */
  codeChallenge: string | null;
};

export function buildAuthorizeUrl(i: AuthorizeInput): string {
  const q = new URLSearchParams();
  q.set("response_type", "code");
  q.set("client_id", i.clientId);
  q.set("redirect_uri", i.redirectUri);
  q.set("scope", i.scopes.join(" "));
  q.set("state", i.state);
  if (i.codeChallenge) {
    q.set("code_challenge", i.codeChallenge);
    q.set("code_challenge_method", "S256");
  }
  return `${i.base}?${q.toString().replace(/\+/g, "%20")}`;
}
