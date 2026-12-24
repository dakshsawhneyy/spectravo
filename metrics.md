# Metrics

"Light is a feature with a budget": app + Postgres only, target under 512 MB RAM, image size measured every release.
CI prints the same numbers for every run (see the job summary of `compose-smoke`).

## M1 skeleton (1 Dec 2026)

Measured on Daksh's Windows 11 PC, Docker 29 + Compose v2.40 inside WSL Ubuntu (7.6 GiB RAM given to WSL).
Idle stack, about 30 seconds after start, after one hello job.

| What | Value |
|---|---|
| Image `spectravo:local` (web + worker + migrate share it) | 271 MB on disk (`docker images`) |
| RAM, web | 45 MiB |
| RAM, worker | 21 MiB |
| RAM, postgres | 52 MiB |
| RAM, total | about 118 MiB (budget: 512 MiB) |
| Cold build, no cache (`docker compose build --no-cache`) | 36 s |
| Fresh start, empty database (`docker compose up -d --wait`, image already built) | 13 s |

Notes:
- The image size includes the `node:22-alpine` base image. The Spectravo layers on top are about 27 MB (website 22.9 MB, worker + migrate bundles 3.6 MB, static files and SQL under 1 MB), from `docker history`.
- `postgres:17-alpine` is a separate image (424 MB on disk as shown by `docker images`) and is not part of the 271 MB.
- These are one machine, one run, an empty database. They show the shape, not a benchmark. Comparison with Postiz: its self-host compose file listed 9 services on 30 Nov 2026 (research note `postiz-teardown.md`, quoted, not re-checked). Its image size is NOT measured by us; a Reddit user reported 4.4 GB in July 2025, which is not a current figure.
