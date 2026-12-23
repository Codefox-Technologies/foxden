#!/usr/bin/env bash
# Library's watch (design §15.5): the suite's fleet monitor (monitor-generic.sh, a symlink to
# products/arctic/deploy/monitor.sh that the deploy's `rsync -aL` ships as a real file, as Admin's and
# Cape's do) with Library's constants, plus what only Library has:
#
#   - every service running: db, app (collab and, by default, the extractor run inside it), the renderer, and the
#     extractor's own service while WORKER_IN_APP=0 (the shared check sees
#     only running containers, and the updater stops app before its
#     snapshot). The renderer runs whether or not PDFs are on, and its healthcheck fails while it
#     cannot render (its self-test), which the shared check reports as unhealthy;
#   - the collab service's own health (live editing can be down while the app answers);
#   - the thresholds (/api/ops/metrics?format=text, lib/ops/alerts.ts): edit acknowledgement, the
#     update log and its compaction, clashes, extraction, credential flags, the outbox;
#   - what the last backup's proof found (backups/last-proof): one file the database refers to and the
#     copy lacks is always an alert. The backup's age is the shared check (MONITOR_BACKUP_MAX_AGE_HOURS);
#   - the updater's journal: `interrupted`, `rollback-failed` or `failed` (with UPDATER_STOP_FIRST, a
#     failed update can leave app (and collab with it) stopped; the journal names what to run).
#
# Cron (root), every minute, installed by library-deploy.yml:
#   * * * * * /opt/library/deploy/monitor.sh >> /var/log/library-monitor.log 2>&1
#
# Alerting: a set of problems that lasts MONITOR_ALERT_AFTER minutes in a row (3) runs MONITOR_ALERT_CMD
# once, with every problem in $MONITOR_ALERT_MSG. A different set (one more problem, or one fewer) is
# a new set and is told again once it has lasted as long; a number that moves inside a message is not.
# All clear after an alert is told once as RECOVERED. A deploy stops app (and collab with it) for a minute or
# two, under the three. The heartbeat (MONITOR_HEARTBEAT_CMD) goes out only on a minute with no
# problem at all. It never restarts anything: the alert names the problem, the runbook the fix.
#
# Configure in /opt/library/.env (.env.prod.example, "Alerts"):
#   MONITOR_ALERT_CMD='curl -fsS -m10 --data-raw "$MONITOR_ALERT_MSG" https://hc-ping.com/<id>/fail'
#   MONITOR_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'
# Prove the destination by hand: sudo /opt/library/deploy/monitor.sh --test-alert
set -uo pipefail

case "${1:-}" in --test-alert|"") ;; *) echo "usage: $0 [--test-alert]" >&2; exit 2 ;; esac

COMPOSE_DIR=${COMPOSE_DIR:-/opt/library}
export COMPOSE_DIR
export COMPOSE_FILES=${COMPOSE_FILES:--f docker-compose.deploy.yml}

log() { echo "$(date -Is) monitor: $*"; }
# One key out of .env, parsed like the shared loader: a blank value or a comment is unset.
envval() {
  local v
  v=$(sed -n "s/^$1=\(.*\)$/\1/p" "$COMPOSE_DIR/.env" 2>/dev/null | tail -1)
  v=${v%%$'\r'}; v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
  case "$v" in '#'*) v="" ;; esac
  v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
  printf '%s' "$v"
}

port=$(envval LIBRARY_PORT); port=${port:-3480}
collab_port=$(envval LIBRARY_COLLAB_PORT); collab_port=${collab_port:-3481}
export APP_HEALTH_URL=${APP_HEALTH_URL:-http://127.0.0.1:$port/api/health}
OPS_URL=${OPS_URL:-http://127.0.0.1:$port/api/ops/metrics?format=text}
COLLAB_HEALTH_URL=${COLLAB_HEALTH_URL:-http://127.0.0.1:$collab_port/health}
BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
# backup.sh runs nightly; 26 hours without a new dump is a night it did not.
export MONITOR_BACKUP_DIR=$BACKUP_DIR
export MONITOR_BACKUP_GLOB='library-*.dump.gpg'
age=${MONITOR_BACKUP_MAX_AGE_HOURS:-$(envval MONITOR_BACKUP_MAX_AGE_HOURS)}
export MONITOR_BACKUP_MAX_AGE_HOURS=${age:-26}
AFTER=${MONITOR_ALERT_AFTER:-3}
STATE=${MONITOR_STATE_FILE:-/var/lib/library-monitor.state}
SERVICES="db app renderer"
# The extractor is a process of app unless WORKER_IN_APP is off (its `extractor` profile then runs it apart):
# the same reading as the launcher's (scripts/run-app-and-collab.mjs), with compose's default of 1 when blank.
in_app=$(envval WORKER_IN_APP | tr '[:upper:]' '[:lower:]')
case "${in_app:-1}" in 1|true) ;; *) SERVICES="$SERVICES extractor" ;; esac
alert_cmd=${MONITOR_ALERT_CMD:-$(envval MONITOR_ALERT_CMD)}
heartbeat_cmd=${MONITOR_HEARTBEAT_CMD:-$(envval MONITOR_HEARTBEAT_CMD)}
host=$(hostname)

send() {
  if [ -z "$alert_cmd" ]; then
    echo "$(date -Is) monitor: ALERT NOT SENT, MONITOR_ALERT_CMD is unset in $COMPOSE_DIR/.env: $1" >&2
    return
  fi
  if MONITOR_ALERT_MSG="$1" sh -c "$alert_cmd" >/dev/null 2>&1; then log "alert sent: $1"
  else echo "$(date -Is) monitor: ALERT FAILED (exit $?): $1" >&2; fi
}

keys=(); msgs=()
problem() { keys+=("$1"); msgs+=("$2"); log "PROBLEM: $2"; }

# ── the shared checks: containers' health, the app answering, the backup's age ──────────────
# Its alert and heartbeat are held back here (`true` is a no-op command): this script decides both.
# Each problem it finds is keyed by its words without their digits, so a count that moves is the same
# problem.
out=$(MONITOR_ALERT_CMD=true MONITOR_HEARTBEAT_CMD=true "$(dirname "$0")/monitor-generic.sh" "$@" 2>&1)
# Its own verdict lines are this script's to say; its warnings and anything else pass through.
printf '%s\n' "$out" | grep -vE ' monitor: (PROBLEM: |FAILED|alert sent|healthy$)'
while IFS= read -r p; do
  [ -n "$p" ] && problem "box:$(printf '%s' "$p" | tr -d '0-9' | cut -c1-80)" "$p"
done < <(printf '%s\n' "$out" | sed -n 's/^[^ ]* monitor: PROBLEM: //p')

cd "$COMPOSE_DIR" 2>/dev/null || exit 1

# ── every service running ───────────────────────────────────────────────────────────────────
# shellcheck disable=SC2086  # COMPOSE_FILES is a word list
running=" $(docker compose $COMPOSE_FILES ps --services --status running 2>/dev/null | tr '\n' ' ') "
for svc in $SERVICES; do
  case "$running" in *" $svc "*) ;; *) problem "stopped:$svc" "$svc is not running" ;; esac
done

# ── the collab service serves editors ───────────────────────────────────────────────────────
resp=$(curl -sS -m 10 -w '\n%{http_code}' "$COLLAB_HEALTH_URL" 2>/dev/null) || true
code=${resp##*$'\n'}
case "$code:$resp" in
  200:*'"ok":true'*) ;;
  *) problem collab-health "the collab service's /health answered ${code:-nothing} at $COLLAB_HEALTH_URL: live editing is down" ;;
esac

# ── the thresholds (§15.5) ──────────────────────────────────────────────────────────────────
resp=$(curl -sS -m 20 -w '\n%{http_code}' "$OPS_URL" 2>/dev/null) || true
code=${resp##*$'\n'}
body=${resp%$'\n'*}
[ "$resp" = "$code" ] && body=""
if [ "$code" = 200 ]; then
  while IFS= read -r line; do
    [ -n "$line" ] && problem "ops:${line%%:*}" "$line"
  done <<<"$body"
else
  problem ops-unanswered "/api/ops/metrics answered ${code:-nothing}: the thresholds were not checked"
fi

# ── what the last backup's proof found ──────────────────────────────────────────────────────
proof=$(cat "$BACKUP_DIR/last-proof" 2>/dev/null || true)
missing=$(printf '%s' "$proof" | sed -n 's/.* missing=\([0-9]*\).*/\1/p')
if [ "${missing:-0}" -gt 0 ]; then
  problem backup-missing "the last backup ($(printf '%s' "$proof" | sed -n 's/.*dump=\([^ ]*\).*/\1/p')) found $missing file(s) the database refers to missing from the store or damaged: it was not kept (read /var/log/library-backup.log)"
fi

# ── the updater's journal (the box updater's, one journal per product under its app id) ───────────────────────────────────────────────────────────────
# shellcheck disable=SC2086  # COMPOSE_FILES is a word list
journal=$(docker exec foxden-updater cat /var/lib/updater/apps/library-updater/journal.json 2>/dev/null </dev/null || true)
jstate=$(printf '%s' "$journal" | sed -n 's/.*"state":"\([^"]*\)".*/\1/p')
case "$jstate" in
  interrupted|rollback-failed|failed)
    jerr=$(printf '%s' "$journal" | sed -n 's/.*"error":"\([^"]*\)".*/\1/p')
    problem "updater:$jstate" "updater journal says $jstate${jerr:+ ($jerr)}: read it before anything else" ;;
esac

# ── report ──────────────────────────────────────────────────────────────────────────────────
summary() { local s="" m; for m in "${msgs[@]+"${msgs[@]}"}"; do s="${s:+$s; }$m"; done; printf '%s' "$s"; }
if [ "${1:-}" = --test-alert ]; then
  send "TEST library on $host: $(summary)"
  exit 1
fi

signature=$(printf '%s\n' "${keys[@]+"${keys[@]}"}" | sort -u | tr '\n' '|')
signature=${signature%|}
{ read -r prev_count; read -r prev_alerted; read -r prev_signature; } 2>/dev/null < "$STATE" || true
if [ "${#keys[@]}" -eq 0 ]; then
  [ "${prev_alerted:-no}" = yes ] && send "library RECOVERED on $host"
  printf '0\nno\n\n' > "$STATE"
  log "healthy"
  if [ -z "$heartbeat_cmd" ]; then log "WARNING: MONITOR_HEARTBEAT_CMD is unset: if this box or its cron stops, nothing notices"
  else sh -c "$heartbeat_cmd" >/dev/null 2>&1 || log "WARNING: MONITOR_HEARTBEAT_CMD exited $?: the dead man's switch did not hear this run"; fi
  exit 0
fi

count=1
[ "$signature" = "${prev_signature:-}" ] && count=$(( ${prev_count:-0} + 1 ))
alerted=${prev_alerted:-no}
if [ "$count" -eq "$AFTER" ]; then
  send "library unhealthy on $host for $count minute(s): $(summary)"
  alerted=yes
else
  log "failing minute $count of this set (alert at $AFTER)"
fi
printf '%s\n%s\n%s\n' "$count" "$alerted" "$signature" > "$STATE"
exit 1
