#!/usr/bin/env bash
# Tier 2 rig: sign a puppet account into its own persistent profile volume.
#
#   ./rig/tier2-signin.sh rig-a
#
# Reads ~/.config/codefox-rig/<account>.env (mode 600, outside every git repo)
# and hands the credential to the container through `docker run -e NAME` — the
# VALUE comes from this shell's environment, so it never appears in argv (where
# `ps` would show it), never in the repo, and never in the logs. The session
# lands in the docker volume canary-rig-<account>-profile and is reused by
# every later rig run.
set -euo pipefail

ACCOUNT="${1:-rig-a}"
CRED_FILE="$HOME/.config/codefox-rig/${ACCOUNT}.env"
IMAGE="${RIG_IMAGE:-codefox-bot-canary:tier2}"
VOLUME="canary-rig-${ACCOUNT}-profile"
RIG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$RIG_DIR/out-tier2"

[ -f "$CRED_FILE" ] || { echo "missing credential file: $CRED_FILE" >&2; exit 1; }

# Parse, do NOT source. A password is arbitrary bytes: sourcing let a literal
# '<' in one become a shell redirect (real failure, 2026-07-31), and a '`' or
# '$(' would have EXECUTED. Split on the first '=' only, so '=' inside a value
# survives, then strip at most one layer of matching quotes. No eval anywhere.
UP="$(printf '%s' "$ACCOUNT" | tr 'a-z-' 'A-Z_')"
EMAIL_VAR="${UP}_EMAIL"; PASS_VAR="${UP}_PASSWORD"
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in ''|\#*) continue ;; *=*) : ;; *) continue ;; esac
  key="${line%%=*}"; val="${line#*=}"
  key="${key#"${key%%[![:space:]]*}"}"                 # trim leading whitespace
  case "$key" in *[!A-Za-z0-9_]*|'') continue ;; esac  # ignore non-key lines
  case "$val" in
    \"*\") val="${val#\"}"; val="${val%\"}" ;;
    \'*\') val="${val#\'}"; val="${val%\'}" ;;
  esac
  case "$key" in
    "$EMAIL_VAR"|RIG_ACCOUNT_EMAIL)    export RIG_ACCOUNT_EMAIL="$val" ;;
    "$PASS_VAR"|RIG_ACCOUNT_PASSWORD)  export RIG_ACCOUNT_PASSWORD="$val" ;;
  esac
done < "$CRED_FILE"
export RIG_ACCOUNT_LABEL="$ACCOUNT"
export RIG_ACCOUNT_PROFILE="/app/rig-account-profile"
[ -n "$RIG_ACCOUNT_EMAIL" ] && [ -n "$RIG_ACCOUNT_PASSWORD" ] \
  || { echo "credential file has no ${EMAIL_VAR}/${PASS_VAR}" >&2; exit 1; }

mkdir -p "$OUT_DIR"
docker volume create "$VOLUME" >/dev/null
echo "[signin] account=$RIG_ACCOUNT_EMAIL volume=$VOLUME image=$IMAGE"

# Bare -e: docker copies the value from OUR environment. Nothing sensitive in argv.
exec docker run --rm \
  --name "rig-signin-${ACCOUNT}" \
  --shm-size=1g \
  -v "$VOLUME:/app/rig-account-profile" \
  -v "$RIG_DIR:/app/rig:ro" \
  -v "$OUT_DIR:/app/rig-out" \
  -e RIG_ACCOUNT_EMAIL -e RIG_ACCOUNT_PASSWORD -e RIG_ACCOUNT_LABEL -e RIG_ACCOUNT_PROFILE \
  --entrypoint node_modules/.bin/tsx \
  "$IMAGE" /app/rig/tier2-signin.ts
