#!/bin/sh
# Apply the (idempotent) Postgres migration, then start the standalone Next
# server — as a non-root user. scripts/migrate.mjs exits non-zero (and so does
# this script, under set -e) when DATABASE_URL is unset or the migration or
# the one-time SQLite import fails: the container never serves on a database
# it could not prepare, and the updater's health gate rolls it back.
#
# Root is used for exactly one thing and then given up: taking ownership of
# /app/data. That directory is the `recall-data` named volume, which holds the
# SQLite file every pre-Postgres image wrote — owned by root on boxes that ran
# the oldest images. The first Postgres boot imports that file (read-only) and
# leaves it there as the rollback copy, and the previous image, if the updater
# rolls back to it, writes it again; a container that simply declared USER
# could do neither. So: chown, then drop, then never regain.
#
# APP_USER is set by the Dockerfile. If the entrypoint is already running
# unprivileged (someone set `user:` in compose, or a future image declares
# USER), the chown is skipped and the exec runs in place — dropping privileges
# is not the same as requiring them.
set -e

APP_USER="${APP_USER:-arctic}"

start() {
  echo "[entrypoint] applying database migration..."
  node scripts/migrate.mjs

  echo "[entrypoint] starting Next.js server..."
  exec node server.js
}

if [ "$(id -u)" = "0" ]; then
  chown -R "$APP_USER":"$APP_USER" /app/data 2>/dev/null || true
  echo "[entrypoint] dropping privileges to ${APP_USER}"
  # setpriv over su/gosu: it is in util-linux (already present), it execs
  # rather than forking a supervisor, and --clear-groups leaves no inherited
  # supplementary group behind.
  exec setpriv --reuid "$APP_USER" --regid "$APP_USER" --clear-groups "$0" "$@"
fi

start
