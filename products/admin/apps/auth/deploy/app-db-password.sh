#!/usr/bin/env bash
# Give a box from before the runtime login its ADMIN_DB_APP_PASSWORD, once (admin-deploy.yml, before
# the roll). The one key CI writes into .env, on Arctic's POSTGRES_PASSWORD precedent
# (arctic-deploy.yml): a random value, appended, never an existing line edited, because compose reads
# the last assignment. A set value is left alone. Losing it costs nothing: `migrate` sets whatever
# .env holds on admin_app every run, so a new value is just a new password. It is not APP_SECRET:
# nothing is wrapped under it, and the signing keyring does not depend on it.
#
#   ENV_FILE=/opt/codefox-auth/.env bash deploy/app-db-password.sh
set -euo pipefail
umask 077
ENV_FILE=${ENV_FILE:-$(dirname "$(dirname "$(readlink -f "$0")")")/.env}
KEY=ADMIN_DB_APP_PASSWORD
[ -f "$ENV_FILE" ] || { echo "::error::no .env at $ENV_FILE: copy .env.example to .env and fill it in" >&2; exit 1; }
[ -n "$(sed -n "s/^$KEY=//p" "$ENV_FILE" | tail -1 | tr -d '"'"'"' \r')" ] && exit 0
[ -z "$(tail -c 1 "$ENV_FILE")" ] || printf '\n' >> "$ENV_FILE"
printf '%s=%s\n' "$KEY" "$(openssl rand -hex 32)" >> "$ENV_FILE"
echo "generated $KEY in $ENV_FILE (the runtime login admin_app's)"
