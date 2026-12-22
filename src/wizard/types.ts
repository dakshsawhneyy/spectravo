// The shape of one wizard, as DATA (design 8a). A platform's wizard is a list of these; the page that shows them is generic
// (src/components/wizard/wizard-steps.tsx), so the LinkedIn wizard (A4, not built yet) can use the same type and the same component by
// adding its own list. Plain data only: no React, no server code, so the text can be reviewed and diffed, and tests can read it.

export type WizardStep = {
  /** 1-based, in order, no gaps. */
  n: number;
  title: string;
  /** One sentence: what this step is for. */
  goal: string;
  /** The exact clicks, one line each. The button names are ASSUMED until someone has walked them (see `lastWalked`). */
  clicks: string[];
  /** "If you see X instead: ..." lines. */
  ifYouSee: string[];
  /** Slot name of the screenshot (public/wizard/<slot>.png) or null. A grey box with `imageAlt` shows until the file exists. */
  image: string | null;
  imageAlt: string;
  /** ISO date a person last clicked through this step on the real portal, or null = "from the platform's docs, not yet walked". */
  lastWalked: string | null;
  /** Show a copy button with the callback address here. */
  copy?: "callback";
  /** The keys form (Client ID, Client Secret, "Check what I pasted") belongs here. */
  paste?: boolean;
  /** The Connect button belongs here. */
  connect?: boolean;
  /** The "what was proven" checklist belongs here. */
  checklist?: boolean;
};

export type WizardDef = {
  platform: "x" | "linkedin";
  /** The ESTIMATE in the header, until a timed walk replaces it. */
  minutes: number;
  steps: readonly WizardStep[];
};
