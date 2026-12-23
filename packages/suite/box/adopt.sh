#!/usr/bin/env bash
# Move a box's web products from their own app containers into the suite container (compose.yml here), and back.
#
#   adopt.sh env [product...]
#                   write /opt/foxden-suite/env/<product>.env and .env from the containers running now: each product's
#                   environment as its stack's compose gave it (the image's own environment left out, so a newer build
#                   brings its own), the migration's owner login as MIGRATE_DATABASE_URL, and each data volume's name.
#                   Changes nothing that runs. Run it while the products still run in their own containers. Named
#                   products only, when any are named (the others keep their files and their lines of .env).
#   adopt.sh move <image>
#                   park each product's updater row (so neither a deploy nor the console asks the box updater to start
#                   the old container again), stop and remove the products' app containers, and start the suite on
#                   <image> through roll.sh. The stacks, their .env files, their other services and their images stay.
#   adopt.sh back   the way back: stop the suite, put the updater rows back, and start each product's app container
#                   again from its own stack at the build its .env pins.
#
# Rows beyond these seven come from an optional file, $DIR/products.extra (same row format, one per line, `#` starts a
# comment), which an operator's own image and compose overlay ship beside this script; every command below treats an
# extra row exactly as it treats the built-in ones.
#
# Run on the box as a user in the docker group with passwordless sudo (the env files are root's, 0600).
set -euo pipefail

DIR=${SUITE_DIR:-/opt/foxden-suite}
UPDATER_APPS=${UPDATER_APPS:-/opt/foxden-updater/apps}
PARKED=$DIR/parked-updater-rows

# product | its stack's compose project | install dir | updater row | the services the suite replaces (the first is
# the app, whose environment the suite takes; Admin's `updater` is the per-product sidecar a stack laid out before the
# box updater still runs, which only Admin's app called) | data volumes as <path in the product's container>=<.env key>
# | optionally `nodb`: the program has no database, so its env file needs no DATABASE_URL and has no migration login.
# An updater row of `-` means the row has none of its own (another row of the same stack parks it).
PRODUCTS=(
  "admin|codefox-auth|/opt/codefox-auth|admin-updater|app updater|/data=SUITE_ADMIN_VOLUME"
  "fennec|codefox-crm|/opt/codefox-crm|fennec-updater|app|/app/uploads=SUITE_FENNEC_VOLUME"
  "corsac|corsac|/opt/corsac|corsac-updater|app|/data=SUITE_CORSAC_VOLUME"
  "pampas|pampas|/opt/pampas|pampas-updater|app|/data=SUITE_PAMPAS_VOLUME"
  "culpeo|communications|/opt/communications|communications-updater|app|/data=SUITE_CULPEO_VOLUME"
  "cape|cape|/opt/cape|cape-updater|app engine|/data=SUITE_CAPE_VOLUME"
  "library|library|/opt/library|library-updater|app|/data/files=SUITE_LIBRARY_FILES_VOLUME /data/mirrors=SUITE_LIBRARY_MIRRORS_VOLUME"
)

# The operator's own rows, when it ships any.
if [ -f "$DIR/products.extra" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%%#*}
    line=${line#"${line%%[![:space:]]*}"}; line=${line%"${line##*[![:space:]]}"}
    [ -z "$line" ] || PRODUCTS+=("$line")
  done < "$DIR/products.extra"
fi

note() { echo "OK      $*"; }
die() { echo "REFUSE  $*" >&2; exit 1; }
field() { cut -d'|' -f"$2" <<< "$1"; }
container_of() { # project service: the newest container of that compose service, running or not
  docker ps -aq --filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.service=$2" | head -1
}

write_env() {
  sudo -n install -d -m 700 "$DIR/env"
  local row name project svc app mig vols envtext only=" $* "
  envtext=$(mktemp); trap 'rm -f "$envtext"' RETURN
  for row in "${PRODUCTS[@]}"; do
    name=$(field "$row" 1); project=$(field "$row" 2); svc=$(field "$row" 5); vols=$(field "$row" 6)
    # Named products only, when any are named: one that moved already has no app container to read.
    [ $# -eq 0 ] || [[ "$only" == *" $name "* ]] || continue
    app=$(container_of "$project" "${svc%% *}")
    [ -n "$app" ] || die "$name: no ${svc%% *} container in compose project $project"
    mig=""; [ "$(field "$row" 7)" = nodb ] || mig=$(container_of "$project" migrate)
    # The product's own environment: the container's, less every pair its image declares (the suite gives each
    # product its image's environment from the build it runs), less what the suite's program table sets itself.
    docker inspect "$app" ${mig:+"$mig"} | python3 -c '
import json, subprocess, sys
docs = json.load(sys.stdin)
SUITE_SETS = {"HOSTNAME", "PORT", "PATH", "HOME", "USER", "NODE_OPTIONS", "STORAGE_DIR", "LIBRARY_FILES_DIR",
              "LIBRARY_MIRROR_DIR", "COLLAB_PORT", "COLLAB_APP_HEALTH_URL", "COMMUNICATIONS_AI_WORKER_HEARTBEAT",
              "WORKER_IN_APP", "CAPE_ENGINE_SOCKET", "DB_POOL_MAX"}
def own(doc):
    image = json.loads(subprocess.check_output(["docker", "image", "inspect", doc["Image"]]))[0]
    # An entry without "=" is a key compose named with no value anywhere: docker leaves it unset, and so does this.
    declared = dict(e.split("=", 1) for e in (image["Config"].get("Env") or []) if "=" in e)
    pairs = dict(e.split("=", 1) for e in (doc["Config"].get("Env") or []) if "=" in e)
    return {k: v for k, v in pairs.items() if declared.get(k) != v and k not in SUITE_SETS}
def quote(v):
    return "\"" + v.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\t", "\\t") + "\""
app = own(docs[0])
out = [f"{k}={quote(v)}" for k, v in sorted(app.items())]
if len(docs) > 1:
    # The migration one-shot runs as the schema owner: its keys reach only the suite'"'"'s before-steps (MIGRATE_<KEY>).
    for k, v in sorted(own(docs[1]).items()):
        if app.get(k) != v:
            out.append(f"MIGRATE_{k}={quote(v)}")
print("\n".join(out))
' | sudo -n tee "$DIR/env/$name.env.new" >/dev/null
    sudo -n chmod 600 "$DIR/env/$name.env.new"
    [ "$(field "$row" 7)" = nodb ] || sudo -n grep -q '^DATABASE_URL=' "$DIR/env/$name.env.new" || die "$name: no DATABASE_URL in its container's environment"
    sudo -n mv -f "$DIR/env/$name.env.new" "$DIR/env/$name.env"
    note "$name: env/$name.env ($(sudo -n grep -c . "$DIR/env/$name.env") keys$(sudo -n grep -q '^MIGRATE_DATABASE_URL=' "$DIR/env/$name.env" && echo ', the migration login apart'))"
    # Its data volumes, by name. A bind mount (Cape's /mnt/cape) becomes a named volume over the same directory.
    local pair path key src type
    for pair in $vols; do
      path=${pair%%=*}; key=${pair#*=}
      type=$(docker inspect -f "{{range .Mounts}}{{if eq .Destination \"$path\"}}{{.Type}}{{end}}{{end}}" "$app")
      src=$(docker inspect -f "{{range .Mounts}}{{if eq .Destination \"$path\"}}{{if .Name}}{{.Name}}{{else}}{{.Source}}{{end}}{{end}}{{end}}" "$app")
      [ -n "$src" ] || die "$name: nothing is mounted at $path in $app"
      if [ "$type" = bind ]; then
        local vol="foxden-suite_${name}-data"
        docker volume inspect "$vol" >/dev/null 2>&1 \
          || docker volume create --driver local --opt type=none --opt o=bind --opt "device=$src" "$vol" >/dev/null
        note "$name: $src is bind-mounted; volume $vol is the same directory"
        src=$vol
      fi
      printf '%s=%s\n' "$key" "$src" >> "$envtext"
    done
  done
  # SUITE_IMAGE is roll.sh's, and COMPOSE_FILE (an operator's overlay, which `docker compose` reads from here) is the
  # deploy's: keep the ones in place.
  local keep=""
  if [ $# -gt 0 ]; then
    # Named products: every other line of .env stays, and the named products' volume keys are replaced.
    { [ -f "$DIR/.env" ] && [ -s "$envtext" ]; } || die "$DIR/.env is missing, or none of the named products has a data volume"
    keep=$(awk -F= 'NR==FNR { k[$1]; next } !($1 in k)' "$envtext" "$DIR/.env")
  else
    [ -f "$DIR/.env" ] && keep=$(grep -E '^(SUITE_IMAGE|SUITE_MEMORY|COMPOSE_FILE)=' "$DIR/.env" || true)
  fi
  { [ -n "$keep" ] && printf '%s\n' "$keep"; cat "$envtext"; } > "$DIR/.env.new"
  mv -f "$DIR/.env.new" "$DIR/.env"
  note ".env names $(grep -c '_VOLUME=' "$DIR/.env") data volumes"
}

move() {
  local image=${1:?usage: adopt.sh move <image@digest>}
  [ -x "$DIR/roll.sh" ] && [ -f "$DIR/compose.yml" ] || die "$DIR has no compose.yml and roll.sh: install them first"
  local row name project svc rowfile s c
  for row in "${PRODUCTS[@]}"; do
    name=$(field "$row" 1)
    sudo -n test -s "$DIR/env/$name.env" || die "no env/$name.env: run adopt.sh env first"
  done
  install -d -m 755 "$PARKED"
  for row in "${PRODUCTS[@]}"; do
    [ "$(field "$row" 4)" != - ] || continue
    rowfile=$UPDATER_APPS/$(field "$row" 4).env
    if [ -f "$rowfile" ]; then sudo -n mv -f "$rowfile" "$PARKED/"; note "updater row $(basename "$rowfile") parked"; fi
  done
  for row in "${PRODUCTS[@]}"; do
    name=$(field "$row" 1); project=$(field "$row" 2); svc=$(field "$row" 5)
    for s in $svc; do
      c=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$s")
      [ -n "$c" ] || continue
      # Up to the product's own grace, as compose would give it; removed, so its loopback port is free.
      docker stop -t 60 $c >/dev/null && docker rm $c >/dev/null
      note "$name: $project's $s container stopped and removed"
    done
  done
  "$DIR/roll.sh" "$image" || { echo "move    the suite did not come up: going back" >&2; back; exit 1; }
  repoint_fennec_worker
}

# Fennec's acquisition worker stays in its stack, and it reached the app as http://app:3000 on the stack's network,
# where nothing answers once the app runs in the suite. It honours CRM_ORIGIN: point it at Fennec's public origin,
# which answers in both layouts (so `back` leaves it), at the build it runs now.
repoint_fennec_worker() {
  local c origin tag files
  c=$(docker ps -q --filter label=com.docker.compose.project=codefox-crm --filter label=com.docker.compose.service=acquisition-worker)
  [ -n "$c" ] || return 0
  origin=$(sudo -n sed -n 's/^APP_ORIGIN="\(.*\)"$/\1/p' "$DIR/env/fennec.env")
  [ -n "$origin" ] || { echo "WARN    fennec: no APP_ORIGIN in env/fennec.env, so its acquisition worker still calls http://app:3000" >&2; return 0; }
  tag=$(docker inspect -f '{{.Config.Image}}' "$c"); tag=${tag##*:}
  printf 'services:\n  acquisition-worker:\n    environment:\n      CRM_ORIGIN: "%s"\n' "$origin" > "$DIR/fennec-worker.yml"
  files=$(sed -n 's/^COMPOSE_FILE=//p' /opt/codefox-crm/.env)
  (cd /opt/codefox-crm && TAG=$tag COMPOSE_PROFILES=acquisition COMPOSE_FILE="${files:-docker-compose.yml}:$DIR/fennec-worker.yml" \
    docker compose -p codefox-crm up -d --no-deps --pull never acquisition-worker >/dev/null)
  note "fennec: its acquisition worker calls $origin"
}

back() {
  (cd "$DIR" && docker compose stop -t 150 suite >/dev/null 2>&1 && docker compose rm -f suite >/dev/null 2>&1) || true
  local row name project dir svc f
  for f in "$PARKED"/*.env; do [ -f "$f" ] && sudo -n mv -f "$f" "$UPDATER_APPS/" && note "updater row $(basename "$f") back"; done
  for row in "${PRODUCTS[@]}"; do
    name=$(field "$row" 1); project=$(field "$row" 2); dir=$(field "$row" 3); svc=$(field "$row" 5)
    # The stack as its updater runs it: its own files and .env (COMPOSE_FILE, the TAG it pins). --no-deps: its
    # other services never stopped. Only the services its compose file still has (a deploy may have dropped one).
    local have want="" s
    # Every service, whatever its profile (a service behind a profile is started by naming it).
    have=$(cd "$dir" && docker compose -p "$project" --profile '*' config --services)
    for s in $svc; do grep -qx "$s" <<< "$have" && want+=" $s"; done
    [ -n "$want" ] || continue
    (cd "$dir" && docker compose -p "$project" up -d --no-deps $want) && note "$name:$want started again from $dir"
  done
}

case "${1:-}" in
  env) shift; write_env "$@" ;;
  move) shift; move "$@" ;;
  back) back ;;
  *) die "usage: adopt.sh env [product...] | move <image@digest> | back" ;;
esac
