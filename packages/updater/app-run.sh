#!/bin/sh
# app-run.sh <appId> <command> [args...]: run <command> as one product's updater, in box mode.
#
# The box updater serves every product from one container, so each product's work (a route, an update, a loop tick,
# the crash recovery at boot) runs through here, in a process whose environment is rebuilt from nothing (`env -i`) out
# of two sources:
#   - the product's row, UPDATER_APPS_DIR/<appId>.env, written by `foxden` from the product's manifest: where the
#     stack is, its compose project, its snapshot driver, health URL, `:latest` image and the other per-product
#     constants;
#   - the product's own .env, for the few keys an operator sets (the secret, the pull pair, the disk floor, automatic
#     updates, COMPOSE_FILE, BOX_POSTGRES), read now rather than at boot, so changing one needs no restart.
# Nothing of another product's ever reaches the process, and compose, which prefers the process environment to the
# project's .env when it interpolates, sees only this product's values. The product's state (journal, snapshots,
# update.log, auto.json, its docker login) is UPDATER_STATE_DIR/apps/<appId>.
set -eu

: "${UPDATER_LIB_DIR:=/app}"
# shellcheck source=./box.sh
. "$UPDATER_LIB_DIR/box.sh"

APP=${1:-}
case "$APP" in
  ''|-*|*[!a-z0-9-]*) echo "app-run: not an app id: $APP" >&2; exit 64 ;;
esac
shift
[ "$#" -gt 0 ] || { echo "app-run: no command for $APP" >&2; exit 64; }

: "${UPDATER_APPS_DIR:=/etc/foxden-updater/apps}"
BOX_STATE=${UPDATER_BOX_STATE_DIR:-${UPDATER_STATE_DIR:-/var/lib/updater}}
ROW="$UPDATER_APPS_DIR/$APP.env"
[ -f "$ROW" ] || { echo "app-run: no row for $APP in $UPDATER_APPS_DIR" >&2; exit 64; }
row() { dotenv_get "$ROW" "$1"; }

[ "$(row UPDATER_APP_ID)" = "$APP" ] || { echo "app-run: $ROW names another app id" >&2; exit 64; }
STACK=$(row UPDATER_STACK_DIR)
case "$STACK" in
  /*) ;;
  *) echo "app-run: $APP's row names no absolute UPDATER_STACK_DIR" >&2; exit 64 ;;
esac
case "$STACK" in *[!A-Za-z0-9_./-]*|*/../*|*/..) echo "app-run: $APP's UPDATER_STACK_DIR is not a plain path" >&2; exit 64 ;; esac
PROJECT=$(row COMPOSE_PROJECT_NAME)
case "$PROJECT" in ''|*[!a-z0-9_-]*) echo "app-run: $APP's row names no compose project" >&2; exit 64 ;; esac

ENVF="$STACK/.env"
envv() { dotenv_get "$ENVF" "$1"; }
# The operator's keys (the secret, the pull pair, the disk floor, automatic updates, BOX_POSTGRES) are the product's.
# A product alone keeps them in its stack's .env; inside the suite project (tools/foxden src/stack/suite.ts) the stack
# is the suite's directory, whose .env holds only COMPOSE_FILE and each product's build, so the row names the
# product's own .env here. COMPOSE_FILE and the build pin stay the stack's.
OPF=$(row UPDATER_ENV_FILE)
case "$OPF" in
  '') OPF=$ENVF ;;
  /*/.env) case "$OPF" in *[!A-Za-z0-9_./-]*|*/../*) echo "app-run: $APP's UPDATER_ENV_FILE is not a plain path" >&2; exit 64 ;; esac ;;
  *) echo "app-run: $APP's UPDATER_ENV_FILE must be an absolute path to a .env" >&2; exit 64 ;;
esac
opv() { dotenv_get "$OPF" "$1"; }

# The stack's own COMPOSE_FILE wins over the row's default, as a bare `docker compose` in the stack would read it.
COMPOSE_FILE_V=$(envv COMPOSE_FILE)
[ -n "$COMPOSE_FILE_V" ] || COMPOSE_FILE_V=$(row UPDATER_COMPOSE_FILE)

# The snapshot: the product's own database, or its one database on the box's shared Postgres when the stack runs the
# box-Postgres overlay. Both conditions, as the overlay itself needed both to be in force: listed in COMPOSE_FILE,
# and BOX_POSTGRES set (packages/postgres/box).
SNAPSHOT=$(row UPDATER_SNAPSHOT)
SNAP_BOX=$(row UPDATER_SNAPSHOT_BOX)
SNAP_OVERLAY=$(row UPDATER_SNAPSHOT_BOX_OVERLAY)
BOX_PG=$(opv BOX_POSTGRES)
if [ -n "$SNAP_BOX" ] && [ -n "$SNAP_OVERLAY" ] && [ -n "$BOX_PG" ]; then
  case ":$COMPOSE_FILE_V:" in
    *":$SNAP_OVERLAY:"*|*":./$SNAP_OVERLAY:"*) SNAPSHOT="pgbox:$BOX_PG:$SNAP_BOX" ;;
  esac
fi

SECRET_ENV=$(row UPDATER_SECRET_ENV)
[ -n "$SECRET_ENV" ] || SECRET_ENV=UPDATER_SECRET
REGISTRY_ENV=$(row UPDATER_REGISTRY_ENV)
REGISTRY=""
[ -z "$REGISTRY_ENV" ] || REGISTRY=$(opv "$REGISTRY_ENV" || true)
MIN_FREE=$(opv UPDATER_MIN_FREE_GB)
[ -n "$MIN_FREE" ] || MIN_FREE=$(row UPDATER_MIN_FREE_GB)
SERVICES=$(row UPDATER_SERVICES)
[ -n "$SERVICES" ] || SERVICES=$(opv UPDATER_SERVICES)

# This product's status header, if the request carried one; never another product's.
HDR_VAR="HTTP_X_$(printf '%s' "$APP" | tr 'a-z-' 'A-Z_')_SECRET"
HDR_VAL=""
eval "HDR_VAL=\${$HDR_VAR:-}"

# Only a compiled product row can ask for the app and worker drain protocol.
# The path and commands are fixed. The operator's .env never supplies shell commands.
DRAIN_DIR="" DRAIN_ROLES="" BEFORE="" AFTER=""
case "$(row UPDATER_DRAIN)" in
  '') ;;
  1)
    DRAIN_DIR="/run/foxden-drain/$APP"
    DRAIN_ROLES="app worker"
    BEFORE="app npm run --silent fence:predeploy"
    AFTER="app npm run --silent fence:restored"
    ;;
  *) echo "app-run: $APP has an unknown UPDATER_DRAIN protocol" >&2; exit 64 ;;
esac

STATE="$BOX_STATE/apps/$APP"
mkdir -p "$STATE"

# The original argv goes last: the assignments are appended, then the command rotated to the end.
n=$#
set -- "$@" \
  "PATH=$PATH" \
  "UPDATER_LIB_DIR=$UPDATER_LIB_DIR" \
  "UPDATER_BOX=1" \
  "UPDATER_BOX_APP=$APP" \
  "UPDATER_APPS_DIR=$UPDATER_APPS_DIR" \
  "UPDATER_BOX_STATE_DIR=$BOX_STATE" \
  "UPDATER_STATE_DIR=$STATE" \
  "UPDATER_QUEUE_DIR=$BOX_STATE/queue" \
  "UPDATER_BLIND_KEY_FILE=$BOX_STATE/.blind-key" \
  "DOCKER_CONFIG=$STATE/docker" \
  "HOME=$STATE" \
  "UPDATER_APP_ID=$APP" \
  "UPDATER_STACK_DIR=$STACK" \
  "COMPOSE_PROJECT_NAME=$PROJECT" \
  "COMPOSE_FILE=$COMPOSE_FILE_V" \
  "COMPOSE_PATH_SEPARATOR=$(envv COMPOSE_PATH_SEPARATOR)" \
  "UPDATER_SNAPSHOT=$SNAPSHOT" \
  "UPDATER_HEALTH_URL=$(row UPDATER_HEALTH_URL)" \
  "UPDATER_IMAGE=$(row UPDATER_IMAGE)" \
  "UPDATER_REGISTRY=$REGISTRY" \
  "UPDATER_MIN_FREE_GB=$MIN_FREE" \
  "UPDATER_SERVICES=$SERVICES" \
  "ARCTIC_UPDATER_SERVICES=$(opv ARCTIC_UPDATER_SERVICES)" \
  "UPDATER_TAG_VAR=$(row UPDATER_TAG_VAR)" \
  "UPDATER_FENCE_DIR=$DRAIN_DIR" \
  "UPDATER_FENCE_EXPECT=$DRAIN_ROLES" \
  "UPDATER_PREDEPLOY_HOOK=$BEFORE" \
  "UPDATER_RESTORE_HOOK=$AFTER" \
  "UPDATER_STOP_FIRST=$(row UPDATER_STOP_FIRST)" \
  "UPDATER_HEALTHY_SERVICES=$(row UPDATER_HEALTHY_SERVICES)" \
  "UPDATER_ROLLBACK_POLLS=$(row UPDATER_ROLLBACK_POLLS)" \
  "UPDATER_SNAPSHOT_KEEP=$(opv UPDATER_SNAPSHOT_KEEP)" \
  "UPDATER_AUTO_UPDATE=$(opv UPDATER_AUTO_UPDATE)" \
  "UPDATER_CHECK=$(opv UPDATER_CHECK)" \
  "UPDATER_SECRET=$(opv "$SECRET_ENV")" \
  "UPDATER_REGISTRY_USERNAME=$(opv UPDATER_REGISTRY_USERNAME)" \
  "UPDATER_REGISTRY_TOKEN=$(opv UPDATER_REGISTRY_TOKEN)" \
  "RECALL_REGISTRY=$(opv RECALL_REGISTRY)" \
  "RECALL_REGISTRY_USERNAME=$(opv RECALL_REGISTRY_USERNAME)" \
  "RECALL_REGISTRY_TOKEN=$(opv RECALL_REGISTRY_TOKEN)" \
  "UPDATER_POLL_SEC=${UPDATER_POLL_SEC:-}" \
  "UPDATER_QUEUE_WAIT_SEC=${UPDATER_QUEUE_WAIT_SEC:-}" \
  "UPDATER_BUSY_POLL_SEC=${UPDATER_BUSY_POLL_SEC:-}" \
  "UPDATER_BUSY_WAIT_SEC=${UPDATER_BUSY_WAIT_SEC:-}" \
  "UPDATER_AUTO_INTERVAL_SEC=${UPDATER_AUTO_INTERVAL_SEC:-}" \
  "UPDATER_AUTO_FIRST_SEC=${UPDATER_AUTO_FIRST_SEC:-}" \
  "UPDATER_AUTO_JITTER_SEC=${UPDATER_AUTO_JITTER_SEC:-}" \
  "REQUEST_METHOD=${REQUEST_METHOD:-}" \
  "CONTENT_LENGTH=${CONTENT_LENGTH:-}" \
  "CONTENT_TYPE=${CONTENT_TYPE:-}" \
  "HTTP_X_CODEFOX_TIMESTAMP=${HTTP_X_CODEFOX_TIMESTAMP:-}" \
  "HTTP_X_CODEFOX_SIGNATURE=${HTTP_X_CODEFOX_SIGNATURE:-}" \
  "$HDR_VAR=$HDR_VAL"

# tests/contract.sh's stubs read their own variables; UPDATER_PASSTHROUGH names them. Never set on a box.
for _p in ${UPDATER_PASSTHROUGH:-}; do
  case "$_p" in ''|[!A-Z_]*|*[!A-Z0-9_]*) continue ;; esac
  eval "set -- \"\$@\" \"$_p=\${$_p:-}\""
done

while [ "$n" -gt 0 ]; do
  set -- "$@" "$1"
  shift
  n=$((n - 1))
done

exec env -i "$@"
