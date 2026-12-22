# GitHub settings checklist for Daksh (switch these on once; the code cannot do it for you)

**Why this file exists.** The repository is public. The strongest protection against a leaked secret is not in the code at
all: it is a handful of switches in the GitHub repository settings. I (the Builder) am not allowed to flip them and did
not. Each item says where it is, what it does, and how to see that it is on.

Status of every item today: **UNKNOWN until you look** (nobody has read the repository's settings). Tick the boxes as you go.
GitHub's own pages describe these features as free for public repositories; the wording of the menus changes now and then, so
if a name differs slightly, search the settings page for the words in bold.

## A. Must be on before more code lands (about 10 minutes)

- [ ] **A1. Secret scanning.** Repository, Settings, **Code security** (older layout: "Code security and analysis"),
  switch **Secret scanning** on.
  *What it does:* GitHub looks for known kinds of secret (tokens, keys) in everything pushed, and emails you.
- [ ] **A2. Push protection** (in the same place, under Secret scanning, **Push protection**) on.
  *What it does:* a push that contains a recognised secret is **refused before it lands**. Everything else in this
  checklist only notices after the fact. This is the single most useful switch.
- [ ] **A3. Push protection for yourself** (your account, not the repository): your profile picture, Settings,
  **Code security** (account level), **Push protection for yourself** on. *What it does:* the same protection on every
  repository you push to, including private ones and forks.
- [ ] **A4. Private vulnerability reporting** (repository, Settings, Code security, **Private vulnerability reporting**) on.
  *What it does:* gives researchers a private "Report a vulnerability" button. **Must be on before `SECURITY.md` is
  published**, or the link in it is dead. See section C.
- [ ] **A5. Dependabot alerts** and **Dependabot security updates** on (same page). *What it does:* GitHub tells you, and
  opens a pull request, when a dependency has a known vulnerability. (The weekly *version* updates are configured by
  `.github/dependabot.yml` in this repo; nothing to switch.)

## B. Recommended (about 10 more minutes)

- [ ] **B1. Actions permissions.** Settings, **Actions**, **General**:
  - **Workflow permissions: Read repository contents** (not "read and write"). Our workflows already ask for read only; this
    makes read the default for any workflow added later.
  - **Fork pull request workflows from outside collaborators: "Require approval for all outside collaborators"** (the
    strictest option offered). *What it does:* a stranger's pull request cannot run CI on your runner minutes until you click approve.
  - Make sure **"Send write tokens to workflows from fork pull requests"** and **"Send secrets and variables to workflows
    from fork pull requests"** are **off** (they are off by default). Our CI uses no secrets at all.
- [ ] **B2. A rule for `main`.** Settings, **Rules**, **Rulesets** (or Branches, "Branch protection rule"), target `main`:
  require a pull request before merging, require status checks to pass (the CI jobs `checks`, `fresh-db-migration`,
  `compose-smoke`, `gitleaks`, `audit` and `built-app`), block force pushes, block deletion.
  *What it does:* nothing, including a mistake of yours, lands on `main` without CI being green.
  *Note:* this changes how you merge (everything through a pull request). Your decision.
- [ ] **B3. Tell me when it is on.** Send the Orchestrator a line such as "A1-A5 on". The README's safety promises
  ("secret scanning with push protection") should only be written down after that.

## C. Before `SECURITY.md` is published (Q19: your decisions)

`docs/SECURITY.draft.md` is a **draft**; it is deliberately **not** at the repo root, so GitHub does not show it yet.
Decide: (1) the contact email, or "GitHub private reporting only"; (2) the response promises (draft says 7 days to
acknowledge, 90 days to a fix or a plan; change them if you cannot keep them); (3) the good-faith / safe-harbour sentence
(needs a lawyer's eye before it is promised). Then: switch on A4, move the file (`git mv docs/SECURITY.draft.md SECURITY.md`),
delete the DRAFT banner at the top, and link it from the README.

## D. Two small things the first scan found (please look)

The first full-history scan (all 80 commits, all branches) found **6 items, none a real secret as far as I can tell**; each is
listed with its reason in `.gitleaksignore`:
- a placeholder ntfy topic in the README (a documentation example);
- test fixtures in `src/lib/alerts.test.ts` (an invented ntfy topic, a truncated fake token, an invented secret string);
- the old public default database password `change-me` in an early `.env.example`.

**Please confirm the ntfy topic used in `src/lib/alerts.test.ts` (it looks like a personal one, `daksh-...`) is not the one you
really use for alerts.** If it is, change your ntfy topic (anyone who knows a topic can read it) and tell me; I will use an
obviously fake value in the test.

## E. If a real secret ever leaks (the order matters)

1. **Rotate first**: revoke the key, token or webhook at the service that issued it and create a new one. Anything that was
   public for even a minute must be treated as stolen. Rewriting git history does **not** un-leak it (forks and caches keep it).
2. Then remove it from the code, and only then (optionally) clean the history.
3. The CI **Secret scan** job stays red until the finding is gone from the history the scanner reads, or a human has written a
   reason for it in `.gitleaksignore`. A rotated, dead secret may be listed there (with that reason); a live one never.

## F. How to see the scan working (optional)

- The CI job **Secret scan** (Actions tab) runs on every push to every branch, on every pull request and every Monday.
- On your own machine: `git config core.hooksPath .githooks` turns on the pre-commit hook (needs `gitleaks` installed; the
  hook stops the commit and says so if it is missing). `git commit --no-verify` skips it; CI and push protection do not
  care about that.
