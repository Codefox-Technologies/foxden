#!/bin/sh
# Updater entrypoint: crash recovery, then serve.
#
#   entrypoint.sh           with UPDATER_BOX=1, the box updater: every product in UPDATER_APPS_DIR (packages/updater/box/
#                           compose.yml), what every box runs. Without it, one product from its environment, which is how
#                           tests/pg-e2e.sh drives the sequence against a real daemon.
#   entrypoint.sh recover   one product's crash recovery and nothing else; the box updater runs it per product at
#                           boot, through app-run.sh, and the product's loop is the box's (auto.sh --box-loop).
set -eu

: "${UPDATER_LIB_DIR:=${ARCTIC_UPDATER_LIB_DIR:-/app}}"
MODE=${1:-serve}

# Bare `httpd`, not `busybox httpd`: on Alpine the applet ships in the
# separate busybox-extras binary (/usr/sbin/httpd), and the main busybox
# answers "httpd: applet not found" — which is how the container restart-
# looped on every install that ran the updater profile.
WWW_DIR=${UPDATER_WWW_DIR:-/www}

# write_route <dir> <route> <command...>: one CGI wrapper. busybox httpd executes CGI only under /cgi-bin/ (see the
# Serve comment below), and runs a script in a directory below it too, so a product's routes are /cgi-bin/<appId>/.
write_route() {
  _w_dir=$1 _w_route=$2
  shift 2
  mkdir -p "$_w_dir"
  { printf '#!/bin/sh\n'; printf 'exec %s %s\n' "$*" "$_w_route"; } > "$_w_dir/$_w_route"
  chmod +x "$_w_dir/$_w_route"
}

# ---------------------------------------------------------------------------
# The box updater
#
# One container for every product on the box. Each product's row was written by `foxden`; each product's crash
# recovery, routes and loop run as that product (app-run.sh), so one product's broken row or failed update is that
# product's alone: it is logged, its routes answer with its own refusal, and every other product carries on.
# ---------------------------------------------------------------------------
if [ "${UPDATER_BOX:-0}" = 1 ] && [ -z "${UPDATER_BOX_APP:-}" ] && [ "$MODE" = serve ]; then
  # shellcheck source=./box.sh
  . "$UPDATER_LIB_DIR/box.sh"
  : "${UPDATER_APPS_DIR:=/etc/foxden-updater/apps}"
  : "${UPDATER_STATE_DIR:=/var/lib/updater}"
  export UPDATER_APPS_DIR UPDATER_BOX_STATE_DIR="$UPDATER_STATE_DIR"
  mkdir -p "$UPDATER_STATE_DIR/apps" "$UPDATER_STATE_DIR/queue"
  # Every holder of a queue ticket, and of the box, was a process of the container that just stopped.
  rm -f "$UPDATER_STATE_DIR/queue/"* "$UPDATER_STATE_DIR/queue/.held" 2>/dev/null || true

  # The blinding key, once per process start, for every product (the why is below, for single-product mode).
  BLIND_KEY_FILE="$UPDATER_STATE_DIR/.blind-key"
  ( umask 077; openssl rand -hex 32 > "$BLIND_KEY_FILE.tmp.$$" ) && mv -f "$BLIND_KEY_FILE.tmp.$$" "$BLIND_KEY_FILE"

  rm -rf "$WWW_DIR/cgi-bin"
  for route in health status latest apply; do
    write_route "$WWW_DIR/cgi-bin" "$route" /app/handler.sh
  done
  # shellcheck disable=SC2218 # defined by box.sh, sourced above; config.sh sourcing it again later is what confuses it.
  apps=$(box_app_ids)
  [ -n "$apps" ] || echo "updater: no product rows in $UPDATER_APPS_DIR; foxden writes one per product it installs or updates." >&2
  for app in $apps; do
    for route in status latest apply; do
      write_route "$WWW_DIR/cgi-bin/$app" "$route" /app/app-run.sh "$app" /app/handler.sh
    done
    "$UPDATER_LIB_DIR/app-run.sh" "$app" "$UPDATER_LIB_DIR/entrypoint.sh" recover ||
      echo "updater: $app could not be recovered or is misconfigured; its routes will say why." >&2
  done

  "$UPDATER_LIB_DIR/auto.sh" --box-loop &
  exec httpd -f -v -p 9010 -h "$WWW_DIR"
fi

# shellcheck source=./config.sh
. "$UPDATER_LIB_DIR/config.sh"

# A product the updater cannot update correctly is refused at boot, with the
# sentence in `foxden logs updater`: a single-product updater stops (a restart
# loop is louder than a healthy container that fails every /apply), and the
# box updater stops only this product's recovery and serves the others.
if [ -n "$UPDATER_CONFIG_ERROR" ]; then
  echo "updater: ${UPDATER_BOX_APP:+$UPDATER_BOX_APP: }$UPDATER_CONFIG_ERROR" >&2
  exit 64
fi

mkdir -p "$UPDATER_STATE_DIR"

# shellcheck source=./journal.sh
. "$UPDATER_LIB_DIR/journal.sh"
# shellcheck source=./fence.sh
. "$UPDATER_LIB_DIR/fence.sh"

# The maintenance fence's directories (opt-in; fence.sh). Made here so the
# product's processes, which run as their own user, can register and
# acknowledge before the first update ever runs.
if fence_enabled && ! fence_prepare; then
  echo "updater: cannot prepare the maintenance fence in $UPDATER_FENCE_DIR" >&2
  exit 73
fi

# ---------------------------------------------------------------------------
# Crash recovery
#
# If the updater itself restarted mid-sequence (host reboot, `docker compose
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
# them back after the reboot that may well be why this updater restarted. Died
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
# interrupted [note]: the journal's ending when nothing more is known than that the sequence stopped.
interrupted() {
  journal_write interrupted \
    error="The updater restarted while an update was running; nothing more was changed.${1:-} Check docker compose ps and the snapshot in $UPDATER_STATE_DIR.$FENCE_BOOT_NOTE" fence="$FENCE_BOOT_STATE" \
    finishedAt="$(now_iso)"
}
if journal_in_flight; then
  # An update that died holding the fence: down if nothing had changed yet,
  # otherwise up until an operator lowers it (fence.sh). Empty without one.
  fence_recover_at_boot
  case "$(journal_state)" in
    rolling-back|restoring-db)
      kept=$(snapshot_keep "$(journal_field snapshotPath)")
      journal_write rollback-failed snapshotPath="$kept" \
        error="The updater restarted while rolling back; the rollback did not finish.${kept:+ Restore from $kept manually,} check docker compose ps.$FENCE_BOOT_NOTE" fence="$FENCE_BOOT_STATE" \
        finishedAt="$(now_iso)"
      ;;
    snapshotting)
      note=""
      if [ -n "$UPDATER_STOP_FIRST" ]; then
        if start_stopped_first; then note=" $UPDATER_STOP_FIRST, stopped for the snapshot before anything migrated, were started again."
        else note=" $UPDATER_STOP_FIRST were stopped for the snapshot and could not be started again: docker compose start $UPDATER_STOP_FIRST."; fi
      fi
      interrupted "$note"
      ;;
    applying)
      if [ -n "$UPDATER_STOP_FIRST" ]; then
        kept=$(snapshot_keep "$(journal_field snapshotPath)")
        prev=$(journal_field prevTag || true)
        journal_write interrupted snapshotPath="$kept" \
          error="The updater restarted while starting the new build, after $UPDATER_STOP_FIRST were stopped: they may not be running, and the database may be part migrated. If docker compose ps shows them down,${kept:+ restore $kept, then} TAG=${prev:-<the previous tag>} docker compose up -d.$FENCE_BOOT_NOTE" fence="$FENCE_BOOT_STATE" \
          finishedAt="$(now_iso)"
      else
        interrupted
      fi
      ;;
    *)
      interrupted
      ;;
  esac
fi

if [ "$MODE" = recover ]; then exit 0; fi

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
# updater uses the /cgi-bin base: the compose healthcheck and the
# ARCTIC_UPDATER_URL default (http://updater:9010/cgi-bin). The HMAC path
# string "/apply" is a protocol constant on both sides of the contract —
# lib/updater-client.ts signs the literal "/apply" and handler.sh verifies
# the same literal — so the URL prefix never enters the signature.
# ---------------------------------------------------------------------------
# Deliberately NOT under $UPDATER_STATE_DIR: that's the persistent
# updater-state volume (journal, snapshots, blind key); these route files
# are regenerated every boot and have no business surviving a restart.
for route in health status latest apply; do
  write_route "$WWW_DIR/cgi-bin" "$route" /app/handler.sh
done

# ---------------------------------------------------------------------------
# Automatic updates (auto.sh) — only when the operator turned them on. Arctic
# is the exception: its switch is an admin setting inside the app, which must
# win over .env, and the app drives the same /apply on its own schedule.
# ---------------------------------------------------------------------------
# Whatever the loop said before this boot is stale: auto.json is rewritten
# here when it will not run (journal.sh#auto_gate), and by auto.sh when it does.
if auto_gate say; then
  "$UPDATER_LIB_DIR/auto.sh" &
fi

exec httpd -f -v -p 9010 -h "$WWW_DIR"
