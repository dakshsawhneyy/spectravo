// What a tool page tells the browser, and the sentence that says so. Together in one file so a test can hold the sentence to the policy:
// the sentence must not promise more than the policy does (S-193 L4).

/**
 * What the browser is told this page may do. connect-src 'self' means fetch, XMLHttpRequest, WebSocket, EventSource and beacons can only go to
 * this site itself, so even a bug (or a script someone adds later) could not send what you type to another address THAT WAY. form-action 'none':
 * nothing can be submitted. img-src: no image can be pulled from another site (a visit to it would show up there).
 * NOT restricted: scripts, styles, fonts, frames and media from other sites, and links you click. The page's own scripts run inline (Next puts its
 * start-up code in the page), so script-src is left alone. The privacy sentence below must stay inside this list.
 */
export const TOOL_PAGE_POLICY = "connect-src 'self'; img-src 'self' data:; form-action 'none'; base-uri 'self'; object-src 'none'";

/** The paragraph under "What happens to your text". */
export const PRIVACY_TEXT =
  "Nothing. It stays in this tab. The page sends it nowhere, has no analytics, no ads and sets no cookies. It also tells your browser to block this page's requests, images and forms that go to any other site. Close the tab and your text is gone. No sign-up, ever.";
