#!/usr/bin/env bash
# Pre-rollout configuration gate for an Arctic box.
#
# Runs from the deploy workflow BEFORE `docker compose up -d`. Two boxes running
# the same image drift in exactly one place — the hand-created `.env` that
# compose reads — and the old workflow only *warned* about two backup vars, and
# only after the new image was already serving. This fails the rollout instead,
# while the previous image is still up.
#
# Checks the deployment's OWN contract, not a fixed list: a managed box must
# have SSO (nothing else guards it), and its AI keys must match how its AI
# runs (through Codefox Admin, or on its own complete key-and-models setup).
#
# Usage (from the install dir):  deploy/preflight.sh
#   ENV_FILE=/path/to/.env  overrides the default of ./.env
set -euo pipefail

ENV_FILE=${ENV_FILE:-$(dirname "$(dirname "$(readlink -f "$0")")")/.env}
[ -f "$ENV_FILE" ] || { echo "preflight: no .env at $ENV_FILE — nothing to roll into"; exit 1; }

fail=0
# Read a KEY=value from the env file. Only a non-empty value counts as set: the
# shipped .env.example lists every key blank, so "present" would pass a template.
val() { sed -n "s/^$1=\(.*\)$/\1/p" "$ENV_FILE" | tail -1 | tr -d '"'"'"' \r'; }
have() { [ -n "$(val "$1")" ]; }
need() {
  have "$1" || { echo "::error::$1 is unset in $ENV_FILE — $2"; fail=1; }
}
warn() {
  have "$1" || echo "::warning::$1 is unset in $ENV_FILE — $2"
}

need AUTH_SECRET       "sessions, calendar-token and transcript encryption key off it"
need BOT_SERVICE_SECRET "bot dispatch and webhook callbacks would be unsigned"
# docker-compose.yml builds DATABASE_URL from it and refuses to render without
# it — every compose command on the box, not just this rollout. arctic-deploy
# generates one before this runs; a box set up by hand needs `openssl rand -hex 32`.
need POSTGRES_PASSWORD "the db service's password; compose will not start the stack without it"
# DATABASE_URL, DATABASE_PATH and PUBLIC_BASE_URL are pinned in docker-compose.yml, not .env.

# A managed deployment has no nginx Basic-Auth in front of it, so SSO is the
# only gate. lib/deployment.ts fails these requests closed at runtime; catching
# it here means the operator finds out before the rollout, not from a sign-in
# wall nobody can get past. `selfhost` legitimately runs without SSO.
deployment=$(val ARCTIC_DEPLOYMENT)
[ -n "$deployment" ] || { [ -n "$(val CODEFOX_AUTH_ORIGIN)" ] && deployment=managed || deployment=selfhost; }
# A WARNING, not an error, since Settings → Install can now hold the OIDC
# client and this script only sees the .env file. The gate itself has not
# moved: lib/deployment.ts still fails every request closed at runtime and
# collectConfigIssues still refuses to boot under CONFIG_STRICT=error, both
# with the database in hand. Blocking a rollout here on a box that is
# correctly configured through the UI would be a false alarm that stops a
# hotfix.
microsoft_signin=
{ have AUTH_MICROSOFT_ID || have ENTRA_CLIENT_ID; } && { have AUTH_MICROSOFT_SECRET || have ENTRA_CLIENT_SECRET; } && microsoft_signin=1
if [ "$deployment" = "managed" ] && ! have AUTH_GOOGLE_ID && [ -z "$microsoft_signin" ] && ! have AUTH_OIDC_ID && ! have AUTH_AUTH0_ID; then
  echo "::warning::ARCTIC_DEPLOYMENT=managed and no SSO provider in $ENV_FILE — fine if one is set in Settings → Install, but if not, this box refuses every request"
fi

# AI (lib/ai-core.ts over @codefox/shared/ai). AI goes only through Codefox
# Admin's gateway (the access feed's pair), or it is off: this server holds no
# vendor key and names no model. A retired AI key left here is read by
# nothing, so it is named rather than left looking like it does something.
for key in AI_PROVIDER AI_API_KEY AI_BASE_URL ANTHROPIC_API_KEY ANTHROPIC_MODEL AI_MODEL_FAST AI_MODEL_BEST AI_MODEL_REALTIME; do
  if have "$key"; then
    echo "::warning::$key is set in $ENV_FILE but no longer read: AI goes only through Codefox Admin's gateway; remove the line"
  fi
done

# Durability. Warnings, not errors: a box that has never had backups configured
# must still be able to take a hotfix. But say it every time, because an
# unencrypted local-only backup looks exactly like a working one.
warn BACKUP_PASSPHRASE_FILE "backups run UNENCRYPTED and never leave the box"
warn BACKUP_RCLONE_REMOTE   "no off-site copy — a lost box is a lost database"

# Monitoring. Same reasoning as the backup warnings: a box nobody is watching
# looks exactly like a healthy one until a person opens the app and finds a
# meeting that never got a notetaker.
warn BACKUP_ALERT_CMD      "a failed backup pages nobody"
warn MONITOR_ALERT_CMD     "deploy/monitor.sh has nowhere to report — a crashed bot or a lost database is invisible until someone notices"
warn MONITOR_HEARTBEAT_CMD "no dead-man's switch — a box that stops checking in entirely looks the same as a healthy one"

[ "$fail" -eq 0 ] || { echo "preflight: refusing to roll — fix the errors above in $ENV_FILE"; exit 1; }
echo "preflight: $ENV_FILE looks complete for a '$deployment' deployment"
