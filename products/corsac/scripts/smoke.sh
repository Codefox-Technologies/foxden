#!/usr/bin/env bash
# Clean-machine smoke test (den Contract 3 proof, spec §12.10): compose up
# from nothing, healthz proves migrations + first-boot seal certificate, a
# smoke email job drained by the worker proves the full
# migrate → app → outbox → worker cycle, and a seeded voided document
# sealed by the worker (healthz "artifacts" ≥ 1) proves the seal pipeline.
# Prints SMOKE OK on success. On failure the stack is left running for
# inspection.
set -euo pipefail
cd "$(dirname "$0")/.."

# Isolated compose project: a dev `docker compose up` in this directory is
# never touched by the smoke run's `down -v`.
compose() { docker compose -p corsac-smoke "$@"; }

# packages/shared and packages/brand are committed SYMLINKS out of this
# directory (tsconfig paths and next/font/local point through them). Docker
# archives a symlink verbatim, so one that escapes the build context lands in
# the image DANGLING and `next build` cannot resolve @codefox/shared/* or the
# brand font files. Materialize real copies for the build — the same
# dereference `rsync -aL` performs on the box in corsac-deploy.yml — and put
# the links back on the way out. A bare `docker compose -f compose.yaml up
# --build` in this directory needs the same treatment.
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
for name in shared brand; do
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
# Opens the dev-only enqueue-smoke-job route below; compose.yaml passes it through and nothing in production sets it.
export E2E_BACKSTAGE=1
compose down -v 2>/dev/null || true
compose up -d --build
for i in $(seq 1 60); do
  curl -fsS "$BASE/api/healthz" && break || sleep 2
done
echo
HEALTH=$(curl -fsS "$BASE/api/healthz")
echo "$HEALTH" | grep -q '"ok":true' || { echo "healthz failed: $HEALTH"; exit 1; }
echo "$HEALTH" | grep -q '"sealCert":true' || { echo "no seal cert: $HEALTH"; exit 1; }
# job cycle: enqueue a test email job via a dev-only endpoint, wait for the worker to drain it
curl -fsS -X POST "$BASE/api/healthz/enqueue-smoke-job"
echo
DRAINED=""
for i in $(seq 1 30); do
  HEALTH=$(curl -fsS "$BASE/api/healthz")
  PENDING=$(echo "$HEALTH" | sed -n 's/.*"jobs":\([0-9]*\).*/\1/p')
  DEAD=$(echo "$HEALTH" | sed -n 's/.*"jobsDead":\([0-9]*\).*/\1/p')
  FAILED=$(echo "$HEALTH" | sed -n 's/.*"jobsFailed":\([0-9]*\).*/\1/p')
  # A failed OR dead smoke job leaves pending+running at 0 — that is a broken
  # worker, not a drain. Fail loudly instead of printing a false SMOKE OK.
  # Both counters, because healthz now splits them: `failed` is the ordinary
  # mid-backoff state and is deliberately NOT alertable in production, but on
  # a clean-machine smoke run there is nothing to back off from, so a single
  # failed attempt is already the answer.
  [ "$DEAD" = "0" ] && [ "$FAILED" = "0" ] || { echo "smoke job failed or died (jobsDead=${DEAD:-missing} jobsFailed=${FAILED:-missing}): $HEALTH"; exit 1; }
  [ "$PENDING" = "0" ] && { DRAINED=1; break; }
  sleep 2
done
[ -n "$DRAINED" ] || { echo "worker never drained the job"; exit 1; }

# seal cycle (spec §12.10 send → email → seal): dev-seed — the committed
# seed script, run in the already-built app image against the same stack —
# sends + voids a document through the real services; the void enqueues
# seal.terminal, and the worker committing artifact revision 1 flips
# healthz "artifacts" past zero. TSA_ENABLED=false in compose.yaml keeps
# the pipeline off external timestamp authorities.
compose run --rm --no-deps -T app npx tsx scripts/dev-seed.ts
for i in $(seq 1 30); do
  HEALTH=$(curl -fsS "$BASE/api/healthz")
  ARTIFACTS=$(echo "$HEALTH" | sed -n 's/.*"artifacts":\([0-9]*\).*/\1/p')
  DEAD=$(echo "$HEALTH" | sed -n 's/.*"jobsDead":\([0-9]*\).*/\1/p')
  FAILED=$(echo "$HEALTH" | sed -n 's/.*"jobsFailed":\([0-9]*\).*/\1/p')
  [ "$DEAD" = "0" ] && [ "$FAILED" = "0" ] || { echo "seal job failed or died (jobsDead=${DEAD:-missing} jobsFailed=${FAILED:-missing}): $HEALTH"; exit 1; }
  [ "${ARTIFACTS:-0}" -ge 1 ] && { echo "SMOKE OK"; compose down -v; exit 0; }
  sleep 2
done
echo "worker never sealed the seeded void"; exit 1
