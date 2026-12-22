# Security exceptions (accepted dependency advisories)

CI runs `npm audit --omit=dev` through `scripts/audit-gate.mjs`. A **high** or **critical** advisory in a shipped dependency fails
the build. Sometimes an advisory has no fix yet, or does not apply to how Spectravo uses the package. Then, and only then, it may be
accepted **here**, with a reason and an **expiry date**. When the date passes, the build fails again until someone looks:
fix it, or renew the line with a new reason. The test `src/repo-safety/audit-exceptions.test.ts` checks the format of this file.

**Today there are no exceptions** (the audit reports 0 vulnerabilities in the shipped dependencies).

How to add one: append a row to the table. Columns: the advisory id (`GHSA-xxxx-xxxx-xxxx`, from the audit output),
the package, why it is acceptable for now (a real sentence: how Spectravo is or is not affected), and the expiry date
(`YYYY-MM-DD`, at most 90 days ahead).

| Advisory | Package | Why it is accepted for now | Expires |
|---|---|---|---|
