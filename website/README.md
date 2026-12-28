# spectravo.dev (website)

The one-page landing site for Spectravo. Static Next.js export, separate from the app.

```bash
cd website
npm install
npm run dev      # http://localhost:4321
npm run build    # writes ./out (plain static files, host anywhere)
```

## Where it is served from

Two build-time env vars, read in one place (`src/lib/site.ts`); both default to "served at the root":

| Var | Meaning | Example |
|---|---|---|
| `SITE_BASE_PATH` | `""` = domain root; `/spectravo` = GitHub Pages project site | `SITE_BASE_PATH=/spectravo npm run build` |
| `SITE_ORIGIN` | scheme + host, used for canonical / Open Graph URLs | `https://dakshsawhneyy.github.io` (default) |

Next adds the base path to `/_next/*`, the favicon and in-site links. Plain `<img src>` / CSS `url()` do not get it,
so every image URL goes through `withBase()` (see `src/lib/assets.ts`); never hard-code `"/art/..."` in a component.
`.github/workflows/pages.yml` builds with `SITE_BASE_PATH=/spectravo` and deploys `out/` to
https://dakshsawhneyy.github.io/spectravo/. When a domain is added, change the two env values in that workflow
(`SITE_BASE_PATH: ""`, `SITE_ORIGIN: https://your-domain`). `public/og.png` is the 1200x630 social card;
`public/.nojekyll` is copied to `out/` so a Jekyll-based host would not drop `_next/`.

Rules for this site (see `C:\spectravo\shared\website-design-direction.md` in the ops workspace):

- **Every claim is true today, or labelled as planned.** Platform badges say what works now.
- **The status demo and the phone notifications use the app's real wording code** (`../src/lib/status.ts`,
  `../src/providers/bluesky-errors.ts`, `../src/lib/alert-message.ts`). If the app's words change, the site changes
  with the next build. These files must stay pure (no network, database or env imports) so the site builds with only
  `cd website && npm install && npm run build`.
- **No invented numbers.** No star counts, user counts or testimonials until they are real.
- Not a clone of any reference site: own layout, own copy, Geist only, green primary.
- **What works today** is one list in `src/lib/site.ts` (`PLATFORMS`, `FEATURES_STATUS`), shown in the "What works today, on the way to v0.1"
  section. Change it there when the software changes. v0.1 is not tagged or released yet, so the page says "first release, not out yet";
  update that wording when the tag exists. Competitor claims in `src/components/compare.tsx` carry a public link for each cell in a
  comment; where we cannot back a word up, the cell says "Varies".

## Free tool pages (`/tools/character-counter/`, `/tools/thread-splitter/`)

Two small tools that run in the visitor's browser and send nothing anywhere. Logic is plain TypeScript in `src/lib/tools/`
(`counter.ts`, `thread.ts`, with tests next to them); the components in `src/components/tools/` only draw it, so a restyle touches
components, not logic. The counts come from the app's own pure rule modules (`../src/platforms/rules`), never a copy.
Each page ends with its own honest Spectravo line (`src/lib/tools/spectravo.ts`: only what the composer in the code does today; the status sentence under it is built from `PLATFORMS`). Words the app cannot back up yet are listed in `src/lib/tools/not-true-yet.json`, and jargon a visitor should not meet unexplained in `src/lib/tools/plain-words.json`; `npm test` and `check:export` fail if a tool page says one.
`ToolPage` puts a Content-Security-Policy on every tool page: `connect-src 'self'`, no forms, no other-site images.

```bash
npm test                          # unit tests (counter, thread splitter, Spectravo line, the export checker itself)
SITE_BASE_PATH=/spectravo npm run build
SITE_BASE_PATH=/spectravo npm run check:export    # crawls out/: every link and asset exists (also under the sub-path), one H1, title,
                                                  # description, canonical; tool code has no fetch/beacon/cookie/storage of text
SITE_BASE_PATH=/spectravo npm run check:browser   # real headless Chrome: types a canary sentence, uses every button, then proves no
                                                  # request left the site or carried the sentence, no cookie, and a deliberate leak is blocked
```

`check:browser` needs Chrome, Edge or Chromium installed (`CHROME_PATH` overrides the search). Both checks use only Node's own modules.

### Source links (re-check by hand)

Each limit on the tool pages links to the platform's own page. Those addresses are one short list,
`src/lib/tools/verified-sources.json`: the address, the day a person opened it (`checkedOn`), the sentence it is trusted for, and phrases
that must still be on it. `npm test` fails if a tool page's words or components name any other outside address, if a platform's link is
missing from the list, or if "rules last read on" (`RULES_READ_ON` in `src/lib/tools/copy.ts`) is not the OLDEST `checkedOn`; `check:export`
fails if a built tool page links to an address that is not on the list. None of that uses the network, so it cannot tell that an address
has died or that a platform changed a number. That is the manual step, to do whenever the rules are re-read and before a release:

```bash
npm run check:sources    # OPT-IN, needs the internet: opens every address in the list, expects 200 and the listed phrases
```

If it fails: open the page, read the sentence, fix the copy, the list and (if a number changed) the app's rules; then set `checkedOn` to
the day you really read it and `RULES_READ_ON` to the oldest date on the list. The Bluesky post rule lives in `bluesky-social/bsky`
(the `atproto` repository removed it on 15 Oct 2026).

## Hosted-version waitlist ("Want a hosted version?")

A plain HTML `<form method="post">` to Buttondown's embed-subscribe URL (no `fetch`, no script). Config lives in ONE place,
`src/lib/site.ts`: `BUTTONDOWN_USERNAME` (currently a `REPLACE_...` placeholder), `PRIVACY_CONTACT` (currently `null`) and
`PRIVACY_APPROVED` (currently `false`). `WAITLIST_LIVE` needs all three, so while any is unset the form is disabled, has no action URL
and says "Not live yet". `PRIVACY_APPROVED` also drives every DRAFT label, so the page cannot be live and still say "draft".
To go live: Daksh creates the Buttondown account, approves the privacy text in `src/components/waitlist-privacy.tsx`, picks the
contact address and the retention rule, then the three values are filled in. Go-live checks: the Buttondown account keeps double opt-in
on, the metadata fields are stored (send one real test sign-up from a throw-away address), and the cookie line in the privacy text still
matches what Buttondown's own page does. Nothing secret is involved (the username is public).
Never commit a subscriber export.

## Docs pages (`/docs/`, S-276)

Seven static pages for people who run Spectravo themselves: a front page, Install, Where to run it, Connect Bluesky, Connect LinkedIn, Connect X (says plainly it is **not available yet**) and Troubleshooting. Like the tool pages, the words are data, not JSX: `src/lib/docs/content/*.ts` (the sentences), `pages.ts` (title, description, path of each page: the one list), `src/components/docs/*` (only draws it).

How a page cannot say something false:

- **Quotes come from the app.** Every sentence the pages quote from Spectravo (error messages, wizard steps, README, `install.sh`) is one entry in `src/lib/docs/app-facts.ts` with the file it comes from, and pages read it with `fact("id")`. `app-facts.test.ts` checks each one is still in that file: in the working tree, and `s293-fixes.test.ts` fails when this checkout does not contain the commit the docs were written against (`DOCS_WRITTEN_AGAINST`, main 44310de): merge main into the branch first, because a branch cut earlier would otherwise be checked against an older copy of the app (S-288 N1). A shallow clone that does not have the commit reads the working tree. So when the app's words change, this test fails and names the sentence; update the page on purpose (and the commit in `DOCS_WRITTEN_AGAINST`).
- **Quoted words are checked.** `docs-content.test.ts` fails on any sentence in "straight quotes" (12+ characters) that is not inside an app fact.
- **Links.** `[text](/docs/x/)` (a docs page of the list), `[text](repo:path)` (a file of the repository on main, must exist) or `[text](https://...)` (must be in `src/lib/docs/verified-links.json`, re-read by `npm run check:sources`). Anything else fails.
- **Not true today.** `src/lib/docs/not-true-yet.json` (for example "10 minutes", "X works", any hosted promise) and the tool pages' list; **jargon** in `src/lib/docs/plain-words.json`. Both are tested on the data and again by `check:export` on the built HTML.
- **Status is one list.** The front page's table is built from `PLATFORMS` in `src/lib/site.ts`.
- `check:export` also requires every page in `pages.ts` to exist in `out/`, one H1, title, description, canonical, no form, no outside script or image, and every outside link on the list (or a repository file) with `rel="noopener"`.

Screenshots: none yet. If any is added, it must come from a throw-away instance with fake data, be listed in `docs/image-manifest.json` as PENDING, and the page must still read well without it.

## Report card (`/report-card/`, S-301)

One page with the numbers of Daksh's own Spectravo: posts sent, posts that did not go out, posts it was not sure about, double posts found, every incident we know about. **Every number is counted from a ledger file; there is no place in a page component where a total can be typed.** If the ledger has no posts (the state of this repository until the first real export is run) the page says "No posts recorded yet" and every number is 0. The design and the rules (R1 to R15) are in the report card scope, revision 2, which is kept in the project's planning notes and not in this repository; the code comments name each rule.

```bash
npm run record -- ~/Downloads/spectravo-export-YYYY-MM-DD.json    # merge ONE export into the ledger (offline, no network, no database)
npm run record -- <file> --dry-run                                  # show what would change, write nothing
npm run check:record                                                # the data against its own rules, "only grows" (R4) along the main line of the ledger's git history (the outcome rule also reads every commit that reached main), and a search for a raw export
npm run build                                                       # check:record, then next build, then check:export, in one command (no npm hooks): the built page is cross-checked with the ledger, number by number, and R11 (no link below the floor)
```

**Weekly update (10 to 20 minutes, daily until the Missed-evidence change exists).** Sign in to your own Spectravo and download `/api/export?format=json` to a folder **outside the repository** (the script refuses a file inside any git working tree). Run `npm run record -- <file>`. Read the printed summary and the git diff of `src/data/record-ledger.json`: it holds no post text, so you can read all of it. For every post the script lists as "needs an entry", write an entry in `src/data/incidents.json` (every post with a flag is written up; there is no "not an incident" way out; one entry may cover many posts). Look at LinkedIn (and X later) by eye for double posts and add a row to `src/data/checks.json` (date, the window, how many posts the look covered, the result). Then commit **only the data files**, with the `git add` line the script prints (never `git add -A`; the script prints the line only after a search of the whole working tree found no raw export). Ask the Orchestrator to push.

**Files.** `src/data/record-ledger.json` (written by the script, only ever grows, sticky flags), `record-tags.json` (hand tags: "made while testing", posts removed by me on the platform), `incidents.json` (hand-written entries), `checks.json` (hand-kept looks). The rules are in `src/lib/record/`: `classify.mjs` (what an export means), `merge.mjs` (the ledger only grows), `ledger-schema.mjs` (fixed fields, no free text), `summary.mjs` (the six boxes and every number), `gate.mjs` (the build rules R1 to R15), `banned.json` (claims the page must never make).

**Two numbers say "at least" on purpose.** The app does not yet keep the evidence of a post it was unsure about and then found, nor of a Missed post that was re-sent before an export. Until the two small app changes in the scope (sections 4.2 and 4.6) are built, the page says so; when they are, pass the day they went live: `npm run record -- <file> --unsure-evidence-from YYYY-MM-DD --missed-evidence-from YYYY-MM-DD`.

**Not linked yet.** No page links to the report card, and `check:export` fails if one does while the ledger has fewer than 30 sent posts or covers fewer than 14 days (`RECORD_FLOOR` in `src/lib/record/gate.mjs`). Never commit a raw export: a link or a post that went into git history stays there.

**What stops a bad edit, and when (S-307).** `pages.yml` (and the `website` job of `ci.yml`) run three explicit steps, in this order, before anything is uploaded: `npm run check:record`, `npx next build`, `npm run check:export`. They are steps of the workflow, not npm `prebuild`/`postbuild` hooks (npm skips those under `ignore-scripts`), and the workflow linter (`src/repo-safety/workflows.ts`, `lintWebsiteGate`) fails the root tests if a step is missing, reordered, softened (`|| true`, `continue-on-error`, `if:`, a `shell` on a step or a `defaults.run.shell` on the job or the workflow), moved after the upload, or if the checkout is not `fetch-depth: 0`. `npm run build` on your own computer runs the same three in one line. The "only grows" rules (R4: a deleted line, a flag turned off, an attempt record that shrank) compare **each saved version on the main line of the ledger's history with the next** (the first-parent commits that changed `record-ledger.json`, then the file on disk), so a hand edit that was committed is still compared with the commit before it. The outcome rule (a failure turned into a success needs a written reason) is also checked against every commit that reached main, merged branches included (S-318 N5). Those three are not checked inside a merged branch: a line added and deleted there before the merge, or a flag turned on and off there, is not seen (N6, S-319; Daksh decided on 27 Dec to say so on the page and not extend the check yet). Each older version is compared on the R4 fields only (ref, platform, firstSeen, the flags, outcome, tries, the attempt path, doubleCandidate, asOf and the two evidence days), never judged by today's full schema: a commit cannot be changed, so a stricter schema later must not turn old, honest history into a failure (S-309 N1). The file on disk is still held to the full schema. That needs the full git history: `pages.yml` and the `website` job in `ci.yml` check out with `fetch-depth: 0`, and a shallow clone or a folder outside git is an error by default, on every computer, not a warning. Only a person on their own computer can loosen it (a downloaded zip has no history): `RECORD_HISTORY_OPTIONAL=1 npm run check:record` skips R4 with a warning, and the `CI` variable always overrides that. A mistake that reached a commit stays visible in that history on purpose; the only way to clear it is to rewrite history, which needs Daksh. The check cannot tell a made-up line from a real one: only a recount from the export (R10) can. The weekly update can hit a refusal: a post that was Failed or Missed and was then re-sent with "Post it now" needs an `outcomeChanges` row (ref, from, to, a reason) in an incident entry first; the script says so.
