// The X connect wizard's 11 steps (design 8b). Every button name below is ASSUMED: it comes from X's documentation and from reports, and nobody has
// clicked through the console yet (`lastWalked: null` on every step says so on screen). The live check (scripts/m5-x-live.mjs, Daksh) and the first
// real connect (test 49) are what turn "from X's docs" into "last checked on <date>". Screenshot slots are named in design 8a; the files do not exist yet.
import type { WizardDef, WizardStep } from "./types";

const none = { lastWalked: null } as const;

export const X_STEPS: readonly WizardStep[] = [
  { n: 1, title: "Sign in to the X developer console", goal: "Use the X account that will do the posting.", ...none,
    clicks: ["Open console.x.com.", "Sign in as the account that will post (not another one: the app must belong to it)."],
    ifYouSee: ["a page asking you to apply for access: X now sells access as prepaid credits (step 3); you do not need an application."],
    image: "x-01-console-signin", imageAlt: "The X developer console sign-in page" },
  { n: 2, title: "Accept the developer agreement", goal: "X asks for this once, with a short \"how will you use it\".", ...none,
    clicks: ["Accept the Developer Agreement.", "If it asks how you will use the API, write one plain sentence, for example: \"I post my own writing from my own scheduler.\""],
    ifYouSee: [], image: null, imageAlt: "" },
  { n: 3, title: "Add credits and set a spending limit", goal: "X charges per post from prepaid credit. Without credit every post is refused.", ...none,
    clicks: ["Billing, then Credits: add a card and buy credits (about $5 is the minimum people report; the amount may differ).", "Set a spending limit so the account can never spend more than you decide."],
    ifYouSee: ["\"credit is empty\" later on (HTTP 402): come back here and add credits.", "free credits offered to a first card: the amounts vary, take what X shows."],
    image: "x-03-billing-credits", imageAlt: "The Billing, Credits page with the spending limit" },
  { n: 4, title: "Create the app: Pay-per-use, Production", goal: "Only an app in this package and environment may post.", ...none,
    clicks: ["Create App.", "Package: Pay-per-use. Environment: Production."],
    ifYouSee: ["a refusal that says client-not-enrolled (HTTP 403) when you connect or post: the app is not in Pay-per-use + Production. Create it again with these two choices."],
    image: "x-04-create-app-production", imageAlt: "Create App with Pay-per-use and Production chosen" },
  { n: 5, title: "Close the popup with the old keys", goal: "X shows OAuth 1.0 keys here. Spectravo does not use them.", ...none,
    clicks: ["Close the popup. You do not need to copy anything from it."], ifYouSee: [], image: null, imageAlt: "" },
  { n: 6, title: "Open the app's user authentication settings", goal: "This is where the permission and the callback address are set.", ...none,
    clicks: ["Open your app.", "Find \"User authentication settings\" and press Set up."],
    ifYouSee: [], image: "x-06-user-auth-setup", imageAlt: "The app page with User authentication settings, Set up" },
  { n: 7, title: "OAuth 2.0 on, permission Read and write", goal: "Read-only permission cannot post.", ...none,
    clicks: ["Turn OAuth 2.0 on.", "App permissions: Read and write.", "Type of app: Web App, Automated App or Bot (the one that gives you a Client Secret)."],
    ifYouSee: ["\"connected, but only with read permission\" after you connect: set Read and write here, then connect again. A login made earlier stays read-only."],
    image: "x-07-permissions-readwrite", imageAlt: "App permissions set to Read and write" },
  { n: 8, title: "Paste the callback address into X", goal: "X only sends you back to an address you have registered, written exactly.", ...none, copy: "callback",
    clicks: ["Callback URI / Redirect URL: paste the address from the box below (use the Copy button; it must be identical, even a trailing slash).", "Website URL: any valid address.", "Save."],
    ifYouSee: ["x.com's own page \"Callback URL not approved\" (or error 415) when you connect: the address saved here is not the one in the box. Spectravo never sees that page."],
    image: "x-08-callback-field", imageAlt: "The Callback URI field" },
  { n: 9, title: "Copy the Client ID and Client Secret into Spectravo", goal: "These two keys are how X knows the login is yours.", ...none, paste: true,
    clicks: ["Open Keys and tokens and find the OAuth 2.0 Client ID and Client Secret (not the API Key, not the Bearer Token).", "The Client Secret is shown once: copy it now. Regenerating it makes the old one stop working.", "Paste both below and press Check what I pasted. That button only looks at what you typed: X cannot check keys before a login."],
    ifYouSee: ["\"keys not accepted\" when you connect: copy them again (the secret is shown once)."],
    image: "x-09-keys-and-tokens", imageAlt: "Keys and tokens (a mock-up: the real page is never shown with a key on it)" },
  { n: 10, title: "Connect X", goal: "Log in on x.com and approve Spectravo.", ...none, connect: true,
    clicks: ["Press Connect X below.", "On x.com press Authorize app. You have 30 seconds after that to be sent back."],
    ifYouSee: ["\"took longer than 30 seconds\": press Connect X again.", "the Cancel button on x.com (pressed by mistake): nothing was saved. Press Connect X again."],
    image: null, imageAlt: "" },
  { n: 11, title: "What was checked", goal: "A short list of what X confirmed, and which step to go back to for anything that is not green.", ...none, checklist: true,
    clicks: ["Read the list. Nothing here sends a post.", "The first real post is the final test: schedule one for 5 minutes from now and watch for the live ping."],
    ifYouSee: [], image: null, imageAlt: "" },
];

export const X_WIZARD: WizardDef = { platform: "x", minutes: 15, steps: X_STEPS };
