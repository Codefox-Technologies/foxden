#!/usr/bin/env bash
# Clean-machine smoke test: compose up from nothing, healthz proves the DB
# is reachable and migrations applied, dev-seed publishes the contact form
# through the committed seed script (no dashboard needed yet), a public
# draft -> submit round trip proves the respondent-facing API, the seeded
# email_notify destination's delivery.run job draining (jobsDead=0) proves
# the migrate -> app -> outbox -> worker cycle, and the CSV export CLI
# reading the submitted row back out of storage proves the response landed.
# Prints SMOKE OK on success. On failure the stack is left running for
# inspection.
set -euo pipefail
cd "$(dirname "$0")/.."

# Isolated compose project: a dev `docker compose up` in this directory is
# never touched by the smoke run's `down -v`.
compose() { docker compose -p pampas-smoke "$@"; }

# packages/shared and packages/brand are committed SYMLINKS out of this
# directory (tsconfig paths point through the first; app/globals.css imports
# `../packages/brand/dist/core.css` through the second). Docker archives a
# symlink verbatim, so one that escapes the build context lands in the image
# DANGLING — `next build` then cannot resolve @codefox/shared/*, or fails the
# PostCSS pass with "Can't resolve '../packages/brand/dist/core.css'".
# Materialize real copies for the build — the same dereference `rsync -aL`
# performs on the box on deploy — and put the links back on the way out. A
# bare `docker compose -f compose.yaml up --build` in this directory needs the
# same treatment. EVERY symlink under packages/ belongs in the loop below:
# brand and doc-reader-rs were each added without one and took the smoke test red on main.
MATERIALIZED=""
restore_links() {
  local name
  for name in $MATERIALIZED; do
    rm -rf "packages/$name"
    ln -s "../../../packages/$name" "packages/$name"
  done
  MATERIALIZED=""
}
trap restore_links EXIT
for name in shared brand doc-reader-rs; do
  if [ -L "packages/$name" ]; then
    rm "packages/$name"
    mkdir -p "packages/$name"
    rsync -a --exclude node_modules "../../packages/$name/" "packages/$name/"
    MATERIALIZED="$MATERIALIZED $name"
  fi
done

# Host port for the app: honor APP_PORT, else first free of 3000/3100/3200/3300.
if [ -z "${APP_PORT:-}" ]; then
  for p in 3000 3100 3200 3300; do
    if ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then APP_PORT="$p"; break; fi
  done
fi
[ -n "${APP_PORT:-}" ] || { echo "no free host port for the app"; exit 1; }
export APP_PORT
BASE="http://localhost:${APP_PORT}"

export APP_SECRET="$(head -c 32 /dev/urandom | base64 | head -c 32)"
compose down -v 2>/dev/null || true
compose up -d --build
# Polled every half second, within the same two minutes.
for i in $(seq 1 240); do
  curl -fsS "$BASE/api/healthz" && break || sleep 0.5
done
echo
HEALTH=$(curl -fsS "$BASE/api/healthz")
echo "$HEALTH" | grep -q '"ok":true' || { echo "healthz failed: $HEALTH"; exit 1; }

# Publish `contact` (+ `contact-test`) and seed its email_notify destination —
# the seed service has profiles:[seed], so `run` needs the flag to see it.
compose --profile seed run --rm seed

DEF=$(curl -fsS "$BASE/api/public/forms/contact")
echo "$DEF" | grep -q '"key":"contact"' || { echo "form not published: $DEF"; exit 1; }

DRAFT=$(curl -fsS -X POST -H 'content-type: application/json' -H "origin: $BASE" -d '{"hidden":{"source":"smoke"}}' "$BASE/api/public/forms/contact/drafts")
TOKEN=$(echo "$DRAFT" | sed -n 's/.*"resumeToken":"\([^"]*\)".*/\1/p')
[ -n "$TOKEN" ] || { echo "no draft: $DRAFT"; exit 1; }

# Anti-spam fill-time signal (spec §9): a submit under 3s after the draft is
# flagged and its delivery withheld — which would silently void the drain
# proof below. Wait out the minimum fill time so this stays a clean submit.
sleep 3

SUBMIT=$(curl -fsS -X POST -H 'content-type: application/json' -H "origin: $BASE" -d '{"answers":{"name":"Smoke Test","email":"smoke@example.com","reason":"build","message":"compose smoke"}}' "$BASE/api/public/drafts/$TOKEN/submit")
echo "$SUBMIT" | grep -q '"rightsToken"' || { echo "submit failed: $SUBMIT"; exit 1; }

# The seeded email_notify destination produces one delivery.run job on
# submit; wait for the worker to drain it (jobs -> 0) with jobsDead=0.
# EMAIL_BACKEND=none suppresses the actual send but the job still runs to
# completion (see lib/email/transport.ts's "none" backend).
DRAINED=""
# Polled every half second, within the same minute.
for i in $(seq 1 120); do
  HEALTH=$(curl -fsS "$BASE/api/healthz")
  PENDING=$(echo "$HEALTH" | sed -n 's/.*"jobs":\([0-9]*\).*/\1/p')
  DEAD=$(echo "$HEALTH" | sed -n 's/.*"jobsDead":\([0-9]*\).*/\1/p')
  # A failed/dead delivery job leaves pending+running at 0 — that is a
  # broken worker, not a drain. Fail loudly instead of printing a false
  # SMOKE OK.
  [ "$DEAD" = "0" ] || { echo "delivery job failed or died (jobsDead=${DEAD:-missing}): $HEALTH"; exit 1; }
  [ "$PENDING" = "0" ] && { DRAINED=1; break; }
  sleep 0.5
done
[ -n "$DRAINED" ] || { echo "worker never drained the delivery job"; exit 1; }

# CSV export CLI, run inside the already-built app container: proves the
# submitted response round-trips through storage back out as a row.
compose exec -T app npm run export-csv -- contact /tmp/contact.csv
compose exec -T app sh -c 'grep -c "Smoke Test" /tmp/contact.csv' | grep -q 1 || { echo "export missing the row"; exit 1; }

echo "SMOKE OK"
compose down -v
