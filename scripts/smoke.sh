#!/usr/bin/env bash
# Smoke test for a RUNNING compose stack (docker compose up -d --build --wait).
# Used by CI, and you can run it yourself:  bash scripts/smoke.sh
#
# It proves the stack is up on a clean machine:
#   1. /api/health says { ok: true, db: "up" }
#   2. the worker container is healthy (its own healthcheck: it checks the database and writes its heartbeat file)
# (The old step 2 used a route that anybody could call, with no sign-in. S-184 removed that route: a smoke test must not
#  need a way in that the app does not offer to everybody else.)
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"

echo "1/2 health check ($BASE_URL/api/health)"
for i in $(seq 1 30); do
  body="$(curl -s --max-time 5 "$BASE_URL/api/health" || true)"
  if echo "$body" | grep -q '"ok":true' && echo "$body" | grep -q '"db":"up"'; then
    echo "    OK: $body"
    break
  fi
  if [ "$i" = 30 ]; then
    echo "    FAILED: last answer was: ${body:-<nothing>}" >&2
    exit 1
  fi
  sleep 2
done

echo "2/2 worker is healthy (docker compose ps worker)"
state=""
for i in $(seq 1 30); do
  state="$(docker compose ps worker --format '{{.Health}}' 2>/dev/null || true)"
  if [ "$state" = "healthy" ]; then
    echo "    OK: worker is healthy"
    echo "smoke test passed"
    exit 0
  fi
  sleep 2
done

echo "    FAILED: the worker is not healthy (last state: ${state:-<none>}). Try: docker compose ps; docker compose logs worker" >&2
exit 1
