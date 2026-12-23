#!/usr/bin/env bash
# Arctic — one-command self-host installer for a fresh Ubuntu VPS (22.04+/24.04+/26.04+).
#
# Takes a fresh box from `apt install docker` to a live https://your-domain.
# TLS, Basic-Auth, and the reverse proxy all run IN the compose stack (Caddy,
# the `tls` profile) — nothing web-facing is installed on the host. Idempotent:
# safe to re-run to update staged files or rotate secrets.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/Codefox-Technologies/foxden/main/products/arctic/scripts/install.sh | sudo bash
# or, from a checkout (it asks sudo for root itself when it needs it):
#   bash scripts/install.sh
#
# Prompts for:
#   - Public domain (e.g. meet.example.com — DNS must already point at this box)
#   - Admin email for Let's Encrypt renewal notices
#   - Anthropic API key (optional — leave blank to run without AI note write-up)
#   - Registry username + pull token (optional: the public images need none;
#     only a private mirror set in RECALL_REGISTRY does)
#   - Basic-Auth username + password (the interim gate before per-user login)
#
# Generates fresh secrets for BOT_SERVICE_SECRET, AUTH_SECRET,
# ARCTIC_UPDATER_SECRET, POSTGRES_PASSWORD. Anything already in
# /opt/recall/.env is preserved unless --force is passed.
#
# Not for: non-Ubuntu boxes, multi-server topologies, or a box whose TLS is
# terminated elsewhere. Those are all supported by the same docker-compose.yml
# — leave COMPOSE_PROFILES unset and front the stack with your own edge — but
# need bespoke setup.

set -euo pipefail

# ---------------------------------------------------------------------------
# Config — the operator sees the prompts; everything else is derived.
# ---------------------------------------------------------------------------
INSTALL_DIR="${INSTALL_DIR:-/opt/recall}"
# One canonical compose file (docker-compose.yml, named explicitly so a stray
# override file can never join the stack); the optional edge (caddy) rides a
# compose profile that this installer turns on via COMPOSE_PROFILES in the
# .env, and passes explicitly on its own bring-up as belt-and-braces. Updates
# are the box updater's, which `foxden` installs; this script does not.
# Where the staged files are fetched from: the public repository, whose compose
# file names the public images (FL-40; the repository's name must equal
# tools/foxden/src/public-release.json, which
# tests/unit/public-release.test.ts in tools/foxden checks). Override REPO_RAW to
# install from a fork or a mirror (e.g. an air-gapped/internal copy).
REPO_RAW="${REPO_RAW:-https://raw.githubusercontent.com/Codefox-Technologies/foxden/main/products/arctic}"
FORCE_REGEN_ENV=0

for arg in "$@"; do
  case "$arg" in
    --force) FORCE_REGEN_ENV=1 ;;
    --install-dir=*) INSTALL_DIR="${arg#*=}" ;;
    -h|--help)
      sed -n '2,/^set -/p' "$0" | sed 's/^# \{0,1\}//' | head -n -1
      exit 0 ;;
    *) echo "unknown arg: $arg (try --help)" >&2; exit 2 ;;
  esac
done

# ---------------------------------------------------------------------------
# Preflight — root, OS, terminal, ports.
# ---------------------------------------------------------------------------
# Not root: ask for it here rather than sending the operator off to become root. Run from a file, the script
# re-runs itself through sudo (which prompts for the password only if it needs one); piped, there is no file to
# re-run, so the one-liner itself carries the sudo.
if [[ $EUID -ne 0 ]]; then
  if [[ -f "$0" ]] && command -v sudo >/dev/null; then
    echo "Installing Arctic writes $INSTALL_DIR and runs docker, which needs root; asking sudo for it." >&2
    exec sudo -- bash "$0" "$@"
  fi
  echo "this installer needs root: pipe it to sudo bash, as in the header (curl -fsSL <url> | sudo bash)" >&2
  exit 1
fi
command -v apt-get >/dev/null || { echo "this installer targets Debian/Ubuntu (apt-based)" >&2; exit 1; }

# Under the documented `curl ... | sudo bash`, stdin IS the script — every
# `read` below would consume script text as its answer instead of the
# operator's. Re-attach stdin to the terminal before the first prompt, and
# refuse to run truly headless rather than half-prompt.
if [[ ! -t 0 ]]; then
  if [[ -r /dev/tty ]]; then
    exec </dev/tty
  else
    echo "error: this installer prompts for its configuration, but there is no" >&2
    echo "terminal to read the answers from. Run it from an interactive shell," >&2
    echo "or download it first: curl -fsSLO <url>; bash install.sh" >&2
    exit 1
  fi
fi

# Hard failure, not a warning: Caddy binds :80 AND :443 itself, so anything
# already on them (a host nginx from an earlier install, another site) makes
# the stack unable to start. This installer is for a fresh box, or one whose
# web server has been stopped and disabled first. A box that must keep its own
# edge should skip the installer and run the stack with COMPOSE_PROFILES unset
# (the "one file, by hand" path).
if ss -tln '( sport = :80 or sport = :443 )' 2>/dev/null | grep -q LISTEN; then
  # A re-run on a box this installer already set up trips this check on the
  # stack's OWN Caddy — that is the idempotent path the header promises, not
  # a conflict. The installer pins STACK_NAME=codefox-recall, so the edge
  # container is codefox-recall-caddy-1.
  if command -v docker >/dev/null \
    && docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^codefox-recall-caddy'; then
    echo "note: :80/:443 are held by this install's own Caddy — continuing (re-run)."
  else
    echo "error: something is already listening on :80 or :443." >&2
    echo "Arctic's in-stack TLS (Caddy) needs both ports. Stop and disable the" >&2
    echo "existing web server first, then run this installer again." >&2
    exit 1
  fi
fi

# ---------------------------------------------------------------------------
# Prompts — collect everything up front so the operator can walk away.
# ---------------------------------------------------------------------------
prompt() {
  local var="$1" label="$2" default="${3:-}"
  local value
  if [[ -n "$default" ]]; then
    read -rp "$label [$default]: " value
    value="${value:-$default}"
  else
    read -rp "$label: " value
  fi
  printf -v "$var" '%s' "$value"
}

echo
echo "== Arctic self-host installer =="
echo "Everything Arctic needs runs in Docker on this box: web app, database, meeting bots, transcription, TLS."
echo "AI note write-up (optional) runs through Codefox Admin once this box is connected to it."
echo
prompt DOMAIN "Public domain (DNS A record must already point at this VPS)"
prompt ADMIN_EMAIL "Admin email (Let's Encrypt renewal + Arctic admin)"
echo
echo "Arctic's images are public and pull with no credential. Leave the next two"
echo "blank unless you pull from a private mirror of your own (RECALL_REGISTRY)."
read -rp "Registry username (blank for none): " REGISTRY_USERNAME
REGISTRY_TOKEN=""
if [[ -n "$REGISTRY_USERNAME" ]]; then
  read -rsp "Registry pull token: " REGISTRY_TOKEN; echo
fi
prompt BASIC_AUTH_USER "Basic-Auth username for the interim gate" "arctic"
while :; do
  read -rsp "Basic-Auth password: " BASIC_AUTH_PASS; echo
  read -rsp "Confirm: " BASIC_AUTH_PASS2; echo
  [[ "$BASIC_AUTH_PASS" == "$BASIC_AUTH_PASS2" && -n "$BASIC_AUTH_PASS" ]] && break
  echo "passwords didn't match (or empty) — try again"
done

[[ "$DOMAIN" == *.* ]] || { echo "domain looks wrong: $DOMAIN" >&2; exit 1; }
[[ "$ADMIN_EMAIL" == *@* ]] || { echo "email looks wrong: $ADMIN_EMAIL" >&2; exit 1; }

# ---------------------------------------------------------------------------
# Packages — Docker (Compose plugin) + the few host basics. No nginx, no
# certbot, no htpasswd: the edge lives in the stack now.
# ---------------------------------------------------------------------------
echo
echo "== Installing OS packages =="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg lsb-release ufw openssl

# Docker (with the compose plugin) — install if missing.
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --batch --yes --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(lsb_release -cs) stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y --no-install-recommends \
    docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

# ---------------------------------------------------------------------------
# Keep-lean, part 1: Docker container-log rotation.
# The json-file driver defaults to UNBOUNDED log files — a chatty bot-service
# will fill the disk on its own. Cap each container to 3×10MB. (Applies to
# containers created after this; the first `up -d` below picks it up.)
# ---------------------------------------------------------------------------
if [[ ! -f /etc/docker/daemon.json ]]; then
  mkdir -p /etc/docker
  cat > /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
EOF
  systemctl reload docker 2>/dev/null || systemctl restart docker
fi

# Cap journald too (defaults can creep to 4GB+ on a busy box).
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=200M\n' > /etc/systemd/journald.conf.d/00-size-cap.conf
systemctl restart systemd-journald 2>/dev/null || true

# ---------------------------------------------------------------------------
# Firewall — SSH + web. Ubuntu default is deny-inbound.
# ---------------------------------------------------------------------------
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

# ---------------------------------------------------------------------------
# Repo staging — the compose file, the Caddyfile, the env template.
# From a checkout we just copy; otherwise we fetch the raw files from GitHub.
# ---------------------------------------------------------------------------
echo
echo "== Staging the stack into $INSTALL_DIR =="
mkdir -p "$INSTALL_DIR" "$INSTALL_DIR/infra/caddy"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

fetch() {
  local src="$1" dst="$2"
  if [[ -f "$REPO_ROOT/$src" ]]; then
    cp "$REPO_ROOT/$src" "$dst"
  else
    curl -fsSL "$REPO_RAW/$src" -o "$dst"
  fi
}

fetch docker-compose.yml        "$INSTALL_DIR/docker-compose.yml"
fetch .env.prod.example         "$INSTALL_DIR/.env.prod.example"
fetch infra/caddy/Caddyfile     "$INSTALL_DIR/infra/caddy/Caddyfile"
# The pre-consolidation three-file set (and the host-nginx template), if a
# previous run staged them. Left on disk, a muscle-memory
# `-f docker-compose.deploy.yml ...` would operate a phantom stack sharing
# this project name.
rm -f "$INSTALL_DIR/docker-compose.deploy.yml" "$INSTALL_DIR/docker-compose.stt.yml" \
  "$INSTALL_DIR/docker-compose.scale.yml" "$INSTALL_DIR/recall.conf.template"

# ---------------------------------------------------------------------------
# Keep-lean, part 2: the daily disk-guard (image retention + weekly clean).
# Catches cruft between updates and long no-update gaps. Never touches meeting
# recordings (the only copy lives in the bot-recordings volume). The updater
# updater deliberately never prunes. On a box where scripts/host-disk-guard.sh
# is scheduled the guard defers to it; otherwise it runs the fleet's retention
# rule, scoped to this stack when /usr/local/sbin/prune-images.sh is absent —
# never an unscoped `docker image prune -a`. See scripts/disk-guard.sh.
# ---------------------------------------------------------------------------
mkdir -p "$INSTALL_DIR/scripts"
fetch scripts/disk-guard.sh "$INSTALL_DIR/scripts/disk-guard.sh"
chmod +x "$INSTALL_DIR/scripts/disk-guard.sh"
GUARD_CRON="17 4 * * * $INSTALL_DIR/scripts/disk-guard.sh"
if ! crontab -l 2>/dev/null | grep -qF "disk-guard.sh"; then
  { crontab -l 2>/dev/null; echo "# Arctic disk safety-net — prune Docker cruft before the root disk fills."; echo "$GUARD_CRON"; } | crontab -
fi

# ---------------------------------------------------------------------------
# Basic-Auth hash — bcrypt via the caddy image, so the host needs no
# apache2-utils. Compose interpolates ${...} inside env_file contents (verified
# on Compose v5), so every $ in the bcrypt hash must be doubled to $$ or the
# hash is silently truncated — a container that starts healthy and rejects
# every password. The doubling below is what makes the value land in the
# container byte-identical. The password itself is never echoed and never
# written anywhere; env_file (not an `environment:` block) also keeps the hash
# out of `docker inspect`. Piped over stdin, not --plaintext: an argv value
# is readable in `ps`/procfs by any local user for as long as the container
# runs; `caddy hash-password` reads stdin when it isn't a terminal.
# ---------------------------------------------------------------------------
BASIC_AUTH_HASH="$(printf '%s' "$BASIC_AUTH_PASS" | docker run --rm -i caddy:2-alpine caddy hash-password)"
BASIC_AUTH_HASH="${BASIC_AUTH_HASH//\$/\$\$}"

# ---------------------------------------------------------------------------
# .env — first run generates fresh secrets; re-run preserves them unless --force.
# ---------------------------------------------------------------------------
ENV_FILE="$INSTALL_DIR/.env"
seed_kv() {
  # Set KEY=VALUE in $ENV_FILE: replace the line if the key exists (even blank
  # in the example), append if it doesn't. sed with # as the delimiter is safe
  # for bcrypt's ./$ alphabet.
  local key="$1" value="$2"
  if grep -q "^${key}=" "$ENV_FILE"; then
    sed -i "s#^${key}=.*#${key}=${value}#" "$ENV_FILE"
  else
    echo "${key}=${value}" >> "$ENV_FILE"
  fi
}

if [[ -f "$ENV_FILE" && $FORCE_REGEN_ENV -ne 1 ]]; then
  echo "== Existing .env found at $ENV_FILE — keeping (pass --force to overwrite) =="
  # Overwrite the values that came from this run's prompts; keep the secrets.
  seed_kv APP_URL "https://$DOMAIN"
  seed_kv ADMIN_EMAILS "$ADMIN_EMAIL"
  # Pre-consolidation .envs predate these; append-or-update so a re-run
  # upgrades an old install to the appliance layout without touching its
  # secrets. STACK_NAME must match what the running stack was created as,
  # which the compose default has always pinned.
  seed_kv STACK_NAME "codefox-recall"
  seed_kv COMPOSE_PROFILES "tls"
  seed_kv ARCTIC_DOMAIN "$DOMAIN"
  seed_kv ARCTIC_ACME_EMAIL "$ADMIN_EMAIL"
  seed_kv ARCTIC_BASIC_AUTH_USER "$BASIC_AUTH_USER"
  seed_kv ARCTIC_BASIC_AUTH_HASH "$BASIC_AUTH_HASH"
  seed_kv RECALL_REGISTRY_USERNAME "$REGISTRY_USERNAME"
  seed_kv RECALL_REGISTRY_TOKEN "$REGISTRY_TOKEN"
  grep -q '^ARCTIC_UPDATER_SECRET=..*' "$ENV_FILE" || seed_kv ARCTIC_UPDATER_SECRET "$(openssl rand -hex 32)"
  # A .env from before the Postgres build has none; one that has it keeps it
  # (Postgres read it when the volume was created, and only then).
  grep -q '^POSTGRES_PASSWORD=..*' "$ENV_FILE" || seed_kv POSTGRES_PASSWORD "$(openssl rand -hex 32)"
  # First-run is closed in production without it (the first admin is made from
  # /signin?setup=<token>); an older .env gains one here and an existing one is
  # kept. A box that already has its admin never asks for it.
  grep -q '^ARCTIC_SETUP_TOKEN=..*' "$ENV_FILE" || seed_kv ARCTIC_SETUP_TOKEN "$(openssl rand -hex 32)"
  # No ARCTIC_UPDATER_URL to seed: docker-compose.yml sets it on the app
  # service as a literal (http://updater:9010/cgi-bin), so a pre-consolidation
  # .env without one still reaches the box updater. This script does not
  # install that updater: `foxden` does (one container per box).
else
  echo "== Generating fresh .env with new secrets =="
  # Start from the example and substitute values in place — preserves the
  # comments so operators can see what every var does when they read it later.
  cp "$INSTALL_DIR/.env.prod.example" "$ENV_FILE"
  seed_kv BOT_SERVICE_SECRET "$(openssl rand -hex 32)"
  seed_kv AUTH_SECRET "$(openssl rand -hex 32)"
  seed_kv ARCTIC_UPDATER_SECRET "$(openssl rand -hex 32)"
  seed_kv POSTGRES_PASSWORD "$(openssl rand -hex 32)"
  seed_kv ARCTIC_SETUP_TOKEN "$(openssl rand -hex 32)"
  seed_kv APP_URL "https://$DOMAIN"
  seed_kv ADMIN_EMAILS "$ADMIN_EMAIL"
  seed_kv STACK_NAME "codefox-recall"
  seed_kv COMPOSE_PROFILES "tls"
  seed_kv ARCTIC_DOMAIN "$DOMAIN"
  seed_kv ARCTIC_ACME_EMAIL "$ADMIN_EMAIL"
  seed_kv ARCTIC_BASIC_AUTH_USER "$BASIC_AUTH_USER"
  seed_kv ARCTIC_BASIC_AUTH_HASH "$BASIC_AUTH_HASH"
  seed_kv RECALL_REGISTRY_USERNAME "$REGISTRY_USERNAME"
  seed_kv RECALL_REGISTRY_TOKEN "$REGISTRY_TOKEN"
fi
chmod 600 "$ENV_FILE"

# ---------------------------------------------------------------------------
# Bring up the stack. Caddy answers :80/:443 and gets its own Let's Encrypt
# cert automatically — no certbot, no bootstrap stub, no config swap. The
# explicit --profile flags are belt-and-braces beside COMPOSE_PROFILES in the
# .env (Compose v2.20+ reads it from there).
# ---------------------------------------------------------------------------
# The public images pull anonymously. Only when a pull pair was given (a
# private mirror) sign in before the pull, so a refused credential fails here,
# where the message can name it, rather than as a bare "denied" from compose.
if [[ -n "$REGISTRY_TOKEN" ]]; then
  echo
  echo "== Signing in to the image registry =="
  if ! printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io -u "$REGISTRY_USERNAME" --password-stdin; then
    echo "error: the registry rejected those credentials." >&2
    echo "The token needs the read:packages scope on the registry you mirror to." >&2
    exit 1
  fi
fi

echo
echo "== Pulling images and starting the stack =="
cd "$INSTALL_DIR"
docker compose -f docker-compose.yml --profile tls pull
docker compose -f docker-compose.yml --profile tls up -d --remove-orphans

# ---------------------------------------------------------------------------
# Success — tell the operator what to do next.
# ---------------------------------------------------------------------------
# The first admin is created from a link only this box's operator holds. This is
# the one place the token is printed (to the operator's terminal, never a log or
# a file); it is also ARCTIC_SETUP_TOKEN in $ENV_FILE. Read back from the file so a
# re-run shows the token the app actually has.
SETUP_TOKEN="$(sed -n 's/^ARCTIC_SETUP_TOKEN=//p' "$ENV_FILE" | head -n1)"
cat <<EOF

== Arctic is up ==

  URL:        https://$DOMAIN  (the first load may take ~30s while Caddy
              obtains the Let's Encrypt certificate)
  Basic-Auth: $BASIC_AUTH_USER / (the password you just set)
  Compose:    cd $INSTALL_DIR && docker compose -f docker-compose.yml ps

Next steps:

  1. Create the admin account (a box with no account yet; skip if you already
     have one). Open this link, past the Basic-Auth prompt, and keep it private:
       https://$DOMAIN/signin?setup=$SETUP_TOKEN
     Until it is used, nobody else can create the first admin.
     Then sign in with that account.
  2. Go to Settings → Connect bot account. A live Chromium opens over noVNC
     at https://$DOMAIN/bot-connect/ — sign a dedicated Google Workspace
     account in so the bot can join Meets without waiting-room admittance.
  3. Send the bot to a real meeting link from the home screen.
  4. Settings → Updates shows the version this box runs — and can move it:
     one click pulls the new release, snapshots the database, restarts, and
     rolls itself back if the new version doesn't come up healthy.

Secrets are in $ENV_FILE (mode 0600) — back it up somewhere safe. The database
is Postgres in the stack's db service (volume codefox-recall_arctic-pg); back it
up with deploy/backup.sh, not a copy of the volume.

EOF
