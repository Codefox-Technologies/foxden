#!/bin/sh
# Contract test for the updater sidecar. Self-contained: no docker daemon,
# no busybox httpd. Stubs `docker`, `curl` and `sqlite3` on PATH, runs
# update.sh directly for each scenario and asserts the call sequence +
# journal transitions, then exercises handler.sh's auth/validation functions
# directly (sourced, not through a running httpd).
#
# The first half is Arctic, configured the way every Arctic box in the field
# is: ARCTIC_UPDATER_* names and no app id, so those scenarios are also the
# proof that the product-neutral config.sh left existing installs alone. The
# second half is the Postgres driver and the UPDATER_* names the other
# products use.
#
# Wired into .github/workflows/updater-verify.yml alongside shellcheck.
set -u

# shellcheck disable=SC1007 # `CDPATH=` deliberately blanks CDPATH before cd,
# it is not a (mistaken) empty-string assignment to a second variable.
UPDATER_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0

ok()   { PASS=$((PASS + 1)); echo "PASS: $1"; }
bad()  { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }

assert_eq() {
  # <label> <actual> <expected>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi
}

assert_contains() {
  # <label> <haystack> <needle>
  case "$2" in
    *"$3"*) ok "$1" ;;
    *) bad "$1 (log did not contain: $3)" ;;
  esac
}

assert_not_contains() {
  # <label> <haystack> <needle>
  case "$2" in
    *"$3"*) bad "$1 (log unexpectedly contained: $3)" ;;
    *) ok "$1" ;;
  esac
}

# ---------------------------------------------------------------------------
# Stub PATH: docker, curl, sqlite3
# ---------------------------------------------------------------------------
STUBBIN="$WORK/bin"
mkdir -p "$STUBBIN"

cat > "$STUBBIN/docker" <<'EOF'
#!/bin/sh
echo "docker $* TAG=${TAG:-} PROJECT=${COMPOSE_PROJECT_NAME:-}" >> "$CALL_LOG"
case "$*" in
  # The image the app container runs, which corroborates .env's TAG pin.
  "inspect "*"{{.Config.Image}}"*)
    [ -n "${STUB_RUNNING_TAG-}" ] && printf 'ghcr.io/x/app:%s\n' "$STUB_RUNNING_TAG"
    exit 0
    ;;
  # A UPDATER_HEALTHY_SERVICES container's own healthcheck. `new_unhealthy`
  # fails it until the rollback has brought the previous build back.
  "inspect "*"{{.State.Health.Status}}"*)
    case "${STUB_HEALTH:-healthy}" in
      new_unhealthy)
        if grep -q "up -d --pull never" "$CALL_LOG"; then echo healthy; else echo unhealthy; fi
        ;;
      *) echo "${STUB_HEALTH:-healthy}" ;;
    esac
    exit 0
    ;;
  # Where the stack directory is mounted from on the host. Unset is a
  # container with no such mount, which every scenario but the host_dir ones
  # runs as: compose stays where it was, as it always did.
  "inspect "*"{{range .Mounts}}"*)
    [ -n "${STUB_HOST_DIR-}" ] && printf '%s\n' "$STUB_HOST_DIR"
    exit 0
    ;;
  # update.sh asks its own container which compose project it belongs to.
  "inspect "*)
    printf '%s\n' "${STUB_PROJECT-codefox-recall}"
    exit 0
    ;;
  *" ps -q worker"*)
    echo workercontainerid
    exit 0
    ;;
  # The Postgres driver asks whether the database service is running before
  # it dumps. Running unless STUB_DB_STOPPED=1 — the update that first brings
  # a database service in, when it has never started.
  *" ps --status running -q "*)
    [ "${STUB_DB_STOPPED:-0}" = 1 ] || echo dbcontainerid
    exit 0
    ;;
  # Starting that service alone, and waiting for its healthcheck.
  *" up -d --wait "*)
    [ "${STUB_DB_UP_FAIL:-0}" = 1 ] && exit 1
    exit 0
    ;;
  # The app container's id, asked for the same corroboration.
  *" ps -q "*)
    [ -n "${STUB_RUNNING_TAG-}" ] && echo appcontainerid
    exit 0
    ;;
  # What update.sh derives its service list from. The default answers the way
  # a full-fleet appliance box renders — replicas, plus the two services the
  # sidecar must never touch, in compose's own map order rather than sorted,
  # because filtering and ordering are exactly what the derivation owes us.
  *" config --services"*)
    [ "${STUB_CONFIG_FAIL:-0}" = 1 ] && exit 1
    printf '%s\n' ${STUB_SERVICES:-stt updater app bot-service-3 caddy bot-service bot-service-4 bot-service-2}
    exit 0
    ;;
  # Matched on the subcommand, not on a fixed `-f docker-compose.yml`: an
  # install wearing a sizing overlay runs a longer chain, which is the whole
  # point of the single-bot scenario below.
  *" pull "*)
    [ "${STUB_PULL_FAIL:-0}" = 1 ] && exit 1
    # once: the first pull fails and the second passes (another stack's prune raced it).
    if [ "${STUB_PULL_FAIL:-0}" = once ] && [ "$(grep -c ' pull ' "$CALL_LOG")" -le 1 ]; then exit 1; fi
    exit 0
    ;;
  # The Postgres driver runs its client inside the database container. The
  # dump writes bytes to stdout (update.sh redirects them into the snapshot);
  # the table-of-contents check and the restore read the snapshot on stdin.
  *" exec -T "*"pg_dump"*)
    [ "${STUB_PG_DUMP_FAIL:-0}" = 1 ] && exit 1
    echo "PGDMP stub-custom-format-dump"
    exit 0
    ;;
  *" exec -T "*"pg_restore -l"*)
    cat >/dev/null
    exit 0
    ;;
  *" exec -T "*"DROP DATABASE"*)
    cat >/dev/null
    [ "${STUB_PG_RESTORE_FAIL:-0}" = 1 ] && exit 1
    exit 0
    ;;
  "login "*)
    # The token arrives on stdin; drain it so the pipe never sees EPIPE.
    cat >/dev/null
    # The daemon's words for each way a sign-in fails: 1 is the token refused.
    case "${STUB_LOGIN_FAIL:-0}" in
      1) echo 'Error response from daemon: Get "https://ghcr.io/v2/": unauthorized' >&2; exit 1 ;;
      timeout) echo 'Error response from daemon: Get "https://ghcr.io/v2/": context deadline exceeded' >&2; exit 1 ;;
      other) echo 'Error response from daemon: Get "https://ghcr.io/v2/": x509: certificate signed by unknown authority' >&2; exit 1 ;;
    esac
    exit 0
    ;;
  *" up -d"*)
    if [ "${STUB_UP_FAIL:-0}" = 1 ]; then exit 1; fi
    # `forward`: the new build's `up -d` fails (a migration that errors), the rollback's does not.
    case "$*" in *"--pull never"*) ;; *) [ "${STUB_UP_FAIL:-0}" = forward ] && exit 1 ;; esac
    exit 0
    ;;
  # The entrypoint finds a stopped service's containers by their compose labels.
  "ps -aq --filter "*)
    svc=$(printf '%s' "$*" | sed -n 's/.*com.docker.compose.service=\([a-z0-9_-]*\).*/\1/p')
    echo "cid-$svc"
    exit 0
    ;;
  *" stop "*)
    [ "${STUB_STOP_FAIL:-0}" = 1 ] && exit 1
    exit 0
    ;;
esac
exit 0
EOF

cat > "$STUBBIN/curl" <<'EOF'
#!/bin/sh
echo "curl $*" >> "$CALL_LOG"
# A bot's health: busy (one meeting) for the first STUB_BUSY_POLLS asks,
# idle after. Counted apart from the app's health so the version answers
# below keep their numbering.
case "$*" in
  *":8787/health"*)
    b=$(cat "$CALL_COUNT_FILE.bot" 2>/dev/null || echo 0)
    b=$((b + 1))
    echo "$b" > "$CALL_COUNT_FILE.bot"
    if [ "$b" -le "${STUB_BUSY_POLLS:-0}" ]; then
      echo '{"ok":true,"active":1,"maxConcurrent":1,"connecting":false}'
    else
      echo '{"ok":true,"active":0,"maxConcurrent":1,"connecting":false}'
    fi
    exit 0
    ;;
esac
n=$(cat "$CALL_COUNT_FILE" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$CALL_COUNT_FILE"

if [ "$n" -eq 1 ]; then
  version=$STUB_PREV
elif [ "${STUB_MODE:-}" = "happy" ]; then
  version=$STUB_NEW
# The app answers with the new build until the rollback puts the old one back.
elif [ "${STUB_MODE:-}" = "happy_until_rollback" ]; then
  if grep -q "up -d --pull never" "$CALL_LOG"; then version=$STUB_PREV; else version=$STUB_NEW; fi
# The previous build answers only after STUB_ROLLBACK_SLOW polls of the rollback (Cape's engine settles for a minute).
elif [ "${STUB_MODE:-}" = "slow_rollback" ] && grep -q "up -d --pull never" "$CALL_LOG"; then
  r=$(cat "$CALL_COUNT_FILE.rb" 2>/dev/null || echo 0); r=$((r + 1)); echo "$r" > "$CALL_COUNT_FILE.rb"
  if [ "$r" -gt "${STUB_ROLLBACK_SLOW:-0}" ]; then version=$STUB_PREV; else version=""; fi
elif [ "${STUB_MODE:-}" = "timeout_rollback_fail" ] && [ "$n" -gt 41 ]; then
  version="stuck-tag-that-never-matches"
else
  version=$STUB_PREV
fi
printf '{"ok":true,"version":"%s"}\n' "$version"
EOF

cat > "$STUBBIN/sqlite3" <<'EOF'
#!/bin/sh
echo "sqlite3 $*" >> "$CALL_LOG"
case "$*" in
  *".backup"*)
    [ "${STUB_SNAPSHOT_FAIL:-0}" = 1 ] && exit 1
    snap=$(printf '%s' "$*" | sed -n "s/.*\.backup '\([^']*\)'.*/\1/p")
    [ -n "$snap" ] && echo "stub-sqlite-snapshot" > "$snap"
    exit 0
    ;;
  *"integrity_check"*)
    echo ok
    exit 0
    ;;
  *".restore"*)
    [ "${STUB_RESTORE_FAIL:-0}" = 1 ] && exit 1
    exit 0
    ;;
esac
exit 0
EOF

chmod +x "$STUBBIN/docker" "$STUBBIN/curl" "$STUBBIN/sqlite3"
export PATH="$STUBBIN:$PATH"
export ARCTIC_UPDATER_LIB_DIR="$UPDATER_DIR"
# Nothing the developer's shell or CI exports may configure a scenario.
unset UPDATER_APP_ID UPDATER_SNAPSHOT UPDATER_HEALTH_URL UPDATER_STATE_DIR UPDATER_STACK_DIR \
  UPDATER_DATA_DIR UPDATER_POLL_SEC UPDATER_SERVICES UPDATER_EXCLUDE UPDATER_WRITERS \
  UPDATER_MIN_FREE_GB UPDATER_REGISTRY UPDATER_REGISTRY_USERNAME UPDATER_REGISTRY_TOKEN \
  UPDATER_SECRET UPDATER_APPLY_LOCK UPDATER_HOLD_LOCK UPDATER_BLIND_KEY_FILE UPDATER_LIB_DIR \
  UPDATER_BUSY_URLS UPDATER_BUSY_WAIT_SEC UPDATER_BUSY_POLL_SEC UPDATER_HEALTHY_SERVICES \
  UPDATER_STOP_FIRST UPDATER_ROLLBACK_POLLS

PREV_TAG="111111111111111111111111111111111111111a"
NEW_TAG="222222222222222222222222222222222222222b"

run_scenario() {
  # <name> <extra-env-assignments...>
  name=$1
  shift

  SCEN_DIR="$WORK/$name"
  rm -rf "$SCEN_DIR"
  mkdir -p "$SCEN_DIR/stack" "$SCEN_DIR/state"
  printf 'TAG=%s\nOTHER=1\n' "${STUB_ENV_TAG:-oldvalue}" > "$SCEN_DIR/stack/.env"
  # STUB_OVERRIDE=1: the operator wrote a compose.override.yaml beside the stack.
  [ -n "${STUB_OVERRIDE:-}" ] && : > "$SCEN_DIR/stack/compose.override.yaml"
  # SEED_SNAPSHOTS=<n>: n older pre-update snapshots already in the state dir.
  i=0
  while [ "$i" -lt "${SEED_SNAPSHOTS:-0}" ]; do
    i=$((i + 1))
    touch -t "20260901010${i}" "$SCEN_DIR/state/pre-update-old$i-20260901T0100${i}0Z.db"
  done

  CALL_LOG="$SCEN_DIR/calls.log"
  CALL_COUNT_FILE="$SCEN_DIR/curl_count"
  : > "$CALL_LOG"

  export CALL_LOG CALL_COUNT_FILE
  export STUB_PREV=$PREV_TAG STUB_NEW=$NEW_TAG
  export ARCTIC_UPDATER_STATE_DIR="$SCEN_DIR/state"
  export ARCTIC_UPDATER_STACK_DIR="$SCEN_DIR/stack"
  export ARCTIC_UPDATER_DATA_DIR="$SCEN_DIR/stack"
  export ARCTIC_UPDATER_HEALTH_URL="http://app:3000/api/health"
  export ARCTIC_UPDATER_POLL_SEC=0
  unset STUB_PULL_FAIL STUB_UP_FAIL STUB_SNAPSHOT_FAIL STUB_RESTORE_FAIL STUB_MODE STUB_RUNNING_TAG
  unset STUB_SERVICES STUB_CONFIG_FAIL COMPOSE_FILE ARCTIC_UPDATER_SERVICES
  unset STUB_PG_DUMP_FAIL STUB_PG_RESTORE_FAIL STUB_DB_STOPPED STUB_DB_UP_FAIL STUB_PROJECT COMPOSE_PROJECT_NAME STUB_BUSY_POLLS STUB_HEALTH STUB_STOP_FAIL UPDATER_STOP_FIRST
  unset STUB_HOST_DIR STUB_ROLLBACK_SLOW UPDATER_ROLLBACK_POLLS UPDATER_RESTART
  unset UPDATER_BUSY_URLS UPDATER_BUSY_WAIT_SEC UPDATER_BUSY_POLL_SEC
  unset UPDATER_APP_ID UPDATER_SNAPSHOT UPDATER_HEALTH_URL UPDATER_WRITERS UPDATER_EXCLUDE \
    UPDATER_MIN_FREE_GB UPDATER_REGISTRY_USERNAME UPDATER_REGISTRY_TOKEN UPDATER_SERVICES \
    UPDATER_SNAPSHOT_KEEP UPDATER_HEALTHY_SERVICES
  for kv in "$@"; do
    export "${kv?}"
  done

  "$UPDATER_DIR/update.sh" "$NEW_TAG" >"$SCEN_DIR/stdout.log" 2>&1
  RC=$?
  export RC
  JOURNAL=$(cat "$SCEN_DIR/state/journal.json" 2>/dev/null || echo '{}')
  LOG=$(cat "$CALL_LOG")
  ENV_FILE_CONTENTS=$(cat "$SCEN_DIR/stack/.env")
}

# count_files <glob-expanded paths...> — how many exist (an unmatched glob
# arrives as itself).
count_files() {
  n=0
  for f in "$@"; do [ -e "$f" ] && n=$((n + 1)); done
  echo "$n"
}

journal_state_of() {
  printf '%s' "$1" | sed -n 's/.*"state":"\([^"]*\)".*/\1/p'
}

# ---- Scenario 1: happy path -------------------------------------------
run_scenario happy STUB_MODE=happy
state=$(journal_state_of "$JOURNAL")
assert_eq "happy: journal state succeeded" "$state" "succeeded"
assert_contains "happy: pull ran" "$LOG" "compose -f docker-compose.yml pull"
assert_contains "happy: sqlite3 .backup ran" "$LOG" ".backup"
assert_contains "happy: up -d ran with new tag" "$LOG" "up -d app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$NEW_TAG"
assert_contains "happy: the derived list is the fleet's, sorted and filtered" "$LOG" "compose -f docker-compose.yml config --services"
assert_not_contains "happy: the sidecar never names updater" "$LOG" " updater"
assert_not_contains "happy: the sidecar never names caddy" "$LOG" " caddy"
assert_not_contains "happy: up -d never passes --remove-orphans" "$LOG" "--remove-orphans"
assert_contains "happy: TAG= written to .env" "$ENV_FILE_CONTENTS" "TAG=$NEW_TAG"
assert_not_contains "happy: no pull pair, no login" "$LOG" "docker login"
assert_not_contains "happy: with no mount found, compose stays where it was" "$LOG" "--project-directory"
assert_not_contains "happy: an update leaves an unchanged container alone" "$LOG" "--force-recreate"

# ---- Scenario 1e: a restart is the same sequence, with every container recreated
# The build asked for is the one running, so `up -d` on its own would change
# nothing; the snapshot, the health gate and the way back are an update's.
run_scenario restart STUB_MODE=happy UPDATER_RESTART=1
assert_eq "restart: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "restart: every container is recreated" "$LOG" "up -d --force-recreate app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$NEW_TAG"
assert_contains "restart: the database is still snapshotted first" "$LOG" ".backup"
assert_not_contains "restart: orphans are still never removed" "$LOG" "--remove-orphans"

# ---- Scenario 1b: a meeting in progress holds the restart ------------------
# Two polls see a bot in a call, the third sees it free: the update waits,
# then goes ahead. The pull still runs first; nothing restarts while busy.
run_scenario busy_then_idle STUB_MODE=happy STUB_BUSY_POLLS=2 UPDATER_BUSY_POLL_SEC=1
assert_eq "busy_then_idle: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "busy_then_idle: asked every bot" "$LOG" "http://bot-service-4:8787/health"
assert_contains "busy_then_idle: said it was waiting" "$(cat "$SCEN_DIR/stdout.log")" "meeting(s) in progress; waiting"
assert_contains "busy_then_idle: up -d ran" "$LOG" "up -d app bot-service"

# ---- Scenario 1c: meetings outlast the wait ---------------------------------
run_scenario busy_timeout STUB_MODE=happy STUB_BUSY_POLLS=999 UPDATER_BUSY_WAIT_SEC=0
assert_eq "busy_timeout: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "busy_timeout: says why" "$JOURNAL" "still being recorded"
assert_contains "busy_timeout: journal says nothing changed" "$JOURNAL" '"changed":false'
assert_not_contains "busy_timeout: no snapshot taken" "$LOG" ".backup"
assert_not_contains "busy_timeout: nothing restarted" "$LOG" " up -d"

# ---- Scenario 1d: a product with no bots waits for nothing -----------------
run_scenario busy_none STUB_MODE=happy STUB_BUSY_POLLS=999 "ARCTIC_UPDATER_SERVICES=app"
assert_eq "busy_none: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_not_contains "busy_none: no bot asked" "$LOG" ":8787/health"

# ---- Scenario 1a: snapshot retention -----------------------------------
# snapshots_after <name> <seed> <scenario args...> - runs the scenario with
# <seed> older snapshots already in the state dir and leaves how many survive
# in SNAP_KEPT. The reset is in here because forgetting it is what leaks a
# seed into the next scenario; $SCEN_DIR and $JOURNAL stay set for the
# assertions each case adds of its own.
snapshots_after() {
  _s_name=$1 SEED_SNAPSHOTS=$2
  shift 2
  run_scenario "$_s_name" "$@"
  SEED_SNAPSHOTS=0
  SNAP_KEPT=$(count_files "$SCEN_DIR"/state/pre-update-*)
}

# Three older snapshots plus this update's: a success keeps the newest two
# (this one and the latest older one) and removes the rest.
snapshots_after keep_snapshots 3 STUB_MODE=happy
assert_eq "keep_snapshots: two snapshots remain" "$SNAP_KEPT" "2"
assert_contains "keep_snapshots: this update's snapshot is kept" "$(ls "$SCEN_DIR/state")" "pre-update-$PREV_TAG-"
assert_contains "keep_snapshots: the newest older one is kept" "$(ls "$SCEN_DIR/state")" "pre-update-old3-"

# A failure BEFORE the snapshot prunes nothing: it took no new one.
snapshots_after keep_on_failure 3 STUB_PULL_FAIL=1
assert_eq "keep_on_failure: nothing pruned" "$SNAP_KEPT" "3"

# A failure AFTER it does prune: the bound is the snapshot step, not success,
# so a bad build applied hourly cannot pile one dump per attempt on the disk.
snapshots_after keep_on_rollback 3 STUB_MODE=timeout_rollback_ok
assert_eq "keep_on_rollback: journal state rolled-back" "$(journal_state_of "$JOURNAL")" "rolled-back"
assert_eq "keep_on_rollback: a rolled-back update is still bounded" "$SNAP_KEPT" "2"

# UPDATER_SNAPSHOT_KEEP is the only limit: the prune keeps KEEP - 1 and this
# update's own snapshot makes KEEP.
snapshots_after keep_five 6 STUB_MODE=happy UPDATER_SNAPSHOT_KEEP=5
assert_eq "keep_five: KEEP=5 keeps five snapshots" "$SNAP_KEPT" "5"

# Whether the box was touched is journaled, so the loop can tell a pull that
# failed from an update that failed.
assert_contains "changed: a success journals changed true" "$(cat "$WORK/happy/state/journal.json")" '"changed":true'
assert_contains "changed: a failed pull journals changed false" "$(cat "$WORK/keep_on_failure/state/journal.json")" '"changed":false'

# ---- Scenario 2: pull fails --------------------------------------------
run_scenario pull_fails STUB_PULL_FAIL=1
state=$(journal_state_of "$JOURNAL")
assert_eq "pull_fails: journal state failed" "$state" "failed"
assert_not_contains "pull_fails: no up -d in log" "$LOG" "up -d"
assert_contains "pull_fails: .env untouched" "$ENV_FILE_CONTENTS" "TAG=oldvalue"

# A failed pull is asked for three times before it fails the update, and one
# that passes on a later attempt goes on as if nothing happened.
assert_eq "pull_fails: the pull was tried three times" "$(printf '%s\n' "$LOG" | grep -c ' pull ')" "3"
run_scenario pull_fails_once STUB_MODE=happy STUB_PULL_FAIL=once
state=$(journal_state_of "$JOURNAL")
assert_eq "pull_fails_once: journal state succeeded" "$state" "succeeded"
assert_eq "pull_fails_once: the pull was tried twice" "$(printf '%s\n' "$LOG" | grep -c ' pull ')" "2"
assert_contains "pull_fails_once: up -d ran with new tag" "$LOG" "up -d app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$NEW_TAG"

# ---- Scenario 3: snapshot fails ----------------------------------------
run_scenario snapshot_fails STUB_SNAPSHOT_FAIL=1
state=$(journal_state_of "$JOURNAL")
assert_eq "snapshot_fails: journal state failed" "$state" "failed"
assert_not_contains "snapshot_fails: no up -d in log" "$LOG" "up -d"

# ---- Scenario 4: health gate times out, rollback succeeds --------------
run_scenario timeout_rollback_ok STUB_MODE=timeout_rollback_ok
state=$(journal_state_of "$JOURNAL")
assert_eq "timeout_rollback_ok: journal state rolled-back" "$state" "rolled-back"
up_count=$(printf '%s\n' "$LOG" | grep -c "compose -f docker-compose.yml up -d")
assert_eq "timeout_rollback_ok: exactly two up -d calls" "$up_count" "2"
assert_contains "timeout_rollback_ok: first up -d used new tag" "$LOG" "up -d app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$NEW_TAG"
assert_contains "timeout_rollback_ok: second up -d used prev tag" "$LOG" "up -d --pull never app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$PREV_TAG"
# The rollback image is already on this disk. Going back to the registry for it
# means a registry outage (or an expired pull token) — a common REASON for the
# update to have failed — also takes out the recovery.
assert_contains "timeout_rollback_ok: rollback never contacts the registry" "$LOG" "up -d --pull never"
assert_not_contains "timeout_rollback_ok: forward leg still respects pull_policy" "$LOG" "up -d --pull never app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$NEW_TAG"
# The database, not just the containers: the new image migrated the file on
# boot, so the previous version has to come back on the pre-update snapshot.
# `app` (the one writer) is stopped first, the snapshot is put back with the
# inverse of the `.backup` that took it, and only then do the old containers
# start. Asserted by line order in the stub log.
line_of() { printf '%s\n' "$LOG" | grep -n -F -- "$1" | head -1 | cut -d: -f1; }
stop_at=$(line_of "compose -f docker-compose.yml stop app")
restore_at=$(line_of ".restore")
rollback_at=$(line_of "up -d --pull never")
assert_contains "timeout_rollback_ok: the snapshot is restored with sqlite3 .restore" "$LOG" "sqlite3 $SCEN_DIR/stack/recall.db .restore '$SCEN_DIR/state/pre-update-$PREV_TAG-"
if [ -n "$stop_at" ] && [ -n "$restore_at" ] && [ "$stop_at" -lt "$restore_at" ]; then ok "timeout_rollback_ok: app is stopped before the snapshot goes back"; else bad "timeout_rollback_ok: app is stopped before the snapshot goes back (stop=$stop_at restore=$restore_at)"; fi
if [ -n "$restore_at" ] && [ -n "$rollback_at" ] && [ "$restore_at" -lt "$rollback_at" ]; then ok "timeout_rollback_ok: the snapshot goes back before the old containers start"; else bad "timeout_rollback_ok: the snapshot goes back before the old containers start (restore=$restore_at rollback=$rollback_at)"; fi

# ---- Scenario 4a: the snapshot cannot be put back --------------------------
# Rolling the containers back onto a database the new image already migrated
# is the failure this step exists to prevent, so a failed restore is
# `rollback-failed` with app left stopped — never a second `up -d`.
run_scenario restore_fails STUB_MODE=timeout_rollback_ok STUB_RESTORE_FAIL=1
state=$(journal_state_of "$JOURNAL")
assert_eq "restore_fails: journal state rollback-failed" "$state" "rollback-failed"
assert_contains "restore_fails: app was stopped for the restore" "$LOG" "compose -f docker-compose.yml stop app"
assert_not_contains "restore_fails: no rollback up -d on a migrated database" "$LOG" "up -d --pull never"
assert_contains "restore_fails: the error names the snapshot" "$JOURNAL" "pre-update-$PREV_TAG-"

# ---- Scenario 4b: PREV_TAG from /api/health is not a 40-hex sha ----------
# The health answer is interpolated into the snapshot filename and into
# `TAG=$PREV_TAG docker compose ...`. Anything that is not a tag this install
# could have been given must fold to "no previous version" instead.
run_scenario prev_tag_garbage STUB_MODE=timeout_rollback_ok STUB_PREV='$(touch /tmp/pwned); rm -rf /'
state=$(journal_state_of "$JOURNAL")
assert_eq "prev_tag_garbage: refuses to roll back to an unvetted version" "$state" "rollback-failed"
assert_contains "prev_tag_garbage: snapshot filename falls back to 'unknown'" "$LOG" "pre-update-unknown-"
assert_not_contains "prev_tag_garbage: garbage never reaches a command line" "$LOG" "pwned"
assert_not_contains "prev_tag_garbage: no rollback up -d was attempted" "$LOG" "up -d --pull never"

# ---- Scenario 5: rollback also fails ------------------------------------
run_scenario timeout_rollback_fail STUB_MODE=timeout_rollback_fail
state=$(journal_state_of "$JOURNAL")
assert_eq "timeout_rollback_fail: journal state rollback-failed" "$state" "rollback-failed"
# The snapshot is the recovery, so it leaves the pattern the next update prunes.
assert_contains "timeout_rollback_fail: the journal names the kept snapshot" "$JOURNAL" "/recovery-pre-update-$PREV_TAG-"
assert_eq "timeout_rollback_fail: no prunable snapshot is left" \
  "$(count_files "$SCEN_DIR"/state/pre-update-*)" "0"
assert_eq "timeout_rollback_fail: the kept snapshot is on disk" \
  "$(count_files "$SCEN_DIR"/state/recovery-pre-update-*)" "1"

# ---- Scenario 5a: the app does not answer, .env still has the pin ----------
# The rollback target comes from the TAG .env started the app at — but only
# once the running container's own image says the pin is what it is running.
STUB_ENV_TAG=$PREV_TAG
run_scenario prev_from_env STUB_MODE=timeout_rollback_ok STUB_PREV= STUB_RUNNING_TAG="$PREV_TAG"
assert_contains "prev_from_env: prevTag is .env's TAG" "$JOURNAL" "\"prevTag\":\"$PREV_TAG\""
assert_contains "prev_from_env: the rollback starts the pinned build" "$LOG" "up -d --pull never app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$PREV_TAG"

# A pin the running container contradicts is NOT a rollback target: `.env`
# lags what a box serves whenever something other than this sidecar rolled it,
# and going back to it would run older code on the schema the snapshot just
# captured.
run_scenario prev_from_env_drift STUB_MODE=timeout_rollback_ok STUB_PREV= STUB_RUNNING_TAG="$NEW_TAG"
assert_eq "prev_from_env_drift: a contradicted pin is no previous version" "$(journal_state_of "$JOURNAL")" "rollback-failed"
assert_contains "prev_from_env_drift: the snapshot is kept for the operator" "$JOURNAL" "/recovery-pre-update-unknown-"
assert_not_contains "prev_from_env_drift: nothing is rolled back onto it" "$LOG" "up -d --pull never"
unset STUB_ENV_TAG

# ---- Scenario 6: a single-bot install -------------------------------------
# The regression this suite missed. An install that chose
# docker-compose.single-bot.yml records the pair in .env as COMPOSE_FILE, and
# env_file hands it to this container. Until 10 Sep 2026 update.sh hardcoded
# `-f docker-compose.yml`, which OVERRODE that — so the sidecar rendered the
# base file's four-bot fleet and `up -d` named bot-service-2/3/4 by hand, on
# the box whose overlay parks them behind an unactivated profile precisely
# because three more Chromium containers at ~1 GB resident do not fit. Two
# assertions, because either half alone still breaks it: the overlay has to
# reach the command line, AND the service list has to come from what that
# chain renders rather than from a literal.
run_scenario single_bot STUB_MODE=happy \
  COMPOSE_FILE=docker-compose.yml:docker-compose.single-bot.yml \
  "STUB_SERVICES=app bot-service caddy stt updater"
state=$(journal_state_of "$JOURNAL")
assert_eq "single_bot: journal state succeeded" "$state" "succeeded"
assert_contains "single_bot: the overlay rides the -f chain" "$LOG" "compose -f docker-compose.yml -f docker-compose.single-bot.yml config --services"
assert_contains "single_bot: pull ran against the overlay" "$LOG" "compose -f docker-compose.yml -f docker-compose.single-bot.yml pull app bot-service stt"
assert_contains "single_bot: up -d ran the rendered services only" "$LOG" "up -d app bot-service stt TAG=$NEW_TAG"
assert_not_contains "single_bot: bot-service-2 is never started" "$LOG" "bot-service-2"
assert_not_contains "single_bot: bot-service-3 is never started" "$LOG" "bot-service-3"
assert_not_contains "single_bot: bot-service-4 is never started" "$LOG" "bot-service-4"
assert_not_contains "single_bot: the sidecar never names updater" "$LOG" " updater"
assert_not_contains "single_bot: the sidecar never names caddy" "$LOG" " caddy"

# ---- Scenario 6a: the operator's compose.override.yaml --------------------
# A bare `docker compose` reads it; an explicit -f list drops it. On an internal-TLS box it is what makes the apps
# trust the private certificate authority, so an update must keep it.
STUB_OVERRIDE=1 run_scenario override STUB_MODE=happy
unset STUB_OVERRIDE
assert_contains "override: the operator's file is read last" "$LOG" "compose -f docker-compose.yml -f compose.override.yaml pull"

# ---- Scenario 6b: the sidecar signs itself in before the pull -------------
# Codefox's own box, 14 Sep 2026: `foxden update` brought the sidecar up and
# its `compose pull` answered `unauthorized`. The socket is the host's daemon
# but auth is the client's config, and this container had none. The pair in
# .env (env_file) is what the host was signed in with; the sidecar uses it
# too, token over stdin, and refuses legibly when it is rejected.
run_scenario login_ok STUB_MODE=happy RECALL_REGISTRY_USERNAME=codefox-bot RECALL_REGISTRY_TOKEN=s3cret-pull-token
state=$(journal_state_of "$JOURNAL")
assert_eq "login_ok: journal state succeeded" "$state" "succeeded"
assert_contains "login_ok: signed into the manifest's registry host, token on stdin" "$LOG" "docker login ghcr.io -u codefox-bot --password-stdin"
assert_not_contains "login_ok: the token never reaches a command line" "$LOG" "s3cret-pull-token"
login_at=$(line_of "docker login")
pull_at=$(line_of "compose -f docker-compose.yml pull")
if [ -n "$login_at" ] && [ -n "$pull_at" ] && [ "$login_at" -lt "$pull_at" ]; then ok "login_ok: sign-in precedes the pull"; else bad "login_ok: sign-in precedes the pull (login=$login_at pull=$pull_at)"; fi

run_scenario login_mirror STUB_MODE=happy RECALL_REGISTRY=registry.example.net/codefox
assert_contains "login_mirror: a mirror in RECALL_REGISTRY is the host signed into" "$LOG" "docker login registry.example.net -u codefox-bot"
unset RECALL_REGISTRY

run_scenario login_fails STUB_LOGIN_FAIL=1
state=$(journal_state_of "$JOURNAL")
assert_eq "login_fails: journal state failed" "$state" "failed"
assert_contains "login_fails: the error names the pull token" "$JOURNAL" "RECALL_REGISTRY_TOKEN"
assert_not_contains "login_fails: no pull after a rejected token" "$LOG" " pull "
assert_contains "login_fails: .env untouched" "$ENV_FILE_CONTENTS" "TAG=oldvalue"

# 21 Oct 2026: a timeout reaching ghcr.io was reported as a rejected token.
# Docker's words decide: unreachable is not refused, and anything else is
# said without a guess at the cause.
run_scenario login_unreachable STUB_LOGIN_FAIL=timeout
assert_eq "login_unreachable: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "login_unreachable: the box could not reach the registry" "$JOURNAL" "could not reach the registry at ghcr.io"
assert_contains "login_unreachable: the token was not the problem" "$JOURNAL" "the pull token was not the problem"
assert_not_contains "login_unreachable: no advice to re-issue the token" "$JOURNAL" "Re-issue"
assert_not_contains "login_unreachable: no pull" "$LOG" " pull "
assert_contains "login_unreachable: docker's words reach the log" "$(cat "$SCEN_DIR/stdout.log")" "context deadline exceeded"
assert_not_contains "login_unreachable: the token never reaches the log" "$(cat "$SCEN_DIR/stdout.log")" "s3cret-pull-token"
run_scenario login_other STUB_LOGIN_FAIL=other
assert_contains "login_other: the sign-in failed, said without a guess" "$JOURNAL" "Signing in to the registry at ghcr.io failed"
assert_not_contains "login_other: the token is not blamed" "$JOURNAL" "Re-issue"
unset RECALL_REGISTRY_USERNAME RECALL_REGISTRY_TOKEN STUB_LOGIN_FAIL

# ---- Scenario 7: ARCTIC_UPDATER_SERVICES still narrows it ------------------
# The derivation is the default, not a replacement: an operator who names the
# list in .env gets exactly that list, and no render is asked for at all.
run_scenario services_override STUB_MODE=happy "ARCTIC_UPDATER_SERVICES=app"
assert_eq "services_override: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "services_override: up -d ran the named service" "$LOG" "up -d app TAG=$NEW_TAG"
assert_not_contains "services_override: nothing else was started" "$LOG" "bot-service"
assert_not_contains "services_override: no render is asked for" "$LOG" "config --services"

# ---- Scenario 8: the updater/caddy guard ----------------------------------
# Filtering happens inside the derivation, so a hand-written list in .env is
# now the only route by which either name can reach the command line. That is
# what this guard is for; nothing may be pulled or started before it runs.
run_scenario services_guard "ARCTIC_UPDATER_SERVICES=app updater"
assert_eq "services_guard: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "services_guard: the refusal names the rule" "$JOURNAL" "refusing to touch the updater itself or the TLS edge"
assert_not_contains "services_guard: nothing was pulled" "$LOG" "pull"
assert_not_contains "services_guard: nothing was started" "$LOG" "up -d"

# ---- Scenario 9: the project will not render ------------------------------
# A COMPOSE_FILE naming a file this container cannot see lands here. The list
# comes back empty, and empty must never fall through to `up -d` with no
# service names — that starts EVERY service, which is the updater recreating
# itself mid-sequence and caddy bouncing, by the one path that never reaches
# the guard above.
run_scenario config_fails STUB_CONFIG_FAIL=1
assert_eq "config_fails: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "config_fails: the refusal points at COMPOSE_FILE" "$JOURNAL" "Check COMPOSE_FILE in .env"
assert_not_contains "config_fails: nothing was pulled" "$LOG" "pull"
assert_not_contains "config_fails: never a bare up -d" "$LOG" "up -d"
assert_contains "config_fails: .env untouched" "$ENV_FILE_CONTENTS" "TAG=oldvalue"

# ===========================================================================
# The product-neutral half: UPDATER_* names, the Postgres driver, refusals
# ===========================================================================
PG_ENV="UPDATER_APP_ID=pampas-updater UPDATER_SNAPSHOT=pg:db UPDATER_HEALTH_URL=http://app:3000/api/healthz"
PG_SERVICES="STUB_SERVICES=worker db updater migrate app"

# ---- Scenario 10: Postgres, happy path --------------------------------------
# shellcheck disable=SC2086 # PG_ENV is a list of assignments, split on purpose.
run_scenario pg_happy STUB_MODE=happy $PG_ENV "$PG_SERVICES"
assert_eq "pg_happy: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "pg_happy: the dump ran inside the db container" "$LOG" "compose -f docker-compose.yml exec -T db sh -c"
assert_contains "pg_happy: the dump's table of contents was read back" "$LOG" "exec -T db pg_restore -l"
assert_not_contains "pg_happy: no SQLite on a Postgres product" "$LOG" "sqlite3"
assert_contains "pg_happy: up -d includes db and the one-shot migrate" "$LOG" "up -d app db migrate worker TAG=$NEW_TAG"
assert_contains "pg_happy: the snapshot path is journalled" "$JOURNAL" ".pgdump"
assert_not_contains "pg_happy: nothing was stopped on the way up" "$LOG" " stop "
assert_contains "pg_happy: TAG= written to .env" "$ENV_FILE_CONTENTS" "TAG=$NEW_TAG"
snap_count=$(find "$SCEN_DIR/state" -name 'pre-update-*.pgdump' | wc -l | tr -d ' ')
assert_eq "pg_happy: one dump on disk" "$snap_count" "1"

# ---- Scenario 11: Postgres, the gate fails and the dump goes back ------------
# shellcheck disable=SC2086
run_scenario pg_rollback STUB_MODE=timeout_rollback_ok $PG_ENV "$PG_SERVICES"
assert_eq "pg_rollback: journal state rolled-back" "$(journal_state_of "$JOURNAL")" "rolled-back"
stop_at=$(line_of "compose -f docker-compose.yml stop app migrate worker")
drop_at=$(line_of "DROP DATABASE")
rollback_at=$(line_of "up -d --pull never")
if [ -n "$stop_at" ] && [ -n "$drop_at" ] && [ "$stop_at" -lt "$drop_at" ]; then ok "pg_rollback: every writer but db stops before the restore"; else bad "pg_rollback: every writer but db stops before the restore (stop=$stop_at drop=$drop_at)"; fi
if [ -n "$drop_at" ] && [ -n "$rollback_at" ] && [ "$drop_at" -lt "$rollback_at" ]; then ok "pg_rollback: the dump goes back before the old containers start"; else bad "pg_rollback: the dump goes back before the old containers start (drop=$drop_at rollback=$rollback_at)"; fi
assert_not_contains "pg_rollback: db itself is never stopped" "$LOG" "stop app db"
assert_contains "pg_rollback: .env keeps the pin it had" "$ENV_FILE_CONTENTS" "TAG=oldvalue"

# ---- Scenario 11a: the app is on the new build, but the worker never is healthy
# Culpeo's shape (CLI-31): the worker serves no version, so its own
# healthcheck is part of the gate, and failing it rolls back the database and
# both containers exactly as a failed version check does.
# shellcheck disable=SC2086
run_scenario pg_worker_unhealthy STUB_MODE=happy_until_rollback STUB_HEALTH=new_unhealthy \
  UPDATER_HEALTHY_SERVICES=worker $PG_ENV "$PG_SERVICES"
assert_eq "pg_worker_unhealthy: journal state rolled-back" "$(journal_state_of "$JOURNAL")" "rolled-back"
assert_contains "pg_worker_unhealthy: the worker's own healthcheck was read" "$LOG" "inspect workercontainerid --format {{.State.Health.Status}}"
assert_contains "pg_worker_unhealthy: the dump went back" "$LOG" "DROP DATABASE"
assert_contains "pg_worker_unhealthy: app and worker came back on the old build" "$LOG" "up -d --pull never app db migrate worker TAG=$PREV_TAG"
assert_contains "pg_worker_unhealthy: the journal says which check failed" "$JOURNAL" "app version and worker health"
assert_contains "pg_worker_unhealthy: .env keeps the pin it had" "$ENV_FILE_CONTENTS" "TAG=oldvalue"

# ---- Scenario 11b: the same gate, both healthy -----------------------------
# shellcheck disable=SC2086
run_scenario pg_worker_healthy STUB_MODE=happy UPDATER_HEALTHY_SERVICES=worker $PG_ENV "$PG_SERVICES"
assert_eq "pg_worker_healthy: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "pg_worker_healthy: the worker's healthcheck was read" "$LOG" "{{.State.Health.Status}}"
assert_not_contains "pg_worker_healthy: nothing rolled back" "$LOG" "DROP DATABASE"

# ---- Scenario 11c: without the setting, no container health is read -------
assert_not_contains "pg_happy: no healthcheck read when UPDATER_HEALTHY_SERVICES is empty" "$(cat "$WORK/pg_happy/calls.log")" "State.Health"

# ---- Scenario 12: Postgres, the dump fails -----------------------------------
# shellcheck disable=SC2086
run_scenario pg_dump_fails STUB_PG_DUMP_FAIL=1 $PG_ENV "$PG_SERVICES"
assert_eq "pg_dump_fails: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_not_contains "pg_dump_fails: no up -d after a failed dump" "$LOG" "up -d"
snap_count=$(find "$SCEN_DIR/state" -name 'pre-update-*' | wc -l | tr -d ' ')
assert_eq "pg_dump_fails: the partial dump is not left behind" "$snap_count" "0"

# ---- Scenario 13: Postgres, the restore fails --------------------------------
# shellcheck disable=SC2086
run_scenario pg_restore_fails STUB_MODE=timeout_rollback_ok STUB_PG_RESTORE_FAIL=1 $PG_ENV "$PG_SERVICES"
assert_eq "pg_restore_fails: journal state rollback-failed" "$(journal_state_of "$JOURNAL")" "rollback-failed"
assert_not_contains "pg_restore_fails: no rollback up -d on a migrated database" "$LOG" "up -d --pull never"
assert_contains "pg_restore_fails: the error names the dump" "$JOURNAL" ".pgdump"

# ---- Scenario 13a: the update that brings the database service in ------------
# Arctic's move off SQLite: the compose file gains `db`, which has never run.
# The sidecar starts it (alone, waiting for its healthcheck) before the dump,
# rather than refusing the update because there is nothing to exec into.
# shellcheck disable=SC2086
run_scenario pg_db_first_start STUB_MODE=happy STUB_DB_STOPPED=1 $PG_ENV "$PG_SERVICES"
assert_eq "pg_db_first_start: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "pg_db_first_start: asked whether db runs" "$LOG" "compose -f docker-compose.yml ps --status running -q db"
assert_contains "pg_db_first_start: started db alone, waiting for it" "$LOG" "compose -f docker-compose.yml up -d --wait db TAG="
started_at=$(line_of "up -d --wait db")
dump_at=$(line_of "pg_dump")
apply_at=$(line_of "up -d app db migrate worker")
if [ -n "$started_at" ] && [ -n "$dump_at" ] && [ "$started_at" -lt "$dump_at" ]; then ok "pg_db_first_start: db starts before the dump"; else bad "pg_db_first_start: db starts before the dump (start=$started_at dump=$dump_at)"; fi
if [ -n "$dump_at" ] && [ -n "$apply_at" ] && [ "$dump_at" -lt "$apply_at" ]; then ok "pg_db_first_start: the dump still precedes the apply"; else bad "pg_db_first_start: the dump still precedes the apply (dump=$dump_at apply=$apply_at)"; fi

# The same update failing its gate: the (empty) dump goes back, and the
# previous build comes up beside a running database it does not use.
# shellcheck disable=SC2086
run_scenario pg_db_first_rollback STUB_MODE=timeout_rollback_ok STUB_DB_STOPPED=1 $PG_ENV "$PG_SERVICES"
assert_eq "pg_db_first_rollback: journal state rolled-back" "$(journal_state_of "$JOURNAL")" "rolled-back"
assert_contains "pg_db_first_rollback: the dump went back" "$LOG" "DROP DATABASE"
assert_contains "pg_db_first_rollback: the previous build came back" "$LOG" "up -d --pull never app db migrate worker TAG=$PREV_TAG"

# A running database is never started (or recreated) by the snapshot step.
assert_not_contains "pg_happy: a running db is not started again" "$(cat "$WORK/pg_happy/calls.log")" "up -d --wait"

# Starting it fails: the update is refused with nothing applied.
# shellcheck disable=SC2086
run_scenario pg_db_start_fails STUB_MODE=happy STUB_DB_STOPPED=1 STUB_DB_UP_FAIL=1 $PG_ENV "$PG_SERVICES"
assert_eq "pg_db_start_fails: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "pg_db_start_fails: says the snapshot failed" "$JOURNAL" "snapshot could not be taken"
assert_not_contains "pg_db_start_fails: no dump attempted" "$LOG" "pg_dump"
assert_not_contains "pg_db_start_fails: nothing applied" "$LOG" "up -d app"
assert_contains "pg_db_start_fails: journal says nothing changed" "$JOURNAL" '"changed":false'

# ---- Scenario 13b: Arctic on Postgres --------------------------------------
# Arctic's compose file names its snapshot (pg:db:arctic:arctic) on a box that
# still carries the legacy app id and ARCTIC_* names. The explicit value wins
# over the sqlite:/data/recall.db default — the file the Postgres build only
# reads once, and whose snapshot would restore nothing it writes.
run_scenario arctic_pg STUB_MODE=happy UPDATER_SNAPSHOT=pg:db:arctic:arctic \
  "STUB_SERVICES=stt updater app db caddy bot-service"
assert_eq "arctic_pg: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "arctic_pg: the dump ran in db as arctic/arctic" "$LOG" "sh arctic arctic"
assert_not_contains "arctic_pg: no SQLite snapshot" "$LOG" "sqlite3"
assert_contains "arctic_pg: db is among the updated services" "$LOG" "up -d app bot-service db stt TAG=$NEW_TAG"
run_scenario arctic_pg_rollback STUB_MODE=timeout_rollback_ok UPDATER_SNAPSHOT=pg:db:arctic:arctic \
  "STUB_SERVICES=stt updater app db caddy bot-service"
assert_eq "arctic_pg_rollback: journal state rolled-back" "$(journal_state_of "$JOURNAL")" "rolled-back"
assert_contains "arctic_pg_rollback: every writer but db stops (the Postgres default, not SQLite's app)" "$LOG" "compose -f docker-compose.yml stop app bot-service stt"
assert_not_contains "arctic_pg_rollback: no SQLite restore" "$LOG" "sqlite3"

# ---- Scenario 14: a named db and user reach the container as arguments -------
run_scenario pg_named STUB_MODE=happy UPDATER_APP_ID=fennec-updater UPDATER_SNAPSHOT=pg:postgres:crm:crm_owner \
  UPDATER_HEALTH_URL=http://app:3000/api/health "STUB_SERVICES=app postgres"
assert_eq "pg_named: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "pg_named: db and user are positional, not spliced" "$LOG" "sh crm crm_owner"

# ---- Scenario 15: a product that is not Arctic must say what its database is --
run_scenario no_snapshot_named STUB_MODE=happy UPDATER_APP_ID=fennec-updater UPDATER_HEALTH_URL=http://app:3000/api/health
assert_eq "no_snapshot_named: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "no_snapshot_named: the refusal names the setting" "$JOURNAL" "UPDATER_SNAPSHOT is not set"
assert_not_contains "no_snapshot_named: nothing was pulled" "$LOG" "pull"
assert_contains "no_snapshot_named: .env untouched" "$ENV_FILE_CONTENTS" "TAG=oldvalue"

# ARCTIC_UPDATER_HEALTH_URL is blanked: run_scenario sets it for the Arctic
# half, and a fallback that found it would hide exactly the refusal under test.
run_scenario no_health_named STUB_MODE=happy UPDATER_APP_ID=fennec-updater UPDATER_SNAPSHOT=none ARCTIC_UPDATER_HEALTH_URL=
assert_eq "no_health_named: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "no_health_named: the refusal names the setting" "$JOURNAL" "UPDATER_HEALTH_URL is not set"

run_scenario bad_pg_spec STUB_MODE=happy UPDATER_APP_ID=fennec-updater UPDATER_HEALTH_URL=http://app:3000/api/health \
  'UPDATER_SNAPSHOT=pg:db;touch /tmp/pwned'
assert_eq "bad_pg_spec: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_not_contains "bad_pg_spec: nothing reached a command line" "$LOG" "pwned"

# ---- Scenario 16: none is a choice, and it is honoured ------------------------
run_scenario snapshot_none STUB_MODE=timeout_rollback_ok UPDATER_APP_ID=admin-updater UPDATER_SNAPSHOT=none \
  UPDATER_HEALTH_URL=http://app:3000/api/health "STUB_SERVICES=app"
assert_eq "snapshot_none: rolls back without a database step" "$(journal_state_of "$JOURNAL")" "rolled-back"
assert_not_contains "snapshot_none: no dump" "$LOG" "pg_dump"
assert_not_contains "snapshot_none: no sqlite" "$LOG" "sqlite3"
assert_not_contains "snapshot_none: nothing stopped" "$LOG" " stop "

# ---- Scenario 16b: the compose project comes from the sidecar's own label ---
run_scenario project_label STUB_MODE=happy STUB_PROJECT=pampas
assert_contains "project_label: pull addresses the real project, not /stack's basename" "$LOG" "pull app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$NEW_TAG PROJECT=pampas"
assert_contains "project_label: up -d does too" "$LOG" "up -d app bot-service bot-service-2 bot-service-3 bot-service-4 stt TAG=$NEW_TAG PROJECT=pampas"

run_scenario project_env STUB_MODE=happy STUB_PROJECT=ignored COMPOSE_PROJECT_NAME=from-env
assert_contains "project_env: an explicit COMPOSE_PROJECT_NAME wins" "$LOG" "PROJECT=from-env"
assert_not_contains "project_env: the label is not asked for" "$LOG" "com.docker.compose.project"

run_scenario project_unknown STUB_MODE=happy STUB_PROJECT=
assert_eq "project_unknown: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "project_unknown: the refusal says why" "$JOURNAL" "which compose project"
assert_not_contains "project_unknown: nothing was pulled" "$LOG" " pull "

# ---- Scenario 16b2: compose runs at the stack's host path --------------------
# A relative bind (`./bot-debug`) is resolved by compose against its project
# directory and read by the daemon as a HOST path, so compose has to be given
# the directory this container's mount comes from, not /stack. The stack's
# own .env must still be the one read and rewritten, through the link.
HOST_DIR="$WORK/host_dir-host/opt/codefox-recall"
run_scenario host_dir STUB_MODE=happy "STUB_HOST_DIR=$HOST_DIR"
assert_eq "host_dir: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_contains "host_dir: pull runs at the host path" "$LOG" "compose --project-directory $HOST_DIR -f docker-compose.yml pull app"
assert_contains "host_dir: up -d does too" "$LOG" "compose --project-directory $HOST_DIR -f docker-compose.yml up -d app"
assert_eq "host_dir: the host path reaches the mounted stack" \
  "$(cd "$HOST_DIR" 2>/dev/null && pwd -P)" "$(cd "$SCEN_DIR/stack" && pwd -P)"
assert_contains "host_dir: the pin lands in the stack's own .env" "$ENV_FILE_CONTENTS" "TAG=$NEW_TAG"
# The container's filesystem outlives the update: the next one finds the link.
echo 0 > "$CALL_COUNT_FILE"
"$UPDATER_DIR/update.sh" "$NEW_TAG" >"$SCEN_DIR/stdout2.log" 2>&1
assert_eq "host_dir: a second update finds its link and succeeds" \
  "$(journal_state_of "$(cat "$SCEN_DIR/state/journal.json")")" "succeeded"

# An install directory that is an empty directory in the image (/opt, /srv).
HOST_DIR="$WORK/host_dir_empty-host/srv"
mkdir -p "$HOST_DIR"
run_scenario host_dir_empty STUB_MODE=happy "STUB_HOST_DIR=$HOST_DIR"
assert_eq "host_dir_empty: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
assert_eq "host_dir_empty: the empty directory became the link" \
  "$(cd "$HOST_DIR" 2>/dev/null && pwd -P)" "$(cd "$SCEN_DIR/stack" && pwd -P)"

# One the image already uses (/app holds these scripts): refused, untouched.
HOST_DIR="$WORK/host_dir_taken-host/app"
mkdir -p "$HOST_DIR"
echo keep > "$HOST_DIR/update.sh"
run_scenario host_dir_taken STUB_MODE=happy "STUB_HOST_DIR=$HOST_DIR"
assert_eq "host_dir_taken: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "host_dir_taken: the refusal names the directory" "$JOURNAL" "$HOST_DIR, is a path the updater"
assert_not_contains "host_dir_taken: nothing was pulled" "$LOG" " pull "
assert_eq "host_dir_taken: what was there is left alone" "$(ls -A "$HOST_DIR")" "update.sh"

run_scenario host_dir_odd STUB_MODE=happy "STUB_HOST_DIR=/opt/my stack"
assert_eq "host_dir_odd: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "host_dir_odd: the refusal says why" "$JOURNAL" "not a plain absolute path"
assert_not_contains "host_dir_odd: nothing was pulled" "$LOG" " pull "

# ---- Scenario 16c: the pin lands on its own line ---------------------------
# A .env whose last line has no newline — what foxden's seed writer produced
# before it was fixed — must not have TAG glued onto that line's value.
run_scenario pin_no_newline STUB_MODE=happy
printf 'OTHER=1\nUPDATER_SECRET=abc' > "$SCEN_DIR/stack/.env"
"$UPDATER_DIR/update.sh" "$NEW_TAG" >"$SCEN_DIR/stdout2.log" 2>&1
ENV_FILE_CONTENTS=$(cat "$SCEN_DIR/stack/.env")
assert_contains "pin_no_newline: the previous value is intact" "$ENV_FILE_CONTENTS" "$(printf 'UPDATER_SECRET=abc\nTAG=%s' "$NEW_TAG")"
last_byte=$(tail -c 1 "$SCEN_DIR/stack/.env" | od -An -c | tr -d ' ')
assert_eq "pin_no_newline: the file still ends in a newline" "$last_byte" '\n'

# ---- Scenario 16d: rewriting an existing pin keeps the file (and its owner) --
run_scenario pin_rewrite STUB_MODE=happy
inode_before=$(ls -i "$SCEN_DIR/stack/.env" | awk '{print $1}')
echo 0 > "$CALL_COUNT_FILE"
"$UPDATER_DIR/update.sh" "$NEW_TAG" >"$SCEN_DIR/stdout2.log" 2>&1
inode_after=$(ls -i "$SCEN_DIR/stack/.env" | awk '{print $1}')
assert_eq "pin_rewrite: .env is rewritten in place, not replaced (owner and mode kept)" "$inode_after" "$inode_before"
assert_contains "pin_rewrite: TAG moved" "$(cat "$SCEN_DIR/stack/.env")" "TAG=$NEW_TAG"
assert_not_contains "pin_rewrite: no temp file left behind" "$(ls -a "$SCEN_DIR/stack")" ".env.tmp"

# ---- Scenario 17: the disk floor ------------------------------------------------
# shellcheck disable=SC2086
run_scenario disk_floor STUB_MODE=happy UPDATER_MIN_FREE_GB=99999999 $PG_ENV "$PG_SERVICES"
assert_eq "disk_floor: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "disk_floor: the refusal says how much is needed" "$JOURNAL" "needs 99999999G"
assert_not_contains "disk_floor: nothing was pulled" "$LOG" "pull"
# An update sent with a hold (`foxden update --tag` with automatic updates on) and refused here changed nothing, so it
# holds nothing: the loop must not stay off every build until a newer one is published.
printf '{"state":"starting","tag":"%s","source":"manual","changed":false,"hold":true}' "$NEW_TAG" > "$SCEN_DIR/state/journal.json"
"$UPDATER_DIR/update.sh" "$NEW_TAG" >/dev/null 2>&1
assert_contains "disk_floor: a refusal before anything changed leaves no hold" "$(cat "$SCEN_DIR/state/journal.json")" '"hold":false'
# A restart is not a change of version: refused, it keeps the hold the last update left.
printf '{"state":"starting","tag":"%s","source":"manual","changed":false,"hold":true,"heldDigest":"sha256:x"}' "$NEW_TAG" > "$SCEN_DIR/state/journal.json"
UPDATER_RESTART=1 "$UPDATER_DIR/update.sh" "$NEW_TAG" >/dev/null 2>&1
assert_contains "disk_floor: a refused restart keeps an earlier hold" "$(cat "$SCEN_DIR/state/journal.json")" '"hold":true,"heldDigest":"sha256:x"'

# ---- Scenario 18: the product-neutral pull pair wins, and is the one named -----
# shellcheck disable=SC2086
run_scenario login_generic STUB_LOGIN_FAIL=1 UPDATER_REGISTRY_USERNAME=bot UPDATER_REGISTRY_TOKEN=generic-token \
  RECALL_REGISTRY_USERNAME=codefox-bot RECALL_REGISTRY_TOKEN=recall-token $PG_ENV "$PG_SERVICES"
assert_contains "login_generic: signed in with the UPDATER_ pair" "$LOG" "docker login ghcr.io -u bot --password-stdin"
assert_contains "login_generic: the error names UPDATER_REGISTRY_TOKEN" "$JOURNAL" "(UPDATER_REGISTRY_TOKEN)"
unset RECALL_REGISTRY_USERNAME RECALL_REGISTRY_TOKEN STUB_LOGIN_FAIL

# ---- Scenario 19: UPDATER_EXCLUDE widens the guard -------------------------------
run_scenario exclude_guard UPDATER_APP_ID=pulse-updater UPDATER_SNAPSHOT=none UPDATER_HEALTH_URL=http://api:3001/api/health \
  "UPDATER_EXCLUDE=caddy minio" "UPDATER_SERVICES=api minio"
assert_eq "exclude_guard: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "exclude_guard: the refusal names the service" "$JOURNAL" "includes minio"
run_scenario exclude_derived STUB_MODE=happy UPDATER_APP_ID=pulse-updater UPDATER_SNAPSHOT=none \
  UPDATER_HEALTH_URL=http://api:3001/api/health "UPDATER_EXCLUDE=caddy minio" "STUB_SERVICES=web minio api updater"
assert_contains "exclude_derived: the derived list drops it" "$LOG" "up -d api web TAG=$NEW_TAG"

# ---- Scenario 20: UPDATER_STOP_FIRST stops the writers before the snapshot ------
# Cape (stage 11 P1c): its engine decides calls against the schema. Compose runs
# `migrate` before it recreates the engine, so without this the old engine keeps
# deciding against the new schema while it migrates. Opt-in: unset is pg_happy.
CAPE_SERVICES="STUB_SERVICES=db updater migrate app engine"
# shellcheck disable=SC2086
run_scenario stop_first STUB_MODE=happy $PG_ENV "$CAPE_SERVICES" "UPDATER_STOP_FIRST=engine app"
assert_eq "stop_first: journal state succeeded" "$(journal_state_of "$JOURNAL")" "succeeded"
pull_at=$(line_of " pull ")
stop_at=$(line_of "compose -f docker-compose.yml stop engine app")
dump_at=$(line_of "pg_dump")
up_at=$(line_of "up -d app db engine migrate")
if [ -n "$pull_at" ] && [ -n "$stop_at" ] && [ "$pull_at" -lt "$stop_at" ]; then ok "stop_first: the pull comes first (nothing stops for a pull that fails)"; else bad "stop_first: the pull comes first (pull=$pull_at stop=$stop_at)"; fi
if [ -n "$stop_at" ] && [ -n "$dump_at" ] && [ "$stop_at" -lt "$dump_at" ]; then ok "stop_first: the writers stop before the dump"; else bad "stop_first: the writers stop before the dump (stop=$stop_at dump=$dump_at)"; fi
if [ -n "$dump_at" ] && [ -n "$up_at" ] && [ "$dump_at" -lt "$up_at" ]; then ok "stop_first: the dump comes before up -d"; else bad "stop_first: the dump comes before up -d (dump=$dump_at up=$up_at)"; fi
assert_not_contains "stop_first: nothing is started again on the happy path" "$LOG" " start "

# shellcheck disable=SC2086
run_scenario stop_first_dump_fails STUB_PG_DUMP_FAIL=1 $PG_ENV "$CAPE_SERVICES" "UPDATER_STOP_FIRST=engine app"
assert_eq "stop_first_dump_fails: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_contains "stop_first_dump_fails: the stopped writers are started again" "$LOG" "compose -f docker-compose.yml start engine app"
assert_not_contains "stop_first_dump_fails: no up -d" "$LOG" "up -d"
assert_contains "stop_first_dump_fails: says they were started again" "$JOURNAL" "started again"

# shellcheck disable=SC2086
run_scenario stop_first_stop_fails STUB_STOP_FAIL=1 $PG_ENV "$CAPE_SERVICES" "UPDATER_STOP_FIRST=engine app"
assert_eq "stop_first_stop_fails: journal state failed" "$(journal_state_of "$JOURNAL")" "failed"
assert_not_contains "stop_first_stop_fails: no dump" "$LOG" "pg_dump"
assert_not_contains "stop_first_stop_fails: no up -d" "$LOG" "up -d"
assert_contains "stop_first_stop_fails: whatever did stop is started again" "$LOG" "start engine app"

# shellcheck disable=SC2086
run_scenario stop_first_unknown STUB_MODE=happy $PG_ENV "$CAPE_SERVICES" "UPDATER_STOP_FIRST=engine worker"
assert_eq "stop_first_unknown: a name the install does not run is refused" "$(journal_state_of "$JOURNAL")" "failed"
assert_not_contains "stop_first_unknown: nothing stopped" "$LOG" " stop "
assert_contains "stop_first_unknown: the error names it" "$JOURNAL" "worker"

# shellcheck disable=SC2086
run_scenario stop_first_db STUB_MODE=happy $PG_ENV "$CAPE_SERVICES" "UPDATER_STOP_FIRST=db app"
assert_eq "stop_first_db: the database itself is never stopped first" "$(journal_state_of "$JOURNAL")" "failed"
assert_not_contains "stop_first_db: nothing stopped" "$LOG" " stop "

# shellcheck disable=SC2086
run_scenario stop_first_bad STUB_MODE=happy $PG_ENV "$CAPE_SERVICES" 'UPDATER_STOP_FIRST=app;touch /tmp/pwned'
assert_eq "stop_first_bad: a name outside the alphabet is a config error" "$(journal_state_of "$JOURNAL")" "failed"
assert_not_contains "stop_first_bad: nothing pulled" "$LOG" " pull "

# ---- Scenario 20a: with UPDATER_STOP_FIRST, a failed `up -d` rolls back (review F2 C2) --------
# Cape's writers were stopped for the snapshot, and compose v5 removes them before it runs a recreated `migrate`.
# A migration that errors fails the whole `up -d`, leaving nothing running and a database migrated up to the failing
# file: the phone line dark until a human restores by hand. So with the setting (and only with it: the journal of
# every other product still says "failed" as before), it is a rollback like a failed gate.
# shellcheck disable=SC2086
run_scenario stop_first_up_fails STUB_MODE=timeout_rollback_ok STUB_UP_FAIL=forward $PG_ENV "$CAPE_SERVICES" "UPDATER_STOP_FIRST=engine app"
assert_eq "stop_first_up_fails: journal state rolled-back" "$(journal_state_of "$JOURNAL")" "rolled-back"
drop_at=$(line_of "DROP DATABASE")
rollback_at=$(line_of "up -d --pull never app db engine migrate TAG=$PREV_TAG")
if [ -n "$drop_at" ] && [ -n "$rollback_at" ] && [ "$drop_at" -lt "$rollback_at" ]; then ok "stop_first_up_fails: the snapshot goes back, then the previous build starts"; else bad "stop_first_up_fails: restore then rollback (drop=$drop_at rollback=$rollback_at)"; fi
assert_contains "stop_first_up_fails: the journal says starting failed" "$JOURNAL" "failed to start"
assert_contains "stop_first_up_fails: .env keeps the pin it had" "$ENV_FILE_CONTENTS" "TAG=oldvalue"

# shellcheck disable=SC2086
run_scenario up_fails_without_stop_first STUB_MODE=timeout_rollback_ok STUB_UP_FAIL=forward $PG_ENV "$PG_SERVICES"
assert_eq "up_fails_without_stop_first: every other product keeps today's journal" "$(journal_state_of "$JOURNAL")" "failed"
assert_not_contains "up_fails_without_stop_first: and nothing is restored" "$LOG" "DROP DATABASE"

# shellcheck disable=SC2086
run_scenario stop_first_up_fails_no_prev STUB_MODE=timeout_rollback_ok STUB_UP_FAIL=forward STUB_PREV= $PG_ENV "$CAPE_SERVICES" "UPDATER_STOP_FIRST=engine app"
assert_eq "stop_first_up_fails_no_prev: no previous version is rollback-failed" "$(journal_state_of "$JOURNAL")" "rollback-failed"
assert_contains "stop_first_up_fails_no_prev: the snapshot is kept and named" "$JOURNAL" "/recovery-pre-update-unknown-"

# ---- Scenario 20b: the previous version survives an unhealthy engine (review F2 C3) ---------
# Cape's health URL is its deploy gate, which answers version:null while the engine is down or settling. The previous
# version then comes from .env's pin, corroborated by the image the app container runs (#1218, on main since 23 Sep).
STUB_ENV_TAG=$PREV_TAG
# shellcheck disable=SC2086
run_scenario cape_prev_from_env STUB_MODE=timeout_rollback_ok STUB_PREV= STUB_RUNNING_TAG="$PREV_TAG" $PG_ENV "$CAPE_SERVICES" "UPDATER_STOP_FIRST=engine app"
assert_contains "cape_prev_from_env: prevTag is .env's TAG" "$JOURNAL" "\"prevTag\":\"$PREV_TAG\""
assert_contains "cape_prev_from_env: the rollback starts the pinned build" "$LOG" "up -d --pull never app db engine migrate TAG=$PREV_TAG"
unset STUB_ENV_TAG

# ---- Scenario 20c: UPDATER_ROLLBACK_POLLS -------------------------------------------------
# Cape's gate wants an engine up a minute (review F2 I2), so its rollback needs longer than the 20 polls every other
# product's has; a rollback judged failed while it is in fact recovering is `rollback-failed`, which stops everything.
# shellcheck disable=SC2086
run_scenario rollback_slow_default STUB_MODE=slow_rollback STUB_ROLLBACK_SLOW=25 $PG_ENV "$PG_SERVICES"
assert_eq "rollback_slow_default: 20 polls is too short for it" "$(journal_state_of "$JOURNAL")" "rollback-failed"
# shellcheck disable=SC2086
run_scenario rollback_slow_longer STUB_MODE=slow_rollback STUB_ROLLBACK_SLOW=25 UPDATER_ROLLBACK_POLLS=40 $PG_ENV "$PG_SERVICES"
assert_eq "rollback_slow_longer: 40 polls sees it back" "$(journal_state_of "$JOURNAL")" "rolled-back"
# shellcheck disable=SC2086
run_scenario rollback_polls_bad STUB_MODE=happy UPDATER_ROLLBACK_POLLS=0 $PG_ENV "$PG_SERVICES"
assert_eq "rollback_polls_bad: zero is a config error" "$(journal_state_of "$JOURNAL")" "failed"
assert_not_contains "rollback_polls_bad: nothing pulled" "$LOG" " pull "

# ---- Scenario 20d: an update interrupted after UPDATER_STOP_FIRST (review F2 I3) -------------
# `compose stop` marks containers explicitly stopped, so `restart: unless-stopped` does not bring them back after a
# reboot. An updater that died between the stop and `up -d` left the line dark across it. At boot, the entrypoint now
# starts them again when nothing had migrated yet (the journal says `snapshotting`), and names the way back when the
# new build was being applied.
EP_DIR="$WORK/entrypoint"
mkdir -p "$EP_DIR/state" "$EP_DIR/www"
printf '#!/bin/sh\nexit 0\n' > "$STUBBIN/httpd"
chmod +x "$STUBBIN/httpd"
entrypoint_after() { # <journal state> [env assignments...]
  _state=$1; shift
  unset UPDATER_ROLLBACK_POLLS UPDATER_STOP_FIRST UPDATER_APP_ID UPDATER_SNAPSHOT UPDATER_HEALTH_URL
  rm -f "$EP_DIR"/state/*
  printf '{"state":"%s","tag":"%s","prevTag":"%s","snapshotPath":"%s/state/pre-update-%s-x.pgdump"}\n' \
    "$_state" "$NEW_TAG" "$PREV_TAG" "$EP_DIR" "$PREV_TAG" > "$EP_DIR/state/journal.json"
  touch "$EP_DIR/state/pre-update-$PREV_TAG-x.pgdump"
  CALL_LOG="$EP_DIR/calls.log"; export CALL_LOG; : > "$CALL_LOG"
  env UPDATER_LIB_DIR="$UPDATER_DIR" UPDATER_APP_ID=cape-updater UPDATER_SNAPSHOT=pg:db \
    UPDATER_HEALTH_URL=http://app:3000/api/healthz/deploy UPDATER_STATE_DIR="$EP_DIR/state" \
    UPDATER_WWW_DIR="$EP_DIR/www" STUB_PROJECT=cape "$@" sh "$UPDATER_DIR/entrypoint.sh" >"$EP_DIR/out.log" 2>&1
  JOURNAL=$(cat "$EP_DIR/state/journal.json")
  LOG=$(cat "$CALL_LOG")
}
entrypoint_after snapshotting "UPDATER_STOP_FIRST=engine app"
assert_eq "interrupted_snapshotting: journal state interrupted" "$(journal_state_of "$JOURNAL")" "interrupted"
assert_contains "interrupted_snapshotting: the stopped services are started again, by their compose labels" "$LOG" "docker start cid-engine cid-app"
assert_contains "interrupted_snapshotting: found in this stack's project" "$LOG" "label=com.docker.compose.project=cape"
assert_contains "interrupted_snapshotting: the journal says so" "$JOURNAL" "were started again"

entrypoint_after applying "UPDATER_STOP_FIRST=engine app"
assert_eq "interrupted_applying: journal state interrupted" "$(journal_state_of "$JOURNAL")" "interrupted"
assert_not_contains "interrupted_applying: nothing is started on a database that may be half migrated" "$LOG" "docker start"
assert_contains "interrupted_applying: the journal names the way back" "$JOURNAL" "TAG=$PREV_TAG docker compose up -d"
assert_contains "interrupted_applying: and the snapshot, kept out of the prune's reach" "$JOURNAL" "/recovery-pre-update-$PREV_TAG-x.pgdump"

entrypoint_after snapshotting
assert_eq "interrupted_unset: without the setting, journal state interrupted" "$(journal_state_of "$JOURNAL")" "interrupted"
assert_not_contains "interrupted_unset: and nothing is started (every other product's boot is unchanged)" "$LOG" "docker start"
rm -f "$STUBBIN/httpd"

# The last scenario's exports would otherwise configure the handler below.
unset UPDATER_APP_ID UPDATER_SNAPSHOT UPDATER_HEALTH_URL UPDATER_EXCLUDE UPDATER_SERVICES \
  UPDATER_MIN_FREE_GB UPDATER_REGISTRY_USERNAME UPDATER_REGISTRY_TOKEN UPDATER_WRITERS UPDATER_STOP_FIRST UPDATER_ROLLBACK_POLLS

# ---------------------------------------------------------------------------
# handler.sh auth/validation, exercised directly (no httpd running)
# ---------------------------------------------------------------------------
HANDLER_STATE_DIR="$WORK/handler-state"
mkdir -p "$HANDLER_STATE_DIR"
export ARCTIC_UPDATER_STATE_DIR="$HANDLER_STATE_DIR"
export ARCTIC_UPDATER_BLIND_KEY_FILE="$HANDLER_STATE_DIR/.blind-key"
( umask 077; openssl rand -hex 32 > "$ARCTIC_UPDATER_BLIND_KEY_FILE" )

ARCTIC_UPDATER_SOURCE_ONLY=1
export ARCTIC_UPDATER_SOURCE_ONLY
# shellcheck source=../handler.sh
. "$UPDATER_DIR/handler.sh"

# no secret configured -> refuse
unset ARCTIC_UPDATER_SECRET
if check_status_auth; then bad "no secret set: status auth should refuse"; else ok "no secret set: status auth refuses"; fi

ARCTIC_UPDATER_SECRET="topsecret"
export ARCTIC_UPDATER_SECRET

# correct status secret -> accept
HTTP_X_ARCTIC_UPDATER_SECRET="topsecret"
export HTTP_X_ARCTIC_UPDATER_SECRET
if check_status_auth; then ok "status auth: correct secret accepted"; else bad "status auth: correct secret was refused"; fi

# wrong status secret -> refuse
HTTP_X_ARCTIC_UPDATER_SECRET="wrong"
if check_status_auth; then bad "status auth: wrong secret was accepted"; else ok "status auth: wrong secret refused"; fi

# /apply: correctly signed request -> accept
BODY='{"tag":"333333333333333333333333333333333333333c"}'
TS=$(( $(date +%s) * 1000 ))
PAYLOAD="${TS}.arctic-updater./apply.${BODY}"
SIG="sha256=$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hmac "$ARCTIC_UPDATER_SECRET" | sed 's/^.* //')"
HTTP_X_CODEFOX_TIMESTAMP=$TS
HTTP_X_CODEFOX_SIGNATURE=$SIG
export HTTP_X_CODEFOX_TIMESTAMP HTTP_X_CODEFOX_SIGNATURE
if check_apply_auth "$BODY"; then ok "apply auth: correctly signed request accepted"; else bad "apply auth: correctly signed request refused"; fi

# /apply: bad signature -> refuse
HTTP_X_CODEFOX_SIGNATURE="sha256=deadbeef"
export HTTP_X_CODEFOX_SIGNATURE
if check_apply_auth "$BODY"; then bad "apply auth: bad signature accepted"; else ok "apply auth: bad signature refused"; fi

# /apply: skewed timestamp -> refuse
HTTP_X_CODEFOX_SIGNATURE=$SIG
export HTTP_X_CODEFOX_SIGNATURE
OLD_TS=$(( TS - 1000000 ))
OLD_PAYLOAD="${OLD_TS}.arctic-updater./apply.${BODY}"
OLD_SIG="sha256=$(printf '%s' "$OLD_PAYLOAD" | openssl dgst -sha256 -hmac "$ARCTIC_UPDATER_SECRET" | sed 's/^.* //')"
HTTP_X_CODEFOX_TIMESTAMP=$OLD_TS
HTTP_X_CODEFOX_SIGNATURE=$OLD_SIG
export HTTP_X_CODEFOX_TIMESTAMP HTTP_X_CODEFOX_SIGNATURE
if check_apply_auth "$BODY"; then bad "apply auth: skewed timestamp accepted"; else ok "apply auth: skewed timestamp refused"; fi
HTTP_X_CODEFOX_TIMESTAMP=$TS
HTTP_X_CODEFOX_SIGNATURE=$SIG
export HTTP_X_CODEFOX_TIMESTAMP HTTP_X_CODEFOX_SIGNATURE

# _hmac_hex is RFC 2104 built by hand, so every signer of /apply depends on it
# matching openssl's own HMAC byte for byte: short keys, a key of exactly one
# block, keys past the block (hashed first), and printf's own metacharacters.
for HK in k 'p%s\n\\x "q' \
    0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
    0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0 \
    "$(cat "$ARCTIC_UPDATER_BLIND_KEY_FILE")$(cat "$ARCTIC_UPDATER_BLIND_KEY_FILE")"; do
  assert_eq "hmac: matches openssl -hmac for a ${#HK}-character key" \
    "$(_hmac_hex "$PAYLOAD" "$HK")" \
    "$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hmac "$HK" | sed 's/^.* //')"
done

# Neither the updater secret nor the blind key reaches a command line, where
# ps and /proc/*/cmdline would show it while a request is checked. A recording
# openssl first on PATH writes down every argv the checks run it with.
ARGV_BIN="$WORK/argv-bin"
mkdir -p "$ARGV_BIN"
REAL_OPENSSL=$(command -v openssl)
cat > "$ARGV_BIN/openssl" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >> "$WORK/openssl-argv.log"
exec "$REAL_OPENSSL" "\$@"
EOF
chmod +x "$ARGV_BIN/openssl"
(
  PATH="$ARGV_BIN:$PATH"
  HTTP_X_ARCTIC_UPDATER_SECRET=$ARCTIC_UPDATER_SECRET check_status_auth
  check_apply_auth "$BODY"
) || bad "argv: the recorded checks still accept a correct request"
ARGV_LOG=$(cat "$WORK/openssl-argv.log" 2>/dev/null || true)
assert_contains "argv: the checks ran openssl through the recorder" "$ARGV_LOG" "dgst -sha256"
assert_not_contains "argv: the updater secret is never an argument" "$ARGV_LOG" "$ARCTIC_UPDATER_SECRET"
assert_not_contains "argv: the blind key is never an argument" "$ARGV_LOG" "$(cat "$ARCTIC_UPDATER_BLIND_KEY_FILE")"

# non-hex tag -> validate_tag rejects
if validate_tag "not-hex"; then bad "validate_tag: non-hex accepted"; else ok "validate_tag: non-hex rejected"; fi
if validate_tag "333333333333333333333333333333333333333c"; then ok "validate_tag: valid 40-hex tag accepted"; else bad "validate_tag: valid 40-hex tag rejected"; fi

# second /apply while running -> 409 via journal_conflict
journal_write starting tag="444444444444444444444444444444444444444d" startedAt="$(now_iso)"
conflict=$(journal_conflict "444444444444444444444444444444444444444d")
assert_eq "journal_conflict: running update refused" "$conflict" "running"

# same rolled-back tag -> 409 via journal_conflict
journal_write rolled-back tag="555555555555555555555555555555555555555e" finishedAt="$(now_iso)"
conflict=$(journal_conflict "555555555555555555555555555555555555555e")
assert_eq "journal_conflict: same rolled-back tag refused" "$conflict" "same-rolled-back"

conflict=$(journal_conflict "666666666666666666666666666666666666666f")
assert_eq "journal_conflict: different tag after rolled-back is not conflicted" "$conflict" ""

# /status returns the loop's own report beside the journal, as `auto`.
auto_state_write 1 codefox-technologies/foxden-suite/codefox-pampas 2026-09-22T10:00:00Z "" "" none current
HTTP_X_ARCTIC_UPDATER_SECRET=topsecret
STATUS_OUT=$(route_status)
assert_contains "status: the journal is still the body" "$STATUS_OUT" '{"state":"rolled-back"'
assert_contains "status: auto rides along" "$STATUS_OUT" ',"auto":{"on":true,"image":"codefox-technologies/foxden-suite/codefox-pampas","checkedAt":"2026-09-22T10:00:00Z","decision":"none","reason":"current"}}'
rm -f "$AUTO_STATE_FILE"
assert_not_contains "status: no auto.json, no auto" "$(route_status)" '"auto"'

# A snapshot a failed rollback needs leaves the prune's pattern.
touch "$HANDLER_STATE_DIR/pre-update-abc-20260922T000000Z.db"
assert_eq "snapshot_keep: renamed out of the prune's pattern" \
  "$(snapshot_keep "$HANDLER_STATE_DIR/pre-update-abc-20260922T000000Z.db")" "$HANDLER_STATE_DIR/recovery-pre-update-abc-20260922T000000Z.db"
assert_eq "snapshot_keep: the file moved with it" "$(count_files "$HANDLER_STATE_DIR"/recovery-pre-update-abc*)" "1"
assert_eq "snapshot_keep: a missing snapshot is named as it was" "$(snapshot_keep /nowhere/pre-update-x.db)" "/nowhere/pre-update-x.db"

# ---------------------------------------------------------------------------
# The /apply mutex
#
# journal_conflict is a READ and the journal write is a separate act, so the
# check alone cannot stop two simultaneous signed requests from both spawning
# a compose sequence. The lock is what does. Asserted through route_apply
# rather than by calling mkdir twice, because what matters is that a HELD lock
# turns a request the journal would have ALLOWED into a 409 — before the
# detached spawn, not after it.
# ---------------------------------------------------------------------------
LOCK_TAG="7777777777777777777777777777777777777777"
ARCTIC_UPDATER_APPLY_LOCK="$HANDLER_STATE_DIR/apply.lock"
export ARCTIC_UPDATER_APPLY_LOCK
assert_eq "apply lock: the journal alone would allow this tag" "$(journal_conflict "$LOCK_TAG")" ""

mkdir "$ARCTIC_UPDATER_APPLY_LOCK"
LOCK_BODY="{\"tag\":\"$LOCK_TAG\"}"
LOCK_TS=$(( $(date +%s) * 1000 ))
LOCK_SIG="sha256=$(printf '%s' "${LOCK_TS}.arctic-updater./apply.${LOCK_BODY}" \
  | openssl dgst -sha256 -hmac "$ARCTIC_UPDATER_SECRET" | sed 's/^.* //')"
HTTP_X_CODEFOX_TIMESTAMP=$LOCK_TS
HTTP_X_CODEFOX_SIGNATURE=$LOCK_SIG
CONTENT_LENGTH=${#LOCK_BODY}
export HTTP_X_CODEFOX_TIMESTAMP HTTP_X_CODEFOX_SIGNATURE CONTENT_LENGTH
LOCK_OUT=$(printf '%s' "$LOCK_BODY" | route_apply)
assert_contains "apply lock: held lock refuses with 409" "$LOCK_OUT" "409 Conflict"
assert_contains "apply lock: refusal is the operator sentence" "$LOCK_OUT" "An update is already running."
assert_not_contains "apply lock: the run was never accepted" "$LOCK_OUT" "202"
assert_eq "apply lock: journal untouched by the refused request" "$(journal_field tag)" "555555555555555555555555555555555555555e"
rmdir "$ARCTIC_UPDATER_APPLY_LOCK"
unset CONTENT_LENGTH

# ---------------------------------------------------------------------------
# handler.sh under another product's app id
#
# The app id is a domain-separation input to the /apply signature and names
# the status header. A request signed for arctic-updater must not open
# fennec-updater's sidecar, and fennec's header is x-fennec-updater-secret.
# Each check runs in a subshell that sources handler.sh fresh, so config.sh
# resolves the id it is given.
# ---------------------------------------------------------------------------
handler_as() {
  # <app-id> <shell snippet run after sourcing handler.sh>
  (
    UPDATER_APP_ID=$1
    UPDATER_SNAPSHOT=none
    UPDATER_HEALTH_URL=http://app:3000/api/health
    UPDATER_SECRET=fennec-secret
    unset ARCTIC_UPDATER_SECRET HTTP_X_ARCTIC_UPDATER_SECRET
    export UPDATER_APP_ID UPDATER_SNAPSHOT UPDATER_HEALTH_URL UPDATER_SECRET
    # shellcheck source=../handler.sh
    . "$UPDATER_DIR/handler.sh"
    eval "$2"
  )
}

if handler_as fennec-updater 'HTTP_X_FENNEC_UPDATER_SECRET=fennec-secret check_status_auth'; then ok "fennec: x-fennec-updater-secret opens status"; else bad "fennec: x-fennec-updater-secret opens status"; fi
if handler_as fennec-updater 'HTTP_X_ARCTIC_UPDATER_SECRET=fennec-secret check_status_auth'; then bad "fennec: Arctic's header name was accepted"; else ok "fennec: Arctic's header name is refused"; fi

# shellcheck disable=SC2089,SC2090 # the body is data compared byte for byte, never re-parsed as shell.
F_BODY='{"tag":"888888888888888888888888888888888888888a"}'
F_TS=$(( $(date +%s) * 1000 ))
F_SIG="sha256=$(printf '%s' "${F_TS}.fennec-updater./apply.${F_BODY}" | openssl dgst -sha256 -hmac fennec-secret | sed 's/^.* //')"
A_SIG="sha256=$(printf '%s' "${F_TS}.arctic-updater./apply.${F_BODY}" | openssl dgst -sha256 -hmac fennec-secret | sed 's/^.* //')"
export F_BODY F_TS F_SIG A_SIG
if handler_as fennec-updater 'HTTP_X_CODEFOX_TIMESTAMP=$F_TS HTTP_X_CODEFOX_SIGNATURE=$F_SIG check_apply_auth "$F_BODY"'; then ok "fennec: a request signed for fennec-updater is accepted"; else bad "fennec: a request signed for fennec-updater is accepted"; fi
if handler_as fennec-updater 'HTTP_X_CODEFOX_TIMESTAMP=$F_TS HTTP_X_CODEFOX_SIGNATURE=$A_SIG check_apply_auth "$F_BODY"'; then bad "fennec: a request signed for arctic-updater was accepted"; else ok "fennec: a request signed for arctic-updater is refused"; fi

# An app id outside [a-z0-9-] never becomes a variable name: every route but
# health answers 500 with the sentence.
BAD_OUT=$(handler_as 'x;touch /tmp/pwned' 'REQUEST_METHOD=GET handle_request status')
assert_contains "bad app id: status answers 500" "$BAD_OUT" "500"
assert_contains "bad app id: the sentence names the rule" "$BAD_OUT" "UPDATER_APP_ID must be"
BAD_HEALTH=$(handler_as 'x;touch /tmp/pwned' 'REQUEST_METHOD=GET handle_request health')
assert_contains "bad app id: health still answers" "$BAD_HEALTH" '{"ok":true}'

# ---------------------------------------------------------------------------
# auto.sh — opt-in automatic updates
#
# Run against a copy of the scripts whose update.sh only records that it was
# started, so a tick that decides to update is observable without a compose
# sequence. The registry is a `curl` shell function (a function outranks the
# PATH stub): a token, `:latest`'s digest, a tag list, and a digest per tag.
# ---------------------------------------------------------------------------
AUTO_LIB="$WORK/auto-lib"
mkdir -p "$AUTO_LIB"
cp "$UPDATER_DIR"/*.sh "$AUTO_LIB/"
printf '#!/bin/sh\necho "update.sh $* restart=${UPDATER_RESTART:-0}" >> "$AUTO_STARTED"\n' > "$AUTO_LIB/update.sh"
chmod +x "$AUTO_LIB/update.sh"

AUTO_OLD="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
AUTO_MID="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
AUTO_NEW="cccccccccccccccccccccccccccccccccccccccc"
export AUTO_OLD AUTO_MID AUTO_NEW

auto_as() {
  # <shell snippet run after sourcing auto.sh>. Each call gets its own state
  # dir (journal, lock, cache): callers run it in $(...), so no counter in
  # this shell would ever advance.
  (
    AUTO_STATE=$(mktemp -d "$WORK/auto-state.XXXXXX")
    AUTO_STARTED="$AUTO_STATE/started"
    UPDATER_LIB_DIR=$AUTO_LIB
    UPDATER_APP_ID=pampas-updater
    UPDATER_SNAPSHOT=pg:db
    UPDATER_HEALTH_URL=http://app:3000/api/healthz
    UPDATER_REGISTRY=ghcr.io/codefox-technologies/foxden-suite
    UPDATER_IMAGE=codefox-pampas
    UPDATER_STATE_DIR=$AUTO_STATE
    UPDATER_SECRET=pampas-secret
    unset ARCTIC_UPDATER_SECRET ARCTIC_UPDATER_STATE_DIR ARCTIC_UPDATER_APPLY_LOCK ARCTIC_UPDATER_LIB_DIR \
      ARCTIC_UPDATER_BLIND_KEY_FILE ARCTIC_UPDATER_SOURCE_ONLY
    # Resolved by config.sh when the handler section above sourced it; left
    # set, every call would share (and leak) the handler's lock.
    unset UPDATER_APPLY_LOCK UPDATER_HOLD_LOCK UPDATER_BLIND_KEY_FILE
    export UPDATER_LIB_DIR UPDATER_APP_ID UPDATER_SNAPSHOT UPDATER_HEALTH_URL UPDATER_REGISTRY \
      UPDATER_IMAGE UPDATER_STATE_DIR UPDATER_SECRET AUTO_STARTED
    # Registry and app, as the fake answers them. REG_LATEST is which tag
    # :latest shares a digest with; APP_VERSION is what the app reports.
    REG_LATEST=${REG_LATEST:-$AUTO_NEW}
    APP_VERSION=${APP_VERSION:-$AUTO_OLD}
    curl() {
      echo "curl $*" >> "$AUTO_STATE/curl.log"
      case "$*" in
        *"/token?"*)
          [ "${REG_DENY:-0}" = 1 ] && return 22
          printf '{"token":"bearer-1"}'
          ;;
        *"/tags/list"*)
          [ "${REG_TAGS_FAIL:-0}" = 1 ] && return 22
          printf '{"name":"codefox-technologies/foxden-suite/codefox-pampas","tags":["latest","%s","%s","%s"]}' "$AUTO_OLD" "$AUTO_MID" "$AUTO_NEW"
          ;;
        *"/manifests/latest"*)
          printf 'HTTP/2 200\r\ndocker-content-digest: sha256:%s\r\n\r\n' "$REG_LATEST"
          ;;
        *"/manifests/"*)
          # The URL is the last argument; each tag's digest is its own name.
          for url; do :; done
          printf 'HTTP/2 200\r\nDocker-Content-Digest: sha256:%s\r\n\r\n' "${url##*/manifests/}"
          ;;
        *"/api/healthz"*)
          printf '{"ok":true,"version":"%s"}' "$APP_VERSION"
          ;;
        *) return 22 ;;
      esac
    }
    # The update.sh stand-in is launched detached; on a loaded machine a fixed
    # sleep loses the race. Waits until it has written <n> lines (default 1).
    # shellcheck disable=SC2329 # called from the snippets eval runs.
    auto_wait() {
      _w=0
      while [ "$(cat "$AUTO_STARTED" 2>/dev/null | wc -l)" -lt "${1:-1}" ] && [ "$_w" -lt 100 ]; do
        sleep 0.1
        _w=$((_w + 1))
      done
    }
    UPDATER_SOURCE_ONLY=1
    # shellcheck source=../auto.sh
    . "$AUTO_LIB/auto.sh"
    eval "$1"
  )
}

# Every snippet below is expanded inside auto_as, never here; one directive
# for the block rather than one above each assertion.
# shellcheck disable=SC2016
auto_decide_cases() {
  assert_eq "auto: a newer tag is chosen" "$(auto_as 'auto_decide "$AUTO_NEW" "$AUTO_OLD"')" "$AUTO_NEW"
  assert_eq "auto: the running tag is left alone" "$(auto_as 'auto_decide "$AUTO_NEW" "$AUTO_NEW"')" ""
  assert_eq "auto: nothing starts while an update runs" \
    "$(auto_as 'journal_write verifying tag="$AUTO_MID"; auto_decide "$AUTO_NEW" "$AUTO_OLD"')" ""
  for gave_up in rolled-back rollback-failed interrupted failed; do
    assert_eq "auto: a tag that ended $gave_up here is not retried" \
      "$(auto_as "journal_write $gave_up tag=\"\$AUTO_NEW\"; auto_decide \"\$AUTO_NEW\" \"\$AUTO_OLD\"")" ""
  done
  assert_eq "auto: a newer build after a rolled-back one is tried" \
    "$(auto_as 'journal_write rolled-back tag="$AUTO_MID"; auto_decide "$AUTO_NEW" "$AUTO_OLD"')" "$AUTO_NEW"
  assert_eq "auto: an unknown running version updates nothing" "$(auto_as 'auto_decide "$AUTO_NEW" ""')" ""
  assert_eq "auto: a version that is not a tag is unknown too" "$(auto_as 'auto_decide "$AUTO_NEW" "starting"')" ""
  assert_eq "auto: a failed rollback stops every tag, not just its own" \
    "$(auto_as 'journal_write rollback-failed tag="$AUTO_MID"; auto_decide "$AUTO_NEW" "$AUTO_OLD"; echo "|$AUTO_REASON"')" "|stopped"
  assert_eq "auto: a failure that left the box alone is retried after the backoff" \
    "$(auto_as 'journal_write failed tag="$AUTO_NEW" changed=0 finishedAt=2020-01-01T00:00:00Z; auto_decide "$AUTO_NEW" "$AUTO_OLD"')" "$AUTO_NEW"
  assert_eq "auto: ... and not before it" \
    "$(auto_as 'journal_write failed tag="$AUTO_NEW" changed=0 finishedAt="$(now_iso)"; auto_decide "$AUTO_NEW" "$AUTO_OLD"; echo "|$AUTO_REASON"')" "|retry-later"
  assert_eq "auto: a failure that touched the box is never retried" \
    "$(auto_as 'journal_write failed tag="$AUTO_NEW" changed=1 finishedAt=2020-01-01T00:00:00Z; auto_decide "$AUTO_NEW" "$AUTO_OLD"')" ""
  assert_eq "auto: iso_epoch agrees with the calendar" \
    "$(auto_as 'iso_epoch 2026-09-22T12:34:56Z; iso_epoch 2000-02-29T23:59:59Z')" "$(printf '1790080496\n951868799')"
  assert_eq "auto: a non-hex latest is never chosen" "$(auto_as 'auto_decide "latest" "$AUTO_OLD"')" ""
}
auto_decide_cases

assert_eq "auto: :latest resolves to the commit tag sharing its digest" \
  "$(REG_LATEST=$AUTO_MID auto_as 'resolve_latest_tag')" "$AUTO_MID"
assert_eq "auto: the resolution is cached against :latest's digest" \
  "$(REG_LATEST=$AUTO_MID auto_as 'resolve_latest_tag >/dev/null; REG_TAGS_FAIL=1 resolve_latest_tag')" "$AUTO_MID"
# shellcheck disable=SC2016
AUTO_WALK=$(REG_LATEST=$AUTO_NEW auto_as 'resolve_latest_tag >/dev/null; cat "$AUTO_STATE/curl.log"')
assert_not_contains "auto: the walk starts at the newest tag" "$AUTO_WALK" "manifests/$AUTO_OLD"
assert_contains "auto: the repository is the compose file's UPDATER_IMAGE" "$AUTO_WALK" "/v2/codefox-technologies/foxden-suite/codefox-pampas/"
assert_eq "auto: a refused pull token resolves nothing" "$(REG_DENY=1 auto_as 'resolve_latest_tag 2>/dev/null || echo refused')" "refused"

# GET /latest: what every product's Settings > Updates asks, with or without the loop.
# shellcheck disable=SC2016
LATEST_OUT=$(REG_LATEST=$AUTO_NEW auto_as 'check_status_auth() { return 0; }; route_latest')
assert_contains "latest: answers 200" "$LATEST_OUT" "Status: 200"
assert_contains "latest: names :latest's commit and the one the app runs" "$LATEST_OUT" "{\"latest\":\"$AUTO_NEW\",\"running\":\"$AUTO_OLD\",\"checkedAt\":"
# shellcheck disable=SC2016
LATEST_DENIED=$(REG_DENY=1 auto_as 'check_status_auth() { return 0; }; route_latest')
assert_contains "latest: a registry that refuses is an answer with a null latest" "$LATEST_DENIED" '"latest":null'
assert_contains "latest: ... and a sentence an operator can read" "$LATEST_DENIED" '"error":"The updater could not read the newest build from the registry."'
# shellcheck disable=SC2016
assert_contains "latest: a good answer is kept for a minute" \
  "$(REG_LATEST=$AUTO_NEW auto_as 'check_status_auth() { return 0; }; route_latest >/dev/null; REG_DENY=1 route_latest')" "\"latest\":\"$AUTO_NEW\""
# shellcheck disable=SC2016
assert_contains "latest: refuses a caller without the secret" "$(auto_as 'route_latest')" "Status: 401"
LATEST_OFF=$(REG_LATEST=$AUTO_NEW auto_as 'check_status_auth() { return 0; }; rm -f "$UPDATER_STATE_DIR/latest.json"; UPDATER_CHECK=0 route_latest; echo; echo "curls: $(cat "$AUTO_STATE/curl.log" 2>/dev/null | wc -l | tr -d " ")"')
assert_contains "latest: UPDATER_CHECK=0 answers that the check is off" "$LATEST_OFF" '"off":true'
assert_contains "latest: ... and asks the registry nothing" "$LATEST_OFF" "curls: 0"

# shellcheck disable=SC2016
AUTO_TICK=$(auto_as 'auto_tick 2>/dev/null; auto_wait; journal_field state; journal_field tag; cat "$AUTO_STARTED"')
assert_contains "auto: a tick with a newer build journals starting" "$AUTO_TICK" "starting"
assert_contains "auto: a tick starts update.sh with the resolved tag" "$AUTO_TICK" "update.sh $AUTO_NEW"
# shellcheck disable=SC2016
assert_eq "auto: a tick on the current build starts nothing" \
  "$(APP_VERSION=$AUTO_NEW auto_as 'auto_tick 2>/dev/null; sleep 1; cat "$AUTO_STARTED" 2>/dev/null')" ""
# shellcheck disable=SC2016
assert_eq "auto: an unpaired sidecar never updates itself, nor calls the registry" \
  "$(auto_as 'UPDATER_SECRET=; auto_tick 2>/dev/null; sleep 1; cat "$AUTO_STARTED" "$AUTO_STATE/curl.log" 2>/dev/null')" ""
# shellcheck disable=SC2016
assert_eq "auto: a held lock starts nothing" \
  "$(auto_as 'mkdir "$UPDATER_APPLY_LOCK"; auto_tick 2>/dev/null; sleep 1; cat "$AUTO_STARTED" 2>/dev/null')" ""
# What the loop saw goes to auto.json, which /status returns as `auto`.
# shellcheck disable=SC2016
AUTO_JSON=$(auto_as 'auto_tick 2>/dev/null; cat "$UPDATER_STATE_DIR/auto.json"')
assert_contains "auto: a tick writes auto.json, on" "$AUTO_JSON" '{"on":true,"image":"codefox-technologies/foxden-suite/codefox-pampas"'
assert_contains "auto: auto.json carries the decision" "$AUTO_JSON" "\"latest\":\"$AUTO_NEW\",\"running\":\"$AUTO_OLD\",\"decision\":\"update\",\"reason\":\"newer\""
# shellcheck disable=SC2016
assert_contains "auto: a tick with nothing to do says why" \
  "$(APP_VERSION=$AUTO_NEW auto_as 'auto_tick 2>/dev/null; cat "$UPDATER_STATE_DIR/auto.json"')" '"decision":"none","reason":"current"'
# shellcheck disable=SC2016
assert_contains "auto: an app that does not answer is reported, not updated" \
  "$(APP_VERSION=booting auto_as 'auto_tick 2>/dev/null; sleep 1; cat "$UPDATER_STATE_DIR/auto.json"; cat "$AUTO_STARTED" 2>/dev/null')" '"reason":"unknown-running"}'
# shellcheck disable=SC2016
assert_contains "auto: an update the loop starts is journaled as auto" \
  "$(auto_as 'auto_tick 2>/dev/null; journal_read')" '"source":"auto"'

# A held update: the operator went back to an older build on purpose. The
# first tick records :latest's digest and starts nothing; :latest moving to a
# new build releases the hold and that build is taken.
# shellcheck disable=SC2016
AUTO_HOLD=$(auto_as 'start_update "$AUTO_OLD" manual 1; auto_wait; rmdir "$UPDATER_APPLY_LOCK"
  journal_write succeeded
  auto_tick 2>/dev/null; echo "tick1 $(journal_field heldDigest) $(journal_field_bool hold)"
  auto_tick 2>/dev/null; echo "tick2 $(journal_field heldDigest) $(journal_field_bool hold)"
  REG_LATEST=$AUTO_MID; auto_tick 2>/dev/null; auto_wait 2
  echo "tick3 $(journal_field_bool hold) $(journal_field tag) $(journal_field source)"; cat "$AUTO_STARTED"')
assert_contains "hold: /apply with hold journals it, as a manual update" "$AUTO_HOLD" "update.sh $AUTO_OLD"
assert_contains "hold: the first tick records :latest's digest and keeps the hold" "$AUTO_HOLD" "tick1 sha256:$AUTO_NEW 1"
assert_contains "hold: an unchanged :latest keeps it" "$AUTO_HOLD" "tick2 sha256:$AUTO_NEW 1"
assert_not_contains "hold: the held-over build is never started" "$AUTO_HOLD" "update.sh $AUTO_NEW"
assert_contains "hold: a newer :latest releases it and is taken" "$AUTO_HOLD" "tick3 0 $AUTO_MID auto"
# Recording a hold is journal bookkeeping, not an update: it takes its own
# lock, so a signed /apply arriving in that window is not answered 409.
# shellcheck disable=SC2016
assert_contains "hold: the apply mutex is not taken to record one" \
  "$(auto_as 'journal_write succeeded hold=1
    mkdir "$UPDATER_APPLY_LOCK"; auto_tick 2>/dev/null
    echo "held $(journal_field heldDigest)"')" "held sha256:$AUTO_NEW"
# shellcheck disable=SC2016
assert_eq "hold: an update without hold clears an earlier one" \
  "$(auto_as 'journal_write succeeded hold=1 heldDigest=sha256:x; start_update "$AUTO_NEW" manual; journal_field_bool hold; journal_field heldDigest')" "0"
# shellcheck disable=SC2089,SC2090 # data compared byte for byte, never re-parsed as shell.
HOLD_BODY="{\"tag\":\"$AUTO_OLD\",\"hold\":true}"
PLAIN_BODY="{\"tag\":\"$AUTO_OLD\"}"
export HOLD_BODY PLAIN_BODY
# shellcheck disable=SC2016
assert_eq "hold: extract_hold reads the body's flag" \
  "$(auto_as 'extract_hold "$HOLD_BODY"; extract_hold "$PLAIN_BODY"')" "$(printf '1\n0')"

# A restart is not a change of version: it keeps the hold the last update left,
# and tells update.sh to recreate. An update tells it nothing of the kind.
# shellcheck disable=SC2016
assert_eq "restart: keeps an earlier hold and its digest" \
  "$(auto_as 'journal_write succeeded hold=1 heldDigest=sha256:x; start_update "$AUTO_OLD" manual 0 1; echo "$(journal_field_bool hold) $(journal_field heldDigest)"')" "1 sha256:x"
# shellcheck disable=SC2016
assert_contains "restart: update.sh is told to recreate" \
  "$(auto_as 'start_update "$AUTO_OLD" manual 0 1; auto_wait; cat "$AUTO_STARTED"')" "update.sh $AUTO_OLD restart=1"
# shellcheck disable=SC2016
assert_contains "restart: an update is not a restart" \
  "$(auto_as 'start_update "$AUTO_NEW" manual; auto_wait; cat "$AUTO_STARTED"')" "update.sh $AUTO_NEW restart=0"
# shellcheck disable=SC2089,SC2090 # data compared byte for byte, never re-parsed as shell.
RESTART_BODY="{\"tag\":\"$AUTO_OLD\",\"restart\":true}"
export RESTART_BODY
# shellcheck disable=SC2016
assert_eq "restart: extract_restart reads the body's flag" \
  "$(auto_as 'echo "$(extract_restart "$RESTART_BODY") $(extract_restart "$PLAIN_BODY") $(extract_restart "$HOLD_BODY")"')" "1 0 0"
# The app says it runs AUTO_OLD. A restart naming that build is the running one;
# naming another is refused before anything starts.
# shellcheck disable=SC2016
assert_eq "restart: the running build is read from the app's health answer" \
  "$(auto_as 'restart_running_tag')" "$AUTO_OLD"
# shellcheck disable=SC2016
assert_eq "restart: an app that does not answer names no build" \
  "$(auto_as 'UPDATER_HEALTH_URL=http://app:3000/nowhere; restart_running_tag')" ""

for bad_clock in UPDATER_AUTO_INTERVAL_SEC=0 UPDATER_AUTO_INTERVAL_SEC=1h UPDATER_AUTO_JITTER_SEC=-5 UPDATER_AUTO_FIRST_SEC=soon; do
  if (export "${bad_clock?}"UPDATER_APP_ID=pampas-updater UPDATER_SNAPSHOT=none UPDATER_HEALTH_URL=http://app/h
      # shellcheck source=../config.sh
      . "$UPDATER_DIR/config.sh"; [ -n "$UPDATER_CONFIG_ERROR" ]); then
    ok "auto: $bad_clock is a config error"
  else
    bad "auto: $bad_clock is a config error"
  fi
done
if (UPDATER_APP_ID=pampas-updater UPDATER_SNAPSHOT=none UPDATER_HEALTH_URL=http://app/h UPDATER_IMAGE='x;rm -rf /'
    # shellcheck source=../config.sh
    . "$UPDATER_DIR/config.sh"; [ -n "$UPDATER_CONFIG_ERROR" ]); then
  ok "auto: an UPDATER_IMAGE outside the repository alphabet is a config error"
else
  bad "auto: an UPDATER_IMAGE outside the repository alphabet is a config error"
fi

# The sidecar has to start on a box that does NOT take automatic updates,
# which is every box by default. entrypoint.sh's off-branch calls
# `auto_state_write 0 "" "" "" "" "" off`, so the field emitter must survive an
# empty value under `set -e` — when it did not, the container exited 1 in a
# restart loop with an empty log, and no product could deploy.
AUTO_OFF=$(
  set -e
  UPDATER_STATE_DIR="$WORK/off" AUTO_STATE_FILE="$WORK/off/auto.json"
  # shellcheck source=../journal.sh
  . "$UPDATER_DIR/journal.sh"
  auto_state_write 0 "" "" "" "" "" off
  cat "$AUTO_STATE_FILE"
) || AUTO_OFF="ENTRYPOINT DIED"
assert_eq "auto: writing the off state with empty fields does not abort the caller" \
  "$AUTO_OFF" '{"on":false,"reason":"off"}'

echo
echo "== $PASS passed, $FAIL failed =="
[ "$FAIL" -eq 0 ]
