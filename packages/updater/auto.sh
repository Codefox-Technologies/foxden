#!/bin/sh
# Opt-in automatic updates, run by the updater itself: once an hour, resolve
# which commit `:latest` is, and when it is newer than what the app reports,
# start the same sequence a signed /apply starts (handler.sh's start_update).
#
# This is Arctic's lib/auto-update.ts moved to the one place every product
# shares, with the same rules:
#
#   - Off by default. A restart is a restart, so nothing updates itself until
#     an operator sets UPDATER_AUTO_UPDATE=1 in the product's .env (`foxden
#     update --auto on` writes it). The box loop below reads it on every beat,
#     so switching it needs no restart.
#   - Nothing starts while an update is running, or while the app does not
#     report a 40-hex version: an update with no known previous version has
#     nothing to roll back to.
#   - A tag that already failed on this box (rolled back, interrupted, failed
#     after touching it) is not retried every hour: the next published build
#     is what gets tried next, or an operator runs `foxden update`. A failure
#     that left the box as it was (disk floor, registry, pull) is tried again
#     after six hours. A rollback that failed stops the loop for every build
#     until an operator's update resets the journal (journal.sh).
#   - An operator's update sent with `hold` is not undone: the loop records
#     `:latest`'s digest on its next tick and waits until a newer build is
#     published.
#   - The updater must be paired (UPDATER_SECRET set): an install that never
#     turned the updater on does not start updating itself because a variable
#     appeared.
#
# Arctic keeps its own loop, because its switch is an admin decision stored in
# the app (Settings -> Updates) and must win over .env; on app id
# arctic-updater this loop never looks (journal.sh's auto_gate).
#
# Resolution mirrors tools/foxden/src/adapters/ghcr.ts: `:latest`'s manifest
# digest, then the 40-hex tag sharing it. Tag names are only a filter; the
# digest match is the proof. The walk is cached against the digest, so an hour
# in which nothing was published costs two registry calls.
#
# Every tick rewrites auto.json (journal.sh's auto_state_write), which /status
# returns as `auto`. `decision` is update or none; `reason` is one of pending,
# unpaired, registry, no-commit-tag, unknown-running, busy, stopped, current,
# held, retry-later, gave-up or newer. entrypoint.sh writes off,
# no-updater-image or arctic-in-app when this loop does not run.
#
# Sourced by tests/contract.sh with UPDATER_SOURCE_ONLY=1; run by
# entrypoint.sh otherwise.
set -u

: "${UPDATER_LIB_DIR:=${ARCTIC_UPDATER_LIB_DIR:-/app}}"

# A fresh draw before every check, not only the first: boxes behind one
# registry would otherwise stay in step after a publish, pulling together hourly.
auto_jitter() {
  if [ "$UPDATER_AUTO_JITTER_SEC" -gt 0 ]; then
    echo $(( $(od -An -N2 -tu2 /dev/urandom | tr -d ' ') % UPDATER_AUTO_JITTER_SEC ))
  else
    echo 0
  fi
}

# The box updater's loop (--box-loop, started by entrypoint.sh with no product bound): one clock for the box, and on
# every beat one look per product, each through app-run.sh (`auto.sh --tick`), so each look reads that product's own
# row and .env as they are now. Turning automatic updates on or off for a product is UPDATER_AUTO_UPDATE in its own
# .env, and needs no restart of anything. A look only starts an update; the update itself waits its turn in the
# box's queue (box.sh), so a beat that finds three products behind starts three updates that run one after another.
if [ "${1:-}" = --box-loop ]; then
  # shellcheck source=./box.sh
  . "$UPDATER_LIB_DIR/box.sh"
  for _v in "${UPDATER_AUTO_INTERVAL_SEC:=3600}" "${UPDATER_AUTO_FIRST_SEC:=300}" "${UPDATER_AUTO_JITTER_SEC:=900}"; do
    case "$_v" in ''|*[!0-9]*) echo "[auto-update] the loop's interval settings must be whole seconds; the loop is off." >&2; exit 64 ;; esac
  done
  [ "$UPDATER_AUTO_INTERVAL_SEC" -gt 0 ] || exit 64
  # Every product's auto.json says the loop is about to look, or why it never will.
  for _app in $(box_app_ids); do
    "$UPDATER_LIB_DIR/app-run.sh" "$_app" "$UPDATER_LIB_DIR/auto.sh" --gate || true
  done
  sleep $((UPDATER_AUTO_FIRST_SEC + $(auto_jitter)))
  while :; do
    for _app in $(box_app_ids); do
      "$UPDATER_LIB_DIR/app-run.sh" "$_app" "$UPDATER_LIB_DIR/auto.sh" --tick || true
    done
    sleep $((UPDATER_AUTO_INTERVAL_SEC + $(auto_jitter)))
  done
fi
# handler.sh sources config.sh and journal.sh, and gives us validate_tag,
# updater_secret and start_update. UPDATER_SOURCE_ONLY stops it serving.
_auto_source_only=${UPDATER_SOURCE_ONLY:-0}
UPDATER_SOURCE_ONLY=1
# shellcheck source=./handler.sh
. "$UPDATER_LIB_DIR/handler.sh"
UPDATER_SOURCE_ONLY=$_auto_source_only

# UPDATER_AUTO_INTERVAL_SEC, _FIRST_SEC and _JITTER_SEC are config.sh's.
AUTO_CACHE="$UPDATER_STATE_DIR/auto-latest"

MANIFEST_ACCEPT="application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json"

auto_log() { echo "[auto-update] $*" >&2; }

# The repository `:latest` is read from: <registry path>/<UPDATER_IMAGE>.
auto_repo() {
  case "$UPDATER_REGISTRY_VALUE" in
    */*) printf '%s/%s' "${UPDATER_REGISTRY_VALUE#*/}" "$UPDATER_IMAGE" ;;
    *) printf '%s' "$UPDATER_IMAGE" ;;
  esac
}

# The pull pair is optional (a public mirror answers anonymously), so it is an
# argv prefix rather than a second spelling of the same request. `set --` is
# safe here: this function takes no arguments of its own.
auto_registry_token() {
  host=${UPDATER_REGISTRY_VALUE%%/*}
  set --
  [ -n "$UPDATER_REGISTRY_USER_VALUE" ] && [ -n "$UPDATER_REGISTRY_TOKEN_VALUE" ] &&
    set -- -u "$UPDATER_REGISTRY_USER_VALUE:$UPDATER_REGISTRY_TOKEN_VALUE"
  curl -fsS --max-time 10 "$@" "https://$host/token?scope=repository:$(auto_repo):pull&service=$host" \
    | sed -n 's/.*"token":"\([^"]*\)".*/\1/p'
}

# auto_digest <bearer> <ref> — the manifest's content digest, from its header.
auto_digest() {
  curl -fsS --max-time 10 -o /dev/null -D - \
    -H "Authorization: Bearer $1" -H "Accept: $MANIFEST_ACCEPT" \
    "https://${UPDATER_REGISTRY_VALUE%%/*}/v2/$(auto_repo)/manifests/$2" \
    | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest:[[:space:]]*//p' | head -1
}

# resolve_latest_tag — the 40-hex tag `:latest` points at, or nothing. Also
# leaves it in AUTO_LATEST and the digest in AUTO_DIGEST, for a caller that
# ran it without a subshell. Newest tags first: GHCR appends to its tag list,
# so the match is usually the first probe rather than the last of hundreds.
# n=1000 because a registry's default page is shorter than a busy repo's list.
resolve_latest_tag() {
  AUTO_LATEST=""
  AUTO_DIGEST=""
  bearer=$(auto_registry_token)
  if [ -z "$bearer" ]; then
    if [ -n "$UPDATER_REGISTRY_USER_VALUE" ] && [ -n "$UPDATER_REGISTRY_TOKEN_VALUE" ]; then
      auto_log "the registry refused a pull token for $(auto_repo) ($UPDATER_REGISTRY_TOKEN_KEY)."
    else
      auto_log "the registry gave no anonymous access to $(auto_repo); it is private, so set a pull token ($UPDATER_REGISTRY_TOKEN_KEY)."
    fi
    return 1
  fi
  latest_digest=$(auto_digest "$bearer" latest)
  [ -n "$latest_digest" ] || { auto_log "could not read :latest for $(auto_repo)."; return 1; }
  AUTO_DIGEST=$latest_digest

  if [ -f "$AUTO_CACHE" ]; then
    read -r cached_digest cached_tag < "$AUTO_CACHE" || true
    if [ "${cached_digest:-}" = "$latest_digest" ] && validate_tag "${cached_tag:-}"; then
      AUTO_LATEST=$cached_tag
      printf '%s' "$cached_tag"
      return 0
    fi
  fi

  for candidate in $(curl -fsS --max-time 10 -H "Authorization: Bearer $bearer" \
      "https://${UPDATER_REGISTRY_VALUE%%/*}/v2/$(auto_repo)/tags/list?n=1000" \
      | grep -Eo '"[0-9a-f]{40}"' | tr -d '"' | sed '1!G;h;$!d'); do
    if [ "$(auto_digest "$bearer" "$candidate")" = "$latest_digest" ]; then
      printf '%s %s\n' "$latest_digest" "$candidate" > "$AUTO_CACHE"
      AUTO_LATEST=$candidate
      printf '%s' "$candidate"
      return 0
    fi
  done
  auto_log "no commit tag on $(auto_repo) matches :latest; nothing to update to."
  return 1
}

# The version the app reports — update.sh's health_version, same contract —
# or nothing when it is not a tag this updater could have applied.
auto_running() {
  _r=$(curl -fsS --max-time 5 "$UPDATER_HEALTH_URL" 2>/dev/null \
    | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' | head -1)
  if validate_tag "$_r"; then printf '%s' "$_r"; fi
}

# auto_hold <digest> — the other half of a held update (/apply with hold).
# The first tick after it records which `:latest` the operator stepped away
# from; a tick that sees a different digest releases the hold. The journal is
# update.sh's while it runs, so a running update is left alone; the lock this
# takes is its own, because taking the apply one would refuse a concurrent
# signed /apply with "an update is already running" while none was.
auto_hold() {
  [ "$(journal_field_bool hold 2>/dev/null || true)" = 1 ] || return 0
  _h_held=$(journal_field heldDigest)
  [ "$_h_held" = "$1" ] && return 0
  journal_in_flight && return 0
  mkdir "$UPDATER_HOLD_LOCK" 2>/dev/null || return 0
  if [ -z "$_h_held" ]; then
    journal_write "$(journal_state)" heldDigest="$1"
    auto_log "held: no update until a build newer than the current :latest is published."
  else
    journal_write "$(journal_state)" hold=0 heldDigest=""
    auto_log "a newer build was published; the hold is released."
  fi
  rmdir "$UPDATER_HOLD_LOCK"
}

# auto_decide <latest> <running> — echoes the tag to update to, or nothing,
# and leaves it in AUTO_CHOSEN with the why in AUTO_REASON. Arctic's
# decideAutoUpdate, over the journal this updater keeps.
auto_decide() {
  AUTO_CHOSEN=""
  if ! validate_tag "$1"; then AUTO_REASON=no-commit-tag; return 0; fi
  if ! validate_tag "$2"; then AUTO_REASON=unknown-running; return 0; fi
  if journal_in_flight; then AUTO_REASON=busy; return 0; fi
  if [ "$(journal_state 2>/dev/null || true)" = rollback-failed ]; then AUTO_REASON=stopped; return 0; fi
  if [ "$1" = "$2" ]; then AUTO_REASON=current; return 0; fi
  if [ "$(journal_field_bool hold 2>/dev/null || true)" = 1 ]; then AUTO_REASON=held; return 0; fi
  if journal_gave_up "$1"; then
    if [ "$(journal_state)" = failed ] && [ "$(journal_field_bool changed)" = 0 ]; then
      AUTO_REASON=retry-later
    else
      AUTO_REASON=gave-up
    fi
    return 0
  fi
  AUTO_CHOSEN=$1
  AUTO_REASON=newer
  printf '%s' "$1"
}

# auto_report <decision> <reason>
auto_report() {
  auto_state_write 1 "$(auto_repo)" "$AUTO_CHECKED" "$AUTO_LATEST" "$AUTO_RUNNING" "$1" "$2"
}

auto_tick() {
  AUTO_CHECKED=$(now_iso)
  AUTO_LATEST=""
  AUTO_RUNNING=""
  if [ -z "$(updater_secret)" ]; then auto_report none unpaired; return 0; fi
  if ! resolve_latest_tag >/dev/null; then auto_report none registry; return 0; fi
  AUTO_RUNNING=$(auto_running)
  auto_hold "$AUTO_DIGEST"
  auto_decide "$AUTO_LATEST" "$AUTO_RUNNING" >/dev/null
  case "$AUTO_REASON" in
    unknown-running) auto_log "the app did not report a version; skipped." ;;
    stopped) auto_log "the last rollback failed; nothing updates until an operator runs one." ;;
  esac
  if [ -z "$AUTO_CHOSEN" ]; then auto_report none "$AUTO_REASON"; return 0; fi
  if start_update "$AUTO_CHOSEN" auto; then
    auto_log "started update to $(printf '%s' "$AUTO_CHOSEN" | cut -c1-12)"
    auto_report update newer
  else
    auto_log "could not start the update to $(printf '%s' "$AUTO_CHOSEN" | cut -c1-12): another update is running."
    auto_report none busy
  fi
}

auto_loop() {
  auto_log "on: checking $(auto_repo) every $((UPDATER_AUTO_INTERVAL_SEC / 60)) minutes."
  AUTO_CHECKED=""
  AUTO_LATEST=""
  AUTO_RUNNING=""
  auto_report none pending
  sleep $((UPDATER_AUTO_FIRST_SEC + $(auto_jitter)))
  while :; do
    auto_tick || true
    sleep $((UPDATER_AUTO_INTERVAL_SEC + $(auto_jitter)))
  done
}

# One product's turn in the box updater's loop (above): --gate writes auto.json (pending, or why never) at boot,
# --tick looks once. Both re-read the product's settings, so a product switched off since the last beat says so.
case "${1:-}" in
  --gate|--tick)
    if [ -n "$UPDATER_CONFIG_ERROR" ]; then
      auto_log "${UPDATER_APP_ID}: $UPDATER_CONFIG_ERROR"
      exit 1
    fi
    auto_gate || exit 0
    AUTO_CHECKED=""
    AUTO_LATEST=""
    AUTO_RUNNING=""
    if [ "$1" = --gate ]; then auto_report none pending; else auto_tick; fi
    exit 0
    ;;
esac

if [ "${UPDATER_SOURCE_ONLY:-0}" != 1 ]; then
  auto_loop
fi
