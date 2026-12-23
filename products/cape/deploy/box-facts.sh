#!/usr/bin/env bash
# What the box looks like for Cape, read without logging in (plan 08 P6
# `box-facts`), and — with GATE=yes — the refusal before a rollout.
#
# READ-ONLY. It stats, reads and asks; it writes nothing, starts nothing, pulls
# nothing and prunes nothing. cape-deploy.yml streams it to the box over stdin
# on EVERY dispatch (rollout=false included, before /opt/cape even exists), so
# the founder can look at the box from a workflow log. Run as root (`sudo -n
# bash -s`): /opt/cape/.env, /etc/letsencrypt and root's rclone config are
# root's.
#
# Settings (environment):
#   INSTALL_DIR   /opt/cape
#   DOMAIN        calls.codefox.ai
#   MIN_FREE_GB   8     free GB on docker's disk, with Cape's images counted,
#                       below which a rollout is refused (plan 08 §6, review
#                       plan change 12: "under ~8 GB, the founder decides")
#   IMAGE_BYTES   977042695   one Cape image, measured (plan 08 §6, review I5)
#   GATE          no    yes = exit 1 when a rollout must be refused
#
# Refused (GATE=yes), because a rollout would fail or do harm:
#   - CAPE_DATA_DIR unset, not on a mounted volume (it is on the root disk;
#     a warning instead where a running container mounts /data/cape, i.e.
#     Cape is served from the suite and records there),
#     missing its `.cape-volume` sentinel, or not owned by uid 10420: the
#     engine refuses to start (storage_volume_not_mounted), or recordings fill
#     the 38 GB root disk that six other stacks share;
#   - the free margin on docker's disk, after Cape's two images, below
#     MIN_FREE_GB: every product's updater refuses below 4 GB, so Cape's images
#     eating the margin fails OTHER products' deploys;
#   - DOMAIN not resolving to this box (or resolving through a proxy): TLS
#     cannot be issued, and no carrier can reach the webhooks.
# Reported, never refused: TLS, the R2 remotes, the fstab/systemd guards, the
# running stack. Backups degrade to warnings while R2 does not exist yet.
set -uo pipefail

INSTALL_DIR=${INSTALL_DIR:-/opt/cape}
DOMAIN=${DOMAIN:-calls.codefox.ai}
MIN_FREE_GB=${MIN_FREE_GB:-8}
IMAGE_BYTES=${IMAGE_BYTES:-977042695}
GATE=${GATE:-no}
CAPE_REPO=ghcr.io/codefox-technologies/foxden-suite/codefox-cape
CAPE_UID=10420

refusals=()
refuse() { refusals+=("$1"); echo "REFUSE  $1"; }
warn()   { echo "WARN    $1"; }
fact()   { printf '%-34s %s\n' "$1" "$2"; }
section() { printf '\n== %s\n' "$1"; }

ENV_FILE="$INSTALL_DIR/.env"
envval() { [ -r "$ENV_FILE" ] && sed -n "s/^$1=\(.*\)$/\1/p" "$ENV_FILE" | tail -1 | tr -d '"'"'"' \r'; }
gb() { awk -v b="$1" 'BEGIN { printf "%.1f", b / 1e9 }'; }

section "host"
fact "hostname" "$(hostname)"
fact "uptime / load" "$(uptime | sed 's/^ *//')"
free -m | sed 's/^/  /'

section "disk"
df -h / | sed 's/^/  /'
root_dir=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)
fact "docker data-root" "$root_dir"
free_b=$(df -B1 --output=avail "$root_dir" 2>/dev/null | tail -1 | tr -d ' ')
docker system df 2>/dev/null | sed 's/^/  /'

# Cape's images already on disk: the newest two count against what is still to
# land (the release and its rollback, which prune-images.sh keeps).
have_b=0
mapfile -t cape_ids < <(docker images --no-trunc --format '{{.ID}}' "$CAPE_REPO" 2>/dev/null | awk '!seen[$0]++' | head -2)
for id in ${cape_ids+"${cape_ids[@]}"}; do
  s=$(docker image inspect -f '{{.Size}}' "$id" 2>/dev/null || echo 0)
  have_b=$((have_b + s))
done
want_b=$((2 * IMAGE_BYTES))
to_land=$((want_b > have_b ? want_b - have_b : 0))
fact "Cape images on disk" "${#cape_ids[@]} ($(gb "$have_b") GB)"
docker images "$CAPE_REPO" --format '  {{.Tag}}  {{.Size}}  {{.CreatedSince}}' 2>/dev/null | head -5
if [ -n "${free_b:-}" ]; then
  margin_b=$((free_b - to_land))
  fact "free on docker's disk" "$(gb "$free_b") GB"
  fact "free after Cape's two images" "$(gb "$margin_b") GB (still to land: $(gb "$to_land") GB; floor ${MIN_FREE_GB} GB)"
  if [ "$margin_b" -lt $((MIN_FREE_GB * 1000000000)) ]; then
    refuse "only $(gb "$margin_b") GB would be free on docker's disk with Cape's two images (floor ${MIN_FREE_GB} GB): every product's updater refuses below 4 GB. The founder decides (plan 08 §6): grow the root disk, or move docker's data-root onto a volume — or set the repo var CAPE_MIN_FREE_GB lower, deliberately"
  fi
else
  refuse "could not read free space on $root_dir"
fi

section "the stack ($INSTALL_DIR)"
if [ -d "$INSTALL_DIR" ]; then fact "install dir" "present ($(stat -c '%U:%G %a' "$INSTALL_DIR"))"; else fact "install dir" "MISSING — Dorian creates it with the .env"; fi
if [ -f "$ENV_FILE" ]; then
  fact ".env" "present ($(stat -c '%U:%G %a' "$ENV_FILE"))"
  fact "CAPE_VOICE_DRIVER" "$(envval CAPE_VOICE_DRIVER || true) (blank = twilio)"
  fact "TAG" "$(envval TAG || true)"
else
  fact ".env" "MISSING"
fi
health=$(curl -sS -m 5 http://127.0.0.1:3430/api/healthz 2>/dev/null || true)
if [ -n "$health" ]; then
  fact "/api/healthz" "$(printf '%s' "$health" | jq -c '{ok, version, liveCalls, driver, storage, backup, engineEpoch, executorEpoch}' 2>/dev/null || printf '%s' "$health" | head -c 300)"
  fact "/api/healthz/deploy" "$(curl -sS -m 5 http://127.0.0.1:3430/api/healthz/deploy 2>/dev/null | head -c 300 || true)"
else
  fact "/api/healthz" "no app answering on 127.0.0.1:3430"
fi
if [ -f "$INSTALL_DIR/docker-compose.deploy.yml" ]; then
  (cd "$INSTALL_DIR" && docker compose -f docker-compose.deploy.yml ps --format '  {{.Service}}  {{.State}}  {{.Status}}  {{.Image}}' 2>/dev/null)
fi

section "recordings volume (CAPE_DATA_DIR)"
data_dir=$(envval CAPE_DATA_DIR || true)
if [ -z "$data_dir" ]; then
  refuse "CAPE_DATA_DIR is unset in $ENV_FILE (or there is no .env): recordings would go to the cape-data named volume on the root disk. Set it to the Hetzner Volume's path (D33)"
elif [ ! -d "$data_dir" ]; then
  refuse "CAPE_DATA_DIR=$data_dir does not exist — is the Hetzner Volume mounted?"
else
  target=$(findmnt -n -o TARGET --target "$data_dir" 2>/dev/null || true)
  root_target=$(findmnt -n -o TARGET --target / 2>/dev/null || echo /)
  fact "CAPE_DATA_DIR" "$data_dir"
  fact "its mount" "$(findmnt -n -o SOURCE,FSTYPE,SIZE,AVAIL,TARGET --target "$data_dir" 2>/dev/null || echo unknown)"
  if [ -z "$target" ] || [ "$target" = "$root_target" ]; then
    # 21 Dec 2026: since the fleet moved box (18 Dec), Cape runs inside the suite container, which keeps recordings in
    # its own volume (/data/cape); this stack's CAPE_DATA_DIR is then not where recordings go, and the refusal below
    # stopped every Cape release. The free margin above still guards the disk.
    suite_cape=$(docker ps -q 2>/dev/null | xargs -r docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/cape"}}{{$.Name}}{{end}}{{end}}' 2>/dev/null | grep -m1 . || true)
    if [ -n "$suite_cape" ]; then warn "CAPE_DATA_DIR=$data_dir is on the root filesystem; not refused because Cape's recordings live in ${suite_cape#/}'s /data/cape volume on this box"
    else refuse "CAPE_DATA_DIR=$data_dir is on the root filesystem, not a mounted volume: recordings would fill the disk six stacks share"; fi
  fi
  if [ -f "$data_dir/.cape-volume" ]; then fact "sentinel .cape-volume" "present"
  else refuse "$data_dir/.cape-volume is missing: the engine refuses to start without it (touch it once, on the mounted volume)"; fi
  owner=$(stat -c '%u:%g' "$data_dir")
  fact "owner" "$owner"
  [ "$owner" = "$CAPE_UID:$CAPE_UID" ] || refuse "$data_dir is owned by $owner, not $CAPE_UID:$CAPE_UID — the engine cannot write recordings (chown $CAPE_UID:$CAPE_UID once)"
  if [ -n "$target" ] && [ "$target" != "$root_target" ]; then
    if awk -v t="$target" '$1 !~ /^#/ && $2 == t && $4 ~ /nofail/ { found = 1 } END { exit !found }' /etc/fstab 2>/dev/null; then fact "fstab" "nofail"
    else warn "/etc/fstab has no 'nofail' line for $target — a failed mount can stop the box booting (plan 08 P5)"; fi
    if grep -rqsF "$target" /etc/systemd/system/docker.service.d/; then fact "docker waits for the mount" "yes"
    else warn "no docker.service.d drop-in with RequiresMountsFor=$target — docker may start before the volume mounts (plan 08 P5)"; fi
  fi
fi

section "DNS and TLS ($DOMAIN)"
box_ips=$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | sort -u | tr '\n' ' ')
dns_ips=$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')
fact "box IPv4" "${box_ips:-unknown}"
fact "$DOMAIN A" "${dns_ips:-does not resolve}"
if [ -z "$dns_ips" ]; then
  refuse "$DOMAIN does not resolve: add the A record (DNS-only, D41) before the first rollout"
else
  for ip in $dns_ips; do
    case " $box_ips " in
      *" $ip "*) ;;
      *) refuse "$DOMAIN resolves to $ip, which is not this box — the A record must point here, DNS-only (no Cloudflare proxy, D41)" ;;
    esac
  done
fi
v6=$(getent ahosts "$DOMAIN" 2>/dev/null | awk '{print $1}' | grep ':' | grep -v '^::ffff:' | sort -u | tr '\n' ' ')
[ -z "$v6" ] || warn "$DOMAIN also has AAAA $v6 — make sure it is this box, or Let's Encrypt and the carriers may reach something else"
if [ -d "/etc/letsencrypt/live/$DOMAIN" ]; then
  fact "certificate" "present, expires $(openssl x509 -enddate -noout -in "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" 2>/dev/null | cut -d= -f2)"
  if grep -qs '^renew_hook\|^deploy_hook\|reload nginx' "/etc/letsencrypt/renewal/$DOMAIN.conf"; then fact "renewal reloads nginx" "yes"
  else warn "/etc/letsencrypt/renewal/$DOMAIN.conf has no deploy hook — a renewed certificate is not served until something reloads nginx"; fi
else
  fact "certificate" "none yet — the first rollout issues it"
fi
claim=$(grep -lsE "^[[:space:]]*server_name[[:space:]][^;]*\b${DOMAIN//./\\.}\b" /etc/nginx/sites-enabled/* 2>/dev/null | tr '\n' ' ')
fact "nginx vhost" "${claim:-none enabled}"

section "off-box copies (R2)"
remotes=$(rclone listremotes 2>/dev/null | tr '\n' ' ')
fact "rclone remotes (root)" "${remotes:-none configured}"
for k in BACKUP_RCLONE_REMOTE CAPE_RECORDINGS_REMOTE; do
  v=$(envval "$k" || true)
  if [ -z "$v" ]; then
    warn "$k is unset — that copy stays on this box until Dorian configures R2 (backups still run locally; nothing fails)"
  else
    case " $remotes " in
      *" ${v%%:*}: "*) fact "$k" "$v (remote exists)" ;;
      *) warn "$k=$v names rclone remote '${v%%:*}:', which root's rclone config does not have — that copy will fail until it exists" ;;
    esac
  fi
done
pass=$(envval BACKUP_PASSPHRASE_FILE || true)
if [ -n "$pass" ] && [ -s "$pass" ]; then fact "backup passphrase file" "present"
else warn "BACKUP_PASSPHRASE_FILE is unset or empty — the hourly dump refuses to run (it never writes an unencrypted backup)"; fi

section "verdict"
if [ "${#refusals[@]}" -eq 0 ]; then
  echo "GATE ok: nothing here refuses a rollout"
  exit 0
fi
echo "GATE refuse: ${#refusals[@]} reason(s) above"
[ "$GATE" = yes ] && exit 1
exit 0
