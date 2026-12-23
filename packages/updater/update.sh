#!/bin/sh
# The updater sequence — pull, snapshot, apply, health gate, roll back — run
# on the box by the updater, which has docker.sock mounted, triggered by a signed
# /apply: from Arctic's Settings -> Updates, from `foxden update`, and from a
# deploy workflow through `foxden update`. One copy for every product in the
# suite; what differs per product is configuration, resolved in config.sh.
#
# Every step is journaled BEFORE it acts. That is not decoration: if this
# process dies mid-step (OOM, host reboot, `docker kill`), entrypoint.sh
# rewrites whatever non-terminal state is on disk to `interrupted` on the
# next boot — and the state it finds is only useful to an operator if it
# names the step that was in flight, not the step that last completed.
#
# Invoked as `update.sh <tag>` by handler.sh's start_update, detached in a
# background subshell, so the CGI request that started it can return
# immediately with 202.
set -u

# /app in the built image; overridable so tests/contract.sh can run this
# script directly against a stubbed PATH without the container layout.
: "${UPDATER_LIB_DIR:=${ARCTIC_UPDATER_LIB_DIR:-/app}}"
# shellcheck source=./config.sh
. "$UPDATER_LIB_DIR/config.sh"
# shellcheck source=./journal.sh
. "$UPDATER_LIB_DIR/journal.sh"
# shellcheck source=./fence.sh
. "$UPDATER_LIB_DIR/fence.sh"

TAG=${1:?"update.sh requires a tag argument"}

# A restart is this same sequence asked for the build that is already running
# (handler.sh, a signed /apply carrying "restart": true): pull, snapshot, bring
# the stack up, wait for health, and put the previous state back if it does not
# come up. The one difference is that every container is recreated, because
# `up -d` leaves a container alone when nothing about it changed, which is the
# whole case here. Recreating is also what makes a changed .env take effect.
RECREATE=""
[ "${UPDATER_RESTART:-0}" = 1 ] && RECREATE=" --force-recreate"

# Release handler.sh's claim on EVERY exit path, the guard failures below
# included: a lock that outlived a refused run would refuse every future
# update until the next boot. Harmless when the lock is absent (running this
# script directly, as tests/contract.sh does).
#
# The maintenance fence (fence.sh, opt-in): FENCE_ID is this run's raised
# fence, and FENCE_LOWER_ON_FAIL says whether a failure from here may lower
# it, yes until step 4 (nothing has changed yet), never after. An exit this
# script did not plan for lowers it on the same rule.
FENCE_LOWER_CMD="docker compose exec updater /app/fence.sh lower"
if [ "${UPDATER_BOX:-0}" = 1 ]; then
  FENCE_LOWER_CMD="docker exec foxden-updater /app/app-run.sh $UPDATER_APP_ID /app/fence.sh lower"
fi
FENCE_ID=""
FENCE_LOWER_ON_FAIL=0
# shellcheck disable=SC2317,SC2329 # called from the EXIT trap.
fence_release_on_exit() {
  if [ -n "$FENCE_ID" ] && [ "$FENCE_LOWER_ON_FAIL" = 1 ] && [ "$(fence_current_id)" = "$FENCE_ID" ]; then
    fence_lower
  fi
}
trap 'fence_release_on_exit; rmdir "$UPDATER_APPLY_LOCK" 2>/dev/null || true; box_queue_leave' EXIT

# The three ways this script gives up, as three helpers rather than the same
# journal_write spelled out at every site. They are separate on purpose:
#
#  - fail_untouched <error> — a guard that fired before step 1 wrote the
#    journal. changed=0 and NO prevTag: prevTag is not known yet, and passing
#    prevTag="${PREV_TAG:-}" here would CLEAR an inherited one.
#  - fail_step <error> — after step 1. prevTag is carried, and `changed` is
#    inherited from whatever the last write set (0 before step 4, 1 after it),
#    which is what tells auto.sh whether the build may be tried again.
#  - rollback_failed <error> — the recovery leg lost. Callers rename the
#    snapshot themselves first, because their message interpolates the new
#    `recovery-` path.
# fence_settle, for a run ending in failure: FENCE_STATE (lowered | up, or
# nothing without a fence) and the sentence FENCE_NOTE adds to the error.
FENCE_STATE=""
FENCE_NOTE=""
fence_settle() {
  FENCE_STATE=""
  FENCE_NOTE=""
  [ -n "$FENCE_ID" ] || return 0
  if [ "$FENCE_LOWER_ON_FAIL" = 1 ] && fence_lower; then
    FENCE_STATE=lowered
    FENCE_NOTE=" The maintenance fence was lowered."
  else
    FENCE_STATE=up
    FENCE_NOTE=" The maintenance fence stays up, so nothing is admitted: check the database and the containers, then lower it with \`$FENCE_LOWER_CMD\`."
  fi
}
fail_untouched() {
  # Nothing changed, so nothing is held (fail_step says why); a restart keeps the hold it found.
  _f_error=$1
  set --
  [ "${UPDATER_RESTART:-0}" = 1 ] || set -- hold=0 heldDigest=
  journal_write failed tag="$TAG" changed=0 error="$_f_error" finishedAt="$(now_iso)" "$@"
  exit 1
}
fail_step() {
  # Refused before step 4 changed anything (the disk floor, the registry, the pull, a meeting): the box is on the
  # build it had, so a hold asked for with this update has nothing to hold, and keeping it stopped the loop from
  # taking any build until a newer one was published (26 Nov 2026 launch test). A restart keeps the hold it found.
  fence_settle
  _f_error=$1
  set --
  [ "$(journal_field_bool changed)" = 1 ] || [ "${UPDATER_RESTART:-0}" = 1 ] || set -- hold=0 heldDigest=
  journal_write failed tag="$TAG" prevTag="$PREV_TAG" error="$_f_error$FENCE_NOTE" fence="$FENCE_STATE" finishedAt="$(now_iso)" "$@"
  exit 1
}
rollback_failed() {
  FENCE_LOWER_ON_FAIL=0
  fence_settle
  journal_write rollback-failed tag="$TAG" prevTag="$PREV_TAG" snapshotPath="$SNAP" \
    error="$1$FENCE_NOTE" fence="$FENCE_STATE" finishedAt="$(now_iso)"
  exit 1
}

# A misconfigured install changes nothing and says which setting is wrong —
# before the stack directory, the registry or the database is touched.
if [ -n "$UPDATER_CONFIG_ERROR" ]; then
  fail_untouched "$UPDATER_CONFIG_ERROR Nothing was changed."
fi

# A fence still up belongs to an update whose rollback failed, or to an
# updater that died after step 4: the database is in a state nobody has
# vouched for. A new update would snapshot it as if it were good, and lower
# the fence on its own abort. An operator lowers it first, on purpose.
if fence_enabled && fence_up; then
  fail_untouched "The maintenance fence $(fence_current_id) is still up from an earlier update that did not finish cleanly; nothing was changed. Check the database, then lower it with \`$FENCE_LOWER_CMD\` and run the update again."
fi

cd "$UPDATER_STACK_DIR" 2>/dev/null ||
  fail_untouched "The compose project directory is not mounted; nothing was changed."

# Which compose project this is. Inside the container the stack is mounted at
# /stack, and compose names a project after its directory — so without this
# every `pull`/`up -d` below would address a project called `stack`: a second
# copy of the product, new empty volumes and all, beside the real one. Arctic's
# compose file happens to carry `name:`; no other product's does. The updater's
# own container knows the answer as a label compose put there when it started
# it, which holds for every product and every install directory.
if [ -z "${COMPOSE_PROJECT_NAME:-}" ]; then
  COMPOSE_PROJECT_NAME=$(docker inspect "$(hostname)" \
    --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null || true)
fi
case "$COMPOSE_PROJECT_NAME" in
  ''|*[!a-z0-9_-]*)
    fail_untouched "Could not tell which compose project this updater belongs to; nothing was changed. Start it with docker compose, or set COMPOSE_PROJECT_NAME in .env."
    ;;
esac
export COMPOSE_PROJECT_NAME

# The box updater runs in its own compose project (packages/updater/box/compose.yml), so no product's `up -d` can
# name it. A row that names that project anyway would have this script recreate the container running it, the one
# thing it must never do mid-sequence.
if [ "${UPDATER_BOX:-0}" = 1 ]; then
  _own_project=$(docker inspect "$(hostname)" \
    --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null || true)
  if [ -n "$_own_project" ] && [ "$_own_project" = "$COMPOSE_PROJECT_NAME" ]; then
    fail_untouched "This product's row names the updater's own compose project ($COMPOSE_PROJECT_NAME); refusing to update the updater from inside itself. Nothing was changed."
  fi
  # One compose project may hold several products (the suite as one project): each row is then its product's
  # service set, never the whole project's, or one product's update would pull and restart all of them.
  if [ -z "$UPDATER_SERVICES" ]; then
    for _other in $(box_app_ids); do
      [ "$_other" = "$UPDATER_APP_ID" ] && continue
      if [ "$(dotenv_get "$UPDATER_APPS_DIR/$_other.env" COMPOSE_PROJECT_NAME)" = "$COMPOSE_PROJECT_NAME" ]; then
        fail_untouched "This product shares the compose project $COMPOSE_PROJECT_NAME with $_other, and its row names no UPDATER_SERVICES, so an update would restart both; nothing was changed."
      fi
    done
  fi
fi

# Where this directory is on the HOST. compose resolves every relative bind
# mount (Arctic's ./brand, ./bot-debug, ./data/bot-service) against its
# project directory and hands the daemon the result, which the daemon reads
# as a host path. Run from /stack, the updater recreated Arctic's bots on
# /stack/bot-debug and /stack/data/bot-service, directories the daemon made
# empty beside the real install (prod-box and Acme, from each box's first
# updater update until it was found on 8 Oct 2026), and an install's own
# ./brand art vanishes behind an empty /stack/brand. So compose runs at the
# host path, which this container's own mount names, and a link to the mount
# makes the same path readable in here: .env, env_file and COMPOSE_FILE
# resolve through it.
HOST_STACK_DIR=$(docker inspect "$(hostname)" \
  --format "{{range .Mounts}}{{if eq .Destination \"$UPDATER_STACK_DIR\"}}{{.Source}}{{end}}{{end}}" 2>/dev/null || true)
PROJECT_DIR_ARG=""
case "$HOST_STACK_DIR" in
  '')
    echo "update.sh: no mount at $UPDATER_STACK_DIR on this container; relative bind mounts resolve under it" >&2
    ;;
  "$UPDATER_STACK_DIR")
    ;;
  [!/]*|*[!A-Za-z0-9_./-]*)
    fail_untouched "This install's directory on the host ($HOST_STACK_DIR) is not a plain absolute path, so its relative mounts cannot be resolved; nothing was changed. Move the stack to a directory such as /opt/<name>."
    ;;
  *)
    if [ ! -L "$HOST_STACK_DIR" ]; then
      mkdir -p "${HOST_STACK_DIR%/*}" 2>/dev/null
      # An empty directory the image happens to ship (/opt, /srv) gives way;
      # anything else stays, and the check below refuses.
      rmdir "$HOST_STACK_DIR" 2>/dev/null
      [ -e "$HOST_STACK_DIR" ] || ln -s "$UPDATER_STACK_DIR" "$HOST_STACK_DIR" 2>/dev/null
    fi
    if [ "$(cd "$HOST_STACK_DIR" 2>/dev/null && pwd -P)" != "$(pwd -P)" ]; then
      fail_untouched "This install's directory on the host, $HOST_STACK_DIR, is a path the updater's image already uses, so compose cannot run from it; nothing was changed. Move the stack to a directory such as /opt/<name>."
    fi
    cd "$HOST_STACK_DIR" || exit 1
    PROJECT_DIR_ARG=" --project-directory $HOST_STACK_DIR"
    ;;
esac

# The file list this install actually runs, not the base file alone. An
# install that wears a sizing overlay records it in .env as COMPOSE_FILE
# (compose's own variable, `:`-separated), and app-run.sh hands it to this
# process (the row's default when .env names none), but an explicit `-f docker-compose.yml`
# OVERRIDES it. That is how the updater came to start the four-bot fleet on a
# single-bot box: docker-compose.single-bot.yml parks bot-service-2/3/4 behind
# a profile nobody activates, and the hardcoded -f dropped the overlay on the
# floor, so `up -d` named three Chromium replicas at ~1 GB resident each on
# the 4 GB box that overlay exists to protect (Acme, 10 Sep 2026).
#
# Built into explicit -f flags rather than left to a bare `docker compose`
# (deploy/restore.sh's seam) because a blank `COMPOSE_FILE=` row (what
# .env.prod.example ships, and what every install that never chose an
# overlay carries) arrives in this process as an empty string, and an
# empty COMPOSE_FILE is not the same as an unset one to compose: it reads it
# as a path and fails the whole project with "read .: is a directory".
COMPOSE_FILES=""
if [ -n "${COMPOSE_FILE:-}" ]; then
  oldifs=$IFS
  IFS=${COMPOSE_PATH_SEPARATOR:-:}
  # shellcheck disable=SC2086 # $COMPOSE_FILE is split on the separator
  # compose itself uses; that is the point of the IFS above.
  for f in $COMPOSE_FILE; do
    [ -n "$f" ] && COMPOSE_FILES="$COMPOSE_FILES -f $f"
  done
  IFS=$oldifs
fi
[ -n "$COMPOSE_FILES" ] || COMPOSE_FILES=" -f docker-compose.yml"
# The operator's own compose.override.yaml, read last as a bare `docker compose` reads it, and as `foxden` does
# (tools/foxden/src/stack/compose.ts): an explicit -f list would otherwise drop it, and with it, on an internal-TLS
# box, the apps' trust in the private certificate authority.
[ -f compose.override.yaml ] && COMPOSE_FILES="$COMPOSE_FILES -f compose.override.yaml"
COMPOSE="docker compose$PROJECT_DIR_ARG$COMPOSE_FILES"

# What gets pulled and restarted. UPDATER_SERVICES (ARCTIC_UPDATER_SERVICES
# on an Arctic box, from .env) still wins, for an install that wants to narrow it further; the default is now
# DERIVED from the rendered project rather than a list of names typed once
# into docker-compose.yml. A literal cannot know what this install has — it
# named bot-service-2/3/4 on every box, the ones whose overlay renders no
# such service included — while `config --services` answers for the file list
# and the profiles actually in play. Sorted because compose emits map order,
# not file order: an unsorted list would change between runs of the same
# unchanged box, in the journal and in the log an operator reads.
# `updater` plus UPDATER_EXCLUDE (default `caddy`), as one alternation for
# grep and one space-padded list for the guard below.
# shellcheck disable=SC2086 # a space-separated list, split on purpose.
EXCLUDED=$(printf '%s\n' updater $UPDATER_EXCLUDE | sort -u | tr '\n' ' ')
EXCLUDED=${EXCLUDED% }
EXCLUDED_RE=$(printf '%s' "$EXCLUDED" | tr ' ' '|')
SERVICES=$UPDATER_SERVICES
if [ -z "$SERVICES" ]; then
  # The excluded names are dropped here, not refused: an appliance box running
  # COMPOSE_PROFILES=tls legitimately renders caddy, and the guard below is
  # about a hand-written list, not about this one.
  # shellcheck disable=SC2086 # $COMPOSE is a built argv prefix, not one arg.
  SERVICES=$($COMPOSE config --services | grep -Ev "^($EXCLUDED_RE)\$" | sort | tr '\n' ' ')
  SERVICES=${SERVICES% }
fi

# An empty list is never "nothing to do": `docker compose up -d` with no
# service names starts EVERY service in the project — the updater recreating
# itself mid-sequence and the TLS edge bouncing, i.e. both of the outcomes
# the guard below exists to prevent, reached by the one path that never
# reaches the guard. Refuse instead. This is also where a COMPOSE_FILE naming
# a file that is not in the mounted project lands: compose fails to render,
# the derivation comes back empty, and nothing on the box has changed yet.
if [ -z "$SERVICES" ]; then
  fail_untouched "Could not read this install's service list from its compose files; nothing was changed. Check COMPOSE_FILE in .env."
fi

# The updater cannot afford to ever self-recreate: replacing the `updater`
# container mid-sequence kills the process running this script and leaves
# the journal stuck at whatever state it was in. Recreating `caddy` is the
# TLS edge going dark for the duration of an unrelated app update. The
# derivation above already drops every excluded name; this refuses an
# operator who names one in UPDATER_SERVICES, which is the only way they can
# now reach the command line.
for svc in $EXCLUDED; do
  case " $SERVICES " in
    *" $svc "*)
      fail_untouched "The service list includes $svc; refusing to touch the updater itself or the TLS edge ($EXCLUDED)."
      ;;
  esac
done

# UPDATER_STOP_FIRST names services this install runs, never the database the
# snapshot reads, and never an excluded one (the guard above already refuses
# those in the service list, and these must be in it).
for svc in $UPDATER_STOP_FIRST; do
  case " $SERVICES " in
    *" $svc "*) ;;
    *)
      fail_untouched "UPDATER_STOP_FIRST names $svc, which this install does not run; nothing was changed."
      ;;
  esac
  if [ "$UPDATER_SNAPSHOT_KIND" = pg ] && [ "$svc" = "$UPDATER_PG_SERVICE" ]; then
    fail_untouched "UPDATER_STOP_FIRST names the database ($svc) the snapshot is taken from; nothing was changed."
  fi
done

# The writers stopped before a snapshot goes back. For Postgres the default is
# every updated service but the database: an app, a worker and an MCP server
# all hold connections, and DROP DATABASE … WITH (FORCE) would only have them
# reconnect into a half-restored schema.
WRITERS=$UPDATER_WRITERS
if [ -z "$WRITERS" ] && [ "$UPDATER_SNAPSHOT_KIND" = pg ]; then
  for svc in $SERVICES; do
    [ "$svc" = "$UPDATER_PG_SERVICE" ] || WRITERS="$WRITERS $svc"
  done
  WRITERS=${WRITERS# }
fi

# How the Postgres client is reached: inside the product's own database
# service, or by container name on the box's shared server (pgbox:).
PG_EXEC=""
if [ "$UPDATER_SNAPSHOT_KIND" = pg ]; then
  if [ "$UPDATER_PG_BOX" = 1 ]; then
    PG_EXEC="docker exec -i $UPDATER_PG_SERVICE"
  else
    PG_EXEC="$COMPOSE exec -T $UPDATER_PG_SERVICE"
  fi
fi

# The version the box is currently serving, asked on the box, past whatever
# sits in front of it, rather than trusted from an image tag.
health_version() {
  curl -fsS --max-time 5 "$UPDATER_HEALTH_URL" 2>/dev/null \
    | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'
}

# Every UPDATER_HEALTHY_SERVICES container reports `healthy` from its own
# Docker healthcheck. A service with no container, or no healthcheck, is not
# healthy: naming one is a claim the compose file has to back.
services_healthy() {
  for _svc in $UPDATER_HEALTHY_SERVICES; do
    # shellcheck disable=SC2086
    _cid=$($COMPOSE ps -q "$_svc" 2>/dev/null | head -n 1)
    [ -n "$_cid" ] || return 1
    [ "$(docker inspect "$_cid" --format '{{.State.Health.Status}}' 2>/dev/null)" = healthy ] || return 1
  done
  return 0
}
UNHEALTHY_NOTE=""
[ -z "$UPDATER_HEALTHY_SERVICES" ] || UNHEALTHY_NOTE=" (app version and $UPDATER_HEALTHY_SERVICES health)"

# ---- 0. the box -------------------------------------------------------
# Box mode: one rollout at a time across every product on the box (box.sh). Waiting here, before anything is read
# or pulled, so the previous version is read after the update ahead of this one has finished, and nothing of this
# product's has been touched if the wait gives up.
if ! box_queue_enter; then
  fail_untouched "Another product's update held this box for over $((UPDATER_QUEUE_WAIT_SEC / 60)) minutes, so this one did not start; nothing was changed. Run it again."
fi

# ---- 1. starting -----------------------------------------------------
# changed=0 until step 4: every failure before it leaves the box as it was,
# which is what lets auto.sh try that build again later.
journal_write starting tag="$TAG" prevTag="" error="" \
  startedAt="$(now_iso)" finishedAt="" polls=0 snapshotPath="" changed=0 queuedBehind=""
PREV_TAG=$(health_version || true)
# An app that does not answer still has a pin: the TAG .env started it at,
# the same fallback `foxden update` takes. Without one a failed health gate
# has nothing to roll back to.
# The pin alone is not enough, though: `.env` is known to lag what the box
# serves (a deploy workflow that exported TAG for one ssh session left a box
# serving 157a6fae while .env pinned ed7839e), and rolling back to a build
# OLDER than the snapshot taken below puts old code on a newer schema — the
# exact mismatch the restore leg exists to prevent, journaled as a clean
# `rolled-back`. So it is corroborated against the tag the app container is
# actually running; anything else is "no previous version".
if [ -z "$PREV_TAG" ] && [ -f .env ]; then
  _pin=$(sed -n "s/^$UPDATER_TAG_VAR=//p" .env | tail -1)
  _cid=$($COMPOSE ps -q "${SERVICES%% *}" 2>/dev/null | head -1)
  if [ -n "$_pin" ] && [ -n "$_cid" ]; then
    case "$(docker inspect "$_cid" --format '{{.Config.Image}}' 2>/dev/null || true)" in
      *:"$_pin") PREV_TAG=$_pin ;;
    esac
  fi
fi
# The app's own answer, not a trusted input: it arrives through `curl | sed`
# and lands in the snapshot FILENAME and in `TAG=$PREV_TAG docker compose ...`
# below. Gate it on the same 40-hex shape handler.sh gates the requested tag
# on, and treat anything else as "no previous version" — a state the rollback
# leg already handles safely (it refuses and names the snapshot) rather than
# interpolating an unvetted string into a command.
if [ -n "$PREV_TAG" ] && ! printf '%s' "$PREV_TAG" | grep -Eq '^[0-9a-f]{40}$'; then
  PREV_TAG=""
fi
journal_write starting tag="$TAG" prevTag="$PREV_TAG"

# ---- 1a. disk floor ------------------------------------------------------
# The shared box runs out of disk before it runs out of anything else, and a
# pull that fills it takes every stack with it — the same 4 G floor the
# Corsac and Pulse deploys hold. Off (0) unless .env sets it.
if [ "$UPDATER_MIN_FREE_GB" -gt 0 ]; then
  avail_kb=$(df -Pk "$UPDATER_STACK_DIR" 2>/dev/null | awk 'NR==2 {print $4}')
  case "$avail_kb" in ''|*[!0-9]*) avail_kb=0 ;; esac
  if [ "$avail_kb" -lt $((UPDATER_MIN_FREE_GB * 1024 * 1024)) ]; then
    fail_step "Only $((avail_kb / 1024 / 1024))G is free on this box and the update needs ${UPDATER_MIN_FREE_GB}G; nothing on this box changed. Free space, then run the update again."
  fi
fi

# ---- 1b. registry sign-in ---------------------------------------------
# A private image needs a login, and this container holds no docker credentials of
# its own: the socket is the host's daemon, but registry auth travels with
# the CLIENT's config — this container's, not the host's — so a `compose
# pull` here was anonymous, and anonymous is `unauthorized` on ghcr. The pull
# pair comes from the product's .env (app-run.sh), the same one install.sh and
# `foxden init` sign the host in with. Skipped when the pair is absent (a
# public mirror, or a public image: the pull pair is optional); a rejected token is a readable failure rather than compose's
# bare error. The token goes over stdin, never argv. Same host as the compose
# file's `${…_REGISTRY:-…}` default, so a mirror is honoured.
#
# Which failure it was is read from docker's own words, as `foxden update`
# reads its own login (tools/foxden/src/commands/update-login.ts): a registry
# that refused the token and one this box could not reach both stop the pull,
# but want opposite fixes. On 21 Oct 2026 a timeout reaching ghcr.io was
# reported as a rejected token, and re-issuing a token that was fine fixes
# nothing. A refusal is checked first: a registry that said no was reached.
REGISTRY_HOST=${UPDATER_REGISTRY_VALUE%%/*}
if [ -n "$UPDATER_REGISTRY_USER_VALUE" ] && [ -n "$UPDATER_REGISTRY_TOKEN_VALUE" ]; then
  if ! login_said=$(printf '%s' "$UPDATER_REGISTRY_TOKEN_VALUE" | docker login "$REGISTRY_HOST" -u "$UPDATER_REGISTRY_USER_VALUE" --password-stdin 2>&1 >/dev/null); then
    echo "update.sh: docker login $REGISTRY_HOST: $login_said" >&2
    if printf '%s' "$login_said" | grep -Eqi '(^|[^0-9])40[13]([^0-9]|$)|unauthori[sz]ed|forbidden|denied|incorrect username or password|authentication required|invalid (username|password|credentials)'; then
      fail_step "The registry rejected this box's pull token ($UPDATER_REGISTRY_TOKEN_KEY); nothing on this box changed. Re-issue the token, then run the update again."
    elif printf '%s' "$login_said" | grep -Eqi 'deadline exceeded|time(out|d out)|request canceled|connection (refused|reset)|no such host|dial tcp|network is unreachable|no route to host|name resolution|server misbehaving'; then
      fail_step "This box could not reach the registry at $REGISTRY_HOST; the pull token was not the problem, and nothing on this box changed. Run the update again once the box can reach it."
    fi
    fail_step "Signing in to the registry at $REGISTRY_HOST failed; nothing on this box changed. Docker's words are in the updater's update.log; run the update again once they are dealt with."
  fi
fi

# ---- 2. pulling -------------------------------------------------------
# Three attempts. A failed pull has changed nothing, so asking again is safe,
# and the commonest failure passes by itself. Every stack on a box shares one
# docker daemon, and another product's deploy pruning images while this pull is
# extracting takes the pull's lease with it: "lease does not exist: not found",
# or "failed to extract layer ... no such file or directory". That was 10 of
# the 11 rolls that failed on 9 and 10 Nov 2026, each of them a deploy somebody
# then dispatched again by hand. A prune lasts 6 to 20 s.
journal_write pulling tag="$TAG" prevTag="$PREV_TAG"
pull_try=1
# shellcheck disable=SC2086
until env "$UPDATER_TAG_VAR=$TAG" $COMPOSE pull $SERVICES; do
  if [ "$pull_try" -ge 3 ]; then
    fail_step "Pulling the new images failed; nothing on this box changed."
  fi
  pull_try=$((pull_try + 1))
  echo "update.sh: the pull failed; trying again ($pull_try of 3)" >&2
  sleep $((UPDATER_POLL_SEC * 3))
done

# ---- 2a. meetings in progress ---------------------------------------------
# `up -d` recreates every bot, and a bot recreated mid-call leaves the meeting:
# the recording stops and the transcript ends there. So wait, after the pull
# (the slow part) and before the snapshot (the snapshot must be the last read
# before the restart), until no bot reports a meeting. A bot that does not
# answer is not waited on: it is down or restarting, and nobody is in a call
# with it. Gives up untouched after UPDATER_BUSY_WAIT_SEC, which auto.sh
# retries on its next check.
BUSY_URLS=$UPDATER_BUSY_URLS
if [ -z "$BUSY_URLS" ] && [ "$UPDATER_LEGACY_ARCTIC" = 1 ]; then
  for svc in $SERVICES; do
    case "$svc" in bot-service*) BUSY_URLS="$BUSY_URLS $(box_service_url "http://$svc:8787/health")" ;; esac
  done
fi
# meetings_in_progress — how many bots report a meeting right now.
meetings_in_progress() {
  _busy=0
  for _url in $BUSY_URLS; do
    _body=$(curl -fsS --max-time 5 "$_url" 2>/dev/null || true)
    _active=$(printf '%s' "$_body" | sed -n 's/.*"active":\([0-9][0-9]*\).*/\1/p')
    case "$_body" in *'"connecting":true'*) _active=$((${_active:-0} + 1)) ;; esac
    [ "${_active:-0}" -gt 0 ] && _busy=$((_busy + 1))
  done
  echo "$_busy"
}
if [ -n "$BUSY_URLS" ]; then
  _waited=0
  while :; do
    _busy=$(meetings_in_progress)
    [ "$_busy" -eq 0 ] && break
    if [ "$_waited" -ge "$UPDATER_BUSY_WAIT_SEC" ]; then
      fail_step "$_busy meeting(s) were still being recorded after $((UPDATER_BUSY_WAIT_SEC / 60)) minutes, so the update was not applied; nothing on this box changed. Run it again when the meetings end."
    fi
    echo "update.sh: $_busy meeting(s) in progress; waiting before restarting anything (${_waited}s of ${UPDATER_BUSY_WAIT_SEC}s)" >&2
    sleep "$UPDATER_BUSY_POLL_SEC"
    _waited=$((_waited + UPDATER_BUSY_POLL_SEC))
  done
fi

# ---- 2b. the fence: close admission, drain, acknowledge (fence.sh) --------
# After the pull and the meeting wait (both slow, both harmless to running
# work), right before the snapshot, so the fence lasts as short as it can. A
# drain that does not finish in UPDATER_FENCE_DRAIN_SEC aborts the update with
# nothing snapshotted and nothing changed.
if fence_enabled; then
  journal_write snapshotting tag="$TAG" prevTag="$PREV_TAG" fence=up
  _fence_id=$(fence_new_id)
  case "$_fence_id" in
    ''|*[!0-9a-f]*) fail_step "Could not make a maintenance fence id; nothing on this box changed." ;;
  esac
  FENCE_ID=$_fence_id
  FENCE_LOWER_ON_FAIL=1
  fence_raise "$FENCE_ID" ||
    fail_step "Could not raise the maintenance fence in $UPDATER_FENCE_DIR; nothing on this box changed."
  if ! fence_wait_drained "$FENCE_ID"; then
    fail_step "The app did not finish its in-flight work within ${UPDATER_FENCE_DRAIN_SEC}s ($FENCE_WAITING), so the update was aborted before the snapshot; nothing on this box changed."
  fi
fi

# ---- 2c. pre-deploy check (opt-in) ----------------------------------------
# The new build looks at the database it would inherit, inside the fence,
# where nothing can change between its answer and the snapshot, and may
# refuse (a product refusing state its new code cannot carry).
if [ -n "$UPDATER_PREDEPLOY_HOOK" ]; then
  if ! run_hook run "$TAG" "$UPDATER_PREDEPLOY_HOOK"; then
    fail_step "The new build's pre-deploy check refused this update: ${HOOK_OUTPUT:-it exited non-zero}. Nothing on this box changed."
  fi
fi

# ---- 3. snapshotting ----------------------------------------------------
# Every product migrates on boot (Arctic's entrypoint, a `migrate` service,
# Pulse's API command), so an unsnapshotted update hands migrations an
# unbacked database. Non-negotiable — abort before `up -d` rather than
# proceed. `none` is the one way past, and it has to be written in .env.
#
# SQLite: the Online Backup API, which takes SQLite's own WAL locks — that is
# why Arctic's data volume is mounted read-write (deploy/backup.sh's header
# documents the same finding for the nightly job).
# Postgres: pg_dump in the database's own container, over `exec -T`, so the
# dump is made by the server's own client version and nothing here needs one.
journal_write snapshotting tag="$TAG" prevTag="$PREV_TAG"
# Before the new one, not after a successful apply: a failed update takes a
# snapshot too, and a box whose every update fails (a bad build applied
# hourly by auto.sh) otherwise keeps one full dump per attempt forever —
# disk is the pressured resource. Keep UPDATER_SNAPSHOT_KEEP - 1, so this
# update's own snapshot brings the directory back to KEEP. A rollback that
# failed renamed its snapshot out of the pattern (journal.sh's
# snapshot_keep), so the way back is never pruned. Names are
# `pre-update-<sha>-<stamp>.<ext>`, built below from validated parts, so
# they never contain whitespace for the read loop to split on.
# shellcheck disable=SC2012 # ls -t is the portable mtime sort in busybox
ls -1t "$UPDATER_STATE_DIR"/pre-update-* 2>/dev/null \
  | tail -n +"$UPDATER_SNAPSHOT_KEEP" \
  | while read -r old; do rm -f "$old"; done
# UPDATER_STOP_FIRST: the writers stop after the pull (a failed pull costs no
# downtime) and before the dump, so the snapshot is the last thing they wrote
# and the new build migrates a database nothing old is writing to. If the
# snapshot then fails, they are started again on their old images and the
# update is refused, as it is without them.
STOPPED=""
if [ -n "$UPDATER_STOP_FIRST" ]; then
  # shellcheck disable=SC2086
  if ! $COMPOSE stop $UPDATER_STOP_FIRST; then
    # shellcheck disable=SC2086
    $COMPOSE start $UPDATER_STOP_FIRST >/dev/null 2>&1 || true
    fail_step "Stopping $UPDATER_STOP_FIRST before the snapshot failed, so the update was not applied; they were started again."
  fi
  STOPPED=$UPDATER_STOP_FIRST
fi
SNAP_STAMP="pre-update-${PREV_TAG:-unknown}-$(date -u +%Y%m%dT%H%M%SZ)"
SNAP=""
snapshot_ok=1
case "$UPDATER_SNAPSHOT_KIND" in
  sqlite)
    SNAP="$UPDATER_STATE_DIR/$SNAP_STAMP.db"
    sqlite3 "$UPDATER_SQLITE_PATH" ".backup '$SNAP'" 2>/dev/null || snapshot_ok=0
    if [ "$snapshot_ok" = "1" ]; then
      INTEGRITY=$(sqlite3 "$SNAP" 'PRAGMA integrity_check;' 2>/dev/null)
      [ "$INTEGRITY" = "ok" ] && [ -s "$SNAP" ] || snapshot_ok=0
    fi
    ;;
  pg)
    SNAP="$UPDATER_STATE_DIR/$SNAP_STAMP.pgdump"
    # A database service this update brings in for the first time (Arctic's
    # move off SQLite) has never run, and `exec` into a missing container
    # would refuse the update. Start it — only it, and only when it is not
    # already running, so a live database is never recreated here — and wait
    # for its healthcheck. Its first start initialises an empty database, so
    # the snapshot below is of that empty database, and a rollback restores
    # exactly that while the previous build carries on with whatever store it
    # used before.
    # The box's shared Postgres (pgbox:) is another project's container: it is
    # never started here, and a stopped one refuses the update, nothing applied.
    # shellcheck disable=SC2086 # $COMPOSE is a built argv prefix, not one arg.
    if [ "$UPDATER_PG_BOX" = 1 ]; then
      if [ "$(docker inspect --format '{{.State.Running}}' "$UPDATER_PG_SERVICE" 2>/dev/null)" != true ]; then
        echo "update.sh: the box Postgres $UPDATER_PG_SERVICE is not running; it is never started from here" >&2
        snapshot_ok=0
      fi
    elif [ -z "$($COMPOSE ps --status running -q "$UPDATER_PG_SERVICE" 2>/dev/null)" ]; then
      echo "update.sh: $UPDATER_PG_SERVICE is not running; starting it before the snapshot" >&2
      # shellcheck disable=SC2086
      $COMPOSE up -d --wait "$UPDATER_PG_SERVICE" >/dev/null 2>&1 || snapshot_ok=0
    fi
    # db and user go in as positional arguments, not spliced into the script;
    # blank means the container's own POSTGRES_DB / POSTGRES_USER.
    # On the box server (pgbox:) the dump runs as the database's owner, never
    # the server's superuser, so it reads exactly what the product could.
    # shellcheck disable=SC2016 # expanded by the database container's shell.
    # shellcheck disable=SC2086 # $PG_EXEC is a built argv prefix, not one arg.
    [ "$snapshot_ok" = "1" ] && if [ "$UPDATER_PG_BOX" = 1 ]; then
      $PG_EXEC sh -c 'exec pg_dump -U "$2" -Fc "$1"' \
        sh "$UPDATER_PG_DB" "$UPDATER_PG_USER" > "$SNAP" 2>/dev/null || snapshot_ok=0
    else
      $PG_EXEC sh -c \
        'u=${2:-$POSTGRES_USER}; d=${1:-${POSTGRES_DB:-$u}}; exec pg_dump -U "$u" -Fc "$d"' \
        sh "$UPDATER_PG_DB" "$UPDATER_PG_USER" > "$SNAP" 2>/dev/null || snapshot_ok=0
    fi
    # A custom-format dump lists its own table of contents; a truncated or
    # empty one does not. Same role as SQLite's integrity_check.
    if [ "$snapshot_ok" = "1" ]; then
      [ -s "$SNAP" ] || snapshot_ok=0
    fi
    if [ "$snapshot_ok" = "1" ]; then
      # shellcheck disable=SC2086
      $PG_EXEC pg_restore -l < "$SNAP" >/dev/null 2>&1 || snapshot_ok=0
    fi
    ;;
  none)
    ;;
esac
if [ "$snapshot_ok" != "1" ]; then
  [ -n "$SNAP" ] && rm -f "$SNAP"
  restarted=""
  if [ -n "$STOPPED" ]; then
    # shellcheck disable=SC2086
    if $COMPOSE start $STOPPED; then restarted=" $STOPPED were started again."
    else restarted=" $STOPPED could not be started again: docker compose start $STOPPED."; fi
  fi
  fail_step "The database snapshot could not be taken, so the update was not applied.$restarted"
fi
journal_write snapshotting tag="$TAG" prevTag="$PREV_TAG" snapshotPath="$SNAP"

# ---- 4. applying --------------------------------------------------------
# No --remove-orphans: combined with an explicit service list, it has
# removed non-listed services on some compose versions. The updater cannot
# afford that ambiguity on the container holding the socket. updater/caddy
# are never in $SERVICES (guarded above), so this never self-recreates.
# From here a failure may have changed the database: a fence stays up.
FENCE_LOWER_ON_FAIL=0
journal_write applying tag="$TAG" prevTag="$PREV_TAG" changed=1
# A start that fails leaves nothing serving: compose removes the previous
# containers before it runs a recreated one-shot (`migrate`), whose failure
# fails the whole `up -d`, and the database may be migrated up to the file that
# failed. So it is a rollback, exactly as a failed gate is, for every product
# (it was Cape's alone until 23 Dec 2026: the others were left down).
WHY_FAILED="did not become healthy"
WHY_ROLLED_BACK="did not become healthy$UNHEALTHY_NOTE in $((40 * UPDATER_POLL_SEC)) seconds"
UP_FAILED=0
# shellcheck disable=SC2086
if ! env "$UPDATER_TAG_VAR=$TAG" $COMPOSE up -d$RECREATE $SERVICES; then
  UP_FAILED=1
  WHY_FAILED="failed to start (docker compose up -d failed, a migration among the likely causes)"
  WHY_ROLLED_BACK=$WHY_FAILED
fi

# ---- 5. verifying ---------------------------------------------------------
i=0
deployed=""
[ "$UP_FAILED" = 1 ] && i=40
[ "$UP_FAILED" = 1 ] || journal_write verifying tag="$TAG" prevTag="$PREV_TAG" polls=0
while [ "$i" -lt 40 ]; do
  i=$((i + 1))
  deployed=$(health_version || true)
  journal_write verifying tag="$TAG" prevTag="$PREV_TAG" polls="$i"
  [ "$deployed" = "$TAG" ] && services_healthy && break
  sleep "$UPDATER_POLL_SEC"
done

if [ "$UP_FAILED" = 0 ] && [ "$deployed" = "$TAG" ] && services_healthy; then
  # ---- 7. succeeded (step 6, rollback, skipped) --------------------------
  # Durable pin, visible to an operator reading the file. The new text is
  # built in a temp file, then written back INTO .env (`cat >`), not moved over
  # it: this process is root, and a `mv` handed the deploy user's .env to root
  # — every `docker compose` run as that user then failed to read it. No
  # `sed -i`: this image's busybox sed doesn't reliably support in-place edit
  # with a backup suffix across versions.
  #
  # A file whose last line has no newline gets one first. Appending onto it
  # glued `TAG=<sha>` to the previous key's value: Corsac's UPDATER_SECRET
  # became `<hex>TAG=<sha>` on its first update (16 Sep 2026).
  if [ -f .env ] && grep -q "^$UPDATER_TAG_VAR=" .env; then
    awk -v t="$TAG" -v k="$UPDATER_TAG_VAR" '{ if (index($0, k "=") == 1) print k "=" t; else print }' .env > .env.tmp.$$ \
      && cat .env.tmp.$$ > .env
    rm -f .env.tmp.$$
  else
    if [ -s .env ] && [ -n "$(tail -c 1 .env)" ]; then
      printf '\n' >> .env
    fi
    printf '%s=%s\n' "$UPDATER_TAG_VAR" "$TAG" >> .env
  fi
  # No image prune here — scripts/disk-guard.sh owns pruning from the install
  # user's crontab (and itself defers to host-disk-guard.sh where that is
  # scheduled); two pruners racing on the same box fight each other. The
  # snapshots were pruned before this one was taken, whatever the outcome.
  # The new build is healthy while fenced (step 4); now it may admit work.
  _fence_state=""
  if [ -n "$FENCE_ID" ]; then
    fence_lower || fail_step "The new build is healthy but admission could not resume."
    _fence_state=lowered
  fi
  journal_write succeeded tag="$TAG" prevTag="$PREV_TAG" fence="$_fence_state" finishedAt="$(now_iso)"
  exit 0
fi

# ---- 6. rolling back ------------------------------------------------------
journal_write rolling-back tag="$TAG" prevTag="$PREV_TAG"
if [ -z "$PREV_TAG" ]; then
  SNAP=$(snapshot_keep "$SNAP")
  rollback_failed "The new version $WHY_FAILED, and no previous version was recorded to roll back to.${SNAP:+ Restore from $SNAP manually.}"
fi

# ---- 6a. restoring-db ---------------------------------------------------
# The previous image must come back up on the database it was written for.
# The new image migrated on boot (step 4), so the database now carries the
# NEW schema — and the old app either refuses to start against it or, worse,
# runs. The writers stop first, the snapshot goes back as the exact inverse
# of step 3, and only then do the old containers start. Journalled before it
# acts, like every other step: a crash mid-restore reads as `interrupted`
# with the snapshot path in the journal, not as a rollback that quietly did
# not happen.
restore_ok=1
if [ "$UPDATER_SNAPSHOT_KIND" != none ]; then
  journal_write restoring-db tag="$TAG" prevTag="$PREV_TAG" snapshotPath="$SNAP"
  [ -s "$SNAP" ] || restore_ok=0
  if [ "$restore_ok" = "1" ] && [ -n "$WRITERS" ]; then
    # shellcheck disable=SC2086
    $COMPOSE stop $WRITERS >/dev/null 2>&1 || restore_ok=0
  fi
fi
if [ "$restore_ok" = "1" ]; then
  case "$UPDATER_SNAPSHOT_KIND" in
    sqlite)
      # The stale -wal/-shm beside the file belong to the NEW database and
      # would be replayed over the restored one on first open.
      rm -f "$UPDATER_SQLITE_PATH-wal" "$UPDATER_SQLITE_PATH-shm"
      sqlite3 "$UPDATER_SQLITE_PATH" ".restore '$SNAP'" 2>/dev/null || restore_ok=0
      ;;
    pg)
      # Drop and recreate rather than `pg_restore --clean`: --clean removes
      # only what the dump names, so a table the failed migration created
      # would survive and refuse the next forward migration with "already
      # exists". WITH (FORCE) is Postgres 13+; every stack runs 16.
      # shellcheck disable=SC2016 # expanded by the database container's shell.
      # shellcheck disable=SC2086
      if [ "$UPDATER_PG_BOX" = 1 ]; then
        # The box server. Its superuser does only what an owner without
        # CREATEDB cannot: note the extensions the database holds, drop it,
        # create it again owned by <owner> and shut to every other tenant (a
        # database's own ACL is not in a dump restored without --create; the
        # migrate one-shot grants the runtime login back on the way up), and
        # put those same extensions back (pgvector is untrusted). Everything
        # the dump holds is then replayed by the owner, never the superuser,
        # leaving out the extension entries already in place: a tenant's dump
        # is never run with more rights than the tenant has.
        $PG_EXEC sh -c \
          'su=$POSTGRES_USER; d=$1; o=$2; f=$(mktemp) || exit 1; l=$(mktemp) || exit 1
           trap "rm -f \"$f\" \"$l\"" EXIT
           cat > "$f" &&
           exts=$(psql -U "$su" -d "$d" -Atc "SELECT quote_ident(extname) FROM pg_extension WHERE extname <> '"'"'plpgsql'"'"'" 2>/dev/null) || exts=""
           psql -v ON_ERROR_STOP=1 -U "$su" -d postgres -c "DROP DATABASE IF EXISTS \"$d\" WITH (FORCE)" >/dev/null &&
           psql -v ON_ERROR_STOP=1 -U "$su" -d postgres -c "CREATE DATABASE \"$d\" OWNER \"$o\"" \
             -c "REVOKE CONNECT, TEMPORARY ON DATABASE \"$d\" FROM PUBLIC" >/dev/null || exit 1
           for e in $exts; do
             psql -v ON_ERROR_STOP=1 -U "$su" -d "$d" -c "CREATE EXTENSION IF NOT EXISTS $e" >/dev/null || exit 1
           done
           pg_restore -l "$f" | grep -Ev "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT - EXTENSION) " > "$l" &&
           pg_restore -U "$o" -d "$d" --exit-on-error -L "$l" "$f"' \
          sh "$UPDATER_PG_DB" "$UPDATER_PG_USER" < "$SNAP" >/dev/null 2>&1 || restore_ok=0
      else
        $PG_EXEC sh -c \
          'u=${2:-$POSTGRES_USER}; d=${1:-${POSTGRES_DB:-$u}};
           psql -v ON_ERROR_STOP=1 -U "$u" -d postgres -c "DROP DATABASE IF EXISTS \"$d\" WITH (FORCE)" >/dev/null &&
           psql -v ON_ERROR_STOP=1 -U "$u" -d postgres -c "CREATE DATABASE \"$d\" OWNER \"$u\"" >/dev/null &&
           exec pg_restore -U "$u" -d "$d" --exit-on-error' \
          sh "$UPDATER_PG_DB" "$UPDATER_PG_USER" < "$SNAP" >/dev/null 2>&1 || restore_ok=0
      fi
      ;;
  esac
fi
if [ "$restore_ok" != "1" ]; then
  SNAP=$(snapshot_keep "$SNAP")
  rollback_failed "The new version $WHY_FAILED, and the pre-update database snapshot could not be put back. ${WRITERS:-The app} stopped. Restore from $SNAP manually, then $UPDATER_TAG_VAR=$PREV_TAG docker compose up -d."
fi

# ---- 6b. rolling back the containers ------------------------------------
# `--pull never`, unlike the forward leg. Every service carries
# `pull_policy: always` in the compose file, so the rollback would otherwise
# go back to the registry for an image already on this disk — and the reasons
# an update fails include "the registry is unreachable" and "the pull token
# expired", which would turn a recoverable rollback into `rollback-failed`.
# compose's `--pull` defaults to the string "policy" (defer to the file), so
# passing an explicit value is what overrides `pull_policy`; it has to sit
# between `up` and the service names.
# shellcheck disable=SC2086
if ! env "$UPDATER_TAG_VAR=$PREV_TAG" $COMPOSE up -d --pull never $SERVICES; then
  SNAP=$(snapshot_keep "$SNAP")
  rollback_failed "The new version $WHY_FAILED, and rolling back to $PREV_TAG failed to start.${SNAP:+ Restore from $SNAP manually.}"
fi

j=0
rolled=""
while [ "$j" -lt "$UPDATER_ROLLBACK_POLLS" ]; do
  j=$((j + 1))
  rolled=$(health_version || true)
  [ "$rolled" = "$PREV_TAG" ] && services_healthy && break
  sleep "$UPDATER_POLL_SEC"
done

if [ "$rolled" = "$PREV_TAG" ] && services_healthy; then
  # ---- 6c. after a restore: the product's hook, then the fence comes down --
  # A restored database rewinds whatever the product derived from it (the work
  # layer's live-update streams): the hook runs in the restored build, still
  # fenced, and a hook that fails is a rollback that did not finish.
  if [ "$UPDATER_SNAPSHOT_KIND" != none ] && [ -n "$UPDATER_RESTORE_HOOK" ]; then
    if ! run_hook exec "$PREV_TAG" "$UPDATER_RESTORE_HOOK"; then
      SNAP=$(snapshot_keep "$SNAP")
      rollback_failed "The new version $WHY_FAILED; the database and the previous version are back, but the restore hook failed: ${HOOK_OUTPUT:-it exited non-zero}."
    fi
  fi
  _fence_state=""
  if [ -n "$FENCE_ID" ]; then
    fence_lower || rollback_failed "The previous build was restored but admission could not resume."
    _fence_state=lowered
  fi
  # tag stays $TAG (the version that failed) — handler.sh's second 409 guard
  # keys off this to refuse re-trying the same failed tag on this box.
  journal_write rolled-back tag="$TAG" prevTag="$PREV_TAG" \
    error="The new version $WHY_ROLLED_BACK; the previous version has been restored." \
    fence="$_fence_state" finishedAt="$(now_iso)"
  exit 1
else
  SNAP=$(snapshot_keep "$SNAP")
  rollback_failed "The new version $WHY_FAILED, and the previous version at $PREV_TAG did not come back after rollback either.${SNAP:+ Restore from $SNAP manually;} check docker compose ps."
fi
