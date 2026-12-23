#!/bin/sh
# The maintenance fence: an opt-in barrier around an update, for a product
# whose processes must stop admitting work and drain before the snapshot.
# Off unless UPDATER_FENCE_DIR is set (config.sh); with it off, no line here
# runs and update.sh behaves exactly as it did before the fence existed.
#
# Why a barrier and not just a flag: a process can pass its "is the fence up?"
# check a moment before the fence appears and commit after the snapshot. So the
# order is fixed:
#   1. close admission, write <dir>/signal/fence (its id, 32 hex);
#   2. drain and acknowledge, every live process finishes what it admitted
#      and writes <dir>/acks/ack.<member> naming that id;
#   3. snapshot, only once every live member (fresh heartbeat in
#      <dir>/acks/member.<member>) and one member of each UPDATER_FENCE_EXPECT
#      role has acknowledged; if that takes longer than
#      UPDATER_FENCE_DRAIN_SEC the update aborts and the fence comes down,
#      with nothing snapshotted and nothing changed;
#   4. the new version starts still fenced and passes its health check;
#   5. the fence comes down on success, or after a rollback that restored the
#      database and ran UPDATER_RESTORE_HOOK. A rollback that failed leaves it
#      UP: nothing is admitted onto a database nobody vouches for until an
#      operator runs `fence.sh lower`.
# The process side of the protocol is packages/shared/src/jobs/drain.ts.
#
# The signal directory is written only here: mount it read-only into the
# product's containers. The acks directory is written by them and only read
# here, so nothing in it is trusted: names are matched against a fixed
# alphabet, symlinks and non-regular files are ignored, and contents are
# compared, never executed or interpolated.
#
# Sourced by update.sh and entrypoint.sh. Run directly as
# `fence.sh status|lower` by an operator (docker compose exec updater ...).

FENCE_SIGNAL_DIR="${UPDATER_FENCE_DIR:-}/signal"
FENCE_ACK_DIR="${UPDATER_FENCE_DIR:-}/acks"
FENCE_FILE="$FENCE_SIGNAL_DIR/fence"
# Names the reason the drain is not done yet, for the abort sentence.
FENCE_WAITING=""

fence_enabled() { [ -n "${UPDATER_FENCE_DIR:-}" ]; }

fence_up() { [ -f "$FENCE_FILE" ]; }

# The id of the raised fence, or nothing.
fence_current_id() {
  [ -f "$FENCE_FILE" ] || return 0
  head -n 1 "$FENCE_FILE" 2>/dev/null | tr -cd '0-9a-f' | cut -c1-32
}

# The directories, with the modes the protocol needs: the product's processes
# run as their own user and must be able to write acks; the sticky bit keeps
# one from deleting another's files.
fence_prepare() {
  mkdir -p "$FENCE_SIGNAL_DIR" "$FENCE_ACK_DIR" &&
    chmod 0755 "$FENCE_SIGNAL_DIR" &&
    chmod 1777 "$FENCE_ACK_DIR"
}

fence_new_id() { openssl rand -hex 16; }

# fence_raise <id>, atomically: a reader sees no fence or the whole id.
fence_raise() {
  fence_prepare || return 1
  _f_tmp=$(mktemp "$FENCE_SIGNAL_DIR/.fence.XXXXXX") || return 1
  printf '%s\n' "$1" > "$_f_tmp" && chmod 0644 "$_f_tmp" && mv -f "$_f_tmp" "$FENCE_FILE"
}

# fence_lower, the fence, then every ack, then members whose heartbeat is
# long gone (a process that died without deregistering). An ack left behind
# could only ever name the old id, but there is no reason to keep it.
fence_lower() {
  rm -f "$FENCE_FILE" || return 1
  rm -f "$FENCE_ACK_DIR"/ack.* 2>/dev/null
  _l_now=$(date +%s)
  for _l_m in "$FENCE_ACK_DIR"/member.*; do
    if [ -L "$_l_m" ]; then
      rm -f "$_l_m"
      continue
    fi
    [ -f "$_l_m" ] || continue
    _l_mt=$(stat -c %Y "$_l_m" 2>/dev/null) || continue
    [ $((_l_now - _l_mt)) -gt $((UPDATER_FENCE_MEMBER_TTL_SEC * 10)) ] && rm -f "$_l_m"
  done
  return 0
}

# fence_members_live, the members whose heartbeat is fresh now, as
# " <name> <name> ". fence_wait_drained takes this list as the fence goes up.
fence_members_live() {
  _ml_now=$(date +%s)
  _ml_out=" "
  for _ml_m in "$FENCE_ACK_DIR"/member.*; do
    if [ -L "$_ml_m" ] || [ ! -f "$_ml_m" ]; then continue; fi
    _ml_name=${_ml_m##*/member.}
    case "$_ml_name" in [a-z]*.*) ;; *) continue ;; esac
    case "$_ml_name" in *[!a-z0-9.-]*) continue ;; esac
    _ml_mt=$(stat -c %Y "$_ml_m" 2>/dev/null) || continue
    [ $((_ml_now - _ml_mt)) -le "$UPDATER_FENCE_MEMBER_TTL_SEC" ] && _ml_out="$_ml_out$_ml_name "
  done
  printf '%s' "$_ml_out"
}

# fence_drained <id> [<members live when it went up>], 0 when every live
# member has acknowledged <id> and every expected role has at least one live,
# acknowledged member. Otherwise 1, with FENCE_WAITING naming what is
# outstanding.
fence_drained() {
  _d_id=$1
  _d_at_raise=${2:-}
  _d_now=$(date +%s)
  _d_missing=""
  _d_roles=" "
  for _d_m in "$FENCE_ACK_DIR"/member.*; do
    if [ -L "$_d_m" ] || [ ! -f "$_d_m" ]; then continue; fi
    _d_name=${_d_m##*/member.}
    case "$_d_name" in
      [a-z]*.*) ;;
      *) continue ;;
    esac
    case "$_d_name" in *[!a-z0-9.-]*) continue ;; esac
    _d_mt=$(stat -c %Y "$_d_m" 2>/dev/null) || continue
    _d_live=1
    if [ $((_d_now - _d_mt)) -gt "$UPDATER_FENCE_MEMBER_TTL_SEC" ]; then
      # A member whose heartbeat stopped before the fence went up is gone: it
      # holds nothing open. One that was alive then and has gone quiet since
      # may only have stalled (a GC or CPU stall, a paused container) with
      # work in hand that it would commit after the snapshot: until it
      # acknowledges, or deregisters, the drain is not done.
      case "$_d_at_raise" in *" $_d_name "*) _d_live=0 ;; *) continue ;; esac
    fi
    _d_ack="$FENCE_ACK_DIR/ack.$_d_name"
    # `timeout`: the name can be swapped for a FIFO between the test and the
    # read, and a read that blocks must not hold the drain loop past its bound.
    if [ -f "$_d_ack" ] && [ ! -L "$_d_ack" ] &&
      [ "$(timeout 2 head -c 64 "$_d_ack" 2>/dev/null | head -n 1)" = "$_d_id" ]; then
      [ "$_d_live" = 1 ] && _d_roles="$_d_roles${_d_name%%.*} "
    else
      _d_missing="$_d_missing $_d_name"
    fi
  done
  _d_absent=""
  for _d_r in $UPDATER_FENCE_EXPECT; do
    case "$_d_roles" in *" $_d_r "*) ;; *) _d_absent="$_d_absent $_d_r" ;; esac
  done
  FENCE_WAITING=""
  [ -z "$_d_missing" ] || FENCE_WAITING="still draining:$_d_missing"
  if [ -n "$_d_absent" ]; then
    FENCE_WAITING="${FENCE_WAITING:+$FENCE_WAITING; }no acknowledgement from any$_d_absent process"
  fi
  [ -z "$FENCE_WAITING" ]
}

# fence_wait_drained <id>, polls until drained, or 1 after
# UPDATER_FENCE_DRAIN_SEC. Called right after fence_raise: the members live
# at that moment must each acknowledge (or deregister), however long their
# heartbeat has been quiet since.
fence_wait_drained() {
  _w_end=$(($(date +%s) + UPDATER_FENCE_DRAIN_SEC))
  _w_live=$(fence_members_live)
  while :; do
    fence_drained "$1" "$_w_live" && return 0
    [ "$(date +%s)" -lt "$_w_end" ] || return 1
    sleep "$UPDATER_FENCE_POLL_SEC"
  done
}

# run_hook <run|exec> <tag> <spec>, runs an operator-configured hook,
# "<service> <arg>...", split on spaces (config.sh fixed its alphabet; no
# shell sees it). `run` starts a one-off container of <service> on <tag>
# without its dependencies; `exec` runs inside the running one. Its output,
# flattened and cut to one line, is left in HOOK_OUTPUT. A hook gets
# UPDATER_HOOK_TIMEOUT_SEC: one that hangs must not hold the fence (and the
# update) forever, so running out of time is a failure like any other, and a
# one-off container left behind by it is removed.
HOOK_OUTPUT=""
run_hook() {
  _h_mode=$1 _h_tag=$2
  # shellcheck disable=SC2086 # the spec is split into argv on purpose.
  set -- $3
  _h_svc=$1
  shift
  _h_name="updater-hook-$(openssl rand -hex 12)" || return 1
  if [ "$_h_mode" = run ]; then
    # shellcheck disable=SC2086 # $COMPOSE is a built argv prefix.
    HOOK_OUTPUT=$(TAG=$_h_tag timeout "$UPDATER_HOOK_TIMEOUT_SEC" $COMPOSE run --rm --no-deps -T --name "$_h_name" "$_h_svc" "$@" 2>&1 </dev/null)
  else
    # shellcheck disable=SC2086
    HOOK_OUTPUT=$(TAG=$_h_tag timeout "$UPDATER_HOOK_TIMEOUT_SEC" $COMPOSE exec -T "$_h_svc" "$@" 2>&1 </dev/null)
  fi
  _h_rc=$?
  # timeout(1) answers 124 (GNU) or 143 (busybox, the TERM it sent).
  if [ "$_h_rc" = 124 ] || [ "$_h_rc" = 143 ]; then
    HOOK_OUTPUT="it did not finish within ${UPDATER_HOOK_TIMEOUT_SEC}s. $HOOK_OUTPUT"
    [ "$_h_mode" = run ] && docker rm -f "$_h_name" >&2
  fi
  # One line, printable, no quote or backslash: it lands in the journal's
  # error, a JSON string built by hand. (busybox tr's -c with a class is
  # broken, hence sed.)
  HOOK_OUTPUT=$(printf '%s' "$HOOK_OUTPUT" | tr '\n\r\t' '   ' | sed 's/[^[:print:]]//g; s/["\\]//g' | cut -c1-600)
  return "$_h_rc"
}

# fence_recover_at_boot, entrypoint.sh, before it rewrites an in-flight
# journal: an update that died while it held the fence. Before step 4
# (`changed` false) nothing on the box changed and the fence comes down; from
# step 4 on the database may be half-migrated or half-restored, so it stays.
# Leaves the journal's `fence` value in FENCE_BOOT_STATE and the sentence for
# its error in FENCE_BOOT_NOTE (both empty when there was no fence).
FENCE_BOOT_STATE=""
FENCE_BOOT_NOTE=""
# shellcheck disable=SC2034 # both are read by entrypoint.sh, which sources this.
fence_recover_at_boot() {
  fence_enabled && fence_up || return 0
  journal_in_flight || return 0
  if [ "$(journal_field_bool changed)" = 0 ] && fence_lower; then
    FENCE_BOOT_STATE=lowered
    FENCE_BOOT_NOTE=" The maintenance fence was lowered."
  else
    FENCE_BOOT_STATE=up
    FENCE_BOOT_NOTE=" The maintenance fence stays up; lower it with fence.sh lower once the database is right."
  fi
}

# ---- operator CLI ----------------------------------------------------------
fence_main() {
  if ! fence_enabled; then
    echo "fence: UPDATER_FENCE_DIR is not set; this install has no maintenance fence." >&2
    return 64
  fi
  case "${1:-status}" in
    status)
      if fence_up; then
        echo "fence $(fence_current_id) is UP"
        if fence_drained "$(fence_current_id)"; then
          echo "every live process has acknowledged it"
        else
          echo "$FENCE_WAITING"
        fi
      else
        echo "no fence"
      fi
      ;;
    lower)
      # Never under a running update: it owns the fence until it ends.
      if [ -d "$UPDATER_APPLY_LOCK" ]; then
        echo "fence: an update is running; it lowers the fence itself." >&2
        return 1
      fi
      fence_lower || return 1
      journal_write "$(journal_state 2>/dev/null || echo idle)" fence=lowered
      echo "fence lowered; the app admits work again"
      ;;
    *)
      echo "usage: fence.sh status|lower" >&2
      return 64
      ;;
  esac
}

case "${0##*/}" in
  fence.sh)
    set -u
    : "${UPDATER_LIB_DIR:=${ARCTIC_UPDATER_LIB_DIR:-/app}}"
    # shellcheck source=./config.sh
    . "$UPDATER_LIB_DIR/config.sh"
    # shellcheck source=./journal.sh
    . "$UPDATER_LIB_DIR/journal.sh"
    FENCE_SIGNAL_DIR="${UPDATER_FENCE_DIR:-}/signal"
    FENCE_ACK_DIR="${UPDATER_FENCE_DIR:-}/acks"
    FENCE_FILE="$FENCE_SIGNAL_DIR/fence"
    fence_main "$@"
    exit $?
    ;;
esac
