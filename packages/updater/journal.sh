#!/bin/sh
# Atomic journal read/write for the updater.
#
# The journal is the one place both the updater's own crash recovery
# (entrypoint.sh, on restart) and the app's Settings -> Updates panel (via
# GET /status, through lib/updater-client.ts) learn what happened. Every
# write is tmp-file + mv so a reader — or a crash mid-write — never observes
# a half-written JSON file, the same atomic-write discipline
# deploy/backup.sh uses for its gpg `.part` files.
#
# Sourced by entrypoint.sh, handler.sh and update.sh; not run directly.

# config.sh resolved UPDATER_STATE_DIR before this file was sourced; the
# default only covers a caller that sources the journal alone.
: "${UPDATER_STATE_DIR:=/var/lib/arctic-updater}"
JOURNAL_FILE="$UPDATER_STATE_DIR/journal.json"

now_iso() { date -u +%FT%TZ; }

# Minimal escaping for the fixed vocabulary of values this script ever
# writes: state names, hex tags, ISO timestamps, and the operator sentences
# composed in update.sh/handler.sh. Not a general JSON encoder — nothing
# arbitrary (a request body, a filename off disk) is ever passed through it
# unescaped.
_json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

# The two field emitters both writers below use: a quoted, escaped string and
# a bare JSON boolean (the way tools/foxden/src/updater/client.ts reads them).
# An empty value emits nothing at all, so an absent field stays absent.
# `|| return 0`, not `&&`: a trailing `[ -n "$2" ] &&` makes the whole function
# return 1 for an empty value, and every caller runs under `set -e`. That is
# how `auto_state_write 0 "" "" "" "" "" off` — the branch taken whenever
# automatic updates are OFF, which is the default — killed the entrypoint
# before it could serve, on every product, with no log line to say so.
_json_str() {
  [ -n "$2" ] || return 0
  printf ',"%s":"%s"' "$1" "$(_json_escape "$2")"
}
_json_bool() { if [ "$1" = 1 ]; then printf true; else printf false; fi; }

journal_read() {
  [ -f "$JOURNAL_FILE" ] && cat "$JOURNAL_FILE"
}

# The three readers below are one sed over the journal, first match wins. Good
# enough for a flat JSON object this script itself produces; not a general JSON
# parser. No journal at all is `return 1`, not an empty field.
_journal_sed() {
  [ -f "$JOURNAL_FILE" ] || return 1
  sed -n "$@" "$JOURNAL_FILE" | head -1
}

journal_field() { _journal_sed "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
journal_field_num() { _journal_sed "s/.*\"$1\":\([0-9][0-9]*\).*/\1/p"; }
# journal_field_bool <name> — 1 or 0 for a bare JSON boolean, nothing when
# the field is absent (a journal written before the field existed).
journal_field_bool() { _journal_sed -e "s/.*\"$1\":true.*/1/p" -e "s/.*\"$1\":false.*/0/p"; }

journal_state() { journal_field state; }

# The states in which update.sh is still running. handler.sh refuses a second
# /apply in them, entrypoint.sh turns them into a terminal state at boot, and
# auto.sh starts nothing. tools/foxden/src/updater/client.ts IN_FLIGHT_STATES
# is the same list.
journal_in_flight() {
  case "$(journal_state 2>/dev/null || true)" in
    starting|pulling|snapshotting|applying|verifying|rolling-back|restoring-db) return 0 ;;
  esac
  return 1
}

# A failure that left the box as it was (disk floor, registry, pull) is tried
# again by the loop once this long has passed.
JOURNAL_RETRY_SEC=21600

# journal_gave_up <tag> — 0 when the automatic loop must not start <tag>:
#   - rollback-failed stops it for every tag. The database may be gone, and
#     the next build would migrate whatever is left; an operator's /apply
#     resets the journal and is the way back.
#   - a tag that rolled back, was interrupted, or failed after touching the
#     box is not tried again; the next published build is.
#   - a tag that failed before touching the box waits JOURNAL_RETRY_SEC.
# A journal with no `changed` predates the field and counts as touched.
# tools/foxden/src/updater/client.ts GAVE_UP_STATES is the list below.
journal_gave_up() {
  _g_state=$(journal_state 2>/dev/null || true)
  case "$_g_state" in
    rolled-back|rollback-failed|interrupted|failed) ;;
    *) return 1 ;;
  esac
  [ "$_g_state" = rollback-failed ] && return 0
  [ "$(journal_field tag)" = "$1" ] || return 1
  [ "$_g_state" = failed ] || return 0
  [ "$(journal_field_bool changed)" = 0 ] || return 0
  _g_done=$(iso_epoch "$(journal_field finishedAt)") || return 0
  [ $(($(date -u +%s) - _g_done)) -lt "$JOURNAL_RETRY_SEC" ]
}

# iso_epoch <YYYY-MM-DDTHH:MM:SSZ> — seconds since 1970, in shell arithmetic:
# busybox, GNU and BSD date each parse a date differently, and now_iso's is
# the only format this journal writes. Hinnant's days_from_civil.
iso_epoch() {
  case "$1" in
    [0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-6][0-9]Z) ;;
    *) return 1 ;;
  esac
  _i_y=${1%%-*}
  _i_r=${1#*-}
  _i_m=${_i_r%%-*}; _i_m=${_i_m#0}
  _i_r=${_i_r#*-}
  _i_d=${_i_r%%T*}; _i_d=${_i_d#0}
  _i_r=${_i_r#*T}
  _i_H=${_i_r%%:*}; _i_H=${_i_H#0}
  _i_r=${_i_r#*:}
  _i_M=${_i_r%%:*}; _i_M=${_i_M#0}
  _i_S=${_i_r#*:}; _i_S=${_i_S%Z}; _i_S=${_i_S#0}
  _i_y=$((_i_m <= 2 ? _i_y - 1 : _i_y))
  _i_era=$((_i_y / 400))
  _i_yoe=$((_i_y - _i_era * 400))
  _i_doy=$(((153 * (_i_m > 2 ? _i_m - 3 : _i_m + 9) + 2) / 5 + _i_d - 1))
  _i_doe=$((_i_yoe * 365 + _i_yoe / 4 - _i_yoe / 100 + _i_doy))
  echo $(((_i_era * 146097 + _i_doe - 719468) * 86400 + _i_H * 3600 + _i_M * 60 + _i_S))
}

# journal_write <state> [key=value ...] — atomic tmp+mv rewrite. Re-reads
# the current journal first and only overrides fields explicitly passed, so
# writing a new `state` mid-sequence doesn't silently drop `tag`/`prevTag`/
# `startedAt` set by an earlier call. Pass `key=` (empty) to clear a field.
journal_write() {
  state=$1
  shift
  tag=$(journal_field tag)
  prevTag=$(journal_field prevTag)
  error=$(journal_field error)
  startedAt=$(journal_field startedAt)
  finishedAt=$(journal_field finishedAt)
  polls=$(journal_field_num polls)
  snapshotPath=$(journal_field snapshotPath)
  source=$(journal_field source)
  changed=$(journal_field_bool changed)
  hold=$(journal_field_bool hold)
  heldDigest=$(journal_field heldDigest)
  queuedBehind=$(journal_field queuedBehind)

  # The maintenance fence (fence.sh): up | lowered. Only an install with
  # UPDATER_FENCE_DIR ever writes it, so every other journal is unchanged.
  fence=$(journal_field fence)

  for kv in "$@"; do
    key=${kv%%=*}
    val=${kv#*=}
    case "$key" in
      tag) tag=$val ;;
      prevTag) prevTag=$val ;;
      error) error=$val ;;
      startedAt) startedAt=$val ;;
      finishedAt) finishedAt=$val ;;
      polls) polls=$val ;;
      snapshotPath) snapshotPath=$val ;;
      source) source=$val ;;
      changed) changed=$val ;;
      hold) hold=$val ;;
      heldDigest) heldDigest=$val ;;
      queuedBehind) queuedBehind=$val ;;

      fence) fence=$val ;;
    esac
  done

  mkdir -p "$UPDATER_STATE_DIR"
  tmp="$JOURNAL_FILE.tmp.$$"
  {
    printf '{'
    printf '"state":"%s"' "$(_json_escape "$state")"
    _json_str tag "$tag"
    _json_str prevTag "$prevTag"
    _json_str error "$error"
    _json_str startedAt "$startedAt"
    _json_str finishedAt "$finishedAt"
    [ -n "$polls" ] && printf ',"polls":%s' "$polls"
    _json_str snapshotPath "$snapshotPath"
    _json_str source "$source"
    [ -n "$changed" ] && printf ',"changed":%s' "$(_json_bool "$changed")"
    [ -n "$hold" ] && printf ',"hold":%s' "$(_json_bool "$hold")"
    _json_str heldDigest "$heldDigest"
    # Box mode: the product whose update this one is waiting behind (box.sh's queue).
    _json_str queuedBehind "$queuedBehind"

    _json_str fence "$fence"
    printf '}'
  } > "$tmp"
  mv -f "$tmp" "$JOURNAL_FILE"
}

# snapshot_keep <path> — echoes where the snapshot now lives. A rollback that
# did not finish leaves the database as nobody meant it, and this snapshot is
# the way back, so it leaves the `pre-update-*` pattern update.sh prunes after
# a later success. It stays until an operator deletes it.
snapshot_keep() {
  case "$1" in
    */pre-update-*)
      if [ -f "$1" ] && mv -f "$1" "${1%/*}/recovery-${1##*/}"; then
        printf '%s' "${1%/*}/recovery-${1##*/}"
        return
      fi
      ;;
  esac
  printf '%s' "$1"
}

# auto_state_write <on 0|1> <image> <checkedAt> <latest> <running> <decision>
# <reason> — what the automatic-update loop last saw and did, in auto.json
# beside the journal. /status hands it back as `auto`: short of `docker logs`,
# the one place to learn the loop is on and why it did or did not move.
AUTO_STATE_FILE="$UPDATER_STATE_DIR/auto.json"
auto_state_write() {
  mkdir -p "$UPDATER_STATE_DIR"
  _a_tmp="$AUTO_STATE_FILE.tmp.$$"
  {
    printf '{"on":%s' "$(_json_bool "$1")"
    _json_str image "$2"
    _json_str checkedAt "$3"
    _json_str latest "$4"
    _json_str running "$5"
    _json_str decision "$6"
    _json_str reason "$7"
    printf '}'
  } > "$_a_tmp"
  mv -f "$_a_tmp" "$AUTO_STATE_FILE"
}

# auto_gate [say] -> 0 when the automatic loop runs for this product. Otherwise auto.json is written with the reason
# it does not (off, no-updater-image, arctic-in-app), and with `say` the sentence goes to stderr: once at an updater's
# boot, never on the box updater's hourly look at every product (auto.sh --tick), where it would fill the log.
# Arctic is the exception to everything: its switch is an admin setting inside the app, which must win over .env, and
# the app drives the same /apply on its own schedule.
auto_gate() {
  if [ "$UPDATER_LEGACY_ARCTIC" = 1 ]; then
    auto_state_write 0 "" "" "" "" "" arctic-in-app
    if [ "$UPDATER_AUTO_UPDATE" = 1 ] && [ -n "${1:-}" ]; then
      echo "updater: UPDATER_AUTO_UPDATE is ignored on Arctic; an admin turns automatic updates on in Settings -> Updates." >&2
    fi
    return 1
  fi
  if [ "$UPDATER_AUTO_UPDATE" != 1 ]; then
    auto_state_write 0 "" "" "" "" "" off
    return 1
  fi
  if [ "$UPDATER_CHECK" = 0 ]; then
    auto_state_write 0 "" "" "" "" "" off
    [ -z "${1:-}" ] || echo "updater: UPDATER_AUTO_UPDATE=1, but UPDATER_CHECK=0 keeps this box from asking the registry, so automatic updates are off." >&2
    return 1
  fi
  if [ -z "$UPDATER_IMAGE" ]; then
    auto_state_write 0 "" "" "" "" "" no-updater-image
    [ -z "${1:-}" ] || echo "updater: UPDATER_AUTO_UPDATE=1, but this product names no UPDATER_IMAGE, so there is nothing to check; automatic updates are off." >&2
    return 1
  fi
  return 0
}
