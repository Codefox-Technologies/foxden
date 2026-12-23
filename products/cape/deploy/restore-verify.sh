#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Cape's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Cape's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   30 3 * * 0 /opt/cape/deploy/restore-verify.sh >> /var/log/cape-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image
#
# Beside the dump it proves that this build's `migrate` makes `cape_app` on the
# restored database (roles are not in a -Fc dump) and that `cape_app` can read
# but not TRUNCATE, and that the newest 20 and 20 random kept recordings have
# the sha256 they were imported with. Recordings come from
# CAPE_RECORDINGS_REMOTE when set (the copy that matters), else from the volume,
# and the log says which. Not proved: a retention pass before the hash check,
# and which files no row references.

RV_NAME=Cape
RV_PREFIX=cape-verify-
RV_LABEL=cape
RV_ENV_PLAIN=yes
RV_SEALED_ONLY=yes
RV_ENV_KEYS='|CAPE_RECORDINGS_REMOTE|CAPE_DATA_DIR|TAG|CAPE_REGISTRY|'
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
RV_STEM=cape
RV_MIN_MIGRATIONS=70

# The drill's stamp on the recordings volume, best effort.
rv_verdict() {
  local dir="${CAPE_DATA_DIR:-}/.backup" detail=${2//\"/\'}
  [ -n "${CAPE_DATA_DIR:-}" ] && [ -f "$CAPE_DATA_DIR/.cape-volume" ] || return 0
  if mkdir -p "$dir" 2>/dev/null && printf '{"at":"%s","result":"%s","detail":"%s","restoreSeconds":%s}\n' \
    "$(date -Is)" "$1" "$detail" "${restore_s:-null}" > "$dir/drill.json" 2>/dev/null; then
    chmod 755 "$dir" 2>/dev/null || true
    chmod 644 "$dir/drill.json" 2>/dev/null || true
  fi
}

# Never read an unmounted mountpoint as "no recordings".
rv_dump_ready() {
  [ -z "${CAPE_DATA_DIR:-}" ] || [ -f "$CAPE_DATA_DIR/.cape-volume" ] \
    || fail "$CAPE_DATA_DIR/.cape-volume is missing: the recordings volume is not mounted"
}

rv_checks() {
  # The tables the engine cannot run without.
  has_tables interactions recording_segments engine_leases executor_leases users
  rows calls interactions MIN_CALLS 0
  check_runtime_login
  check_recordings
}

# A restore that cannot make cape_app again is one the engine refuses to run on.
# runtime-role.mjs refuses a password under 16 characters, hence this one.
check_runtime_login() {
  local image="${CAPE_REGISTRY:-ghcr.io/codefox-technologies/foxden-suite}/codefox-cape:${TAG:-}" app_pw=throwaway-cape-app-verify
  { [ -n "${TAG:-}" ] && docker image inspect "$image" >/dev/null 2>&1; } \
    || fail "the running build's image ($image) is not on this box: cannot make cape_app on the restore"
  docker run --rm --network "container:$cname" --cap-drop ALL --security-opt no-new-privileges:true \
      -e DATABASE_URL=postgres://cape:verify@127.0.0.1:5432/cape -e CAPE_DB_APP_PASSWORD="$app_pw" \
      "$image" npm run --silent db:migrate > "$work/migrate.log" 2>&1 \
    || { sed 's/^/    /' "$work/migrate.log" | tail -20; fail "this build's migrate could not run on the restored database (and make cape_app)"; }
  app() { docker exec -e PGPASSWORD="$app_pw" "$cname" psql -h 127.0.0.1 -U cape_app -d cape -tAc "$1"; }
  [ "$(app "SELECT count(*) FROM interactions" 2>/dev/null)" = "$(q "SELECT count(*) FROM interactions")" ] \
    || fail "cape_app cannot read the restored calls"
  if app "TRUNCATE engine_leases" >/dev/null 2>&1; then fail "cape_app may TRUNCATE engine_leases on the restore: the lease guard means nothing"; fi
  counted "cape_app reads and cannot TRUNCATE"
}

# The newest and a random sample, against the hash the import stored. A missing
# file IS a failure.
check_recordings() {
  local kept="FROM recording_segments WHERE deleted_at IS NULL AND storage_key IS NOT NULL AND sha256 IS NOT NULL"
  local sample=${SAMPLE:-20} source=${CAPE_RECORDINGS_REMOTE:-volume} checked=0 bad=0 key want got empty
  empty=$(printf '' | sha256sum | cut -d' ' -f1)
  q "(SELECT storage_key, sha256 $kept ORDER BY created_at DESC LIMIT $sample)
     UNION (SELECT storage_key, sha256 $kept ORDER BY random() LIMIT $sample)" > "$work/recordings" || fail "could not read the restored recordings"
  while IFS='|' read -r key want; do
    [ -n "$key" ] || continue
    case "$key" in *..*|/*) fail "a storage_key escapes the volume: $key" ;; esac
    if [ "$source" = volume ]; then
      [ -n "${CAPE_DATA_DIR:-}" ] || fail "neither CAPE_RECORDINGS_REMOTE nor CAPE_DATA_DIR is set: nowhere to read recordings from"
      got=$(sha256sum "$CAPE_DATA_DIR/$key" 2>/dev/null | cut -d' ' -f1 || true)
    else
      got=$(rclone cat "$CAPE_RECORDINGS_REMOTE/$key" 2>/dev/null </dev/null | sha256sum | cut -d' ' -f1 || true)
      [ "$got" != "$empty" ] || got=""
    fi
    checked=$((checked + 1))
    if [ "$got" != "$want" ]; then
      bad=$((bad + 1)); log "MISMATCH $key: ${got:-missing} (imported as $want)"
    fi
  done < "$work/recordings"
  [ "$bad" -eq 0 ] || fail "$bad of $checked recordings are missing or differ in $source"
  [ "$source" != volume ] || log "WARNING: recordings checked on the VOLUME, not off-box (CAPE_RECORDINGS_REMOTE unset)"
  counted "$checked recordings match (from $source)"
}

. "$(dirname "$0")/restore-drill.sh"
