#!/usr/bin/env bash
# Try Foxden locally: Fennec, Corsac, Pampas, Culpeo, Arctic, Library and Cape with demo data, one
# command, and Admin's `foxden` MCP gateway, so one agent connection reaches all seven.
#
#   scripts/demo.sh up       build (first run takes a while), start, seed, print the sign-in
#   scripts/demo.sh down     stop; the demo data stays for the next `up`
#   scripts/demo.sh reset    stop and delete the demo data, then start fresh
#   scripts/demo.sh status   show what is running
#
# Needs Docker with Compose v2. No keys, no domain, no Google OAuth. See "Try it" in README.md.
#
# Each app has a name of its own under foxden.localhost. A browser takes such a name to this computer by itself, so no
# hosts file is changed. The apps are linked to each other, as `foxden init` links them on a server.
#
# A demo first started before that (its company was org_larkmoor in Admin) cannot be carried over: `up` says so and
# changes nothing, and `reset` starts it afresh.
#
# A second demo beside the first: DEMO_PROJECT names its containers, volumes and images (default
# foxden-demo), and DEMO_PORT_OFFSET moves all nine ports (3110 to 3118) up by that much, so
#   DEMO_PROJECT=foxden-demo-2 DEMO_PORT_OFFSET=100 scripts/demo.sh up
# runs one on 3210 to 3218 that shares nothing with the first. Any one DEMO_*_PORT still wins.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/demo"
CTX="$DEMO/.ctx"
DEMO_PROJECT="${DEMO_PROJECT:-foxden-demo}"
DEMO_PORT_OFFSET="${DEMO_PORT_OFFSET:-0}"
[[ "$DEMO_PORT_OFFSET" =~ ^[0-9]+$ ]] || { echo "DEMO_PORT_OFFSET must be a whole number." >&2; exit 2; }
port() { echo $(($1 + DEMO_PORT_OFFSET)); }
export DEMO_FENNEC_PORT="${DEMO_FENNEC_PORT:-$(port 3110)}"
export DEMO_CORSAC_PORT="${DEMO_CORSAC_PORT:-$(port 3111)}"
export DEMO_PAMPAS_PORT="${DEMO_PAMPAS_PORT:-$(port 3112)}"
export DEMO_CULPEO_PORT="${DEMO_CULPEO_PORT:-$(port 3113)}"
export DEMO_ARCTIC_PORT="${DEMO_ARCTIC_PORT:-$(port 3114)}"
export DEMO_ADMIN_PORT="${DEMO_ADMIN_PORT:-$(port 3115)}"
export DEMO_LIBRARY_PORT="${DEMO_LIBRARY_PORT:-$(port 3116)}"
export DEMO_LIBRARY_COLLAB_PORT="${DEMO_LIBRARY_COLLAB_PORT:-$(port 3117)}"
export DEMO_CAPE_PORT="${DEMO_CAPE_PORT:-$(port 3118)}"
# Published, like the demo password: the gateway key of this local throwaway den and nothing else.
export DEMO_GATEWAY_KEY="cfs_foxden-demo-key-not-for-real-use"
# The same for the demo person's Corsac API key, which the seed reads Larkmoor's paper with.
export DEMO_CORSAC_API_KEY="csk_foxden-demo-key-not-for-real-use"
# And for the console's sign-in link: single use, armed again on every start.
export DEMO_CONSOLE_TOKEN="foxden-demo-console-link-not-for-real-use"

dc() { docker compose -p "$DEMO_PROJECT" -f "$DEMO/compose.yml" "$@"; }

need_docker() {
  command -v docker >/dev/null 2>&1 || { echo "Docker is not installed." >&2; exit 1; }
  docker compose version >/dev/null 2>&1 || { echo "Docker Compose v2 is required." >&2; exit 1; }
  docker info >/dev/null 2>&1 || { echo "The Docker daemon is not running." >&2; exit 1; }
}

# Fennec, Corsac, Pampas, Arctic, Library, Cape and Admin reach packages/shared and packages/brand through in-repo
# symlinks, which Docker's COPY does not follow. Copy each product with the links
# resolved, the same thing their deploy workflows do, and build from the copy.
materialize() {
  local product dir
  rm -rf "$CTX"
  mkdir -p "$CTX"
  for pair in crm:crm corsac:corsac pampas:pampas arctic:arctic library:library cape:cape admin:admin; do
    product="${pair%%:*}"; dir="${pair##*:}"
    mkdir -p "$CTX/$dir"
    tar -C "$ROOT/products/$product" -h \
      --exclude=./node_modules --exclude=./.next --exclude='./packages/*/node_modules' \
      --exclude=./e2e --exclude=./.git -cf - . | tar -C "$CTX/$dir" -xf -
  done
}

# A demo from before the apps had names of their own keeps the old ones in its data, and its company under an id that
# Arctic and Library do not know.
refuse_old_demo() {
  dc up -d --wait db >/dev/null
  if [ "$(dc exec -T db psql -qtA -U demo -d admin -c "SELECT 1 FROM orgs WHERE id = 'org_larkmoor'" 2>/dev/null)" = 1 ]; then
    echo "This demo was made by an earlier version and its data does not fit this one. Start it afresh (this deletes the demo data): scripts/demo.sh reset" >&2
    exit 1
  fi
}

# Keep the story dated relative to today: demo/reanchor.sql moves every date forward by the days since
# the demo was seeded (or, the first time, records the day). Before the apps start, so nothing is
# writing while it runs.
reanchor() {
  local db
  dc up -d --wait db >/dev/null
  # demo/initdb.sql runs only on a fresh volume: a demo started before a product joined it has no
  # database for that product yet.
  for db in fennec corsac pampas culpeo arctic admin library cape; do
    printf "SELECT 'CREATE DATABASE %s' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '%s')\\gexec\n" "$db" "$db" |
      dc exec -T db psql -q -v ON_ERROR_STOP=1 -U demo -d postgres
  done
  for db in fennec pampas culpeo arctic library cape; do
    dc exec -T db psql -q -v ON_ERROR_STOP=1 -U demo -d "$db" -f /demo/reanchor.sql
  done
}

wait_for() {
  local name="$1" url="$2" service="${3:-${1,,}}" i
  for i in $(seq 1 120); do
    if curl -fsS -o /dev/null "$url" 2>/dev/null; then echo "  ready  $name"; return 0; fi
    sleep 3
  done
  echo "  $name did not become ready. Logs: docker logs ${DEMO_PROJECT}-${service}-1" >&2
  return 1
}

banner() {
  cat <<BANNER

Foxden demo is running. Sign in once, in Admin, by opening this link (single use; each start arms it
again):

    http://admin.foxden.localhost:${DEMO_ADMIN_PORT}/api/auth/email/callback?token=${DEMO_CONSOLE_TOKEN}

Then open any app. Admin's sign-in carries you in, or its "Continue with Larkmoor Supply Co." button does:

  Fennec  (CRM)         http://crm.foxden.localhost:${DEMO_FENNEC_PORT}/login
  Corsac  (signatures)  http://sign.foxden.localhost:${DEMO_CORSAC_PORT}/login
  Pampas  (forms)       http://forms.foxden.localhost:${DEMO_PAMPAS_PORT}/login
  Culpeo  (inbox)       http://support.foxden.localhost:${DEMO_CULPEO_PORT}/login
  Arctic  (meetings)    http://meet.foxden.localhost:${DEMO_ARCTIC_PORT}/signin
  Library (docs)        http://library.foxden.localhost:${DEMO_LIBRARY_PORT}/login
  Cape    (calls)       http://calls.foxden.localhost:${DEMO_CAPE_PORT}/login

An app that also offers a password (Fennec, and Culpeo under "Sign in with a password") takes:

    email     demo@example.com
    password  foxden-demo-2026

Connect your agent to all seven through Admin's foxden gateway. The key is an agent's own, named
"Your agent" (a member in each app, never an admin), so what it does is recorded under that name:

    claude mcp add foxden-demo -s user --transport http \\
      http://localhost:${DEMO_ADMIN_PORT}/api/suite/mcp \\
      --header "Authorization: Bearer ${DEMO_GATEWAY_KEY}"

AI is off (no key). Email, Slack and WhatsApp are off. Cape has no phone account: its calls are a
seeded week, and it places and takes none.
Arctic's notetaker is simulated: it joins no real meeting.
Everything is fictional. Stop with: scripts/demo.sh down   Start over with: scripts/demo.sh reset
BANNER
}

cmd="${1:-}"
case "$cmd" in
  up)
    need_docker
    refuse_old_demo
    materialize
    reanchor
    dc up -d --build
    echo "Waiting for the apps (migrations and demo data run first)..."
    wait_for Fennec "http://localhost:${DEMO_FENNEC_PORT}/api/health" suite
    wait_for Corsac "http://localhost:${DEMO_CORSAC_PORT}/api/healthz" suite
    wait_for Pampas "http://localhost:${DEMO_PAMPAS_PORT}/api/healthz" suite
    wait_for Culpeo "http://localhost:${DEMO_CULPEO_PORT}/api/healthz" suite
    wait_for Arctic "http://localhost:${DEMO_ARCTIC_PORT}/api/health" arctic
    wait_for Library "http://localhost:${DEMO_LIBRARY_PORT}/api/health" suite
    wait_for Cape "http://localhost:${DEMO_CAPE_PORT}/api/healthz" suite
    wait_for "Admin gateway" "http://localhost:${DEMO_ADMIN_PORT}/api/health" suite
    banner
    ;;
  down)
    need_docker
    dc down
    ;;
  reset)
    need_docker
    dc down -v
    exec "$0" up
    ;;
  status)
    need_docker
    dc ps
    ;;
  *)
    echo "usage: scripts/demo.sh up|down|reset|status" >&2
    exit 2
    ;;
esac
