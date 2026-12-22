// The LinkedIn connect wizard's 8 steps (design 8b, 8f). Same shape as the X wizard (src/wizard/types.ts), shown by the same component.
//
// Honesty rules for this file:
//  * Every button name below is ASSUMED: it comes from LinkedIn's documentation and from reports (S-074), and the steps have not been clicked
//    through and recorded (`lastWalked: null` says so on screen: "From LinkedIn's docs, not yet walked"). The first real connect (A6) is what
//    turns a step into "Last checked on <date>".
//  * Nothing claims LinkedIn behaviour that work/builder/a0-facts.md does not support. In particular a0-facts does NOT record which redirect
//    address LinkedIn accepted (F19: "not recorded by the script"), so step 5 says plainly that this is not confirmed, and tells the person
//    what to do if LinkedIn refuses the address. The 60-day login is "about 60 days" and "from LinkedIn's documentation".
//  * "Reported" things stay "people report" (a Company Page is needed; products cannot be added before the app is verified).
//  * Spectravo ASKS for exactly `openid profile w_member_social` (design 4b; a test compares them with the provider). No email, no Page posting,
//    no Advertising API. That is about what Spectravo asks for, NOT about what LinkedIn's Auth tab lists (S-169 F1): a0-facts records nothing about
//    that list, so step 5 only says what the list MUST INCLUDE. Its one sentence about `email` is labelled as what LinkedIn's documentation says:
//    the "Sign In with LinkedIn using OpenID Connect" page names openid, profile and email for that product
//    (learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2). Never tell anyone to remove the sign-in
//    product: without it LinkedIn refuses the whole connect (unauthorized scope).
//  * Screenshot slots only: the files do not exist and no real screenshot is added here. The two slots that sit near a key or a link
//    (li-03, li-06) are described as cropped or redrawn so no real key or generated link is ever captured (D7).
import type { WizardDef, WizardStep } from "./types";

const none = { lastWalked: null } as const;

export const LINKEDIN_STEPS: readonly WizardStep[] = [
  { n: 1, title: "Make a LinkedIn Company Page", goal: "LinkedIn is reported to ask for a Page when you create an app, even if you only post as yourself.", ...none,
    clicks: [
      "Open linkedin.com/company/setup/new.",
      "Page type: Company. Give it a name (for example \"Spectravo\"), a web address name, and an industry and size if it asks.",
      "Tick the box that says you may represent the page, then press Create page.",
      "It needs no posts and no followers. Spectravo asks LinkedIn only for permission to post as you, never as the Page.",
    ],
    ifYouSee: ["you already own a Page you can use: use it and go to step 2."],
    image: "li-01-company-page", imageAlt: "The LinkedIn Company Page form, filled in" },
  { n: 2, title: "Create the app", goal: "The app is what lets Spectravo ask LinkedIn for a login.", ...none,
    clicks: [
      "Open linkedin.com/developers and press Create app.",
      "App name: it shows on LinkedIn's approval screen (for example \"Spectravo (your name)\").",
      "LinkedIn Page: the Page from step 1.",
      "Add a logo if it insists (any square image), accept the terms, and press Create app.",
    ],
    ifYouSee: ["the Page missing from the list: you must be an admin of it. Go back to step 1."],
    image: "li-02-create-app", imageAlt: "The Create app form with the Company Page chosen" },
  { n: 3, title: "Verify the app", goal: "People report that LinkedIn lets you add products only after the app is verified by the Page's admin (you).", ...none,
    clicks: [
      "Open your app, then the Settings tab, then Verify.",
      "Press Generate URL, open that link while signed in as the Page's admin (you), and approve.",
      "The link lasts 30 days, according to LinkedIn's documentation.",
    ],
    ifYouSee: ["the Products tab refusing to add a product: the app is probably not verified yet. Finish this step first."],
    image: "li-03-verify-generate-url", imageAlt: "The app's Settings tab with the Verify button (the generated link is cropped out)" },
  { n: 4, title: "Add the two products", goal: "Posting and signing in each need their own product on the app.", ...none,
    clicks: [
      "Open the Products tab.",
      "Request \"Share on LinkedIn\" and \"Sign In with LinkedIn using OpenID Connect\".",
      "Do not request Advertising API, Community Management or any Marketing product: Spectravo does not need them.",
    ],
    ifYouSee: ["LinkedIn refusing the permissions when you connect (it names an \"unauthorized scope\"): a product is missing here. Add both, then press Connect again."],
    image: "li-04-products-tab", imageAlt: "The Products tab with the two products requested" },
  { n: 5, title: "Paste the callback address into LinkedIn", goal: "LinkedIn only sends you back to an address you have registered, written exactly.", ...none, copy: "callback",
    clicks: [
      "Open the Auth tab. Under \"Authorized redirect URLs for your app\" add the address from the box below (use the Copy button; it must be identical, even a trailing slash).",
      "Look at the list of OAuth 2.0 scopes on the same tab. It must include openid, profile and w_member_social. It may also show email: LinkedIn's documentation says email comes with the sign-in product, and Spectravo never asks for it, so it is fine. Do not add Advertising API, Community Management or any Marketing product.",
      "We have not yet confirmed whether LinkedIn accepts a 127.0.0.1 address in this box. If LinkedIn will not save the address, stop here and tell us (use the link at the bottom of this page): do not change the address on your own.",
    ],
    ifYouSee: [
      "LinkedIn's own page about a \"redirect_uri\" that does not match when you connect: the address saved here is not the one in the box below. Spectravo never sees that page.",
      "openid or profile missing from the list: the \"Sign In with LinkedIn using OpenID Connect\" product is not added yet. Go back to step 4 and add it.",
      "w_member_social missing from the list: the \"Share on LinkedIn\" product is not added yet. Go back to step 4 and add it.",
      "an Advertising API, Community Management or Marketing product on the Products tab that you did not mean to request: remove that one only, never the two products from step 4.",
    ],
    image: "li-05-auth-redirect-field", imageAlt: "The Auth tab: the redirect URL box and the scope list (nothing else in the frame)" },
  { n: 6, title: "Copy the Client ID and Client Secret into Spectravo", goal: "These two keys are how LinkedIn knows the login is yours.", ...none, paste: true,
    clicks: [
      "Still on the Auth tab, find the Client ID and the Primary Client Secret.",
      "Paste both below and press Check what I pasted. That button only looks at what you typed: your keys are only tried when you press Connect.",
      "Do not take a screenshot of the page with the secret on it, and do not paste the secret anywhere except the box below.",
    ],
    ifYouSee: ["\"keys not accepted\" when you connect: copy them again from the Auth tab. People report that regenerating the secret makes the old one stop working."],
    image: "li-06-client-id-secret", imageAlt: "The Auth tab keys (a redrawn mock-up: the real page is never shown with a key on it)" },
  { n: 7, title: "Connect LinkedIn", goal: "Sign in on linkedin.com and allow Spectravo.", ...none, connect: true,
    clicks: [
      "Press Connect LinkedIn below.",
      "On linkedin.com sign in if it asks, then press Allow.",
      "You are sent back to this page.",
    ],
    ifYouSee: [
      "the Cancel or Don't allow button on linkedin.com (pressed by mistake): nothing was saved. Press Connect LinkedIn again.",
      "\"this sign-in link is too old\": press Connect LinkedIn again.",
      "a different LinkedIn account than the one you want: sign out of linkedin.com first, then press Connect again. Spectravo connects one LinkedIn account.",
    ],
    image: null, imageAlt: "" },
  { n: 8, title: "What was checked", goal: "A short list of what LinkedIn confirmed, and which step to go back to for anything that is not green.", ...none, checklist: true,
    clicks: [
      "Read the list. Nothing here sends a post.",
      "LinkedIn logins end after a while (about 60 days, according to LinkedIn's documentation; as far as we know Spectravo cannot renew one by itself). Spectravo shows the date on the Settings page and a banner from 7 days before. Reconnecting is one button.",
      "The first real post is the final test: schedule one for 5 minutes from now and watch for the live ping.",
    ],
    ifYouSee: [], image: null, imageAlt: "" },
];

/** The header's "about N minutes" is an ESTIMATE (design 8f: 20-40 minutes, nobody has timed a recorded walk) until a timed walk replaces it. */
export const LINKEDIN_WIZARD: WizardDef = { platform: "linkedin", minutes: 30, steps: LINKEDIN_STEPS };
