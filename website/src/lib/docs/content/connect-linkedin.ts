import { fact } from "../app-facts";
import type { DocPage } from "../types";
import { docPageInfo } from "../pages";

export const CONNECT_LINKEDIN: DocPage = {
  ...docPageInfo("connect-linkedin"),
  lead: "Spectravo posts to LinkedIn through your own LinkedIn app, so you make the app once and give Spectravo its two keys. Plan for about 30 minutes the first time: that is an estimate, nobody has timed it.",
  blocks: [
    {
      t: "note",
      tone: "today",
      title: "What is true today",
      text: "LinkedIn is **in progress**. The Connect wizard exists in the app and one real connect has been done with it (23 December 2026, reported by Daksh, one run). We have no record yet of a real post sent to LinkedIn through Spectravo. The wizard says on every step: \"From LinkedIn's docs and reports, not yet walked\". LinkedIn can change its pages, so a button may be named differently.",
    },
    { t: "p", text: "Open the wizard on your own Spectravo at `/connect/linkedin` (for example http://127.0.0.1:3000/connect/linkedin). It walks the same eight steps as below and has a Copy button for the address. These are the steps, with the reason for each." },

    { t: "h2", id: "steps", text: "The eight steps" },
    {
      t: "steps",
      items: [
        `**Make a LinkedIn Company Page.** ${fact("li.company")} Open linkedin.com/company/setup/new, choose Company, give it a name. ${fact("li.companyUse")}`,
        "**Create the app.** Open [linkedin.com/developers](https://www.linkedin.com/developers/) and press Create app. Choose the Page from step 1. The app name shows on LinkedIn's approval screen.",
        `**Verify the app.** ${fact("li.verify")} Open your app, then Settings, then Verify, and press Generate URL. Open that link while signed in as the Page's admin (you) and approve. ${fact("li.verify30")}`,
        `**Add the two products.** On the Products tab, ${fact("li.products")} ${fact("li.noMarketing")}`,
        `**Paste the redirect address into LinkedIn.** ${fact("li.redirectBox")} The address is shown on the wizard, with a Copy button. See below.`,
        "**Copy the Client ID and Client Secret into Spectravo.** On LinkedIn's Auth tab, find the Client ID and the Primary Client Secret. Paste both into the wizard and press Save keys.",
        `**Press Connect LinkedIn.** Sign in on linkedin.com if it asks, then press Allow. You are sent back to Spectravo. ${fact("li.oneAccount")}`,
        `**Read the checklist.** ${fact("li.firstPost")}`,
      ],
    },

    { t: "h2", id: "two-products", text: "The two products" },
    { t: "p", text: "Posting and signing in each need their own product on the app: **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**. Spectravo asks LinkedIn for exactly three permissions, `openid profile w_member_social`, and nothing else: it posts as you, never as your Company Page." },
    { t: "p", text: `If LinkedIn refuses when you press Connect and names an "unauthorized scope", a product is missing: add both, then press Connect again. ${fact("doc.noRemove")}` },

    { t: "h2", id: "redirect", text: "The redirect address must match exactly" },
    { t: "p", text: "LinkedIn only sends you back to an address you registered, written exactly: the same host, the same port, the same path, even a trailing slash. Spectravo makes the address from `APP_BASE_URL` (see [Where to run it](/docs/where-to-run/)):" },
    { t: "code", lines: ["http://127.0.0.1:3000/api/oauth/linkedin/callback"] },
    {
      t: "note",
      tone: "careful",
      title: "A different port is a different address",
      text: "The first real connect failed because LinkedIn's list held an address with port `3100` while Spectravo was running on port 3000 (reported). Copy the address from the wizard's box rather than typing it, and change it in LinkedIn if you ever change the port or `APP_BASE_URL`.",
    },
    { t: "p", text: "**127.0.0.1 or localhost?** In that first real connect LinkedIn accepted an address with `127.0.0.1` (reported, one run on 23 December 2026). The wizard still says it is not confirmed, in these words:" },
    { t: "app", caption: "Wizard step 5", fact: "li.unconfirmed" },
    { t: "p", text: "The scope list on the same Auth tab must include openid, profile and w_member_social. It may also show email; that is fine, because Spectravo never asks for it." },

    { t: "h2", id: "secret", text: "Client Secret: saving it and replacing it" },
    {
      t: "list",
      items: [
        `${fact("msg.keysSaved")} The saved Client ID is never shown back, and the Client Secret is never shown at all.`,
        "**Check what I pasted** only looks at what you typed (empty, a space, a quote, the same text in both boxes). It does not contact LinkedIn and it never repeats your secret. Your keys are only tried when you press Connect.",
        `If you make a new Client Secret on LinkedIn: ${fact("li.regenerate")} Paste the new secret into the same box (it says \"Client Secret (saved; paste a new one to replace it)\") and press Replace keys.`,
        `${fact("li.keysSecret")}`,
      ],
    },
    { t: "p", text: "If Connect then says LinkedIn \"did not accept the Client ID and Secret\", copy both from the Auth tab again and save them again; the new paste replaces the old one." },

    { t: "h2", id: "sixty-days", text: "Your login ends after about 60 days" },
    { t: "p", text: "LinkedIn gives a login that lasts **about 60 days** (from LinkedIn's documentation; the live check did not record the number). As far as the project knows, Spectravo cannot renew it by itself. Reconnecting is one button, and it is the same wizard." },
    {
      t: "list",
      items: [
        "Settings shows a countdown, for example: \"Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST)\". It turns amber when 7 days are left and red when 1 day is left.",
        "A banner on every signed-in page says the same from 7 days before the end.",
        `After the end, posts due after it are **paused**, not lost. The banner says: "Reconnect before then, or posts due after it will be paused."`,
        "The banner only shows on screen. A push alert to your phone or Discord for an ending login is not built yet: it is a separate, later item.",
      ],
    },
    { t: "p", text: "Put the end date in your own calendar. Problems? See [troubleshooting](/docs/troubleshooting/)." },
    { t: "h2", id: "paused", text: "What happens to paused posts when you reconnect" },
    { t: "p", text: "When you reconnect, each paused post is judged by its own time, with its text and time unchanged. One whose time has not come yet goes out at its time. One up to 15 minutes past its time goes out right away, so it goes out up to 15 minutes late. One more than 15 minutes past its time becomes **Missed**: nothing is sent, and you choose what to do (the post's page offers to post it now or to pick a new time)." },
    { t: "app", caption: "A paused post's own page says (the sentence goes on)", fact: "status.pausedGrace", fill: { grace: "15" } },
    { t: "p", text: "15 minutes is Spectravo's default. `MISSED_GRACE_MINUTES` in `.env` can change it." },
  ],
};
