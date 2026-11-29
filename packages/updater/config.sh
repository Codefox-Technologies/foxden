#!/bin/sh
# shellcheck disable=SC2034 # every name set here is read by the scripts that source it.
# The updater's configuration, resolved once. Sourced by entrypoint.sh,
# handler.sh and update.sh (after each has found $UPDATER_LIB_DIR); not run
# directly.
#
# This sidecar started life as Arctic's, and every Arctic box in the field
# carries ARCTIC_UPDATER_* and RECALL_REGISTRY_* in its .env. So each setting
# below reads its product-neutral UPDATER_* name first and the Arctic name
# second — an existing box upgrades onto this image without editing a line.
#
# The Arctic defaults (a SQLite file at /data/recall.db, `app` on port 3000,
# /var/lib/arctic-updater) apply ONLY to app id `arctic-updater`, which is
# also the id an Arctic box gets when it names none. Any other product names
# its app id, its health URL and its snapshot driver in .env, and a missing
# one is a refusal, never a guess: a guessed database is a rollback that
# restores nothing.
#
# Problems are collected in UPDATER_CONFIG_ERROR rather than exiting here: a
# CGI script that exits while being sourced answers the caller with nothing.
# entrypoint.sh refuses to serve and update.sh refuses to run while it is set;
# handler.sh answers 500 with the sentence.

UPDATER_CONFIG_ERROR=""
_updater_config_error() {
  [ -n "$UPDATER_CONFIG_ERROR" ] || UPDATER_CONFIG_ERROR=$1
}

# The app id is signed into every /apply request and names the status header
# (x-<appId>-secret, lib/updater-client.ts and tools/foxden/src/updater/
# client.ts). It becomes part of a variable name in handler.sh, so its
# alphabet is fixed here, before anything interpolates it.
: "${UPDATER_APP_ID:=arctic-updater}"
case "$UPDATER_APP_ID" in
  ''|-*|*[!a-z0-9-]*)
    _updater_config_error "UPDATER_APP_ID must be lowercase letters, digits and dashes."
    UPDATER_APP_ID=invalid
    ;;
esac
UPDATER_LEGACY_ARCTIC=0
[ "$UPDATER_APP_ID" = arctic-updater ] && UPDATER_LEGACY_ARCTIC=1

if [ "$UPDATER_LEGACY_ARCTIC" = 1 ]; then
  _default_state_dir=/var/lib/arctic-updater
  _default_health_url=http://app:3000/api/health
else
  _default_state_dir=/var/lib/updater
  _default_health_url=""
fi

: "${UPDATER_STATE_DIR:=${ARCTIC_UPDATER_STATE_DIR:-$_default_state_dir}}"
: "${UPDATER_STACK_DIR:=${ARCTIC_UPDATER_STACK_DIR:-/stack}}"
: "${UPDATER_DATA_DIR:=${ARCTIC_UPDATER_DATA_DIR:-/data}}"
: "${UPDATER_POLL_SEC:=${ARCTIC_UPDATER_POLL_SEC:-5}}"
: "${UPDATER_APPLY_LOCK:=${ARCTIC_UPDATER_APPLY_LOCK:-$UPDATER_STATE_DIR/apply.lock}}"
# Its own lock, not the apply one: holding `apply.lock` to record a hold made
# a concurrent signed /apply answer 409 "an update is already running" when
# none was, which fails a deploy for a few file operations' worth of window.
: "${UPDATER_HOLD_LOCK:=${ARCTIC_UPDATER_HOLD_LOCK:-$UPDATER_STATE_DIR/hold.lock}}"
: "${UPDATER_BLIND_KEY_FILE:=${ARCTIC_UPDATER_BLIND_KEY_FILE:-$UPDATER_STATE_DIR/.blind-key}}"
: "${UPDATER_HEALTH_URL:=${ARCTIC_UPDATER_HEALTH_URL:-$_default_health_url}}"
: "${UPDATER_SERVICES:=${ARCTIC_UPDATER_SERVICES:-}}"
# Never pulled, started or stopped by an update. `updater` is always among
# them whatever this says — see update.sh's guard.
: "${UPDATER_EXCLUDE:=caddy}"
# Health URLs whose JSON says a meeting is in progress ("active":N>0 or
# "connecting":true). The update waits for all of them to be idle before it
# snapshots and restarts anything, because restarting a bot mid-call drops it
# out of the meeting. Empty = Arctic derives one per bot-service* in the
# service list (update.sh); every other product has no bots and waits for
# nothing. The wait is capped so a deploy's 30-minute step can still fail
# cleanly: nothing has changed on the box when it gives up.
: "${UPDATER_BUSY_URLS:=}"
: "${UPDATER_BUSY_WAIT_SEC:=1200}"
: "${UPDATER_BUSY_POLL_SEC:=30}"
# Free space the pull must leave, in GB, on the disk holding the stack. 0 is
# off, the default: Arctic's appliance boxes never had the floor, and a limit
# that arrives by upgrading is a refusal nobody chose.
: "${UPDATER_MIN_FREE_GB:=0}"

# Registry sign-in. The error sentence names the key the operator actually
# has to fix, which on an Arctic box is still RECALL_REGISTRY_TOKEN.
UPDATER_REGISTRY_VALUE=${UPDATER_REGISTRY:-${RECALL_REGISTRY:-ghcr.io/codefox-technologies/foxden-suite}}
if [ -n "${UPDATER_REGISTRY_USERNAME:-}" ] || [ -n "${UPDATER_REGISTRY_TOKEN:-}" ]; then
  UPDATER_REGISTRY_USER_VALUE=${UPDATER_REGISTRY_USERNAME:-}
  UPDATER_REGISTRY_TOKEN_VALUE=${UPDATER_REGISTRY_TOKEN:-}
  UPDATER_REGISTRY_TOKEN_KEY=UPDATER_REGISTRY_TOKEN
else
  UPDATER_REGISTRY_USER_VALUE=${RECALL_REGISTRY_USERNAME:-}
  UPDATER_REGISTRY_TOKEN_VALUE=${RECALL_REGISTRY_TOKEN:-}
  UPDATER_REGISTRY_TOKEN_KEY=RECALL_REGISTRY_TOKEN
fi

# The snapshot driver: what "the database" is for this product, taken before
# the new images boot and put back if they never become healthy.
#   sqlite:<path>                  one SQLite file (Arctic)
#   pg:<service>[:<db>[:<user>]]   a Postgres compose service; db and user
#                                  default to that container's POSTGRES_DB /
#                                  POSTGRES_USER
#   none                           nothing to snapshot — said out loud
# The sqlite default below is for Arctic boxes whose compose file predates
# Arctic's move to Postgres; the current file sets pg:db:arctic:arctic, and an
# explicit value always wins over it.
if [ -z "${UPDATER_SNAPSHOT:-}" ] && [ "$UPDATER_LEGACY_ARCTIC" = 1 ]; then
  UPDATER_SNAPSHOT="sqlite:$UPDATER_DATA_DIR/recall.db"
fi
: "${UPDATER_SNAPSHOT:=}"

UPDATER_SNAPSHOT_KIND=""
UPDATER_SQLITE_PATH=""
UPDATER_PG_SERVICE=""
UPDATER_PG_DB=""
UPDATER_PG_USER=""
case "$UPDATER_SNAPSHOT" in
  none)
    UPDATER_SNAPSHOT_KIND=none
    ;;
  sqlite:/*)
    UPDATER_SNAPSHOT_KIND=sqlite
    UPDATER_SQLITE_PATH=${UPDATER_SNAPSHOT#sqlite:}
    case "$UPDATER_SQLITE_PATH" in
      *[!A-Za-z0-9_./-]*) _updater_config_error "UPDATER_SNAPSHOT names a SQLite path with characters this updater will not put on a command line." ;;
    esac
    ;;
  pg:*)
    UPDATER_SNAPSHOT_KIND=pg
    _pg=${UPDATER_SNAPSHOT#pg:}
    UPDATER_PG_SERVICE=${_pg%%:*}
    case "$_pg" in *:*) _pg=${_pg#*:} ;; *) _pg="" ;; esac
    UPDATER_PG_DB=${_pg%%:*}
    case "$_pg" in *:*) UPDATER_PG_USER=${_pg#*:} ;; *) UPDATER_PG_USER="" ;; esac
    for _part in "$UPDATER_PG_SERVICE" "$UPDATER_PG_DB" "$UPDATER_PG_USER"; do
      case "$_part" in
        *[!A-Za-z0-9_-]*) _updater_config_error "UPDATER_SNAPSHOT=pg:… takes letters, digits, dashes and underscores only." ;;
      esac
    done
    [ -n "$UPDATER_PG_SERVICE" ] || _updater_config_error "UPDATER_SNAPSHOT=pg: names no database service."
    ;;
  '')
    _updater_config_error "UPDATER_SNAPSHOT is not set: name this product's database (sqlite:<path>, pg:<service>) or say none."
    ;;
  *)
    _updater_config_error "UPDATER_SNAPSHOT is not one of sqlite:<path>, pg:<service>[:<db>[:<user>]] or none."
    ;;
esac

# What stops before a snapshot goes back: the database's writers. SQLite's is
# `app` unless said otherwise; Postgres' default is every updated service
# except the database itself, worked out in update.sh once it knows them.
: "${UPDATER_WRITERS:=}"
if [ -z "$UPDATER_WRITERS" ] && [ "$UPDATER_SNAPSHOT_KIND" = sqlite ]; then
  UPDATER_WRITERS=app
fi
case "$UPDATER_WRITERS" in
  *[!A-Za-z0-9_\ -]*) _updater_config_error "UPDATER_WRITERS takes compose service names separated by spaces." ;;
esac
# Services whose own Docker healthcheck must report healthy, on top of the
# app's version, before an update counts — a background worker serves no
# version, so a build that crash-loops it would otherwise pass (CLI-31). Empty
# by default: a gate that arrives by upgrading is a rollback nobody chose.
: "${UPDATER_HEALTHY_SERVICES:=}"
case "$UPDATER_EXCLUDE $UPDATER_SERVICES $UPDATER_HEALTHY_SERVICES" in
  *[!A-Za-z0-9_\ -]*) _updater_config_error "UPDATER_EXCLUDE, UPDATER_SERVICES and UPDATER_HEALTHY_SERVICES take compose service names separated by spaces." ;;
esac

# Automatic updates (auto.sh), off unless the operator says 1. UPDATER_IMAGE
# is the repository under UPDATER_REGISTRY whose `:latest` names the build to
# move to — the product's app image, a compose-file constant like the app id.
: "${UPDATER_AUTO_UPDATE:=0}"
# The registry check (GET /latest, what a product's Settings > Updates asks),
# on unless the operator says 0. 0 also keeps automatic updates from starting:
# both ask the registry, and 0 means this box asks it only when a person runs
# an update.
: "${UPDATER_CHECK:=1}"
case "$UPDATER_CHECK" in
  0|1) ;;
  *) _updater_config_error "UPDATER_CHECK takes 1 (ask the registry for a newer build) or 0 (never ask unprompted)." ;;
esac
: "${UPDATER_IMAGE:=}"
case "$UPDATER_IMAGE" in
  *[!a-z0-9._/-]*) _updater_config_error "UPDATER_IMAGE takes a registry repository name: lowercase letters, digits, dots, dashes and slashes." ;;
esac
# The loop's clock: an hour between checks, the first five minutes past boot,
# and up to fifteen minutes of jitter on every one, so the sidecars on one box
# do not all pull in the same minute (CLI-29). Checked here, not in auto.sh:
# a bad number is a sidecar that refuses to start, not a loop that dies
# quietly on its first `sleep`.
: "${UPDATER_AUTO_INTERVAL_SEC:=3600}"
: "${UPDATER_AUTO_FIRST_SEC:=300}"
: "${UPDATER_AUTO_JITTER_SEC:=900}"
case "$UPDATER_AUTO_INTERVAL_SEC" in
  ''|*[!0-9]*|0) _updater_config_error "UPDATER_AUTO_INTERVAL_SEC must be a whole number of seconds, at least 1." ;;
esac
case "$UPDATER_AUTO_FIRST_SEC" in
  ''|*[!0-9]*) _updater_config_error "UPDATER_AUTO_FIRST_SEC must be a whole number of seconds." ;;
esac
case "$UPDATER_AUTO_JITTER_SEC" in
  ''|*[!0-9]*) _updater_config_error "UPDATER_AUTO_JITTER_SEC must be a whole number of seconds." ;;
esac

# Services stopped after the pull and before the snapshot, so nothing writes
# while the dump is taken or while the new build migrates — the old build's
# writers would otherwise run against the new schema until compose recreates
# them. Unset (the default) is the sequence every product had before: opt-in,
# because it turns each update into downtime. Cape names its engine and app.
# Set, a failed `up -d` (a migration that errors) also rolls back like a failed
# health gate: those services are stopped, and nothing else would start them.
: "${UPDATER_STOP_FIRST:=}"
case "$UPDATER_STOP_FIRST" in
  *[!A-Za-z0-9_\ -]*) _updater_config_error "UPDATER_STOP_FIRST takes compose service names separated by spaces." ;;
esac

# How many health polls (UPDATER_POLL_SEC apart) a rollback gets to bring the
# previous build back before it is judged failed. 20 is what every product
# had; Cape's gate wants its engine up a minute first, and a rollback judged
# failed while it is in fact recovering is `rollback-failed`, which stops the
# automatic loop for every build.
: "${UPDATER_ROLLBACK_POLLS:=20}"
case "$UPDATER_ROLLBACK_POLLS" in
  ''|*[!0-9]*|0) _updater_config_error "UPDATER_ROLLBACK_POLLS must be a whole number of polls, at least 1." ;;
esac

[ -n "$UPDATER_HEALTH_URL" ] || _updater_config_error "UPDATER_HEALTH_URL is not set: the health gate needs the in-network URL whose JSON reports \"version\"."

# How many pre-update snapshots stay in the state volume after a successful
# update: this one plus the one before it by default. Every snapshot is a full
# copy of the database, so an unbounded pile is both disk and a place deleted
# data outlives its delete (Arctic's meeting deletes are meant to be final).
# A failed update never prunes — its snapshot is the recovery.
: "${UPDATER_SNAPSHOT_KEEP:=2}"
case "$UPDATER_SNAPSHOT_KEEP" in
  ''|*[!0-9]*|0) _updater_config_error "UPDATER_SNAPSHOT_KEEP must be a whole number of snapshots, at least 1." ;;
esac

case "$UPDATER_MIN_FREE_GB" in
  ''|*[!0-9]*) _updater_config_error "UPDATER_MIN_FREE_GB must be a whole number of gigabytes." ;;
esac
case "$UPDATER_BUSY_WAIT_SEC" in
  ''|*[!0-9]*) _updater_config_error "UPDATER_BUSY_WAIT_SEC must be a whole number of seconds." ;;
esac
case "$UPDATER_BUSY_POLL_SEC" in
  ''|*[!0-9]*|0) _updater_config_error "UPDATER_BUSY_POLL_SEC must be a whole number of seconds, at least 1." ;;
esac
case "$UPDATER_BUSY_URLS" in
  *[!A-Za-z0-9_.:/\ -]*) _updater_config_error "UPDATER_BUSY_URLS takes in-network http URLs separated by spaces." ;;
esac
