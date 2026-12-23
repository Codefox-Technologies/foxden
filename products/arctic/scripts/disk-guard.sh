#!/usr/bin/env bash
# Auto-lean safety-net for an Arctic box.
#
# The installer puts this in the deploy user's crontab (17 4 * * *) on every
# Arctic install: the shared fleet box, Acme's ring 1 and every single-tenant
# client box. The box updater deliberately never prunes; this is the box-side
# pruner. A full root disk silently breaks bot recording (ffmpeg can't write
# the MP4), so we act early.
#
# Runs DAILY via cron.
#   - every run:   image retention (see WHO PRUNES below); rotate our cron logs
#   - above 75%:   dangling images, build cache, retention at one tag per repo
#   - Sundays:     apt cache, journald vacuum
#
# WHO PRUNES, in order of preference:
#
#   1. /etc/cron.d/host-disk-guard exists — scripts/host-disk-guard.sh is
#      scheduled on this box and owns Docker pruning for every stack on it.
#      This guard prunes nothing, so there is one pruner, not two racing.
#      Keyed on the cron entry, not the script: arctic-deploy.yml installs
#      /usr/local/sbin/host-disk-guard.sh onto ring 1 without scheduling it.
#   2. /usr/local/sbin/prune-images.sh exists — run the fleet's reviewed
#      retention rule: keep every image a container references, the newest
#      IMAGE_KEEP tags per repository and the IMAGE_PROTECT bases.
#   3. Neither (a client box installed from install.sh or `foxden init`) — the
#      same rule, scoped to the repositories THIS compose project's containers
#      run. Nothing outside those repositories is ever considered, so `alpine`
#      (deploy/backup.sh `docker run`s it and no container references it) and
#      any other stack's images are out of reach by construction.
#
# NEVER `docker image prune -a`. It has no repository scope and ignores
# IMAGE_PROTECT: on a shared daemon it deletes images another stack pulled and
# has not yet rolled (#890), and on any box it deletes the alpine every backup
# needs. Nor `volume`, `container` or `system` prune: those are daemon-wide too,
# and a stopped container is still a rollback holder. scripts/check-disk-guard.sh
# executes this file against a fake docker and fails CI on any of them.
#
# NEVER touches meeting recordings — the bot-recordings volume is the ONLY copy
# of each meeting MP4 (served on demand via GET /recordings/:botId). Deleting one
# is permanent data loss, so recording retention is deliberately out of scope.
set -uo pipefail

THRESHOLD=75
# Overridable for the same reason host-disk-guard.sh's are: so the check can
# drive this file with a fake docker and fixture paths, no box and no daemon.
HOST_GUARD_CRON=${HOST_GUARD_CRON:-/etc/cron.d/host-disk-guard}
PRUNE=${PRUNE_IMAGES:-/usr/local/sbin/prune-images.sh}
# Logs live beside the install this copy belongs to. Derived from this
# script's own location ($INSTALL_DIR/scripts/disk-guard.sh) rather than
# hardcoded: the prod box lives at /opt/codefox-recall but the self-host
# installer stages /opt/recall (or --install-dir), and a hardcoded path
# means every appliance box logs into a directory that doesn't exist.
INSTALL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$INSTALL_DIR/cron-disk-guard.log"
MAXLOG=$((5 * 1024 * 1024))   # rotate cron logs past 5MB
TS() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
disk() { df --output=pcent / | tail -1 | tr -dc 0-9; }

# --- rotate the install's cron logs so no "cleaner" becomes the disk hog ------
# Glob, not a hardcoded list: covers this script's own log plus any other
# cron-*.log an operator's crontab drops beside it (e.g. a calendar-sync job).
for f in "$INSTALL_DIR"/cron-*.log; do
  if [ -f "$f" ] && [ "$(stat -c%s "$f" 2>/dev/null || echo 0)" -gt "$MAXLOG" ]; then
    mv -f "$f" "$f.1" 2>/dev/null || true   # keep one previous generation
  fi
done

# Mode 3: keep the newest $1 tags of each repository this compose project's
# containers run, and every image a container (running or stopped) references.
# The project is STACK_NAME, not the working directory: a container an older per-stack updater
# made before it ran compose at the host path carries /stack instead.
scoped_retention() {
  local keep=$1 project inuse repo n ref id
  project=$(sed -n 's/^STACK_NAME=//p' "$INSTALL_DIR/.env" 2>/dev/null | tail -1 | tr -d '"'"'")
  project=${project:-codefox-recall}
  inuse=$(docker ps -aq | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null | sort -u)
  # An empty survey protects nothing and deletes nothing — the loop below only
  # walks repositories it found — so a stack that is down is simply skipped.
  for repo in $(docker ps -a --filter "label=com.docker.compose.project=$project" \
                  --format '{{.Image}}' 2>/dev/null \
                | sed -E 's/@sha256:.*$//; s/(:[^:\/]*)$//' | grep -v '^sha256' | sort -u); do
    n=0
    while IFS=$'\t' read -r created ref id; do
      [ -n "$ref" ] || continue
      case "$ref" in *:'<none>') continue ;; esac
      n=$((n + 1))
      [ "$n" -le "$keep" ] && continue
      printf '%s\n' "$inuse" | grep -qxF "$id" && continue
      docker rmi "$ref" >/dev/null 2>&1 && echo "$(TS) DELETED $ref" || echo "$(TS) skip $ref (still referenced)"
    done < <(docker images --no-trunc "$repo" --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}\t{{.ID}}' | sort -r)
    : "$created"
  done
}

retention() { # retention <keep>
  if [ -x "$PRUNE" ]; then
    IMAGE_KEEP=$1 "$PRUNE" --apply 2>&1 | grep -E '^(DELETED|note|root disk)' | sed "s/^/$(TS) /" || true
  else
    scoped_retention "$1"
  fi
}

USE=$(disk)
echo "$(TS) start root=${USE}%" >> "$LOG"

if [ -f "$HOST_GUARD_CRON" ]; then
  echo "$(TS) $HOST_GUARD_CRON is scheduled — host-disk-guard.sh owns image pruning here; not pruning" >> "$LOG"
else
  [ -x "$PRUNE" ] || echo "$(TS) no $PRUNE — retention scoped to this stack's own repositories" >> "$LOG"
  # Every day, not only when the disk is high: a threshold-gated prune fires
  # when every image left is in use and reclaims nothing.
  retention 2 >> "$LOG" 2>&1

  if [ "$USE" -ge "$THRESHOLD" ]; then
    echo "$(TS) WARN root ${USE}% >= ${THRESHOLD}% - dangling images, build cache, retention at one tag" >> "$LOG"
    docker image prune -f     >> "$LOG" 2>&1 || true
    docker builder prune -af  >> "$LOG" 2>&1 || true
    # Gives up the rollback target, which is what an emergency is for; the
    # updater's rollback re-pulls it (pull_policy: always).
    retention 1 >> "$LOG" 2>&1
    echo "$(TS) INFO after threshold prune: $(disk)%" >> "$LOG"
  fi
fi

# --- weekly (Sunday): host hygiene outside Docker -----------------------------
if [ "$(date -u +%u)" = "7" ]; then
  echo "$(TS) weekly clean" >> "$LOG"
  sudo apt-get clean            >> "$LOG" 2>&1 || true
  sudo apt-get autoremove -y    >> "$LOG" 2>&1 || true
  sudo journalctl --vacuum-size=200M >> "$LOG" 2>&1 || true
fi

echo "$(TS) done root=$(disk)%" >> "$LOG"
