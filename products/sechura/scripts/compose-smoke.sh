#!/usr/bin/env bash
# The clean-machine smoke test (lane CZ; the den canon's graduation gate 4,
# "standalone smoke test"): Sechura's production compose file, run for real on
# this machine's docker from images built the way a deploy builds them, with
# nothing else in the suite: no Codefox Admin, no AI, no email.
#
#   bash scripts/compose-smoke.sh              # from products/sechura
#   KEEP=1 bash scripts/compose-smoke.sh       # leave the stack and images up
#   SMOKE_RENDERER_FROM=<image> bash ...       # tag an existing renderer image instead of building it
#
# What it proves:
#   1. the app image builds from the materialised context (Docker COPY does not
#      follow the packages/ symlinks), and the renderer image from renderer/;
#   2. the stack's .env is .env.prod.example filled in for a standalone box, and
#      `docker compose up` (db, migrate, app, worker, renderer; no updater)
#      reaches /api/healthz reporting this commit;
#   3. standalone means standalone: the sign-in page draws no Codefox door,
#      Admin's endpoints answer 404, and no Codefox route redeems anything;
#   4. the operator's first boot (`npm run provision-workspace`, then the
#      break-glass password) and a password sign-in over HTTP give a session
#      that opens the app;
#   5. a board made through a real change set, an automation that renders a
#      document whenever a record is created, a record created over the REST
#      API: the worker runs the automation and the renderer, on an internal network
#      of its own, makes the PDF.
# Everything it built or started is removed afterwards (images included).
# ok() always succeeds, so `test && ok … || bad …` is the if-then-else it reads as.
# shellcheck disable=SC2015
set -euo pipefail
cd "$(dirname "$0")/.."

P="sechura-smoke-$$"
SHA=${GIT_SHA:-$(git rev-parse HEAD 2>/dev/null || echo 0000000000000000000000000000000000000000)}
REG="$P"
APP_IMAGE="$REG/codefox-sechura:$SHA"
RENDERER_IMAGE="$REG/codefox-library-renderer:$SHA"
CTX=$(mktemp -d)
STACK=$(mktemp -d)
JAR="$STACK/cookies.txt"
PORT=${SECHURA_SMOKE_PORT:-$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')}
BASE="http://127.0.0.1:$PORT"
ADMIN=admin@smoke.example
PASSWORD="smoke-$(openssl rand -hex 12)"

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); echo "PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }

dc() { docker compose -p "$P" --project-directory "$STACK" -f "$STACK/docker-compose.deploy.yml" "$@"; }
cleanup() {
  if [ "${KEEP:-0}" = 1 ]; then echo "kept: project $P in $STACK, images $APP_IMAGE $RENDERER_IMAGE"; rm -rf "$CTX"; return; fi
  if [ -f "$STACK/.env" ]; then dc down -v -t 30 || true; fi
  for image in "$APP_IMAGE" "$RENDERER_IMAGE"; do
    if docker image inspect --format "{{.Id}}" "$image" 2>/dev/null; then docker image rm "$image"; fi
  done
  rm -rf "$CTX" "$STACK"
}
trap cleanup EXIT

# Polls <command> until it prints <want>, up to <seconds>.
until_eq() { # <seconds> <want> <command...>
  local limit=$1 want=$2; shift 2
  local i=0 got=""
  while [ "$i" -lt "$limit" ]; do
    got=$("$@" 2>/dev/null || true)
    [ "$got" = "$want" ] && return 0
    i=$((i + 1)); sleep 1
  done
  echo "  (last: ${got:-nothing})"
  return 1
}
health_version() { curl -fsS --max-time 5 "$BASE/api/healthz" | python3 -c "import json,sys; print(json.load(sys.stdin).get('version'))"; }
status_of() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }
in_app() { dc exec -T app "$@"; }

# ── 1. the images ──────────────────────────────────────────────────────────
echo "== building $APP_IMAGE"
rsync -aL --exclude node_modules --exclude .next --exclude data \
  ./ "$CTX/"
version=$(python3 -c 'import json; print(json.load(open("package.json"))["version"])')
built=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
docker build --build-arg GIT_SHA="$SHA" --build-arg APP_VERSION="$version" \
  --build-arg BUILD_NUMBER=42 --build-arg BUILD_TIME="$built" -t "$APP_IMAGE" "$CTX"
if [ -n "${SMOKE_RENDERER_FROM:-}" ]; then
  docker tag "$SMOKE_RENDERER_FROM" "$RENDERER_IMAGE"
else
  echo "== building $RENDERER_IMAGE"
  docker build -q -t "$RENDERER_IMAGE" "$CTX/renderer"
fi
ok "images built ($(docker image inspect "$APP_IMAGE" --format '{{.Size}}' | awk '{printf "%.0f MB", $1/1e6}') app)"

# ── 2. the stack, standalone ───────────────────────────────────────────────
cp docker-compose.deploy.yml "$STACK/"
mkdir "$STACK/renderer"
cp renderer/seccomp.json "$STACK/renderer/"
set_key() { sed -i "s|^$1=.*|$1=$2|" "$STACK/.env"; }
cp .env.prod.example "$STACK/.env"
set_key APP_SECRET "$(openssl rand -hex 32)"
set_key POSTGRES_PASSWORD "$(openssl rand -hex 32)"
set_key WL_APP_PASSWORD "$(openssl rand -hex 32)"
set_key WL_PORTAL_PASSWORD "$(openssl rand -hex 32)"
set_key BASE_URL "$BASE"
set_key ORG_NAME "Smoke Co"
set_key SECHURA_REGISTRY "$REG"
set_key TAG "$SHA"
set_key SECHURA_PORT "$PORT"
set_key UPDATER_SECRET "$(openssl rand -hex 32)"
set_key UPDATER_REGISTRY_TOKEN "smoke-only"
dc up -d || { dc logs --tail 40; bad "docker compose up"; exit 1; }
until_eq 240 "$SHA" health_version && ok "/api/healthz reports this commit" || { dc logs --tail 60 app migrate; bad "the app never reported $SHA"; exit 1; }
for path in health healthz; do
  curl -fsS --max-time 10 "$BASE/api/$path" | python3 -c '
import json,sys
h = json.load(sys.stdin)
if (h["ok"], h["version"], h["release"], h["build"], h["builtAt"]) != (True, sys.argv[1], sys.argv[2]+".42", 42, sys.argv[3]):
    sys.exit(1)
' "$SHA" "$version" "$built" && ok "/api/$path reports the build stamp" || bad "/api/$path missing the build stamp"
done
for service in app worker; do
  dc exec -T "$service" node -e '
    const assert = require("node:assert/strict");
    for (const key of ["POSTGRES_PASSWORD", "WL_APP_PASSWORD", "WL_PORTAL_PASSWORD", "UPDATER_REGISTRY_TOKEN"]) {
      assert(!Object.hasOwn(process.env, key), key);
    }
    const app = process.argv[1] === "app";
    assert.equal(Boolean(process.env.UPDATER_SECRET), app);
    assert.equal(Boolean(process.env.UPDATER_URL), app);
  ' "$service" && ok "$service credentials" || bad "$service credentials"
done
network=$(docker inspect "$(dc ps -q renderer)" --format '{{.HostConfig.NetworkMode}}')
[ "$network" = "${P}_render" ] && [ "$(docker network inspect "$network" --format '{{.Internal}}')" = true ] \
  && ok "renderer uses the internal network" || bad "renderer network is not isolated"

# ── 3. standalone means standalone ─────────────────────────────────────────
# Fetch the same compressed modules as the browser and compare the decoded bytes with the install.
for pair in dhtmlx-gantt/codebase/dhtmlxgantt.es.js; do
  pkg=${pair%%/*}
  version=$(dc exec -T app node -p "require('./node_modules/$pkg/package.json').version")
  dc exec -T app cat "node_modules/$pair" > "$STACK/original.js"
  curl -fsS --compressed --max-time 10 "$BASE/vendor/$pkg/$version/${pair##*/}" > "$STACK/decoded.js"
  cmp -s "$STACK/original.js" "$STACK/decoded.js" && ok "$pkg decoded bytes match the installed module" || bad "$pkg delivered a corrupt module"
done

login=$(curl -fsS --max-time 10 "$BASE/login")
grep -q "Continue with Codefox" <<<"$login" && bad "a Codefox door on a standalone box" || ok "no Codefox door on the sign-in page"
grep -q "Sign in with a recovery password" <<<"$login" && ok "the recovery password is drawn" || bad "no recovery password"
[ "$(status_of "$BASE/api/admin/update")" = 404 ] && ok "Admin's update address: 404" || bad "the update address answered"
case "$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/api/auth/codefox/callback?state=s&code=c")" in
  *error=not_configured) ok "the Codefox callback is not configured" ;;
  *) bad "the Codefox callback did something" ;;
esac

# ── 4. first boot and a sign-in ────────────────────────────────────────────
in_app npm run --silent provision-workspace -- "Smoke Co" "$ADMIN" "Ada Admin" >/dev/null \
  && ok "provision-workspace" || bad "provision-workspace"
printf '%s' "$PASSWORD" | in_app npm run --silent set-break-glass -- "$ADMIN" >/dev/null \
  && ok "set-break-glass" || bad "set-break-glass"
signin=$(curl -s -o /dev/null -c "$JAR" -w '%{http_code} %{redirect_url}' -H "Origin: $BASE" \
  --data-urlencode "email=$ADMIN" --data-urlencode "password=$PASSWORD" "$BASE/api/auth/password")
[ "$signin" = "303 $BASE/" ] && ok "password sign-in over HTTP" || bad "password sign-in answered $signin"
[ "$(status_of -b "$JAR" "$BASE/")" = 200 ] && ok "the session opens the app" || bad "the session did not open the app"
[ "$(status_of "$BASE/")" = 307 ] && ok "without it the app redirects to sign-in" || bad "the app opened without a session"

# ── 5. a board, an automation, a document ──────────────────────────────────
KEY=$(in_app npx tsx --tsconfig tsconfig.json scripts/smoke-flow.ts setup "$ADMIN" | tail -1 | python3 -c "import json,sys; print(json.load(sys.stdin)['key'])") \
  && ok "a board, a document template and an automation through change sets" || bad "smoke-flow setup"
[ "$(status_of -b "$JAR" "$BASE/b/smoke")" = 200 ] && ok "the board opens" || bad "the board did not open"
created=$(curl -s --max-time 10 -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"board":"smoke","title":"First smoke task"}' "$BASE/api/v1/records")
RECORD=$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['id'])" "$created" 2>/dev/null || true)
[ -n "$RECORD" ] && ok "a record created over the REST API" || bad "REST create answered: $created"
result=$(in_app npx tsx --tsconfig tsconfig.json scripts/smoke-flow.ts check "${RECORD:-none}" | tail -1 || true)
case "$result" in
  *'"run":"succeeded"'*) ok "the worker ran the automation and the renderer made the PDF: $result" ;;
  *) dc logs --tail 40 worker renderer; bad "automation or render: $result" ;;
esac

# Raise the same signal as the box updater, then exercise both update hooks.
signal() { docker run --rm --network none --user root -v "${P}_fence-signal:/signal" "$APP_IMAGE" sh -ec "$1"; }
id=$(openssl rand -hex 16)
signal "echo $id > /signal/tmp && mv /signal/tmp /signal/fence"
drained() {
  in_app sh -ec "grep -qx $id /fence/acks/ack.app.* && grep -qx $id /fence/acks/ack.worker.* && echo ready"
}
until_eq 30 ready drained && ok "app and worker drained" || bad "missing drain acknowledgements"
[ "$(status_of -X POST "$BASE/api/v1/records")" = 503 ] && ok "writes paused" || bad "app still admits writes"
dc run --rm --no-deps -T app npm run --silent fence:predeploy && ok "new build preflight" || bad "preflight"
in_app npm run --silent fence:restored && ok "stream rotation" || bad "stream rotation"
signal "rm /signal/fence"
until_eq 15 401 status_of -X POST "$BASE/api/v1/records" && ok "admission resumed" || bad "app stayed paused"

echo "smoke: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
