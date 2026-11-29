#!/bin/sh
# Updater sidecar entrypoint: crash recovery, then serve.
set -eu

: "${UPDATER_LIB_DIR:=${ARCTIC_UPDATER_LIB_DIR:-/app}}"
# shellcheck source=./config.sh
. "$UPDATER_LIB_DIR/config.sh"

# A sidecar that cannot run an update correctly does not start: a restart
# loop with the sentence in `docker compose logs updater` is louder than a
# healthy container that fails every /apply.
if [ -n "$UPDATER_CONFIG_ERROR" ]; then
  echo "updater: $UPDATER_CONFIG_ERROR" >&2
  exit 64
fi

mkdir -p "$UPDATER_STATE_DIR"

# shellcheck source=./journal.sh
. "$UPDATER_LIB_DIR/journal.sh"

# ---------------------------------------------------------------------------
# Crash recovery
#
# If the sidecar itself restarted mid-sequence (host reboot, `docker compose
# up -d updater`, an OOM kill) the journal is left at whatever non-terminal
# state update.sh was in when the process died. Nothing is going to finish
# that sequence — update.sh's process is gone — so rewrite it once at boot
# to a terminal state an operator can actually read, rather than leaving the
# Settings panel showing a spinner forever.
# ---------------------------------------------------------------------------
# The /apply mutex is a directory on this same persistent volume, so a process
# killed mid-update leaves it behind. Nothing is going to release it — the
# process that held it is gone — and a stale lock refuses every future update
# with "an update is already running". Cleared here, with the journal, because
# both are the same fact: whatever was running is not running any more.
rmdir "$UPDATER_APPLY_LOCK" 2>/dev/null || true
# Same for the loop's own hold-bookkeeping lock.
rmdir "$UPDATER_HOLD_LOCK" 2>/dev/null || true

# A restart during the rollback is a rollback that did not finish: the
# database may be half put back. That is rollback-failed, which stops the
# automatic loop for every build until an operator acts, and its snapshot is
# kept out of the prune's reach.
#
# UPDATER_STOP_FIRST (Cape) adds one thing: `compose stop` marks those
# containers explicitly stopped, so `restart: unless-stopped` does not bring
# them back after the reboot that may well be why this sidecar restarted. Died
# while snapshotting, nothing has migrated yet, so they are started again on
# the images they were stopped on — found by their compose labels, since the
# compose files are update.sh's to resolve. Died while applying, the database
# may be half migrated, so nothing is started: the journal names the way back.
start_stopped_first() {
  _project=${COMPOSE_PROJECT_NAME:-$(docker inspect "$(hostname)" --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null || true)}
  case "$_project" in ''|*[!a-z0-9_-]*) return 1 ;; esac
  _ids=""
  for _svc in $UPDATER_STOP_FIRST; do
    _id=$(docker ps -aq --filter "label=com.docker.compose.project=$_project" --filter "label=com.docker.compose.service=$_svc" 2>/dev/null || true)
    [ -n "$_id" ] || return 1
    _ids="$_ids $_id"
  done
  # shellcheck disable=SC2086 # container ids, split on purpose.
  docker start $_ids >/dev/null 2>&1
}
if journal_in_flight; then
  case "$(journal_state)" in
    rolling-back|restoring-db)
      kept=$(snapshot_keep "$(journal_field snapshotPath)")
      journal_write rollback-failed snapshotPath="$kept" \
        error="The updater restarted while rolling back; the rollback did not finish.${kept:+ Restore from $kept manually,} check docker compose ps." \
        finishedAt="$(now_iso)"
      ;;
    snapshotting)
      note=""
      if [ -n "$UPDATER_STOP_FIRST" ]; then
        if start_stopped_first; then note=" $UPDATER_STOP_FIRST, stopped for the snapshot before anything migrated, were started again."
        else note=" $UPDATER_STOP_FIRST were stopped for the snapshot and could not be started again: docker compose start $UPDATER_STOP_FIRST."; fi
      fi
      journal_write interrupted \
        error="The updater restarted while an update was running; nothing more was changed.$note Check docker compose ps and the snapshot in $UPDATER_STATE_DIR." \
        finishedAt="$(now_iso)"
      ;;
    applying)
      if [ -n "$UPDATER_STOP_FIRST" ]; then
        kept=$(snapshot_keep "$(journal_field snapshotPath)")
        prev=$(journal_field prevTag || true)
        journal_write interrupted snapshotPath="$kept" \
          error="The updater restarted while starting the new build, after $UPDATER_STOP_FIRST were stopped: they may not be running, and the database may be part migrated. If docker compose ps shows them down,${kept:+ restore $kept, then} TAG=${prev:-<the previous tag>} docker compose up -d." \
          finishedAt="$(now_iso)"
      else
        journal_write interrupted \
          error="The updater restarted while an update was running; nothing more was changed. Check docker compose ps and the snapshot in $UPDATER_STATE_DIR." \
          finishedAt="$(now_iso)"
      fi
      ;;
    *)
      journal_write interrupted \
        error="The updater restarted while an update was running; nothing more was changed. Check docker compose ps and the snapshot in $UPDATER_STATE_DIR." \
        finishedAt="$(now_iso)"
      ;;
  esac
fi

# ---------------------------------------------------------------------------
# Auth blinding key
#
# sh has no timingSafeEqual (see handler.sh). A fresh random 32-byte key is
# generated once per process start and used to blind every secret/signature
# compare, so an attacker cannot correlate response timing across attempts
# against the real secret — the blind key never leaves this container and
# is unknown outside this process's lifetime.
# ---------------------------------------------------------------------------
# Regenerated unconditionally: the state dir is a persistent volume, and a
# key that survived restarts would quietly outlive the "unknown outside this
# process's lifetime" property claimed above and in handler.sh.
BLIND_KEY_FILE="$UPDATER_BLIND_KEY_FILE"
( umask 077; openssl rand -hex 32 > "$BLIND_KEY_FILE.tmp.$$" ) \
  && mv -f "$BLIND_KEY_FILE.tmp.$$" "$BLIND_KEY_FILE"
export UPDATER_BLIND_KEY_FILE="$BLIND_KEY_FILE"

# ---------------------------------------------------------------------------
# Serve
#
# busybox httpd executes CGI only for URLs under `/cgi-bin/` (its
# FEATURE_HTTPD_CGI dispatch; suffix-interpreter rules are the only other
# path, and these routes carry no suffix). An executable placed anywhere
# else in the document root is served as STATIC BYTES — the route would 404
# in spirit and leak the wrapper's contents in fact. So the four routes
# live at /cgi-bin/{health,status,latest,apply}, and everything that dials the
# sidecar uses the /cgi-bin base: the compose healthcheck and the
# ARCTIC_UPDATER_URL default (http://updater:9010/cgi-bin). The HMAC path
# string "/apply" is a protocol constant on both sides of the contract —
# lib/updater-client.ts signs the literal "/apply" and handler.sh verifies
# the same literal — so the URL prefix never enters the signature.
# ---------------------------------------------------------------------------
# Deliberately NOT under $UPDATER_STATE_DIR — that's the persistent
# updater-state volume (journal, snapshots, blind key); these three files
# are regenerated every boot and have no business surviving a restart.
WWW_DIR=${UPDATER_WWW_DIR:-/www}
mkdir -p "$WWW_DIR/cgi-bin"
for route in health status latest apply; do
  route_file="$WWW_DIR/cgi-bin/$route"
  {
    printf '#!/bin/sh\n'
    printf 'exec /app/handler.sh %s\n' "$route"
  } > "$route_file"
  chmod +x "$route_file"
done

# ---------------------------------------------------------------------------
# Automatic updates (auto.sh) — only when the operator turned them on. Arctic
# is the exception: its switch is an admin setting inside the app, which must
# win over .env, and the app drives the same /apply on its own schedule.
# ---------------------------------------------------------------------------
# Whatever the loop said before this boot is stale: auto.json is rewritten
# here when it will not run, and by auto.sh when it does.
if [ "$UPDATER_LEGACY_ARCTIC" = 1 ]; then
  auto_state_write 0 "" "" "" "" "" arctic-in-app
  if [ "$UPDATER_AUTO_UPDATE" = 1 ]; then
    echo "updater: UPDATER_AUTO_UPDATE is ignored on Arctic; an admin turns automatic updates on in Settings -> Updates." >&2
  fi
elif [ "$UPDATER_AUTO_UPDATE" != 1 ]; then
  auto_state_write 0 "" "" "" "" "" off
elif [ "$UPDATER_CHECK" = 0 ]; then
  auto_state_write 0 "" "" "" "" "" off
  echo "updater: UPDATER_AUTO_UPDATE=1, but UPDATER_CHECK=0 keeps this box from asking the registry, so automatic updates are off." >&2
elif [ -z "$UPDATER_IMAGE" ]; then
  auto_state_write 0 "" "" "" "" "" no-updater-image
  echo "updater: UPDATER_AUTO_UPDATE=1, but this stack's compose file names no UPDATER_IMAGE, so there is nothing to check; automatic updates are off." >&2
else
  "$UPDATER_LIB_DIR/auto.sh" &
fi

# Bare `httpd`, not `busybox httpd`: on Alpine the applet ships in the
# separate busybox-extras binary (/usr/sbin/httpd), and the main busybox
# answers "httpd: applet not found" — which is how the container restart-
# looped on every install that ran the updater profile.
exec httpd -f -v -p 9010 -h "$WWW_DIR"
