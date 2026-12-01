#!/usr/bin/env bash
# Smoke test for a RUNNING compose stack (docker compose up -d --build --wait).
# Used by CI, and you can run it yourself:  bash scripts/smoke.sh
#
# It proves the whole chain on a clean machine:
#   1. /api/health says { ok: true, db: "up" }
#   2. web -> queue -> worker -> database works (the "hello" job writes a row)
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

echo "2/2 hello job (web -> queue -> worker -> database)"
queued="$(curl -s --max-time 10 -X POST "$BASE_URL/api/hello")"
echo "    queued: $queued"
echo "$queued" | grep -q '"queued":true' || { echo "    FAILED: job was not queued" >&2; exit 1; }
# The exact message we just sent, so we do not mistake an older row for ours.
message="$(echo "$queued" | sed -n 's/.*"message":"\([^"]*\)".*/\1/p')"

for i in $(seq 1 30); do
  rows="$(curl -s --max-time 5 "$BASE_URL/api/hello" || true)"
  if echo "$rows" | grep -q "\"message\":\"$message\""; then
    echo "    OK: worker wrote a row: $rows"
    echo "smoke test passed"
    exit 0
  fi
  sleep 1
done

echo "    FAILED: no hello_log row appeared within 30s. Is the worker running?" >&2
exit 1
