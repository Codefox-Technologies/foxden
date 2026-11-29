#!/usr/bin/env bash
# Bring a whole Corsac instance up on this machine with one command:
# Postgres, migrations, the app and the seal worker.
#
#   bash scripts/up.sh                 # http://localhost:3000
#   APP_PORT=3300 bash scripts/up.sh   # http://localhost:3300
#   APP_SECRET=… bash scripts/up.sh    # reuse an existing instance's secret
#
# Unlike scripts/smoke.sh this uses the DEFAULT compose project and leaves the
# stack RUNNING, so `docker compose logs -f app`, `docker compose stop worker`
# and `docker compose down` all work afterwards from this directory.
#
# The worker stays its own service on purpose. Folding it into the app process
# would put a batch PDF seal's memory next to the interactive signing ceremony,
# and would remove `docker compose stop worker` — the first step of the
# seal-key compromise procedure.
set -euo pipefail
cd "$(dirname "$0")/.."

APP_PORT="${APP_PORT:-3000}"
export APP_PORT
BASE_URL="http://localhost:${APP_PORT}"
export BASE_URL

# compose.yaml hard-fails on an unset APP_SECRET with no guidance. Generate one
# and PRINT it: sessions are signed with it, so a second `up.sh` with a fresh
# secret logs everybody out. Pass it back in to keep an instance's sessions.
GENERATED_SECRET=""
if [ -z "${APP_SECRET:-}" ]; then
  APP_SECRET="$(head -c 32 /dev/urandom | base64 | head -c 32)"
  GENERATED_SECRET=1
fi
export APP_SECRET

# packages/shared and packages/brand are committed SYMLINKS out of this
# directory. Docker archives a symlink verbatim, so one pointing outside the
# build context lands in the image DANGLING and `next build` cannot resolve
# @codefox/shared/* or the brand font files. Materialize real copies for the
# build (the dereference `rsync -aL` performs on the box in corsac-deploy.yml),
# and put the links back as soon as the build is done — same treatment
# scripts/smoke.sh applies, which is why a bare `docker compose up --build`
# in this directory does not work.
MATERIALIZED=""
restore_links() {
  local name
  for name in $MATERIALIZED; do
    rm -rf "packages/$name"
    ln -s "../../../packages/$name" "packages/$name"
  done
  MATERIALIZED=""
}
trap restore_links EXIT INT TERM
for name in shared brand; do
  if [ -L "packages/$name" ]; then
    rm "packages/$name"
    mkdir -p "packages/$name"
    rsync -a --exclude node_modules "../../packages/$name/" "packages/$name/"
    MATERIALIZED="$MATERIALIZED $name"
  fi
done

# compose.yaml pins BASE_URL to port 3000 literally, so at any other APP_PORT
# every emailed signing link and every verify QR would point at a port nothing
# is listening on. Overlay the real one rather than editing compose.yaml, which
# the deploy workflow also reads.
OVERLAY="$(mktemp -t corsac-up-XXXXXX).yaml"
cat >"$OVERLAY" <<YAML
services:
  app:
    environment:
      BASE_URL: ${BASE_URL}
  worker:
    environment:
      BASE_URL: ${BASE_URL}
YAML

docker compose -f compose.yaml -f "$OVERLAY" up -d --build
rm -f "$OVERLAY"
restore_links

for _ in $(seq 1 90); do
  curl -fsS "$BASE_URL/api/healthz" >/dev/null 2>&1 && break
  sleep 2
done
HEALTH="$(curl -fsS "$BASE_URL/api/healthz" || true)"
case "$HEALTH" in
  *'"ok":true'*) ;;
  *)
    echo "healthz never came up: ${HEALTH:-no response}"
    echo "logs:  docker compose logs app migrate"
    exit 1
    ;;
esac

cat <<EOF

  Corsac Sign is up — $BASE_URL

    $BASE_URL/setup       create the first admin (first boot only)
    $BASE_URL/documents   the estate
    $BASE_URL/settings    policy, API keys, members, sweeps

$(if [ -n "$GENERATED_SECRET" ]; then cat <<SECRET
  Generated APP_SECRET=$APP_SECRET
  Sessions are signed with it. Re-run with APP_SECRET set to this value, or
  everyone signed in is signed out.

SECRET
fi)  Email delivery is off (EMAIL_BACKEND=none) and timestamping is disabled,
  so signing links are read from the document page rather than an inbox.
  Set both up before pointing this at anything real.

    docker compose logs -f app
    docker compose stop worker
    docker compose down          # keeps the volumes
    docker compose down -v       # deletes the database and every stored file

EOF
