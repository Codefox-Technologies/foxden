#!/usr/bin/env bash
# Give a box from before the runtime login its LIBRARY_DB_APP_PASSWORD, once (library-deploy.yml,
# before preflight). The one key CI writes into .env, on Arctic's POSTGRES_PASSWORD precedent
# (arctic-deploy.yml): a random value, appended, never an existing line edited, because compose and
# preflight read the last assignment. A set value is left alone. Losing it costs nothing: `migrate`
# sets whatever .env holds on library_app every run, so a new value is just a new password.
#
#   ENV_FILE=/opt/library/.env bash deploy/app-db-password.sh
set -euo pipefail
umask 077
ENV_FILE=${ENV_FILE:-$(dirname "$(dirname "$(readlink -f "$0")")")/.env}
KEY=LIBRARY_DB_APP_PASSWORD
# No .env at all is preflight's to refuse, with its own instruction.
[ -f "$ENV_FILE" ] || exit 0
[ -n "$(sed -n "s/^$KEY=//p" "$ENV_FILE" | tail -1 | tr -d '"'"'"' \r')" ] && exit 0
[ -z "$(tail -c 1 "$ENV_FILE")" ] || printf '\n' >> "$ENV_FILE"
printf '%s=%s\n' "$KEY" "$(openssl rand -hex 32)" >> "$ENV_FILE"
echo "generated $KEY in $ENV_FILE (the runtime login library_app's)"
