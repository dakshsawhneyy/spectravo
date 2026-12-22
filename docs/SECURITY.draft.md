<!--
DRAFT: NOT PUBLISHED. Do not move to the repo root until Daksh has decided Q19.

Open decisions (all Daksh's): the contact email (or "GitHub private reporting only"), the 7-day and 90-day promises,
and the good-faith / safe-harbour sentence (needs a lawyer's review). Private vulnerability reporting must be switched on
in the repository settings BEFORE this is published, or the first link below is dead.
To publish: git mv docs/SECURITY.draft.md SECURITY.md, delete this comment, fill the three gaps, link it from the README.
Text source: work/builder/m5-design.md section 17.7 (rev 2.2.2).
-->

# Security policy

Spectravo stores logins for people's social accounts, so we take security reports seriously.

## Reporting a vulnerability

Please do NOT open a public issue for a security problem.
Report it privately:

- Use GitHub's "Report a vulnerability" button on the Security tab of this repository (private advisory), or
- Email <SECURITY CONTACT, to be chosen by Daksh>.

Please include what you found, how to reproduce it, and which version or commit.
Never include real tokens or other people's data. If you found a real secret in the repository
or its history, tell us privately and we will rotate it.

## What to expect (best effort; this is a small project)

- We acknowledge your report within 7 days.
- We send a fix or a written plan within 90 days, and credit you if you want to be named.
- We do not run a paid bug bounty.

## How fixes are announced

Fixes are published as GitHub Security Advisories and in the release notes. Self-hosted installs send nothing
home, so you will only learn of a fix if you watch this repository's security alerts and `git pull` regularly.

## In scope

The code in this repository and the official install script and Docker setup.

## Out of scope

- Running Spectravo on the public internet without a reverse proxy, TLS and your own login protection
  (until the login has rate limiting, only localhost or an SSH tunnel is supported).
- Weaknesses in X, LinkedIn, Bluesky or other third-party services themselves.
- A fork or modified copy that we do not publish.
- Social engineering, physical access to your machine, or a lost ENCRYPTION_KEY.

## Good-faith research

[SAFE-HARBOUR SENTENCE: needs a lawyer's review before publishing; Daksh decides the wording.]

## Supported versions

The `main` branch (no tagged release exists yet). Once releases are tagged: the latest release and `main`.
