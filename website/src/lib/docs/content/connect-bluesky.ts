import { fact } from "../app-facts";
import type { DocPage } from "../types";
import { docPageInfo } from "../pages";

export const CONNECT_BLUESKY: DocPage = {
  ...docPageInfo("connect-bluesky"),
  lead: "Bluesky is the platform that works today. You give Spectravo an app password, which is a second password made for one tool. Your main Bluesky password is never needed.",
  blocks: [
    { t: "h2", id: "steps", text: "Connect it" },
    {
      t: "steps",
      items: [
        "**Sign in to Spectravo.** The first visit asks you to create the one account this Spectravo will have. The email is just your login name; nothing is ever sent to it. Use a password of at least 10 characters.",
        "**In Bluesky, make an app password:** Settings > Privacy and security > App passwords. Copy it when Bluesky shows it.",
        "**On Spectravo's home page, find the Bluesky box.** Type your handle (it looks like `you.bsky.social`) and paste the app password into the box that says \"App password (not your main password)\".",
        "**Press Connect Bluesky.** Spectravo checks the password with Bluesky right now. When it works, the box says Bluesky is connected.",
      ],
    },
    { t: "app", caption: "What the box says about the password", fact: "bs.where" },
    {
      t: "note",
      tone: "careful",
      title: "Never paste your main password",
      text: "Spectravo refuses it. Treat the app password like any password: do not paste it into chats, issues or screenshots. You can delete an app password in Bluesky at any time.",
    },

    { t: "h2", id: "errors", text: "If it does not work" },
    { t: "p", text: "These are the sentences Spectravo shows, word for word, and what to do." },
    {
      t: "table",
      head: ["You see", "Do this"],
      rows: [
        [fact("bs.badCredentials"), "Check the handle and the app password, both exactly as Bluesky shows them."],
        [fact("bs.mainPassword"), "Make an app password in Bluesky and paste that."],
        [fact("bs.needsCode"), "Use an app password. It skips the code."],
        [fact("bs.rateLimited"), "Wait a few minutes, then try again."],
        [fact("bs.unreachable"), "Check your internet connection, then try again. Nothing was saved."],
      ],
    },

    { t: "h2", id: "login", text: "When the login stops working" },
    { t: "p", text: "Bluesky gives Spectravo a short-lived pass that lasts two hours, and Spectravo renews it by itself. So there is no countdown to watch and nothing to do every few weeks. If a renewal fails for a moment, the post is tried again later." },
    { t: "p", text: "A login that Bluesky refuses is not retried. The post page then says:" },
    { t: "app", caption: "On a post that could not go out because the saved login was refused", fact: "bs.rejected" },
    { t: "p", text: "Make a new app password in Bluesky and connect again, as above." },
    { t: "p", text: "Spectravo keeps only the login tokens, encrypted with the key in your `.env`. The app password itself is not stored. If you lose `.env`, you reconnect (see [Install](/docs/install/))." },
    { t: "p", text: "Next: [Connect LinkedIn](/docs/connect-linkedin/), or [troubleshooting](/docs/troubleshooting/)." },
  ],
};
