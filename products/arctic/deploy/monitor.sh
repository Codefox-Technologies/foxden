#!/usr/bin/env bash
# Steady-state health check for an Arctic box — the dead-man's switch for the
# app, the way deploy/backup.sh is the one for the database.
#
# Arctic ships health endpoints (`/api/health`, the bot's `/health`) and compose
# healthchecks, but until now nothing WATCHED them between deploys. The deploy
# workflow's health gate proves a rollout; it says nothing about the next three
# weeks. A crashed bot replica, a container stuck restarting, or an app that
# lost its database are all invisible until somebody opens the app and finds a
# meeting that never got a notetaker.
#
# That is tolerable on a box whose only users are the people who built it. It is
# not on one a client depends on, where the first report is the client's.
#
# Cron (root), installed by the deploy:
#   */5 * * * * /opt/<stack>/deploy/monitor.sh >> /var/log/<stack>-monitor.log 2>&1
#
# Configure in the deploy .env (the same file compose reads):
#   MONITOR_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'  # on failure ($MONITOR_ALERT_MSG set)
#   MONITOR_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'   # on success
#   MONITOR_FLEET_URL=http://127.0.0.1:3000/api/cron/fleet-check     # Arctic only, section 3b
#
# Deliberately its OWN alert/heartbeat pair rather than reusing BACKUP_*: a
# dead-man's switch is defined by its period, and "the backup ran in the last
# day" and "the app answered in the last five minutes" cannot share one check
# without one of them becoming meaningless.
#
# Not Arctic's alone: Admin runs this same file (products/admin/apps/auth/deploy/
# monitor-generic.sh is a symlink to it) behind a wrapper that sets
# COMPOSE_DIR, COMPOSE_FILES and APP_HEALTH_URL. Keep the checks generic — a
# product-specific one belongs behind an opt-in variable or a body field only
# that product's health endpoint emits, as the bot and in-memory checks are.
#
# Exit 0 = healthy (heartbeat sent). Exit 1 = something is wrong (alert sent).
#
# `monitor.sh --test-alert` runs every check as usual, then adds one deliberate
# problem so the failure path fires end to end: the alert command runs with a
# MONITOR_ALERT_MSG that starts `TEST`, the run exits 1, no heartbeat is sent.
# It is how the person on the other end proves they would be told — run it by
# hand after setting MONITOR_ALERT_CMD, never from cron.
#
# A missing destination is not silent: an unhealthy run with no
# MONITOR_ALERT_CMD logs `ALERT NOT SENT` to stderr, a healthy one with no
# MONITOR_HEARTBEAT_CMD logs a WARNING, and an alert command that itself fails
# is logged with its exit code. The log is the only place those can land.
set -uo pipefail

TEST_ALERT=no
case "${1:-}" in
  --test-alert) TEST_ALERT=yes ;;
  "") ;;
  *) echo "usage: $0 [--test-alert]" >&2; exit 2 ;;
esac

COMPOSE_DIR=${COMPOSE_DIR:-/opt/codefox-recall}
COMPOSE_FILES=${COMPOSE_FILES:--f docker-compose.yml}
APP_HEALTH_URL=${APP_HEALTH_URL:-http://127.0.0.1:3000/api/health}

log() { echo "$(date -Is) monitor: $*"; }

# Cron runs with a bare environment, so pull config out of the deploy .env
# ourselves. Parsed, never executed; the real environment wins.
load_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      MONITOR_ALERT_CMD|MONITOR_HEARTBEAT_CMD|EXPECTED_BOT_INSTANCES|COMPOSE_FILES|STACK_NAME|MONITOR_BACKUP_MAX_AGE_HOURS|MONITOR_FLEET_URL|CRON_SECRET)
        [ -n "${!k:-}" ] && continue
        v=${v%%$'\r'}
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
        # `KEY=   # e.g. curl ...` is a blank key with a comment beside it (the
        # env examples are written that way), not a command: run as one, the
        # comment exits 0 and every alert "succeeds" into nothing.
        case "$v" in '#'*) v="" ;; esac
        v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
        # Section 3b's pair is read by this script alone, so it stays out of
        # the environment the docker, alert and heartbeat commands inherit:
        # CRON_SECRET above all.
        case "$k" in
          MONITOR_FLEET_URL|CRON_SECRET) printf -v "$k" '%s' "$v" ;;
          *) export "$k=$v" ;;
        esac ;;
    esac
  done < "$f"
}
load_env

# The compose project name. `STACK_NAME` from the deploy .env is the truth (the
# compose file defaults the project to `codefox-recall` regardless of the
# directory); the basename fallback keeps prod boxes — whose directory already
# matches — byte-identical to before STACK_NAME existed.
STACK=${STACK_NAME:-$(basename "$COMPOSE_DIR")}

# A plain counter beside the array. `${#problems[@]}` under `set -u` is an
# unbound-variable error on bash < 4.4, and the obvious guard for it
# (`${#problems[@]:-0}`) is a BAD SUBSTITUTION on bash 5 — which silently made
# the failure branch below unreachable, so a broken box reported healthy and
# sent a heartbeat. A monitor that cannot report a problem is worse than none.
problems=()
problem_count=0
note() { problems+=("$1"); problem_count=$((problem_count + 1)); log "PROBLEM: $1"; }

cd "$COMPOSE_DIR" 2>/dev/null || { echo "$(date -Is) monitor: FATAL: no $COMPOSE_DIR" >&2; exit 1; }

# ── 1. Containers ───────────────────────────────────────────────────────────
# compose already declares healthchecks for app and bot-service, so this asks
# the authoritative signal rather than inventing a second opinion. `--format
# json` emits one object per line.
# COMPOSE_FILES is split on purpose (`-f a.yml -f b.yml`).
# shellcheck disable=SC2086
# Process substitution, not a pipe: a piped `while` runs in a subshell, so the
# problems it found would be discarded at the closing `done`.
while IFS= read -r line; do
  [ -n "$line" ] || continue
  svc=$(sed -n 's/.*"Service":"\([^"]*\)".*/\1/p' <<<"$line")
  state=$(sed -n 's/.*"State":"\([^"]*\)".*/\1/p' <<<"$line")
  health=$(sed -n 's/.*"Health":"\([^"]*\)".*/\1/p' <<<"$line")
  [ -n "$svc" ] || continue
  if [ "$state" != "running" ]; then
    note "container $svc is $state"
  elif [ -n "$health" ] && [ "$health" != "healthy" ]; then
    # "starting" counts as a problem: five minutes after a roll, still starting
    # is stuck, and that is exactly the window this runs in.
    note "container $svc is running but $health"
  fi
done < <(STACK_NAME=$STACK docker compose $COMPOSE_FILES ps --format json 2>/dev/null)

# ── 2. The app is actually serving ──────────────────────────────────────────
# A container can be "running" and still be failing every request. No `-f`: a
# DB-backed health endpoint (Admin, Fennec, Culpeo — @codefox/shared's
# dbHealth) answers 503 {"ok":false} when the app is up but cannot reach its
# database, and that is a different page from "nothing is listening".
resp=$(curl -sS -m 10 -w '\n%{http_code}' "$APP_HEALTH_URL" 2>/dev/null) || true
code=${resp##*$'\n'}
body=${resp%$'\n'*}
[ "$resp" = "$code" ] && body=""
if [ -z "$code" ] || [ "$code" = "000" ]; then
  note "app health endpoint did not answer"
  body=""
elif [ "$code" -ge 400 ] 2>/dev/null; then
  note "app health endpoint answered HTTP $code (not ready — a DB-backed endpoint answers 503 when it cannot reach its database): $body"
  body=""
fi
if [ -n "${body:-}" ]; then
  case "$body" in *'"ok":true'*) ;; *) note "app health reports not-ok: $body" ;; esac
  # An app with no database configured runs on an in-memory store: every
  # meeting so far is gone and every new one dies on restart, and it answers
  # 200 the whole time. (Arctic's Postgres build refuses to boot that way in
  # production; the check stays for the builds and products that do not.)
  case "$body" in *'"db":false'*) note "app has NO database configured — running on the in-memory fallback" ;; esac
fi

# ── 3. The fleet is the size it is paid to be ───────────────────────────────
# Opt-in, same var the app's own config validation uses: without a declared
# expectation there is no way to tell "one bot by design" from "three died".
if [ -n "${EXPECTED_BOT_INSTANCES:-}" ]; then
  healthy=0
  for port in $(seq 8787 $((8787 + EXPECTED_BOT_INSTANCES - 1))); do
    curl -fsS -m 5 "http://127.0.0.1:$port/health" >/dev/null 2>&1 && healthy=$((healthy + 1))
  done
  [ "$healthy" -lt "$EXPECTED_BOT_INSTANCES" ] \
    && note "only $healthy of $EXPECTED_BOT_INSTANCES bot instances answered — the rest cannot take a meeting"
fi

# ── 3b. The meetings are not failing ────────────────────────────────────────
# Opt-in, Arctic only: MONITOR_FLEET_URL is the app's fleet check
# (app/api/cron/fleet-check, e.g. http://127.0.0.1:3000/api/cron/fleet-check).
# A box can pass every check above and still fail meetings: Meet refusing the
# bot, a bot that never reports back. The endpoint answers one line per
# problem in the finished meetings (any auth_expired, a repeat of one code on
# one platform in 24h, or more than 15% failed over 7 days with at least 10
# finished) and reports each one once a day, so a bad hour alerts once and the
# next run is healthy again rather than withholding the heartbeat all day.
# CRON_SECRET goes to curl on stdin (-H @-), never in argv, which any user on
# the box can read with ps. Anything but a 200 is itself a problem.
if [ -n "${MONITOR_FLEET_URL:-}" ]; then
  fresp=$(printf 'X-Cron-Secret: %s\n' "${CRON_SECRET:-}" \
            | curl -sS -m 20 -H @- -w '\n%{http_code}' "$MONITOR_FLEET_URL?format=text" 2>/dev/null) || true
  fcode=${fresp##*$'\n'}
  fbody=${fresp%$'\n'*}
  [ "$fresp" = "$fcode" ] && fbody=""
  case "$fcode" in
    200)
      while IFS= read -r fline; do
        [ -n "$fline" ] && note "fleet: $fline"
      done <<<"$fbody" ;;
    ''|000) note "fleet check did not answer at $MONITOR_FLEET_URL" ;;
    503) note "fleet check answered HTTP 503: the app has no CRON_SECRET" ;;
    403) note "fleet check answered HTTP 403: CRON_SECRET in $COMPOSE_DIR/.env is not the app's" ;;
    *) note "fleet check answered HTTP $fcode" ;;
  esac
fi

# ── 4. The newest backup is recent ──────────────────────────────────────────
# Opt-in: a wrapper that knows where its backups land sets MONITOR_BACKUP_DIR
# and MONITOR_BACKUP_GLOB. backup.sh alerts on its own failures, but not on
# never running at all — a cron line gone, a box that was down at 01:30 — and
# its heartbeat is withheld while the backup is local-only, so the ping service
# cannot tell "stale" from "not configured". This can. `.part` files are a run
# killed mid-encryption, never a backup.
if [ -n "${MONITOR_BACKUP_DIR:-}" ] && [ -n "${MONITOR_BACKUP_GLOB:-}" ]; then
  max_h=${MONITOR_BACKUP_MAX_AGE_HOURS:-26}
  fresh=$(find "$MONITOR_BACKUP_DIR" -maxdepth 1 -type f -name "$MONITOR_BACKUP_GLOB" ! -name '*.part' \
            -mmin -$((max_h * 60)) 2>/dev/null | head -1)
  if [ -z "$fresh" ]; then
    newest=$(ls -1t "$MONITOR_BACKUP_DIR"/$MONITOR_BACKUP_GLOB 2>/dev/null | grep -v '\.part$' | head -1)
    if [ -n "$newest" ]; then
      note "newest backup is older than ${max_h}h: $(basename "$newest") — check the backup log"
    else
      note "no backup at all in $MONITOR_BACKUP_DIR — the nightly backup has never succeeded here"
    fi
  fi
fi

# ── 5. A deliberate failure, on request ─────────────────────────────────────
[ "$TEST_ALERT" = yes ] && note "TEST: deliberate failure from --test-alert — nothing is actually wrong"

# ── Report ──────────────────────────────────────────────────────────────────
if [ "$problem_count" -gt 0 ]; then
  msg="$STACK unhealthy on $(hostname): $(IFS='; '; echo "${problems[*]}")"
  [ "$TEST_ALERT" = yes ] && msg="TEST $msg"
  echo "$(date -Is) monitor: FAILED — $msg" >&2
  if [ -z "${MONITOR_ALERT_CMD:-}" ]; then
    echo "$(date -Is) monitor: ALERT NOT SENT — MONITOR_ALERT_CMD is unset in $COMPOSE_DIR/.env, so nobody has been told" >&2
  else
    MONITOR_ALERT_MSG="$msg" sh -c "$MONITOR_ALERT_CMD" >/dev/null 2>&1
    rc=$?
    [ "$rc" -eq 0 ] && log "alert sent" \
      || echo "$(date -Is) monitor: ALERT FAILED — MONITOR_ALERT_CMD exited $rc, so nobody has been told" >&2
  fi
  exit 1
fi

log "healthy"
if [ -z "${MONITOR_HEARTBEAT_CMD:-}" ]; then
  log "WARNING: MONITOR_HEARTBEAT_CMD is unset — if this box or its cron stops, nothing notices"
else
  sh -c "$MONITOR_HEARTBEAT_CMD" >/dev/null 2>&1 \
    || log "WARNING: MONITOR_HEARTBEAT_CMD exited $? — the dead-man's switch did not hear this run"
fi
exit 0
