#!/usr/bin/env bash
# External health poll for Corsac. Cron on the HOST, not a container.
#
#   */5 * * * * /opt/corsac/deploy/healthcheck.sh >> /var/log/corsac-healthcheck.log 2>&1
#
# **Why external.** Everything that alerts today runs inside the worker: the
# seal pipeline's ops alerts, and the reaper's dead-job alert. A worker that
# has crashed, wedged, or been OOM-killed cannot alert about itself, and that
# is the failure mode with the longest time-to-notice — the stack looks up,
# the app serves pages, and nothing is being sealed. This process shares
# nothing with the thing it watches except the host.
#
# It alerts on, in order of how bad they are:
#   unreachable   — the app is not answering at all
#   ok:false      — 503: the DB is unreachable or the seal certificate is gone
#   secretOk:false— APP_SECRET no longer opens the seal key; sealing is broken
#   jobsDead > 0  — a job gave up permanently and nobody was told
#   filesReachable:false — the file store (Vulpes Library) does not answer
#
# `jobsFailed` is deliberately NOT alerted on. `failed` is the ordinary
# mid-backoff state — failJob sets it whenever attempts < max_attempts, with
# run_at pushed out 2^attempts minutes — so one seal.timestamp working through
# its 11-attempt, ~24-34h retry window would hold this alert open for a day and
# a half while the system is behaving exactly as designed. An alert that fires
# when nothing is wrong gets muted, and a muted alert is worse than none.
#
# `jobsDead` is a CUMULATIVE COUNTER, not a gauge: nothing clears a dead row
# except an operator's retry from the jobs dashboard. It stays non-zero after
# one real failure, so this alert latches until a human acts — which is the
# intent, but it does mean "resolve" means "retry or delete the row", not
# "wait".
#
# Configure in /opt/corsac/.env (parsed, never sourced — cron has a bare
# environment, same loader as deploy/backup.sh):
#   HEALTHCHECK_URL=http://127.0.0.1:3400/api/healthz      # optional
#   HEALTHCHECK_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'
#   HEALTHCHECK_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'
#
# $HEALTHCHECK_ALERT_MSG carries the reason, matching deploy/backup.sh's
# BACKUP_ALERT_MSG. With no alert command set this still logs, and the log is
# still the record — but nothing pages, so set one.
set -euo pipefail

COMPOSE_DIR=${COMPOSE_DIR:-/opt/corsac}

log() { echo "$(date '+%Y-%m-%dT%H:%M:%S%z') healthcheck: $*"; }

load_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      HEALTHCHECK_URL|HEALTHCHECK_ALERT_CMD|HEALTHCHECK_HEARTBEAT_CMD)
        [ -n "${!k:-}" ] && continue                # real env wins
        v=${v%%$'\r'}
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
        v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
        export "$k=$v" ;;
    esac
  done < "$f"
}
load_env

# The app publishes to loopback only (compose.prod.yaml maps 127.0.0.1:3400),
# so this is the same door the host nginx uses — and checking it directly
# rather than through nginx keeps a vhost problem from masquerading as an app
# problem, and vice versa.
URL=${HEALTHCHECK_URL:-http://127.0.0.1:3400/api/healthz}

alert() {
  log "ALERT: $*"
  [ -n "${HEALTHCHECK_ALERT_CMD:-}" ] && HEALTHCHECK_ALERT_MSG="$*" sh -c "$HEALTHCHECK_ALERT_CMD" >/dev/null 2>&1 || true
  exit 1
}

# No -f: healthz answers 503 with a BODY that says which check failed, and
# --fail would throw that body away and leave the alert saying only "curl
# exited 22". -o/-w splits body from status instead.
body=$(curl -sS -m 10 -o /dev/stdout -w '\n%{http_code}' "$URL" 2>/dev/null) || \
  alert "corsac healthz unreachable at $URL on $(hostname)"
code=$(printf '%s' "$body" | tail -1)
body=$(printf '%s' "$body" | sed '$d')

# Field reads are the same sed shape scripts/smoke.sh already uses on this
# endpoint — no jq on the box. `[ ]*` after the colon because a proxy or a
# future serializer may pretty-print, and a field that silently reads as empty
# would make every check pass.
field() { printf '%s' "$body" | sed -n "s/.*\"$1\":[ ]*\\([a-z0-9]*\\).*/\\1/p"; }

if [ "$code" != "200" ]; then
  alert "corsac healthz $code on $(hostname): db=$(field db) sealCert=$(field sealCert) secretOk=$(field secretOk)"
fi

[ "$(field ok)" = "true" ] || alert "corsac healthz ok=false on $(hostname): $body"

# Sealing-only faults: the app serves and ceremonies run, so this never shows
# up as a 503 or a user complaint — it shows up as documents that quietly stop
# being sealed. Reported separately from `ok` for exactly that reason.
[ "$(field secretOk)" = "true" ] || \
  alert "corsac APP_SECRET no longer opens the seal key on $(hostname): sealing is broken"

# The file store (Vulpes Library, when linked) is outside Corsac's own
# readiness on purpose; an older image has no field, which reads as fine.
[ "$(field filesReachable)" != "false" ] || \
  alert "corsac cannot reach its file store on $(hostname): uploads fail and signers cannot see their documents; check Vulpes Library"

dead=$(field jobsDead)
[ "${dead:-0}" = "0" ] || \
  alert "corsac has ${dead} DEAD job(s) on $(hostname) — a job gave up permanently and no handler alert fired; retry from the jobs dashboard"

log "ok: $body"
[ -n "${HEALTHCHECK_HEARTBEAT_CMD:-}" ] && sh -c "$HEALTHCHECK_HEARTBEAT_CMD" >/dev/null 2>&1 || true
exit 0
