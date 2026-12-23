#!/usr/bin/env bash
# Stage 11 P1: Cape's production compose file, run for real on this machine's
# docker — the image built the way cape-deploy.yml will build it, the stack the
# way /opt/cape will run it. No phone network: the engine runs on a Twilio
# driver with test credentials that never reach Twilio (nothing dials).
#
#   bash scripts/compose-smoke.sh            # from products/cape
#   KEEP=1 bash scripts/compose-smoke.sh     # leave the stack and image up
#
# What it proves (plan 08 P1b/P1d/P1e, P2; review F2):
#   1. the image builds from the materialised context through
#      scripts/build-image.sh (what a self-hoster runs), runs
#      Node 26 as uid 10420, and its size is printed;
#   2. the stack's .env is .env.prod.example filled in, and
#      passes deploy/preflight.sh; `up` → /api/healthz answers with
#      engineEpoch set: the app reaches the engine's RPC across the two
#      containers, over the shared Unix socket;
#   3. first boot on the blank database: /setup over HTTP makes the admin and
#      the tenant, and every page and GET the admin and team-lead screens load
#      answers 2xx; and /api/healthz/deploy reports the image's commit once the
#      engine has settled (a minute up, its tick running; 3 to 5 only read,
#      so they run inside that minute);
#   4. app and engine connect as cape_app, which cannot TRUNCATE, and never see
#      the owner's password;
#   5. the engine cannot see, read or signal another container's process (a
#      uid-100 "victim" holding a secret, as the other products' are): no host
#      PID namespace, no capabilities — and the same probe with `pid: host` as
#      uid 100, the shape before, does read it (the probe is sensitive);
#   6. a second engine started while the first runs does NOT take over; nor
#      while the first is frozen (`docker pause`: its database witness holds);
#      killed (SIGKILL), it is proven stopped and the second takes over;
#   7. app and engine are each recreated or restarted alone and the RPC still
#      answers (no shared network namespace to strand);
#   8. the AI audio worker thread runs one WAV inside the image, on Node 26;
#   9. the engine refuses the owner login, and refuses a /data that is not the
#      recordings volume (no sentinel);
#  10. with no Twilio account (a stranger's first boot) the engine comes up
#      idle, says which keys to set, and passes the deploy gate. It runs as a
#      second stack of its own, started in section 2, so its minute of settling
#      passes beside the first stack's instead of after everything else.
# ok() always succeeds, so `test && ok … || bad …` is the if-then-else it reads as.
# shellcheck disable=SC2015
set -euo pipefail
cd "$(dirname "$0")/.."

P="cape-smoke-$$"
SHA=${GIT_SHA:-$(git rev-parse HEAD 2>/dev/null || echo 0000000000000000000000000000000000000000)}
REG=cape-smoke
IMAGE="$REG/codefox-cape:$SHA"
STACK=$(mktemp -d)
PORT=${CAPE_SMOKE_PORT:-$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')}
# Section 10's stack: the same compose file and .env, its own project, database and port.
STACK_B="$STACK/no-twilio"
PORT_B=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); echo "PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }

dc() { docker compose -p "$P" --project-directory "$STACK" -f "$STACK/docker-compose.deploy.yml" -f "$STACK/smoke.override.yml" "$@"; }
dcb() { docker compose -p "$P-b" --project-directory "$STACK_B" -f "$STACK_B/docker-compose.deploy.yml" -f "$STACK_B/smoke.override.yml" "$@"; }
cleanup() {
  if [ "${KEEP:-0}" = 1 ]; then echo "kept: projects $P and $P-b in $STACK, image $IMAGE"; return; fi
  docker rm -f "$P-engine2" "$P-victim" >/dev/null 2>&1 || true
  dcb down -v -t 30 >/dev/null 2>&1 || true
  dc down -v -t 30 >/dev/null 2>&1 || true
  docker rmi "$IMAGE" >/dev/null 2>&1 || true
  rm -rf "$STACK"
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
health_field() { curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/healthz" | python3 -c "import json,sys; v=json.load(sys.stdin).get('$1'); print('null' if v is None else v)"; }
# The deploy gate's answer: the commit, or why not (engine_unreachable, engine_dispatch_closed, …).
# Both ask the first stack, or the stack on the port given.
deploy_answer() { curl -sS --max-time 5 "http://127.0.0.1:${1:-$PORT}/api/healthz/deploy" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('version') or d.get('reason'))"; }
deploy_settling() { [ "$(deploy_answer "$@")" = engine_settling ] && echo 1 || echo 0; }
deploy_version() { curl -sS --max-time 5 "http://127.0.0.1:${1:-$PORT}/api/healthz/deploy" | python3 -c "import json,sys; v=json.load(sys.stdin).get('version'); print('null' if v is None else v)"; }
psql_owner() { dc exec -T db psql -U cape -d cape -tAc "$1"; }
lease() { psql_owner "SELECT epoch || ':' || state FROM engine_leases ORDER BY epoch DESC LIMIT 1"; }
executor() { psql_owner "SELECT epoch || ':' || state FROM executor_leases ORDER BY epoch DESC LIMIT 1"; }

echo "== 1. build $IMAGE with scripts/build-image.sh (materialised context, Node 26)"
# The script a self-hoster runs: proven here, so the stranger's build is CI's build.
if BUILDKIT_PROGRESS=plain CAPE_REGISTRY="$REG" TAG="$SHA" GIT_SHA="$SHA" bash scripts/build-image.sh >/dev/null 2>"$STACK/build.log"; then ok "the image builds from the materialised context (scripts/build-image.sh)"
else tail -40 "$STACK/build.log"; bad "the image builds"; exit 1; fi
# Where the build's time went: each step that took a second or more, and how many a cache answered (this machine's
# own, or CACHE_FROM's), which is most of them when only the source changed.
awk '$1 ~ /^#[0-9]+$/ { id = $1
    if ($2 == "DONE") took[id] = $3; else if ($2 == "CACHED") cached[id] = 1
    else if (!(id in name) && $2 !~ /^([0-9.]+|sha256:.*|extracting|ERROR:?)$/) { name[id] = substr($0, length(id) + 2, 80); order[++n] = id } }
  END { for (i = 1; i <= n; i++) { id = order[i]; if (id in cached) c++; else if (took[id] + 0 >= 1) printf "  %7s  %s\n", took[id], name[id] }
    printf "  %d steps from the cache\n", c }' "$STACK/build.log"
node_in_image=$(docker run --rm --entrypoint node "$IMAGE" --version)
case "$node_in_image" in v26.*) ok "the image runs Node 26 ($node_in_image)" ;; *) bad "the image runs Node 26 (got $node_in_image)" ;; esac
[ "$(docker run --rm --entrypoint id "$IMAGE" -u)" = 10420 ] && ok "the image runs as uid 10420" || bad "the image runs as uid 10420"
echo "  image size: $(docker image inspect "$IMAGE" --format '{{.Size}}') bytes"

echo "== 2. up (project $P, port $PORT)"
cp docker-compose.deploy.yml "$STACK/"
# The stack's Twilio key pair is a placeholder, and nothing here may reach Twilio: api.twilio.com resolves to the
# container's own loopback, where nothing listens on 443, so a Twilio REST call is refused at once (ECONNREFUSED)
# instead of leaving the runner. CAPE_TWILIO_API_BASE is the code's own seam for this, but the env schema refuses it
# under NODE_ENV=production, which the image sets, and it is not on the runtime allowlist.
cat > "$STACK/smoke.override.yml" <<'EOF'
services:
  app:
    extra_hosts: ["api.twilio.com:127.0.0.1"]
  engine:
    extra_hosts: ["api.twilio.com:127.0.0.1"]
EOF
rand() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
SETUP_TOKEN=$(rand)
# The stack's .env is the template a stranger copies (.env.prod.example), with what a self-hoster fills in and
# nothing else (20 Oct 2026): a template default that would stop the stack, or that preflight refuses, fails here.
cp .env.prod.example "$STACK/.env"
set_env() { # set_env KEY VALUE [FILE]: the template's own line for KEY
  python3 -c 'import re,sys; p,k,v=sys.argv[1:]; s=open(p).read(); s,n=re.subn(r"^"+k+r"=.*$", lambda m: k+"="+v, s, count=1, flags=re.M); assert n, k; open(p,"w").write(s)' "${3:-$STACK/.env}" "$1" "$2"
}
set_env TAG "$SHA"; set_env CAPE_REGISTRY "$REG"; set_env CAPE_PORT "$PORT"
set_env POSTGRES_PASSWORD "$(rand)"; set_env CAPE_DB_APP_PASSWORD "$(rand)"
set_env APP_SECRET "$(rand)$(rand)"; set_env CAPE_ENGINE_SECRET "$(rand)$(rand)"
set_env BASE_URL "http://127.0.0.1:$PORT"; set_env ORG_NAME "Cape smoke"; set_env CAPE_SETUP_TOKEN "$SETUP_TOKEN"
set_env TWILIO_ACCOUNT_SID AC00000000000000000000000000000000; set_env TWILIO_AUTH_TOKEN cape-compose-smoke-auth-token
set_env TWILIO_API_KEY_SID SK00000000000000000000000000000000; set_env TWILIO_API_KEY_SECRET cape-compose-smoke-key-secret
set_env TWILIO_TWIML_APP_SID AP00000000000000000000000000000001; set_env TWILIO_PREFLIGHT_APP_SID AP00000000000000000000000000000002
if out=$(ENV_FILE="$STACK/.env" bash deploy/preflight.sh 2>&1); then ok "the template, filled in, passes deploy/preflight.sh"
else bad "deploy/preflight.sh on the filled-in template"; echo "$out" | grep '::error::'; fi
dc up -d --quiet-pull >/dev/null 2>&1 || { dc logs --tail 50; bad "compose up"; exit 1; }
if until_eq 180 1 health_field engineEpoch; then ok "/api/healthz answers with engineEpoch 1 (app → engine RPC across containers)"; else bad "engineEpoch set"; dc logs --tail 40 engine; fi
# Polled, not read once: engineEpoch above proves the engine answered, but its socket can drop for a moment after
# that and the gate then says engine_unreachable. A transient one is waited out; a stuck one still fails.
if until_eq 30 1 deploy_settling; then ok "the deploy gate waits for the engine to settle (engine_settling)"
else bad "the deploy gate waits for the engine to settle (got $(deploy_answer))"; fi
# The image serves the screens that hash passwords: /setup and /login 500'd in production (19 Oct 2026) when a
# server-external package (@node-rs/argon2) was linked at the deleted packages/shared/node_modules.
for path in /setup /login; do
  code=$(curl -sS -o /dev/null --max-time 15 -w '%{http_code}' "http://127.0.0.1:$PORT$path" || echo 000)
  case "$code" in 2??|3??) ok "$path renders from the image ($code)" ;; *) bad "$path renders from the image (got $code)"; dc logs --tail 20 app ;; esac
done

echo "== 2b. section 10's stack up (project $P-b, port $PORT_B), settling while 3 to 9 run here"
# A stranger's first boot needs an engine that has been up a minute too. Until 16 Nov 2026 it was this stack's own
# engine stopped at the end and a third one started in its place, a minute more on every run; on a stack of its own
# the two minutes pass side by side. The same compose file and .env on its own port, and an engine given none of the
# four Twilio keys, as that third engine was (a blank value is unset: the schema strips blanks, as a blank .env line is).
mkdir "$STACK_B"
cp docker-compose.deploy.yml "$STACK_B/"
cp "$STACK/.env" "$STACK_B/.env"
set_env CAPE_PORT "$PORT_B" "$STACK_B/.env"; set_env BASE_URL "http://127.0.0.1:$PORT_B" "$STACK_B/.env"
cat > "$STACK_B/smoke.override.yml" <<'EOF'
services:
  app:
    extra_hosts: ["api.twilio.com:127.0.0.1"]
  engine:
    extra_hosts: ["api.twilio.com:127.0.0.1"]
    environment:
      TWILIO_ACCOUNT_SID: ""
      TWILIO_AUTH_TOKEN: ""
      TWILIO_API_KEY_SID: ""
      TWILIO_API_KEY_SECRET: ""
EOF
dcb up -d --quiet-pull >/dev/null 2>&1 || { dcb logs --tail 50; bad "compose up (the stack with no Twilio account)"; exit 1; }

echo "== 3. first boot, as an operator meets it: /setup, then every screen the admin and a lead open"
# 19 Oct 2026: production's first day had an admin and no tenant, so nearly every admin screen answered 409
# `tenant_ambiguous` — and nothing here had signed in to see it. The blank database, /setup over HTTP (the one way in),
# then each page and each GET the admin and team-lead screens fetch (scripts/smoke/screen-reads.py reads them from the
# screens' source, so a new screen is in without anyone adding it): any answer that is not 2xx fails.
JAR="$STACK/cookies"
code=$(curl -sS -o /dev/null --max-time 30 -w '%{http_code} %{redirect_url}' -c "$JAR" -H "Origin: http://127.0.0.1:$PORT" \
  --data-urlencode "token=$SETUP_TOKEN" --data-urlencode "name=Smoke Admin" --data-urlencode "email=admin@smoke.test" \
  --data-urlencode "password=correct-horse-battery-staple" "http://127.0.0.1:$PORT/api/auth/setup" || echo 000)
case "$code" in 303*/setup*|303*/login*) bad "/setup makes the first admin (got $code)" ;; 303*) ok "/setup makes the first admin and signs them in" ;; *) bad "/setup (got $code)"; dc logs --tail 20 app ;; esac
scope=$(psql_owner "SELECT (SELECT count(*) FROM tenants) || ':' || (SELECT count(*) FROM clients) || ':' || (SELECT count(*) FROM queues WHERE is_default)")
[ "$scope" = "1:1:1" ] && ok "first boot made the tenant, its client and its default queue" || bad "the tenant, client and queue after /setup (got $scope)"
reads=0
while read -r path; do
  reads=$((reads + 1))
  code=$(curl -sS -o "$STACK/answer" --max-time 30 -w '%{http_code}' -b "$JAR" "http://127.0.0.1:$PORT$path" || echo 000)
  # Two refusals are this stack's configuration, said by name, not a missing row: Settings → Provider's reads are Telnyx's
  # and this engine runs Twilio; and the Twilio account's number list cannot reach Twilio (smoke.override.yml points
  # api.twilio.com at loopback). Anything else that is not 2xx fails.
  case "$code $path $(head -c 200 "$STACK/answer")" in
    2??\ *) ;;
    "409 /api/admin/provider/"*'"code":"driver_setup_unsupported"'*) ;;
    '502 /api/admin/provider/twilio/numbers {"code":"twilio_unavailable"}') ;;
    *) bad "GET $path after first boot (got $code: $(head -c 200 "$STACK/answer"))" ;;
  esac
done < <(python3 scripts/smoke/screen-reads.py)
[ "$reads" -gt 40 ] && ok "first boot: the screens' $reads pages and reads were read (each one that was not 2xx failed above)" || bad "the screens' reads were derived (got $reads)"
storage_volume() { curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/healthz" | python3 -c "import json,sys; print(json.load(sys.stdin)['storage']['volume'])"; }
[ "$(storage_volume)" = True ] && ok "/api/healthz: /data is the recordings volume (the image's sentinel came with the named volume)" || bad "storage.volume true"
[ "$(dc exec -T engine stat -c '%a %u' /run/cape/engine.sock 2>&1)" = "600 10420" ] && ok "the engine's socket is 0600, uid 10420" || bad "the socket's mode (got $(dc exec -T engine stat -c '%a %u' /run/cape/engine.sock 2>&1))"
[ "$(health_field liveCalls)" = 0 ] && ok "liveCalls is 0" || bad "liveCalls is 0"
migrations=$(health_field migrations)
files=$(find lib/db/migrations -name '*.sql' | wc -l | tr -d ' ')
[ "$migrations" = "$files" ] && ok "every migration applied ($files)" || bad "migrations $migrations of $files"

echo "== 4. logins"
logins=$(psql_owner "SELECT string_agg(DISTINCT usename, ',' ORDER BY usename) FROM pg_stat_activity WHERE datname = 'cape' AND pid <> pg_backend_pid()")
[ "$logins" = "cape_app" ] && ok "app and engine connect as cape_app only" || bad "connections as cape_app only (got $logins)"
app_pw=$(sed -n 's/^CAPE_DB_APP_PASSWORD=//p' "$STACK/.env")
if dc exec -T -e PGPASSWORD="$app_pw" db psql -U cape_app -h 127.0.0.1 -d cape -c 'TRUNCATE engine_leases' >/dev/null 2>&1; then
  bad "cape_app cannot TRUNCATE"; else ok "cape_app cannot TRUNCATE"; fi

for svc in app engine; do
  pw=$(dc exec -T "$svc" sh -c 'printenv POSTGRES_PASSWORD UPDATER_SECRET; true')
  [ -z "$pw" ] && ok "$svc never sees the owner's password or the updater's secret" || bad "$svc sees an owner secret"
  case "$(dc exec -T "$svc" printenv DATABASE_URL)" in postgres://cape_app:*) ok "$svc's DATABASE_URL is cape_app's" ;; *) bad "$svc's DATABASE_URL" ;; esac
done

echo "== 5. the engine's reach on a shared box"
# A container shaped like every other product's runtime: uid 100, a secret in its environment.
docker run -d --name "$P-victim" --user 100:101 -e VICTIM_SECRET=hunter2-f2-smoke --entrypoint sleep "$IMAGE" infinity >/dev/null
victim_pid=$(docker inspect -f '{{.State.Pid}}' "$P-victim")
probe='grep -l VICTIM_SECRET /proc/[0-9]*/environ 2>/dev/null | head -1; kill -0 '"$victim_pid"' 2>/dev/null && echo signalled; true'
out=$(dc exec -T engine sh -c "$probe")
[ -z "$out" ] && ok "the engine cannot read or signal another container's process" || bad "the engine reached the victim ($out)"
[ "$(dc exec -T engine sh -c 'ls -d /proc/[0-9]* | wc -l')" -lt 20 ] && ok "the engine sees only its own container's processes" || bad "the engine sees the host's processes"
[ "$(dc exec -T engine sh -c 'grep CapEff /proc/self/status' | awk '{print $2}')" = 0000000000000000 ] && ok "the engine holds no capabilities" || bad "the engine holds capabilities"
[ "$(dc exec -T engine sh -c 'grep NoNewPrivs /proc/self/status' | awk '{print $2}')" = 1 ] && ok "the engine runs with no-new-privileges" || bad "no-new-privileges"
[ "$(dc exec -T engine id -u)" = 10420 ] && ok "the engine runs as uid 10420" || bad "the engine's uid"
# The control: the shape before the review (`pid: host`, uid 100) reads it. Without this the probe could be blind.
out=$(docker run --rm --pid host --user 100:101 --entrypoint sh "$IMAGE" -c "$probe")
case "$out" in *environ*signalled*) ok "control: with pid: host as uid 100 the same probe reads and signals it" ;; *) bad "control: the probe is blind ($out)" ;; esac
docker rm -f "$P-victim" >/dev/null

echo "== 5b. the deploy gate, once the engine has been up a minute (3 to 5 only read, so they ran inside it)"
if until_eq 150 "$SHA" deploy_version; then ok "/api/healthz/deploy reports the image's commit once the engine has been up a minute"; else bad "/api/healthz/deploy reports the commit"; fi

echo "== 6. a second engine while the first runs"
# Compose gives the run container the service's restart policy: a refused second
# engine is restarted every few seconds and refused again, which is the point.
dc run -d --no-deps --name "$P-engine2" engine >/dev/null
refused_line() { docker logs "$P-engine2" 2>&1 | grep -m1 -o 'refused startup or lost authority: [a-z_]*'; }
if until_eq 60 "refused startup or lost authority: engine_lease_held" refused_line; then
  ok "a second engine is refused while the first runs (engine_lease_held)"
else bad "a second engine is refused"; docker logs --tail 20 "$P-engine2"; fi
[ "$(lease)" = "1:active" ] && ok "the first engine still holds epoch 1" || bad "epoch 1 still active (got $(lease))"


echo "== 6b. the first frozen: its engine lease lapses, but its witness holds"
# `docker pause` freezes the process and keeps its database session: the
# engine lease expires (10 s) and the second takes it, but the executor's stop
# proof asks the witness, which is still held, so no second engine may send.
first=$(dc ps -q engine)
dc_executor_before=$(executor)
docker pause "$first" >/dev/null
# A run container is not restarted for us: start it again once the frozen engine's lease has lapsed.
lapsed() { psql_owner "SELECT (heartbeat_at < clock_timestamp() - interval '11 seconds')::text FROM engine_leases WHERE state = 'active' ORDER BY epoch DESC LIMIT 1"; }
until_eq 60 true lapsed >/dev/null || bad "frozen: the first engine's lease lapsed"
docker start "$P-engine2" >/dev/null
blocked_line() { docker logs "$P-engine2" 2>&1 | grep -m1 -o 'refused startup or lost authority: executor_takeover_blocked'; }
if until_eq 90 "refused startup or lost authority: executor_takeover_blocked" blocked_line; then
  ok "frozen: the second engine is refused by the stop proof (executor_takeover_blocked)"
else bad "frozen: the second engine is refused by the stop proof"; docker logs --tail 20 "$P-engine2"; fi
[ "$(executor)" = "$dc_executor_before" ] && ok "frozen: the first's executor lease is still the active one ($dc_executor_before)" || bad "frozen: executor lease moved (got $(executor))"

echo "== 6c. the first killed: proven stopped, the second takes over"
docker kill -s KILL "$first" >/dev/null 2>&1 || { docker unpause "$first" >/dev/null 2>&1; docker kill -s KILL "$first" >/dev/null; }
until_eq 60 exited docker inspect -f '{{.State.Status}}' "$P-engine2" >/dev/null || true
# Review F2/RV2: the stop proof also wants the old engine quiet — its last executor heartbeat older than
# STOP_PROOF_QUIET_MS (17.5 s: the 10 s lease plus the 7.5 s send budget, lib/worker/instance.ts). The freeze above
# can end sooner than that after its last heartbeat, and a second engine started before it is (correctly) refused,
# exits within a second, and is not restarted (docker restarts only a container that ran 10 s). So start it once the
# rule can be met: at most 17.5 s from the heartbeat, bounded here at 30.
quiet() { psql_owner "SELECT (heartbeat_at <= clock_timestamp() - interval '17500 milliseconds')::text FROM executor_leases WHERE epoch = ${dc_executor_before%%:*}"; }
until_eq 30 true quiet >/dev/null || bad "killed: the first's executor heartbeat went quiet (17.5 s)"
docker start "$P-engine2" >/dev/null
proof() { psql_owner "SELECT coalesce(stop_proof, state) FROM executor_leases WHERE epoch = ${dc_executor_before%%:*}"; }
if until_eq 90 process-instance-terminated proof; then ok "killed: its witness is gone, so it is proven stopped (process-instance-terminated)"; else bad "killed: proven stopped"; docker logs --tail 20 "$P-engine2"; fi
successor() { [ "$(executor | cut -d: -f1)" -gt "${dc_executor_before%%:*}" ] && executor | cut -d: -f2; }
if until_eq 60 active successor; then ok "killed: a successor holds the executor lease ($(executor))"; else bad "killed: a successor holds the executor lease (got $(executor))"; fi
# A successor reopens dispatch only after its takeover inventory (FX-7), which
# reads the provider — and this account is a fake one, so the inventory keeps
# failing and dispatch stays closed. What this proves is that the gate reaches
# the NEW engine on the right commit and says exactly that; the reopening itself
# is proven on the spike's real account.
if until_eq 90 engine_dispatch_closed deploy_answer; then ok "the deploy gate reaches the second engine: right commit, dispatch closed until its takeover inventory reads the (fake) account"; else bad "the deploy gate on the second engine"; fi
docker stop -t 30 "$P-engine2" >/dev/null; docker rm "$P-engine2" >/dev/null
dc up -d --no-deps engine >/dev/null 2>&1
compose_engine_lease() { psql_owner "SELECT state FROM engine_leases WHERE instance_identity LIKE '%\"host\":\"$(dc ps -q engine | cut -c1-12)%' ORDER BY epoch DESC LIMIT 1"; }
until_eq 90 active compose_engine_lease >/dev/null && ok "the compose engine holds the lease again" || bad "the compose engine came back (got $(lease))"
held=$(lease)

echo "== 7. recreate app alone; restart each alone"
before=$(docker inspect -f '{{.Id}}' "$(dc ps -q engine)")
dc up -d --force-recreate --no-deps app >/dev/null 2>&1
after=$(docker inspect -f '{{.Id}}' "$(dc ps -q engine)" 2>/dev/null || echo none)
[ "$before" = "$after" ] && ok "recreating app leaves the engine running" || bad "the engine survives app being recreated"
if until_eq 180 engine_dispatch_closed deploy_answer; then ok "the recreated app reaches the same engine over the socket"; else bad "the deploy gate after recreating app"; dc logs --tail 30 engine; fi
[ "$(lease)" = "$held" ] && ok "the engine kept its lease through it" || bad "the engine kept its lease (got $(lease), had $held)"
dc restart -t 30 engine >/dev/null 2>&1
if until_eq 120 engine_dispatch_closed deploy_answer; then ok "a restarted engine answers the same app (its socket replaced, no namespace to rejoin)"; else bad "the gate after restarting the engine"; dc logs --tail 30 engine; fi
held=$(lease)
dc restart -t 10 app >/dev/null 2>&1
if until_eq 120 engine_dispatch_closed deploy_answer; then ok "a restarted app reaches the engine"; else bad "the gate after restarting the app"; fi
[ "$(lease)" = "$held" ] && ok "the engine kept its lease through the app's restart" || bad "lease after app restart (got $(lease))"
projector=$(dc logs engine 2>&1 | grep -c "projector pass failed" || true)
[ "$projector" = 0 ] && ok "the Reports projector runs as cape_app (no failed pass)" || bad "the Reports projector failed $projector time(s) as cape_app"

echo "== 8. the AI audio worker thread inside the image"
out=$(dc exec -T engine npx tsx --tsconfig tsconfig.json scripts/smoke/audio-worker.ts 2>&1 | tail -1)
case "$out" in *'"durationMs":2000'*'"lanes":2'*) ok "a worker thread loads .ts and prepares one WAV ($out)" ;; *) bad "the audio worker thread ($out)" ;; esac

echo "== 9. refusals"
owner_pw=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$STACK/.env")
out=$(dc run --rm --no-deps -e DATABASE_URL="postgres://cape:$owner_pw@db:5432/cape" engine 2>&1 || true)
case "$out" in *engine_runtime_role_refused*) ok "the engine refuses the owner login" ;; *) bad "the engine refuses the owner login ($(echo "$out" | tail -2))" ;; esac
# An unmounted volume: the mountpoint is an empty directory (no sentinel).
empty=$(mktemp -d); chmod 777 "$empty"
out=$(dc run --rm --no-deps -v "$empty:/data" engine 2>&1 || true)
rmdir "$empty" 2>/dev/null || true
case "$out" in *storage_volume_not_mounted*) ok "the engine refuses a /data that is not the recordings volume" ;; *) bad "the engine refuses an unmounted volume ($(echo "$out" | tail -2))" ;; esac
[ "$(lease)" = "$held" ] && ok "neither refusal touched the running engine's lease" || bad "lease unchanged by refusals (got $(lease))"

echo "== 10. a stranger's first boot: no Twilio account yet (project $P-b, up since 2b)"
# 20 Oct 2026: with none of the four TWILIO_* keys (a fresh install's first `docker compose up`) the engine restart-
# looped on twilio_credentials_missing. It now comes up idle, says what to set, and the deploy gate passes it here,
# where no call was ever taken.
idle_line() { dcb logs engine 2>&1 | grep -m1 -o 'no Twilio account yet'; }
if until_eq 60 "no Twilio account yet" idle_line; then ok "with no Twilio account the engine says so, naming the four keys and the command"
else bad "the engine's no-account line"; dcb logs --tail 20 engine; fi
if until_eq 150 "$SHA" deploy_version "$PORT_B"; then ok "with no Twilio account the engine stays up and the deploy gate passes (no call was ever taken)"
else bad "the idle engine passes the gate (got $(deploy_answer "$PORT_B"))"; dcb logs --tail 20 engine; fi
[ "$(docker inspect -f '{{.RestartCount}}' "$(dcb ps -q engine)")" = 0 ] && ok "the idle engine never restarted" || bad "the idle engine restart-looped"

echo
echo "== $PASS passed, $FAIL failed =="
[ "$FAIL" -eq 0 ]
