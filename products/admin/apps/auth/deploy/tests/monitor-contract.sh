#!/usr/bin/env bash
# Contract test for deploy/monitor.sh — the */5 cron that is Admin's only
# steady-state watch (ADMIN-8). Self-contained: stub `docker` and `curl` on
# PATH answer the way the real stack would in each scenario, and the alert /
# heartbeat commands in a throwaway .env write files the test reads back. So it
# exercises the real .env loading, the real wrapper -> monitor-generic.sh exec
# and the real report path, with no daemon and no network.
#
# Pins the pages this ticket promised: app down, database trouble (503), a
# container not healthy, a stale or missing backup, a deliberate --test-alert —
# and that a missing or broken alert destination is loud, never silent.
#
# Usage: deploy/tests/monitor-contract.sh
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../monitor.sh"
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }
assert_eq()       { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }
assert_contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3 in [$2])" ;; esac; }
assert_absent()   { case "$2" in *"$3"*) bad "$1 (unexpectedly present: $3)" ;; *) ok "$1" ;; esac; }

WORK=$(mktemp -d)
trap '[ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

STUB="$WORK/bin"; mkdir -p "$STUB"
# `docker compose ... ps --format json`: one object per line, from $PS_JSON.
cat > "$STUB/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "${PS_JSON:-}"
EOF
# The health probe. HEALTH=ok|db|down mirrors @codefox/shared's dbHealth.
# Every call's argv lands in curl-calls; Arctic's fleet check (section 3b,
# opt-in) also keeps its stdin and answers from FLEET=ok|bad|off.
cat > "$STUB/curl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$COMPOSE_DIR/curl-calls"
case "$*" in
  *fleet-check*)
    cat > "$COMPOSE_DIR/fleet-stdin"
    case "${FLEET:-ok}" in
      ok)  printf '\n200' ;;
      bad) printf '2 join_blocked on google_meet in the last 24h\n32%% of meetings failed in the last 7 days (8 of 25 finished)\n\n200' ;;
      off) printf '{"error":"CRON_SECRET not configured"}\n503' ;;
    esac
    exit 0 ;;
esac
case "${HEALTH:-ok}" in
  ok)   printf '{"ok":true,"version":"abc123"}\n200' ;;
  db)   printf '{"ok":false,"version":"abc123"}\n503' ;;
  down) printf '\n000'; exit 7 ;;
esac
EOF
chmod +x "$STUB/docker" "$STUB/curl"

HEALTHY_PS='{"Service":"db","State":"running","Health":"healthy"}
{"Service":"app","State":"running","Health":"healthy"}'

# One scenario: fresh stack dir, .env with whatever alert lines are given.
# Sets $rc, $out (stdout+stderr), $alert (message or empty), $beat (yes/empty).
run() { # <env-lines> [args...]
  local envlines=$1; shift
  S="$WORK/stack.$RANDOM"; mkdir -p "$S/backups"
  printf '%s\n' "$envlines" > "$S/.env"
  [ "${BACKUP:-fresh}" = fresh ] && touch "$S/backups/codefox_auth-20260925-013000.dump.gpg"
  [ "${BACKUP:-fresh}" = stale ] && touch -d '30 hours ago' "$S/backups/codefox_auth-20260924-013000.dump.gpg"
  out=$(cd "$S" && PATH="$STUB:$PATH" COMPOSE_DIR="$S" PS_JSON="${PS_JSON-$HEALTHY_PS}" \
        "$SCRIPT" "$@" 2>&1); rc=$?
  alert=$(cat "$S/alert" 2>/dev/null || true)
  beat=$( [ -e "$S/beat" ] && echo yes || true)
  calls=$(cat "$S/curl-calls" 2>/dev/null || true)
}
ALERTS="MONITOR_ALERT_CMD='printf %s \"\$MONITOR_ALERT_MSG\" > \"\$COMPOSE_DIR/alert\"'
MONITOR_HEARTBEAT_CMD='touch \"\$COMPOSE_DIR/beat\"'"

echo "--- healthy"
run "$ALERTS"
assert_eq "healthy exits 0" "$rc" 0
assert_eq "healthy sends the heartbeat" "$beat" yes
assert_eq "healthy sends no alert" "$alert" ""

echo "--- database trouble: app up, /api/health 503 {\"ok\":false}"
HEALTH=db run "$ALERTS"
assert_eq "503 exits 1" "$rc" 1
assert_contains "503 is named as such, not as 'did not answer'" "$alert" "answered HTTP 503"
assert_contains "503 message says what it means" "$alert" "cannot reach its database"
assert_eq "503 sends no heartbeat" "$beat" ""

echo "--- app unavailable: nothing listening"
HEALTH=down run "$ALERTS"
assert_eq "down exits 1" "$rc" 1
assert_contains "down alert" "$alert" "app health endpoint did not answer"

echo "--- a container stuck unhealthy"
PS_JSON='{"Service":"db","State":"running","Health":"unhealthy"}
{"Service":"app","State":"restarting","Health":""}' run "$ALERTS"
assert_eq "unhealthy container exits 1" "$rc" 1
assert_contains "db unhealthy named" "$alert" "container db is running but unhealthy"
assert_contains "app restarting named" "$alert" "container app is restarting"

echo "--- stale backup"
BACKUP=stale run "$ALERTS"
assert_eq "stale backup exits 1" "$rc" 1
assert_contains "stale backup alert" "$alert" "newest backup is older than 26h"

echo "--- no backup ever"
BACKUP=none run "$ALERTS"
assert_eq "missing backup exits 1" "$rc" 1
assert_contains "missing backup alert" "$alert" "no backup at all"

echo "--- a killed encryption's .part is not a backup"
BACKUP=none run "$ALERTS"
touch "$S/backups/codefox_auth-20260925-013000.dump.gpg.part"
out=$(cd "$S" && PATH="$STUB:$PATH" COMPOSE_DIR="$S" PS_JSON="$HEALTHY_PS" "$SCRIPT" 2>&1); rc=$?
assert_eq ".part alone still alerts" "$rc" 1

echo "--- deliberate test failure"
run "$ALERTS" --test-alert
assert_eq "--test-alert exits 1" "$rc" 1
assert_contains "--test-alert message is marked TEST" "$alert" "TEST "
assert_contains "--test-alert says nothing is wrong" "$alert" "nothing is actually wrong"
assert_eq "--test-alert sends no heartbeat" "$beat" ""

echo "--- no alert destination is loud"
HEALTH=db run ""
assert_eq "still exits 1" "$rc" 1
assert_contains "says the alert was not sent" "$out" "ALERT NOT SENT"
run ""
assert_eq "healthy without destinations exits 0" "$rc" 0
assert_contains "warns there is no heartbeat" "$out" "MONITOR_HEARTBEAT_CMD is unset"

echo "--- the env example's blank-with-a-comment line is blank, not a command"
HEALTH=db run "MONITOR_ALERT_CMD=                 # e.g. curl -fsS -m10 https://hc-ping.com/<id>/fail"
assert_contains "a commented blank is reported as unset" "$out" "ALERT NOT SENT"
assert_absent "and never as sent" "$out" "alert sent"

echo "--- an alert command that fails is loud"
HEALTH=db run "MONITOR_ALERT_CMD=exit 3"
assert_contains "names the failed alert" "$out" "ALERT FAILED — MONITOR_ALERT_CMD exited 3"

echo "--- the fleet check is opt-in: unset, nothing changes"
run "$ALERTS"
assert_eq "unset makes exactly one request, the health probe" "$(printf '%s\n' "$calls" | grep -c .)" 1
assert_absent "unset never asks for the fleet check" "$calls" "fleet-check"
assert_eq "unset stays healthy" "$rc" 0

FLEET_ENV="$ALERTS
MONITOR_FLEET_URL=http://127.0.0.1:3000/api/cron/fleet-check
CRON_SECRET=s3cret-fleet-value"

echo "--- the fleet check, set and quiet"
run "$FLEET_ENV"
assert_eq "quiet fleet exits 0" "$rc" 0
assert_eq "quiet fleet sends the heartbeat" "$beat" yes
assert_contains "asks for the text view" "$calls" "fleet-check?format=text"
assert_contains "reads the header from stdin" "$calls" "-H @-"
assert_contains "the secret goes on stdin" "$(cat "$S/fleet-stdin")" "X-Cron-Secret: s3cret-fleet-value"
assert_absent "the secret is never in argv" "$calls" "s3cret-fleet-value"

echo "--- the fleet check, set with problems"
FLEET=bad run "$FLEET_ENV"
assert_eq "fleet problems exit 1" "$rc" 1
assert_contains "each line is a problem" "$alert" "fleet: 2 join_blocked on google_meet in the last 24h"
assert_contains "the rate line too" "$alert" "fleet: 32% of meetings failed in the last 7 days (8 of 25 finished)"
assert_eq "fleet problems send no heartbeat" "$beat" ""

echo "--- the fleet check refusing is itself a problem"
FLEET=off run "$FLEET_ENV"
assert_eq "503 exits 1" "$rc" 1
assert_contains "503 is named" "$alert" "fleet check answered HTTP 503: the app has no CRON_SECRET"

echo "--- CRON_SECRET stays out of the commands' environment"
run "MONITOR_HEARTBEAT_CMD='env > \"\$COMPOSE_DIR/beat\"'
MONITOR_FLEET_URL=http://127.0.0.1:3000/api/cron/fleet-check
CRON_SECRET=s3cret-fleet-value"
assert_eq "heartbeat ran" "$beat" yes
assert_absent "the heartbeat command never sees the secret" "$(cat "$S/beat")" "s3cret-fleet-value"

echo "--- usage"
run "$ALERTS" --bogus
assert_eq "unknown flag exits 2" "$rc" 2
assert_absent "unknown flag sends nothing" "$alert" "unhealthy"

echo
echo "monitor-contract: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
