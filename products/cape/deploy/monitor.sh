#!/usr/bin/env bash
# Steady-state watch for Cape's phone line (plan 08 P6, review plan change 7):
# a dark phone line says nothing on its own. Arctic's fleet watch
# (monitor-generic.sh, a symlink to products/arctic/deploy/monitor.sh; the
# deploy's `rsync -aL` ships the real file, as Admin's does) with Cape's
# constants, plus the two things only Cape has:
#
#   - the gate, not the plain health: /api/healthz/deploy answers 200 only while
#     the engine runs this commit, has reopened dispatch and its tick is live;
#   - the updater's journal: `interrupted`, `rollback-failed`, or `failed`
#     (with UPDATER_STOP_FIRST, a failed update can leave app and engine
#     stopped — the journal names what to run: ops runbook, Cape's row).
#
# Cron (root), every minute, installed by cape-deploy.yml:
#   * * * * * /opt/cape/deploy/monitor.sh >> /var/log/cape-monitor.log 2>&1
#
# It alerts after THREE failing minutes in a row (one engine restart is a
# minute of `engine_settling`, and every deploy stops the line for 1–3 minutes
# on purpose), then once on recovery — never every minute in between. It never
# restarts anything: the alert names the problem, the runbook names the fix.
#
# Configure in /opt/cape/.env:
#   MONITOR_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # $MONITOR_ALERT_MSG set
#   MONITOR_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # every healthy minute
# Prove the destination by hand: sudo /opt/cape/deploy/monitor.sh --test-alert
set -uo pipefail

export COMPOSE_DIR=${COMPOSE_DIR:-/opt/cape}
export COMPOSE_FILES=${COMPOSE_FILES:--f docker-compose.deploy.yml}
export APP_HEALTH_URL=${APP_HEALTH_URL:-http://127.0.0.1:3430/api/healthz/deploy}
# backup.sh dumps hourly; three missed hours is a schedule that stopped.
export MONITOR_BACKUP_DIR=${MONITOR_BACKUP_DIR:-$COMPOSE_DIR/backups}
export MONITOR_BACKUP_GLOB=${MONITOR_BACKUP_GLOB:-cape-*.dump.gpg}
export MONITOR_BACKUP_MAX_AGE_HOURS=${MONITOR_BACKUP_MAX_AGE_HOURS:-3}
AFTER=${MONITOR_ALERT_AFTER:-3}
STATE=${MONITOR_STATE_FILE:-/var/lib/cape-monitor.failures}

log() { echo "$(date -Is) monitor: $*"; }
envval() { sed -n "s/^$1=\(.*\)$/\1/p" "$COMPOSE_DIR/.env" 2>/dev/null | tail -1 | sed -e "s/^['\"]//" -e "s/['\"]$//"; }
alert_cmd=${MONITOR_ALERT_CMD:-$(envval MONITOR_ALERT_CMD)}
case "$alert_cmd" in '#'*) alert_cmd="" ;; esac
send() {
  if [ -z "$alert_cmd" ]; then
    echo "$(date -Is) monitor: ALERT NOT SENT — MONITOR_ALERT_CMD is unset in $COMPOSE_DIR/.env: $1" >&2
    return
  fi
  MONITOR_ALERT_MSG="$1" sh -c "$alert_cmd" >/dev/null 2>&1 \
    && log "alert sent: $1" || echo "$(date -Is) monitor: ALERT FAILED (exit $?): $1" >&2
}

# The generic checks, with alerting held back here (`true` is a no-op command,
# so it never pages on a single bad minute); it still sends the heartbeat on a
# healthy run. --test-alert passes through and is paged at once, below.
out=$(MONITOR_ALERT_CMD=true "$(dirname "$0")/monitor-generic.sh" "$@" 2>&1); rc=$?
printf '%s\n' "$out"
problems=$(printf '%s\n' "$out" | sed -n 's/.*monitor: FAILED — //p' | tail -1)

# The updater's journal: a state no healthy line is ever left in. The box updater (container foxden-updater, one
# per box) keeps one journal per product, under its app id.
cd "$COMPOSE_DIR" 2>/dev/null || exit 1
# shellcheck disable=SC2086  # COMPOSE_FILES is a word list
journal=$(docker exec foxden-updater cat /var/lib/updater/apps/cape-updater/journal.json 2>/dev/null || true)
jstate=$(printf '%s' "$journal" | sed -n 's/.*"state":"\([^"]*\)".*/\1/p')
case "$jstate" in
  interrupted|rollback-failed|failed)
    jerr=$(printf '%s' "$journal" | sed -n 's/.*"error":"\([^"]*\)".*/\1/p')
    log "PROBLEM: updater journal says $jstate${jerr:+: $jerr}"
    problems="${problems:+$problems; }updater journal: $jstate${jerr:+ ($jerr)}: read it before anything else"
    rc=1 ;;
esac

if [ "$rc" -eq 0 ]; then
  prev=$(cat "$STATE" 2>/dev/null || echo 0)
  [ "${prev:-0}" -ge "$AFTER" ] && send "cape RECOVERED on $(hostname) after $prev failing minutes"
  echo 0 > "$STATE"
  exit 0
fi

n=$(( $(cat "$STATE" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$STATE"
if [ "${1:-}" = --test-alert ] || [ "$n" -eq "$AFTER" ]; then
  send "cape unhealthy on $(hostname) for $n minute(s): ${problems:-see /var/log/cape-monitor.log}"
else
  log "failing minute $n (alert at $AFTER)"
fi
exit 1
