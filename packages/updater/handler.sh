#!/bin/sh
# CGI handler for the updater's four routes: GET /health, GET /status,
# GET /latest, POST /apply, all under /cgi-bin (entrypoint.sh says why).
# Invoked by busybox httpd, through box.sh (unprefixed) or app-run.sh (a
# product's own /cgi-bin/<appId>/ routes), and sourced by tests/contract.sh
# with UPDATER_SOURCE_ONLY=1 to exercise the auth/validation functions
# without a running httpd.
#
# Every refusal is an operator-facing sentence in a `{"error":"..."}` body,
# with the CGI Status:/Content-Type headers a well-behaved script must emit
# itself — busybox httpd does not add them.
set -u

# /app in the built image; overridable so tests/contract.sh can source this
# file (and point it at update.sh) without the container layout.
: "${UPDATER_LIB_DIR:=${ARCTIC_UPDATER_LIB_DIR:-/app}}"

# Box mode, a request on an unprefixed route (/cgi-bin/<route>): no product is bound yet. box.sh finds which one from
# the request's own credentials and runs the route as that product's (app-run.sh), or refuses; nothing below runs.
if [ "${UPDATER_BOX:-0}" = 1 ] && [ -z "${UPDATER_BOX_APP:-}" ] && [ "${UPDATER_SOURCE_ONLY:-0}" != 1 ]; then
  # shellcheck source=./box.sh
  . "$UPDATER_LIB_DIR/box.sh"
  box_dispatch "${1:-}"
  exit 0
fi
# shellcheck source=./config.sh
. "$UPDATER_LIB_DIR/config.sh"
# shellcheck source=./journal.sh
. "$UPDATER_LIB_DIR/journal.sh"

# ---------------------------------------------------------------------------
# HTTP plumbing
# ---------------------------------------------------------------------------

http_status_line() { printf 'Status: %s %s\r\n' "$1" "$2"; }

respond_json() {
  # <code> <reason> <json-body>
  http_status_line "$1" "$2"
  printf 'Content-Type: application/json\r\n\r\n'
  printf '%s' "$3"
}

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

refuse() {
  # <code> <reason> <operator-sentence>
  respond_json "$1" "$2" "{\"error\":\"$(json_escape "$3")\"}"
}

read_body() {
  len=${CONTENT_LENGTH:-0}
  case "$len" in
    ''|*[!0-9]*) return 0 ;;
  esac
  [ "$len" -gt 0 ] || return 0
  dd bs=1 count="$len" 2>/dev/null
}

# ---------------------------------------------------------------------------
# Auth — blinded constant-time compare
#
# sh has no timingSafeEqual. entrypoint.sh generates a random 32-byte key at
# process start (UPDATER_BLIND_KEY_FILE) and every comparison here
# runs both sides through HMAC-SHA256 with that key before comparing the
# resulting (fixed-length, 64 hex char) digests. An attacker cannot correlate
# timing across repeated guesses against the real secret because the blind
# key is random, process-local, and never appears in any response. If a
# reviewer is unhappy with a shell string compare on the blinded digests
# regardless, the pre-approved fallback is D2: a small Node sidecar with
# real timingSafeEqual (architecture notes §1(d)).
# ---------------------------------------------------------------------------

# HMAC-SHA256 per RFC 2104, from two plain SHA-256 runs. `openssl dgst -hmac
# <key>` takes the key as an argument, which puts UPDATER_SECRET (and the
# blind key) in ps and /proc/*/cmdline for as long as each check runs, and
# openssl has no option that reads an HMAC key from a file or stdin. Here the
# key only ever travels through shell variables, builtins and pipes. The
# output is byte-identical to `openssl dgst -hmac` (tests/contract.sh holds it
# to that), so every signer of /apply still matches.
_hmac_pad() {
  # <key-hex> <pad-byte> -> the 64-byte block key XOR pad, as printf octal
  # escapes. Pure arithmetic, no command substitution per byte.
  _p_hex=$1 _p_out="" _p_i=0
  while [ "$_p_i" -lt 64 ]; do
    _p_b=0
    if [ -n "$_p_hex" ]; then
      _p_b=$((0x${_p_hex%"${_p_hex#??}"}))
      _p_hex=${_p_hex#??}
    fi
    _p_b=$((_p_b ^ $2))
    _p_out="$_p_out\\$((_p_b / 64))$((_p_b / 8 % 8))$((_p_b % 8))"
    _p_i=$((_p_i + 1))
  done
  printf '%s' "$_p_out"
}

_hmac_hex() {
  # <data> <key> -> lowercase hex HMAC-SHA256
  _h_key=$(printf '%s' "$2" | od -An -v -tx1 | tr -d ' \n')
  # A key longer than the 64-byte block is hashed first, as RFC 2104 says.
  if [ "${#_h_key}" -gt 128 ]; then
    _h_key=$(printf '%s' "$2" | openssl dgst -sha256 | sed 's/^.* //')
  fi
  _h_ipad=$(_hmac_pad "$_h_key" 54) # 0x36
  _h_opad=$(_hmac_pad "$_h_key" 92) # 0x5c
  # shellcheck disable=SC2059 # the format is the escapes _hmac_pad built
  { printf "$_h_opad"
    { printf "$_h_ipad"; printf '%s' "$1"; } | openssl dgst -sha256 -binary
  } | openssl dgst -sha256 | sed 's/^.* //'
}

_blind_key() {
  [ -s "$UPDATER_BLIND_KEY_FILE" ] && cat "$UPDATER_BLIND_KEY_FILE"
}

secure_eq() {
  # <a> <b> -> 0 if equal, 1 otherwise. Always runs both HMACs, even when
  # one input is empty, so there is nothing to short-circuit on.
  blind=$(_blind_key)
  [ -n "$blind" ] || return 1
  ha=$(_hmac_hex "$1" "$blind")
  hb=$(_hmac_hex "$2" "$blind")
  [ -n "$ha" ] && [ -n "$hb" ] && [ "$ha" = "$hb" ]
}

# check_status_auth — GET /status. Sets AUTH_ERROR on failure.
# The header is x-<appId>-secret, which CGI hands over as
# HTTP_X_<APPID>_SECRET: x-arctic-updater-secret on Arctic, as it always was.
# config.sh fixed the app id's alphabet to [a-z0-9-], so the name built here
# can only be a variable name.
status_header_var() {
  printf 'HTTP_X_%s_SECRET' "$(printf '%s' "$UPDATER_APP_ID" | tr 'a-z-' 'A-Z_')"
}

# Read at the moment of the check, not when this file was sourced: the secret
# is the one setting whose absence must refuse, never be cached as absent.
updater_secret() { printf '%s' "${UPDATER_SECRET:-${ARCTIC_UPDATER_SECRET:-}}"; }

check_status_auth() {
  expected=$(updater_secret)
  if [ -z "$expected" ]; then
    # Unset secret => refuse everyone. Never "no auth required" — the same
    # fail-closed rule app/api/bot-config/route.ts applies to
    # BOT_SERVICE_SECRET.
    AUTH_ERROR="Updater authentication is not configured on this install."
    return 1
  fi
  header_var=$(status_header_var)
  eval "provided=\${$header_var:-}"
  if [ -z "$provided" ] || ! secure_eq "$provided" "$expected"; then
    AUTH_ERROR="Invalid updater credentials."
    return 1
  fi
  return 0
}

# check_apply_auth <raw-body> — POST /apply. Verifies
# x-codefox-signature == "sha256=" + HMAC-SHA256(secret, signedGatewayPayload)
# per packages/shared/src/contracts/hmac.ts, with this install's app id and
# path "/apply" (must match the client — Arctic's lib/updater-client.ts,
# tools/foxden/src/updater/client.ts — exactly — those are
# domain-separation inputs, not decoration). Also gates the timestamp to a
# +-300s window, same skew budget as the shared contract. Sets AUTH_ERROR.
check_apply_auth() {
  body=$1
  expected=$(updater_secret)
  if [ -z "$expected" ]; then
    AUTH_ERROR="Updater authentication is not configured on this install."
    return 1
  fi

  ts=${HTTP_X_CODEFOX_TIMESTAMP:-}
  sig=${HTTP_X_CODEFOX_SIGNATURE:-}
  case "$ts" in
    ''|*[!0-9]*)
      AUTH_ERROR="Missing or malformed request timestamp."
      return 1
      ;;
  esac
  if [ -z "$sig" ]; then
    AUTH_ERROR="Missing request signature."
    return 1
  fi

  now_ms=$(($(date +%s) * 1000))
  diff=$((now_ms - ts))
  [ "$diff" -lt 0 ] && diff=$((0 - diff))
  if [ "$diff" -gt 300000 ]; then
    AUTH_ERROR="Request timestamp is outside the allowed window."
    return 1
  fi

  payload="${ts}.${UPDATER_APP_ID}./apply.${body}"
  expected_sig="sha256=$(_hmac_hex "$payload" "$expected")"
  if ! secure_eq "$sig" "$expected_sig"; then
    AUTH_ERROR="Invalid request signature."
    return 1
  fi
  return 0
}

# ---------------------------------------------------------------------------
# /apply body validation
# ---------------------------------------------------------------------------

extract_tag() {
  # <raw-body> -> the "tag" field's raw string value, unvalidated.
  printf '%s' "$1" | sed -n 's/.*"tag"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1
}

validate_tag() {
  # <tag> -> 0 if it matches ^[0-9a-f]{40}$, 1 otherwise. Gate BEFORE any
  # interpolation into a shell command (update.sh's snapshot filename, its
  # `docker compose ... TAG=$tag`) — this is the only thing standing between
  # a request body and a command line.
  printf '%s' "$1" | grep -Eq '^[0-9a-f]{40}$'
}

# journal_conflict — echoes "running", "same-rolled-back", or "" (no
# conflict) for the requested tag.
journal_conflict() {
  tag=$1
  if journal_in_flight; then
    echo running
    return
  fi
  state=$(journal_state 2>/dev/null || true)
  if [ "$state" = "rolled-back" ]; then
    jtag=$(journal_field tag)
    [ "$jtag" = "$tag" ] && { echo same-rolled-back; return; }
  fi
  echo ""
}

# start_update <tag> — claim the mutex, journal `starting`, launch update.sh.
# Returns 1, having started nothing, while another update holds the lock.
# The one way an update begins: route_apply calls it for a signed /apply, and
# auto.sh for a timed one, so both run the same sequence under the same lock.
#
# Atomic claim. `journal_conflict` is a READ, and the journal write below is a
# separate act — two callers arriving together can both pass the check before
# either writes, and both then spawn a compose sequence against the same
# stack, on the one container holding docker.sock. `mkdir` is the POSIX atomic
# test-and-set: exactly one caller creates the directory, the loser is
# refused. update.sh releases it on every exit path; a lock left behind by a
# killed process is cleared at boot by entrypoint.sh, beside the journal's own
# crash recovery.
#
# <source> is manual or auto. <hold> 1 asks the loop not to put :latest
# straight back over this tag (auto.sh#auto_hold); any update without it
# releases an earlier hold, so a new journal never inherits one.
#
# <restart> 1 is a restart of the running build (update.sh, UPDATER_RESTART).
# It is not a change of version, so it keeps whatever hold the last update
# left: restarting a box somebody pinned must not unpin it.
start_update() {
  mkdir "$UPDATER_APPLY_LOCK" 2>/dev/null || return 1

  _s_hold=${3:-0}
  _s_held=""
  if [ "${4:-0}" = 1 ]; then
    _s_hold=$(journal_field_bool hold)
    _s_held=$(journal_field heldDigest)
  fi
  journal_write starting tag="$1" prevTag="" error="" \
    startedAt="$(now_iso)" finishedAt="" polls=0 snapshotPath="" \
    source="${2:-manual}" changed=0 hold="${_s_hold:-0}" heldDigest="$_s_held" queuedBehind=""

  # Detached: the caller returns as soon as update.sh is launched, not when it
  # finishes. Output goes to a log in the state dir; stdin closed so the child
  # never blocks on (or writes to) httpd's pipe after this process exits.
  ( UPDATER_RESTART="${4:-0}" "$UPDATER_LIB_DIR/update.sh" "$1" \
      >>"$UPDATER_STATE_DIR/update.log" 2>&1 </dev/null & )
}

# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

route_health() {
  respond_json 200 OK '{"ok":true}'
}

route_status() {
  if ! check_status_auth; then
    refuse 401 Unauthorized "$AUTH_ERROR"
    return
  fi
  body=$(journal_read)
  [ -n "$body" ] || body='{"state":"idle"}'
  # auto.json rides along as `auto`. Both files are this updater's own
  # single-line objects, so splicing one into the other is exact.
  auto=$(cat "$AUTO_STATE_FILE" 2>/dev/null || true)
  case "$auto" in
    '{'*'}') body="${body%\}},\"auto\":$auto}" ;;
  esac
  respond_json 200 OK "$body"
}

# route_latest: GET /latest: which commit `:latest` is, and which one the app
# reports, resolved here because only the updater holds the registry pull pair.
# What lets every product's Settings > Updates say "a newer version is
# available" the same way, with or without the automatic loop. Same
# authentication as /status. The answer is kept for a minute (the walk is two
# or more registry calls); a failed one is not kept, so the next look retries.
# Always 200 with a body: `latest` is null, with `error`, when it could not be
# read, because that is an answer about the registry, not a fault in this route.
route_latest() {
  if ! check_status_auth; then
    refuse 401 Unauthorized "$AUTH_ERROR"
    return
  fi
  # UPDATER_CHECK=0: the operator asked this box never to ask the registry
  # unprompted. Answered here, before the cache and the walk, so no request
  # leaves the box; the app's panel shows the check as off.
  if [ "$UPDATER_CHECK" = 0 ]; then
    respond_json 200 OK "{\"latest\":null,\"running\":null,\"checkedAt\":\"$(now_iso)\",\"off\":true}"
    return
  fi
  cache="$UPDATER_STATE_DIR/latest.json"
  if [ -f "$cache" ] && [ -n "$(find "$cache" -mmin -1 2>/dev/null)" ]; then
    respond_json 200 OK "$(cat "$cache")"
    return
  fi
  # auto.sh sources this file, so it is loaded once, on the first look.
  if ! command -v resolve_latest_tag >/dev/null 2>&1; then
    _l_only=${UPDATER_SOURCE_ONLY:-0}
    UPDATER_SOURCE_ONLY=1
    # shellcheck source=./auto.sh
    . "$UPDATER_LIB_DIR/auto.sh"
    UPDATER_SOURCE_ONLY=$_l_only
  fi
  checked=$(now_iso)
  latest=""
  if [ -n "$UPDATER_IMAGE" ]; then latest=$(resolve_latest_tag 2>/dev/null) || latest=""; fi
  running=$(auto_running)
  body="{\"latest\":"
  if [ -n "$latest" ]; then body="$body\"$latest\""; else body="${body}null"; fi
  if [ -n "$running" ]; then body="$body,\"running\":\"$running\""; else body="$body,\"running\":null"; fi
  body="$body,\"checkedAt\":\"$checked\""
  if [ -z "$latest" ]; then
    body="$body,\"error\":\"The updater could not read the newest build from the registry.\"}"
    respond_json 200 OK "$body"
    return
  fi
  body="$body}"
  mkdir -p "$UPDATER_STATE_DIR"
  printf '%s' "$body" > "$cache.tmp.$$" && mv -f "$cache.tmp.$$" "$cache"
  respond_json 200 OK "$body"
}

# extract_hold <raw-body> — 1 when the body carries "hold": true.
extract_hold() {
  if printf '%s' "$1" | grep -Eq '"hold"[[:space:]]*:[[:space:]]*true'; then echo 1; else echo 0; fi
}

# extract_restart <raw-body>: 1 when the body carries "restart": true.
extract_restart() {
  if printf '%s' "$1" | grep -Eq '"restart"[[:space:]]*:[[:space:]]*true'; then echo 1; else echo 0; fi
}

# restart_running_tag: the build the app says it is running, or nothing when
# it does not answer (which is when a restart is wanted most).
restart_running_tag() {
  curl -fsS --max-time 5 "$UPDATER_HEALTH_URL" 2>/dev/null |
    sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' | head -1
}

route_apply() {
  raw_body=$(read_body)

  if ! check_apply_auth "$raw_body"; then
    refuse 401 Unauthorized "$AUTH_ERROR"
    return
  fi

  tag=$(extract_tag "$raw_body")
  if ! validate_tag "$tag"; then
    refuse 400 "Bad Request" "That is not a version this install can run."
    return
  fi

  # A restart names the build that is running, never another one: asked for
  # anything else it would be an update that skipped the questions an update
  # is asked. The app's own health answer is the judge, as it is of every
  # update's previous version; an app that does not answer is restarted on
  # the tag it was asked with, which .env pins.
  restart=$(extract_restart "$raw_body")
  running=""
  [ "$restart" = 1 ] && running=$(restart_running_tag)

  conflict=$(journal_conflict "$tag")
  # A restart that failed its gate rolled back to the same build, so the journal
  # names the running build as rolled back. The app saying it runs that build
  # is the proof the refusal is not about it.
  [ "$conflict" = same-rolled-back ] && [ -n "$running" ] && [ "$running" = "$tag" ] && conflict=""
  case "$conflict" in
    running)
      refuse 409 Conflict "An update is already running."
      return
      ;;
    same-rolled-back)
      refuse 409 Conflict "That version already failed to start on this box; the previous version is running."
      return
      ;;
  esac

  if [ -n "$running" ] && [ "$running" != "$tag" ]; then
    refuse 409 Conflict "That is not the version this install is running, so it was not restarted."
    return
  fi

  if ! start_update "$tag" manual "$(extract_hold "$raw_body")" "$restart"; then
    refuse 409 Conflict "An update is already running."
    return
  fi

  respond_json 202 Accepted '{"ok":true}'
}

handle_request() {
  route=${1:-}
  method=${REQUEST_METHOD:-GET}
  # health stays answerable so the container's own healthcheck can report it;
  # nothing that reads or changes state runs on a configuration it refused.
  if [ -n "$UPDATER_CONFIG_ERROR" ] && [ "$route" != health ]; then
    refuse 500 "Internal Server Error" "$UPDATER_CONFIG_ERROR"
    return
  fi
  case "$route" in
    health)
      [ "$method" = GET ] || { refuse 405 "Method Not Allowed" "This route only accepts GET."; return; }
      route_health
      ;;
    status)
      [ "$method" = GET ] || { refuse 405 "Method Not Allowed" "This route only accepts GET."; return; }
      route_status
      ;;
    latest)
      [ "$method" = GET ] || { refuse 405 "Method Not Allowed" "This route only accepts GET."; return; }
      route_latest
      ;;
    apply)
      [ "$method" = POST ] || { refuse 405 "Method Not Allowed" "This route only accepts POST."; return; }
      route_apply
      ;;
    *)
      refuse 404 "Not Found" "No such route."
      ;;
  esac
}

# tests/contract.sh sources this file with UPDATER_SOURCE_ONLY=1 to call the
# functions above directly, without a running httpd.
if [ "${UPDATER_SOURCE_ONLY:-${ARCTIC_UPDATER_SOURCE_ONLY:-0}}" != 1 ]; then
  # check-apply: box.sh asking whether a body on stdin is signed with this product's secret, before it hands the
  # request to this product's /apply. Exit status only, no output. argv only: no URL reaches it, because the routes
  # entrypoint.sh generates name status, latest, apply and health, nothing else.
  if [ "${1:-}" = check-apply ]; then
    [ -z "$UPDATER_CONFIG_ERROR" ] || exit 1
    check_apply_auth "$(read_body)"
    exit $?
  fi
  handle_request "$@"
fi
