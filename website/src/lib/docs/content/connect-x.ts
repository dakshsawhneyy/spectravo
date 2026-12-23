import { fact } from "../app-facts";
import type { DocPage } from "../types";
import { docPageInfo } from "../pages";

export const CONNECT_X: DocPage = {
  ...docPageInfo("connect-x"),
  lead: "Spectravo cannot post to X yet. Nothing on this page works today. It is here so you know what X will need from you before you spend any time or money.",
  blocks: [
    {
      t: "note",
      tone: "today",
      title: "What is true today",
      text: "X is **not available**. If you open the Connect X page in Spectravo, it says so. The app has no X connection built in this version, and, as far as the project's notes show on 23 December 2026, nobody has run a real check against X.",
    },
    { t: "app", caption: "What the Connect X page says at the top", fact: "x.unavailable", fill: { name: "X" } },
    { t: "app", caption: "And under it", fact: "x.notReady", fill: { name: "X" } },

    { t: "h2", id: "will-need", text: "What it will need from you" },
    {
      t: "list",
      items: [
        "**Your own X developer account.** Spectravo posts through your account and your app, not through a shared one. The first steps in the preview are: Sign in to the X developer console, Accept the developer agreement, then Add credits and set a spending limit.",
        `**Prepaid credits.** ${fact("x.credit")} X's prices are X's, and they change. The [home page FAQ](/#faq) says what was reported in December 2026 and what has not been verified.`,
      ],
    },
    { t: "p", text: "Spectravo's own part is free. The cost of posting to X is X's, paid from your own credit." },

    { t: "h2", id: "do-not", text: "What not to do yet" },
    { t: "p", text: "Do not make a card payment or buy credits for Spectravo's sake. Spectravo's own Connect X page says the same: \"Do not add a card or buy credits yet\"." },
    { t: "p", text: "The page does keep a preview of the steps behind a button (\"Show the steps anyway (preview)\"), so you can read what is coming. They are a preview, not instructions that work." },

    { t: "h2", id: "meanwhile", text: "Meanwhile" },
    { t: "p", text: "You can write the X version of a post in the composer and copy the text yourself. Bluesky works today ([Connect Bluesky](/docs/connect-bluesky/)), and LinkedIn is in progress ([Connect LinkedIn](/docs/connect-linkedin/))." },
  ],
};
