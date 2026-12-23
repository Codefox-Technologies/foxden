#!/usr/bin/env bash
# suite-e2e.sh: proves, against a real Docker Compose, that a product can move into the suite project and back
# without losing its data, its container name or its DNS name, and that one product updates without touching another.
#
# Two fake products (alpha, beta) whose services collide by name (app, worker, db, volume data) run alone first.
# Each is rendered by `docker compose config --no-interpolate --no-normalize --format json` into src/stack/suite.ts's
# renderProduct (via render-model.ts), joined to one root project (rootCompose, suiteEnv), updated alone, and left.
# NEEDS Docker with Compose v2.24+ (`!reset`, `include`) and bun (with tools/foxden's node_modules installed).
# Never run on a developer Mac (house rule): CI runs it on Linux. Everything it makes is named sx<pid>* and removed on exit.
set -euo pipefail

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "suite-e2e: docker with the compose plugin is required; this test runs on the Linux CI box only." >&2
  exit 2
fi
command -v bun >/dev/null 2>&1 || { echo "suite-e2e: bun is required." >&2; exit 2; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HARNESS="$HERE/render-model.ts"
IMG=busybox
TAG_A=1.36
TAG_B=1.36-uclibc
P="sx$$"
W="$(mktemp -d)"
ROOT="$W/root"
N=0
unset COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PROJECT_NAME

cleanup() {
  local rc=$? c
  set +e
  for c in $(docker ps -aq --filter "name=^${P}-"); do docker rm -f -v "$c" >/dev/null 2>&1; done
  docker volume ls -q | grep -E "^${P}-" | xargs -r docker volume rm -f >/dev/null 2>&1
  docker network ls --format '{{.Name}}' | grep -E "^${P}-" | xargs -r docker network rm >/dev/null 2>&1
  rm -rf "$W"
  exit "$rc"
}
trap cleanup EXIT

pass() { N=$((N + 1)); echo "PASS $*"; }
die() { echo "FAIL: $*" >&2; exit 1; }
eq() { [ "$2" = "$3" ] || die "$1: got '$2', wanted '$3'"; pass "$1"; }

own() { local n=$1; shift; docker compose -p "$P-$n" --project-directory "$W/$n" -f "$W/$n/compose.yml" -f "$W/$n/overlay.yml" "$@"; }
suite() { docker compose -p "$P-suite" --project-directory "$ROOT" -f "$ROOT/compose.yml" "$@"; }
cid() { docker inspect -f '{{.Id}}' "$1"; }
label() { docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$1"; }
wait_healthy() {
  local c=$1
  for _ in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$c" 2>/dev/null)" = healthy ] && return 0
    sleep 1
  done
  die "$c never became healthy"
}
set_tag() { { grep -v "^$1=" "$ROOT/.env" || true; echo "$1=$2"; } >"$ROOT/.env.new" && mv "$ROOT/.env.new" "$ROOT/.env"; }
ids() { cid "$P-$1-app-1"; cid "$P-$1-worker-1"; }

SECRET="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"

# 1. Two products whose service and volume names collide.
mkproduct() {
  local n=$1 dir="$W/$1"
  mkdir -p "$dir"
  cat >"$dir/compose.yml" <<'YML'
services:
  app:
    image: busybox:${TAG:-1.36}
    command: ["sh", "-c", "touch /data/ok; while true; do sleep 1; done"]
    healthcheck:
      test: ["CMD", "test", "-f", "/data/ok"]
      interval: 1s
      retries: 30
    volumes: ["data:/data"]
    depends_on: [worker]
    environment:
      SECRET_THING: ${SECRET_THING:?}
  worker:
    image: busybox:${TAG:-1.36}
    command: ["sh", "-c", "while true; do sleep 1; done"]
    networks: [default, render]
    volumes: ["data:/data"]
  db:
    image: busybox:1.36
    profiles: [own-db]
    command: ["sleep", "3600"]
networks:
  render:
    internal: true
volumes:
  data:
YML
  printf 'TAG=%s\nSECRET_THING=%s\nCOMPOSE_PROFILES=\n' "$TAG_A" "$SECRET" >"$dir/.env"
}
mkproduct alpha
mkproduct beta
printf 'services:\n  app:\n    depends_on: !reset []\n' >"$W/alpha/overlay.yml"
printf 'services:\n  app:\n    labels: {sx.overlay: "beta"}\n' >"$W/beta/overlay.yml"

# 2. Each alone, healthy, with a marker in its data volume.
for n in alpha beta; do
  own "$n" up -d
  wait_healthy "$P-$n-app-1"
  docker exec "$P-$n-app-1" sh -c "echo marker-$n >/data/marker"
  eq "$n alone: marker written" "$(docker exec "$P-$n-app-1" cat /data/marker)" "marker-$n"
  eq "$n alone: db profile not started" "$(docker ps -aq --filter "name=^${P}-$n-db" | wc -l | tr -d ' ')" 0
done
BETA0="$(ids beta)"

# 3. Render with the real compose config, then write the root file and .env with the real generators.
mkdir -p "$ROOT/products"
for n in alpha beta; do
  own "$n" config --no-interpolate --no-normalize --format json \
    | bun "$HARNESS" render "$n" "$P-$n" "" "$SECRET" >"$ROOT/products/$n.yml" 2>"$W/$n.services"
  eq "$n rendered services" "$(tail -1 "$W/$n.services")" "$n-app $n-worker"
  ! grep -qF "$SECRET" "$ROOT/products/$n.yml" || die "$n rendered file carries its secret"
  pass "$n rendered file has no secret"
  grep -qF "container_name: $P-$n-app-1" "$ROOT/products/$n.yml" || die "$n container_name not pinned"
  pass "$n container_name pinned"
done
bun "$HARNESS" root "alpha:$W/alpha" "beta:$W/beta" >"$ROOT/compose.yml"
bun "$HARNESS" env >"$ROOT/.env"
printf 'ALPHA_TAG=%s\nBETA_TAG=%s\n' "$TAG_A" "$TAG_A" >>"$ROOT/.env"

# 4. The root file is valid and lists exactly the rendered services.
suite config -q || die "suite config -q failed"
pass "suite config is valid"
eq "suite services" "$(suite config --services | sort | tr '\n' ' ')" "alpha-app alpha-worker beta-app beta-worker "

# 5. Join alpha: same container name, same volume, old DNS name, beta untouched.
own alpha rm --stop --force app worker
suite up -d alpha-app alpha-worker
wait_healthy "$P-alpha-app-1"
eq "alpha joined: project label" "$(label "$P-alpha-app-1")" "$P-suite"
eq "alpha joined: marker survived" "$(docker exec "$P-alpha-app-1" cat /data/marker)" marker-alpha
docker exec "$P-alpha-worker-1" nslookup app >/dev/null 2>&1 || die "alpha worker cannot resolve 'app'"
pass "alpha joined: old DNS name resolves"
eq "alpha joined: beta untouched" "$(ids beta)" "$BETA0"
eq "alpha joined: beta still under its own project" "$(label "$P-beta-app-1")" "$P-beta"

# 6. Join beta.
own beta rm --stop --force app worker
suite up -d beta-app beta-worker
wait_healthy "$P-beta-app-1"
eq "beta joined: project label" "$(label "$P-beta-app-1")" "$P-suite"
eq "beta joined: marker survived" "$(docker exec "$P-beta-app-1" cat /data/marker)" marker-beta
BETA1="$(ids beta)"

# 7. Update alpha alone, then roll it back: beta's containers are never recreated.
ALPHA_IMG0="$(docker inspect -f '{{.Image}}' "$P-alpha-app-1")"
set_tag ALPHA_TAG "$TAG_B"
suite up -d alpha-app alpha-worker
wait_healthy "$P-alpha-app-1"
eq "alpha updated: image tag" "$(docker inspect -f '{{.Config.Image}}' "$P-alpha-app-1")" "$IMG:$TAG_B"
[ "$(docker inspect -f '{{.Image}}' "$P-alpha-app-1")" != "$ALPHA_IMG0" ] || die "alpha image id did not change"
pass "alpha updated: image id changed"
eq "alpha updated: marker survived" "$(docker exec "$P-alpha-app-1" cat /data/marker)" marker-alpha
eq "alpha updated: beta untouched" "$(ids beta)" "$BETA1"
set_tag ALPHA_TAG "$TAG_A"
suite up -d alpha-app alpha-worker
wait_healthy "$P-alpha-app-1"
eq "alpha rolled back: image tag" "$(docker inspect -f '{{.Config.Image}}' "$P-alpha-app-1")" "$IMG:$TAG_A"
eq "alpha rolled back: beta untouched" "$(ids beta)" "$BETA1"

# 8. Leave: back to alpha's own project, data intact.
suite rm --stop --force alpha-app alpha-worker
own alpha up -d
wait_healthy "$P-alpha-app-1"
eq "alpha left: project label" "$(label "$P-alpha-app-1")" "$P-alpha"
eq "alpha left: marker survived" "$(docker exec "$P-alpha-app-1" cat /data/marker)" marker-alpha
eq "alpha left: beta untouched" "$(ids beta)" "$BETA1"

# 9. Done.
echo "suite-e2e: $N passed"
