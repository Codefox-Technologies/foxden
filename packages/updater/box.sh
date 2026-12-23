#!/bin/sh
# shellcheck disable=SC2034 # names set here are read by the scripts that source it.
# Box mode: one updater serving every product on the box (packages/updater/box/compose.yml). Sourced by config.sh,
# so every script has these; each function is a no-op, or answers as a single-product updater would, outside box mode.
#
# The per-app table is UPDATER_APPS_DIR: one `<appId>.env` row per product, written by `foxden` from the product's
# manifest (where the stack is, its compose project, its snapshot driver, its health URL, its `:latest` image). What
# an operator sets stays in that product's own .env and is read on every request (app-run.sh). Each product's work
# runs in its own process with its own environment, its own journal and its own snapshots: a failed product leaves
# every other product's state alone, and the one thing the products share is the queue below.

# dotenv_get <file> <KEY> -> the last value .env gives KEY, unquoted, or nothing. Line by line with sed: a .env is
# data, never sourced (an operator's value may hold any character). `export KEY=` is read as compose reads it, and an
# unquoted value loses a trailing ` # comment` and a CR.
dotenv_get() {
  case "$2" in ''|[!A-Z_]*|*[!A-Z0-9_]*) return 1 ;; esac
  [ -f "$1" ] || return 0
  _d_v=$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}$2=//p" "$1" | tail -n 1 | tr -d '\r')
  case "$_d_v" in
    \"*\") _d_v=${_d_v#\"}; _d_v=${_d_v%\"} ;;
    \'*\') _d_v=${_d_v#\'}; _d_v=${_d_v%\'} ;;
    *) _d_v=${_d_v%%[[:space:]]#*} ;;
  esac
  printf '%s' "$_d_v"
}

# box_app_ids -> every row's app id, one per line, sorted. A file whose name is not an app id is ignored (the CLI
# never writes one), so nothing outside the alphabet ever becomes a path, a header name or a variable name.
box_app_ids() {
  [ -d "${UPDATER_APPS_DIR:-}" ] || return 0
  for _b_f in "$UPDATER_APPS_DIR"/*.env; do
    [ -f "$_b_f" ] || continue
    _b_id=${_b_f##*/}
    _b_id=${_b_id%.env}
    case "$_b_id" in ''|-*|*[!a-z0-9-]*) continue ;; esac
    printf '%s\n' "$_b_id"
  done | sort
}

# box_service_url <url> -> the URL the box updater can reach. It sits on every product's network, where a bare service
# name (`app`) is several products' services at once, so a bare service host becomes the compose container name,
# `<project>-<service>-1`, which is the daemon's one name for that container. A dotted name or an address is meant
# literally and kept.
box_service_url() {
  if [ "${UPDATER_BOX:-0}" != 1 ] || [ -z "${COMPOSE_PROJECT_NAME:-}" ]; then printf '%s' "$1"; return 0; fi
  case "$1" in http://*) ;; *) printf '%s' "$1"; return 0 ;; esac
  _u_rest=${1#http://}
  _u_hostport=${_u_rest%%/*}
  _u_path=${_u_rest#"$_u_hostport"}
  _u_host=${_u_hostport%%:*}
  _u_port=${_u_hostport#"$_u_host"}
  case "$_u_host" in ''|*.*|*[!a-z0-9_-]*) printf '%s' "$1"; return 0 ;; esac
  printf 'http://%s-%s-1%s%s' "$COMPOSE_PROJECT_NAME" "$_u_host" "$_u_port" "$_u_path"
}

# ---------------------------------------------------------------------------
# The queue: one rollout at a time across the box
#
# Every product shares one docker daemon, one disk and (on the suite box) one Postgres server; two rollouts at once
# broke Fennec on 27 Nov 2026, and a prune during a pull fails it. So update.sh takes a ticket and waits until it is
# the oldest one. A ticket is `<epoch>.<pid>.<appId>` (an app id has no dots), sorted by time, then pid. The order is
# only fairness: two tickets taken in the same second sort by pid, so a newcomer can sort ahead of the rollout already
# running. What makes it one at a time is the hold, `.held`, a symlink naming the holder's ticket: the head of the
# queue creates it (atomic, it fails while another exists) before it runs, and removes it when it leaves. Tickets and
# the hold live in the box's state volume, so a restart of the updater ends every holder: entrypoint.sh empties the
# directory at boot, and a waiter drops a ticket or a hold whose process is gone (killed without its trap).
# ---------------------------------------------------------------------------
BOX_TICKET=""

box_queue_head() {
  # shellcheck disable=SC2012 # names are built above from validated parts: no whitespace.
  ls -1 "$UPDATER_QUEUE_DIR" 2>/dev/null | sort -t. -k1,1n -k2,2n | head -n 1
}

# _box_ticket_live <ticket name> -> 0 while the process that took it runs.
_box_ticket_live() {
  _l_pid=${1#*.}
  _l_pid=${_l_pid%%.*}
  case "$_l_pid" in ''|*[!0-9]*) return 1 ;; esac
  kill -0 "$_l_pid" 2>/dev/null
}

# box_queue_enter -> 0 once this process holds the box, 1 after UPDATER_QUEUE_WAIT_SEC (the ticket is gone again).
# While it waits, the journal says whose update it is waiting behind (`queuedBehind`), so a person reading a
# product's Settings > Updates or `foxden update` learns why nothing has moved yet.
box_queue_enter() {
  [ "${UPDATER_BOX:-0}" = 1 ] || return 0
  mkdir -p "$UPDATER_QUEUE_DIR" || return 1
  BOX_TICKET="$UPDATER_QUEUE_DIR/$(date -u +%s).$$.$UPDATER_APP_ID"
  : > "$BOX_TICKET" || { BOX_TICKET=""; return 1; }
  _q_waited=0
  _q_said=""
  while :; do
    _q_head=$(box_queue_head)
    if [ "$UPDATER_QUEUE_DIR/$_q_head" = "$BOX_TICKET" ]; then
      ln -s "$_q_head" "$UPDATER_QUEUE_DIR/.held" 2>/dev/null && break
      # Another rollout holds the box although this ticket sorts first: wait for it, unless it is gone.
      _q_head=$(readlink "$UPDATER_QUEUE_DIR/.held" 2>/dev/null || true)
      if [ -n "$_q_head" ] && ! _box_ticket_live "$_q_head"; then
        rm -f "$UPDATER_QUEUE_DIR/.held" "$UPDATER_QUEUE_DIR/$_q_head"
        continue
      fi
    elif [ -n "$_q_head" ] && ! _box_ticket_live "$_q_head"; then
      rm -f "$UPDATER_QUEUE_DIR/$_q_head"
      continue
    fi
    _q_app=${_q_head#*.*.}
    if [ -n "$_q_head" ] && [ "$_q_app" != "$_q_said" ]; then
      journal_write starting queuedBehind="$_q_app"
      echo "update.sh: waiting for $_q_app's update to finish (one at a time on this box)" >&2
      _q_said=$_q_app
    fi
    if [ "$_q_waited" -ge "${UPDATER_QUEUE_WAIT_SEC:-3600}" ]; then
      box_queue_leave
      return 1
    fi
    sleep "$UPDATER_POLL_SEC"
    _q_waited=$((_q_waited + UPDATER_POLL_SEC))
  done
  [ -z "$_q_said" ] || journal_write starting queuedBehind=""
  return 0
}

box_queue_leave() {
  if [ -n "$BOX_TICKET" ]; then
    [ "$(readlink "$UPDATER_QUEUE_DIR/.held" 2>/dev/null)" = "${BOX_TICKET##*/}" ] && rm -f "$UPDATER_QUEUE_DIR/.held"
    rm -f "$BOX_TICKET"
  fi
  BOX_TICKET=""
}

# ---------------------------------------------------------------------------
# The unprefixed routes
#
# Inside the box updater each product has its own routes, /cgi-bin/<appId>/{status,latest,apply}, generated at boot
# from the rows. The products' own apps call the unprefixed /cgi-bin/{status,latest,apply} (UPDATER_URL is
# http://updater:9010/cgi-bin, and `updater` is this container's alias on each product's network), so the
# app is found from the credentials the request already carries: the `x-<appId>-secret` header names it for a read,
# and for /apply the signature, which covers the app id, verifies for exactly one product. Nothing new is trusted:
# the request then runs as that product's own route, through the same checks.
# ---------------------------------------------------------------------------
_box_respond() {
  printf 'Status: %s %s\r\nContent-Type: application/json\r\n\r\n%s' "$1" "$2" "$3"
}

box_dispatch() {
  _r=${1:-}
  _m=${REQUEST_METHOD:-GET}
  case "$_r" in
    health)
      _box_respond 200 OK '{"ok":true}'
      return 0
      ;;
    status|latest)
      [ "$_m" = GET ] || { _box_respond 405 "Method Not Allowed" '{"error":"This route only accepts GET."}'; return 0; }
      _found=""
      for _id in $(box_app_ids); do
        _var="HTTP_X_$(printf '%s' "$_id" | tr 'a-z-' 'A-Z_')_SECRET"
        eval "_hdr=\${$_var:-}"
        [ -n "$_hdr" ] || continue
        if [ -n "$_found" ]; then
          _box_respond 400 "Bad Request" '{"error":"The request names more than one product."}'
          return 0
        fi
        _found=$_id
      done
      if [ -z "$_found" ]; then
        _box_respond 401 Unauthorized '{"error":"Invalid updater credentials."}'
        return 0
      fi
      exec "$UPDATER_LIB_DIR/app-run.sh" "$_found" "$UPDATER_LIB_DIR/handler.sh" "$_r"
      ;;
    apply)
      [ "$_m" = POST ] || { _box_respond 405 "Method Not Allowed" '{"error":"This route only accepts POST."}'; return 0; }
      case "${HTTP_X_CODEFOX_TIMESTAMP:-}" in
        ''|*[!0-9]*) _box_respond 401 Unauthorized '{"error":"Missing or malformed request timestamp."}'; return 0 ;;
      esac
      [ -n "${HTTP_X_CODEFOX_SIGNATURE:-}" ] || { _box_respond 401 Unauthorized '{"error":"Missing request signature."}'; return 0; }
      _len=${CONTENT_LENGTH:-0}
      case "$_len" in ''|*[!0-9]*) _len=0 ;; esac
      # Read once, handed to each product's check on stdin: the CGI body can only be read once.
      _body=""
      [ "$_len" -gt 0 ] && _body=$(dd bs=1 count="$_len" 2>/dev/null)
      CONTENT_LENGTH=${#_body}
      export CONTENT_LENGTH
      for _id in $(box_app_ids); do
        if printf '%s' "$_body" | "$UPDATER_LIB_DIR/app-run.sh" "$_id" "$UPDATER_LIB_DIR/handler.sh" check-apply; then
          # Not `exec`: in a pipeline it would only replace the subshell, and the loop would carry on.
          printf '%s' "$_body" | "$UPDATER_LIB_DIR/app-run.sh" "$_id" "$UPDATER_LIB_DIR/handler.sh" apply
          return 0
        fi
      done
      _box_respond 401 Unauthorized '{"error":"Invalid request signature."}'
      ;;
    *)
      _box_respond 404 "Not Found" '{"error":"No such route."}'
      ;;
  esac
}
