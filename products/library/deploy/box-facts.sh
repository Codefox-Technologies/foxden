#!/usr/bin/env bash
# What the box looks like for Library, read without logging in, and, with GATE=yes, the refusal before
# a rollout. Cape's box-facts, with Library's facts.
#
# READ-ONLY. It stats, reads and asks; it writes nothing, starts nothing, pulls nothing and prunes
# nothing. library-deploy.yml streams it to the box over stdin on EVERY dispatch (rollout=false
# included, before /opt/library even exists), so the founder can look at the box from a workflow log.
# Run as root (`sudo -n bash`): /opt/library/.env, its backups, /etc/letsencrypt and root's rclone
# config are root's.
#
# Settings (environment):
#   INSTALL_DIR   /opt/library
#   DOMAIN        the host of BASE_URL in $INSTALL_DIR/.env
#   MIN_FREE_GB   8     free GB on docker's disk, with Library's images counted, below which a rollout
#                       is refused (Cape's floor: every product's updater refuses below 4 GB)
#   IMAGE_BYTES   1200000000   one Library app image, ESTIMATED until the first build is measured
#   RENDERER_IMAGE_BYTES  800000000   one renderer image (Chromium): MEASURED at
#                       786 MB unpacked on the drill's build
#   GATE          no    yes = exit 1 when a rollout must be refused
#
# Refused (GATE=yes), because a rollout would fail or do harm:
#   - no /opt/library or no .env in it: the install is made by hand, once (ops runbook, Library), so a
#     deploy can never invent one;
#   - the free margin on docker's disk, after two of each of Library's images (the release and its
#     rollback, of the app and of the renderer), below MIN_FREE_GB;
#   - DOMAIN not resolving to this box (or no DOMAIN, and no BASE_URL to read it from): TLS cannot be issued.
# Reported, never refused: TLS, the stack, the file store, backups and the drill, the off-box remotes,
# the monitor's schedule and destination.
set -uo pipefail

INSTALL_DIR=${INSTALL_DIR:-/opt/library}
DOMAIN=${DOMAIN:-}
MIN_FREE_GB=${MIN_FREE_GB:-8}
IMAGE_BYTES=${IMAGE_BYTES:-1200000000}
RENDERER_IMAGE_BYTES=${RENDERER_IMAGE_BYTES:-800000000}
GATE=${GATE:-no}

refusals=()
refuse() { refusals+=("$1"); echo "REFUSE  $1"; }
warn()   { echo "WARN    $1"; }
fact()   { printf '%-34s %s\n' "$1" "$2"; }
section() { printf '\n== %s\n' "$1"; }

ENV_FILE="$INSTALL_DIR/.env"
envval() { [ -r "$ENV_FILE" ] && sed -n "s/^$1=\(.*\)$/\1/p" "$ENV_FILE" | tail -1 | tr -d '"'"'"' \r'; }
gb() { awk -v b="$1" 'BEGIN { printf "%.1f", b / 1e9 }'; }
# The install's own facts, from its .env: the host BASE_URL names (unless DOMAIN was given), and the
# registry compose pulls from (LIBRARY_REGISTRY, compose's default when blank).
if [ -z "$DOMAIN" ]; then
  base=$(envval BASE_URL || true); base=${base#*://}; base=${base%%/*}; DOMAIN=${base%%:*}
fi
REGISTRY=$(envval LIBRARY_REGISTRY || true); REGISTRY=${REGISTRY:-ghcr.io/codefox-technologies/foxden-suite}

section "host"
fact "hostname" "$(hostname)"
fact "uptime / load" "$(uptime | sed 's/^ *//')"
free -m | sed 's/^/  /'

section "disk"
df -h / | sed 's/^/  /'
root_dir=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)
fact "docker data-root" "$root_dir"
free_b=$(df -B1 --output=avail "$root_dir" 2>/dev/null | tail -1 | tr -d ' ')
# Library's images already on disk count against what is still to land: per repository, the release
# and its rollback (which prune-images.sh keeps), each repository against its own size.
to_land=0
for pair in "codefox-library:$IMAGE_BYTES" "codefox-library-renderer:$RENDERER_IMAGE_BYTES"; do
  repo="$REGISTRY/${pair%%:*}"
  have_b=0
  mapfile -t ids < <(docker images --no-trunc --format '{{.ID}}' "$repo" 2>/dev/null | awk '!seen[$0]++' | head -2)
  for id in ${ids+"${ids[@]}"}; do have_b=$((have_b + $(docker image inspect -f '{{.Size}}' "$id" 2>/dev/null || echo 0))); done
  want_b=$((2 * ${pair##*:}))
  to_land=$((to_land + (want_b > have_b ? want_b - have_b : 0)))
  fact "${pair%%:*} images on disk" "${#ids[@]} ($(gb "$have_b") GB of the $(gb "$want_b") GB two of them take)"
  docker images "$repo" --format '  {{.Tag}}  {{.Size}}  {{.CreatedSince}}' 2>/dev/null | head -3
done
if [ -n "${free_b:-}" ]; then
  margin_b=$((free_b - to_land))
  fact "free on docker's disk" "$(gb "$free_b") GB"
  fact "free after Library's images" "$(gb "$margin_b") GB (still to land: $(gb "$to_land") GB; floor ${MIN_FREE_GB} GB)"
  if [ "$margin_b" -lt $((MIN_FREE_GB * 1000000000)) ]; then
    refuse "only $(gb "$margin_b") GB would be free on docker's disk with Library's images, two each of the app's and the renderer's (floor ${MIN_FREE_GB} GB): every product's updater refuses below 4 GB. Grow the disk, or set the repo var LIBRARY_MIN_FREE_GB lower, deliberately"
  fi
else
  refuse "could not read free space on $root_dir"
fi

section "the stack ($INSTALL_DIR)"
if [ -d "$INSTALL_DIR" ]; then fact "install dir" "present ($(stat -c '%U:%G %a' "$INSTALL_DIR"))"
else refuse "$INSTALL_DIR does not exist: make it, with its .env, by hand once"; fi
if [ -f "$ENV_FILE" ]; then
  fact ".env" "present ($(stat -c '%U:%G %a' "$ENV_FILE"))"
  fact "TAG" "$(envval TAG || true)"
  fact "COMPOSE_PROFILES" "$(envval COMPOSE_PROFILES || true)"
  fact "file store" "$( [ -n "$(envval LIBRARY_S3_BUCKET || true)" ] && echo "S3 bucket $(envval LIBRARY_S3_BUCKET)" || echo "the library-files volume")"
elif [ -d "$INSTALL_DIR" ]; then
  refuse "$ENV_FILE does not exist: copy .env.prod.example there and fill it in"
fi
port=$(envval LIBRARY_PORT || true); port=${port:-3480}
collab_port=$(envval LIBRARY_COLLAB_PORT || true); collab_port=${collab_port:-3481}
fact "/api/health" "$(curl -sS -m 5 "http://127.0.0.1:$port/api/health" 2>/dev/null | head -c 300 || true)"
fact "collab /health" "$(curl -sS -m 5 "http://127.0.0.1:$collab_port/health" 2>/dev/null | head -c 300 || true)"
fact "/api/ops/metrics alerts" "$(curl -sS -m 20 "http://127.0.0.1:$port/api/ops/metrics?format=text" 2>/dev/null | tr '\n' ';' | head -c 600 || true)"
if [ -f "$INSTALL_DIR/docker-compose.deploy.yml" ]; then
  (cd "$INSTALL_DIR" && docker compose -f docker-compose.deploy.yml ps --format '  {{.Service}}  {{.State}}  {{.Status}}  {{.Image}}' 2>/dev/null)
fi
files=$(docker volume inspect library_library-files --format '{{ .Mountpoint }}' 2>/dev/null || true)
[ -n "$files" ] && fact "library-files volume" "$(timeout 30 du -sh "$files" 2>/dev/null | cut -f1) at $files"

section "backups"
backups="$INSTALL_DIR/backups"
newest=$(find "$backups" -maxdepth 1 -name 'library-*.dump.gpg' -printf '%T@ %f\n' 2>/dev/null | sort -rn | head -1)
if [ -n "$newest" ]; then fact "newest dump" "${newest#* } ($(( ($(date +%s) - ${newest%%.*}) / 3600 )) h old)"
else fact "newest dump" "none yet"; fi
fact "last proof" "$(cat "$backups/last-proof" 2>/dev/null || echo none)"
fact "last restore drill" "$(cat "$backups/last-drill" 2>/dev/null || echo none)"
[ -d "$backups/files" ] && fact "copy of the file store" "$(timeout 30 du -sh "$backups/files" 2>/dev/null | cut -f1)"
pass=$(envval BACKUP_PASSPHRASE_FILE || true)
if [ -n "$pass" ] && [ -s "$pass" ]; then fact "backup passphrase file" "present"
else warn "BACKUP_PASSPHRASE_FILE is unset or empty: the nightly backup refuses to run (it never writes an unencrypted one)"; fi
if [ -f /etc/cron.d/library-backup ]; then sed 's/^/  /' /etc/cron.d/library-backup | grep -v '^  #'
else fact "/etc/cron.d/library-backup" "not installed yet (the first rollout installs it)"; fi
[ -n "$(envval MONITOR_ALERT_CMD || true)" ] || warn "MONITOR_ALERT_CMD is unset: deploy/monitor.sh tells nobody"

if [ -z "$DOMAIN" ]; then
  section "DNS and TLS"
  refuse "no DOMAIN, and no BASE_URL in $ENV_FILE to read it from: set BASE_URL to the install's https origin"
else
  section "DNS and TLS ($DOMAIN)"
  box_ips=$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | sort -u | tr '\n' ' ')
  dns_ips=$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')
  fact "box IPv4" "${box_ips:-unknown}"
  fact "$DOMAIN A" "${dns_ips:-does not resolve}"
  if [ -z "$dns_ips" ]; then
    refuse "$DOMAIN does not resolve: add the A record (DNS-only, to this box) before the first rollout"
  else
    for ip in $dns_ips; do
      case " $box_ips " in *" $ip "*) ;; *) refuse "$DOMAIN resolves to $ip, which is not this box: the A record must point here, DNS-only" ;; esac
    done
  fi
  if [ -d "/etc/letsencrypt/live/$DOMAIN" ]; then
    fact "certificate" "present, expires $(openssl x509 -enddate -noout -in "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" 2>/dev/null | cut -d= -f2)"
  else
    fact "certificate" "none yet: the first rollout issues it"
  fi
  claim=$(grep -lsE "^[[:space:]]*server_name[[:space:]][^;]*\b${DOMAIN//./\\.}\b" /etc/nginx/sites-enabled/* 2>/dev/null | tr '\n' ' ')
  fact "nginx vhost" "${claim:-none enabled}"
fi

section "off-box copies"
remotes=$(rclone listremotes 2>/dev/null | tr '\n' ' ')
fact "rclone remotes (root)" "${remotes:-none configured}"
for k in BACKUP_RCLONE_REMOTE LIBRARY_FILES_REMOTE; do
  v=$(envval "$k" || true)
  if [ -z "$v" ]; then warn "$k is unset: that copy stays on this box (backups still run locally; nothing fails)"
  else
    case " $remotes " in
      *" ${v%%:*}: "*) fact "$k" "$v (remote exists)" ;;
      *) warn "$k=$v names rclone remote '${v%%:*}:', which root's rclone config does not have" ;;
    esac
  fi
done

section "verdict"
if [ "${#refusals[@]}" -eq 0 ]; then
  echo "GATE ok: nothing here refuses a rollout"
  exit 0
fi
echo "GATE refuse: ${#refusals[@]} reason(s) above"
[ "$GATE" = yes ] && exit 1
exit 0
