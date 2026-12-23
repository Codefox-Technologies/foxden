#!/bin/sh
# Run the container's command as the `culpeo` user, never as root.
#
# Root is used for exactly one thing and then given up: taking ownership of
# the storage volume (STORAGE_DIR, /data in every compose file). Until Dec 2026
# Culpeo's image ran as root, so the `culpeo-data` volume on every box that ran
# it is owned by root; a container that simply declared USER could not write
# there. So: hand the files that are not culpeo's to culpeo, then drop, then
# never regain. Only those files are touched, so after the first boot this is
# a walk of the volume and no writes, and a boot interrupted halfway finishes
# the job on the next one.
#
# The command is whatever compose or the CMD says (the migration one-shot, the
# server, the AI worker, a demo's seed script); this only decides who runs it.
# If the container already runs unprivileged (someone set `user:` in compose),
# nothing is changed and the command runs in place.
set -e

APP_USER=culpeo

if [ "$(id -u)" = "0" ]; then
  data="${STORAGE_DIR:-/data}"
  if [ -d "$data" ]; then
    find "$data" ! -user "$APP_USER" -exec chown -h "$APP_USER:$APP_USER" {} +
  fi
  # npm writes its logs under $HOME, which is still root's here.
  export HOME="/home/$APP_USER"
  # setpriv, as Arctic's entrypoint does: it execs rather than forking a
  # supervisor, and --clear-groups leaves no inherited supplementary group.
  exec setpriv --reuid "$APP_USER" --regid "$APP_USER" --clear-groups -- "$@"
fi

exec "$@"
