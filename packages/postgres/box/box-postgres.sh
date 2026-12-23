#!/usr/bin/env bash
# The box's one Postgres, the suite's database server: start it, give a product a database on it, move a product onto it, and move it back.
#
#   box-postgres.sh up                                  start the server in BOX_DIR (default /opt/foxden-postgres)
#   box-postgres.sh provision <product>                 its role, database and network (idempotent)
#   box-postgres.sh adopt <product> [--install-dir D]   move a running product's data here and switch it over
#   box-postgres.sh release <product> [--install-dir D] move it back to its own `db`, which it keeps until `forget`
#   box-postgres.sh forget <product>                    drop its database, roles and network here, after a release
#   box-postgres.sh upgrade                             move the whole server to the Postgres major compose.yml here names
#   box-postgres.sh rollback                            put the server from before the last upgrade back
#   box-postgres.sh status                              who is here, how big, how many connections
#
# What a product needs to be adoptable: a `deploy/shared-db.compose.yml` overlay (its `db` behind a profile, its
# services on its own network to this server, its DATABASE_URLs and the updater's snapshot pointed here), and a row in
# product_facts below. Every suite product has both; `provision` is what an install runs, `adopt` moves a box that
# predates the server.
#
# Isolation, per product: an owner login with CREATEROLE and nothing else (it creates and manages only the runtime
# login its migrate one-shot makes; Postgres 16+ refuses it any other role and any wider attribute), CONNECT on its
# own database only (revoked from PUBLIC), its own Docker network to this server (no product sees another's
# containers), and its password from its own .env (never this server's superuser's, which stays in BOX_DIR/.env).
#
# Seams for the tests (tests/box-postgres.test.sh), each a command prefix split into words:
#   BOX_PG_EXEC   reaches psql/pg_dump/pg_restore inside the box server   (default: docker exec -i foxden-postgres)
#   SRC_PG_EXEC   the same inside the product's own `db`                  (default: docker compose ... exec -T <SRC_SERVICE>)
#   DOCKER        docker itself, for networks, compose and inspect         (default: docker)
#   UPDATER_EXEC  runs a command inside the box updater                    (default: docker exec -i foxden-updater)
# shellcheck disable=SC2016 # every sh -c script here is expanded by the database container's shell, on purpose.
set -euo pipefail

BOX_DIR=${BOX_DIR:-/opt/foxden-postgres}
BOX_CONTAINER=${BOX_CONTAINER:-foxden-postgres}
DOCKER=${DOCKER:-docker}
BOX_PG_EXEC=${BOX_PG_EXEC:-$DOCKER exec -i $BOX_CONTAINER}
UPDATER_CONTAINER=foxden-updater
UPDATER_EXEC=${UPDATER_EXEC:-$DOCKER exec -i $UPDATER_CONTAINER}
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)

say()  { printf 'box-postgres: %s\n' "$*" >&2; }
die()  { printf 'box-postgres: refusing: %s\n' "$*" >&2; exit 2; }
fail() { printf 'box-postgres: FAILED: %s\n' "$*" >&2; exit 1; }

# ── per-product facts ────────────────────────────────────────────────────────
# DB and OWNER as the product's own compose file names them (POSTGRES_DB / POSTGRES_USER), so the owner's password
# is the one its .env already holds (PW_KEY) and nothing new is minted. WRITERS stop while the data moves, and the
# box updater holds the product's updates (UPDATER_APP, its row's app id in tools/foxden/manifests) until it is done.
product_facts() {
  # Defaults every product shares; an arm overrides what differs. SRC_SERVICE is its own database's service,
  # MIGRATE its migrate one-shot ("" where the app migrates at boot), APP the service that proves it is up.
  DB="" OWNER="" WRITERS="" UPDATER_APP="" SRC_SERVICE=db MIGRATE=migrate APP=app EXTENSIONS="" PW_KEY=POSTGRES_PASSWORD
  BASE_COMPOSE=docker-compose.deploy.yml OVERLAY=deploy/shared-db.compose.yml
  case "$1" in
    admin)
      DB=codefox_auth OWNER=auth INSTALL_DIR_DEFAULT=/opt/codefox-auth WRITERS="app" UPDATER_APP=admin-updater ;;
    arctic)
      # No runtime login yet: the app connects as the owner and migrates at boot (docker-entrypoint.sh).
      DB=arctic OWNER=arctic INSTALL_DIR_DEFAULT=/opt/codefox-recall BASE_COMPOSE=docker-compose.yml
      MIGRATE="" WRITERS="app" UPDATER_APP=arctic-updater ;;
    cape)
      # engine before app, as UPDATER_STOP_FIRST has it: the engine holds a session as its stop proof.
      DB=cape OWNER=cape INSTALL_DIR_DEFAULT=/opt/cape WRITERS="engine app" UPDATER_APP=cape-updater ;;
    communications)
      DB=communications OWNER=communications INSTALL_DIR_DEFAULT=/opt/communications WRITERS="app worker"
      UPDATER_APP=communications-updater ;;
    corsac)
      DB=corsac OWNER=corsac INSTALL_DIR_DEFAULT=/opt/corsac BASE_COMPOSE=compose.prod.yaml
      WRITERS="app worker" UPDATER_APP=corsac-updater ;;
    crm)
      DB=codefox_crm OWNER=crm INSTALL_DIR_DEFAULT=/opt/codefox-crm EXTENSIONS=pg_trgm
      WRITERS="app worker" UPDATER_APP=fennec-updater ;;
    library)
      DB=library OWNER=library INSTALL_DIR_DEFAULT=/opt/library EXTENSIONS=vector
      WRITERS="app extractor" UPDATER_APP=library-updater ;;
    pampas)
      DB=pampas OWNER=pampas INSTALL_DIR_DEFAULT=/opt/pampas WRITERS="app worker" UPDATER_APP=pampas-updater ;;
    *)
      # A product outside this table brings its facts in its own build: deploy/box-facts.env beside its overlay,
      # the same variables as an arm here (so --install-dir is required for it).
      local facts="${INSTALL_DIR:-}/deploy/box-facts.env"
      [ -n "${INSTALL_DIR:-}" ] && [ -f "$facts" ] \
        || die "$1 has no row in product_facts and no deploy/box-facts.env (pass --install-dir to an install that ships one)"
      # shellcheck disable=SC1090
      . "$facts"
      if [ -z "${DB:-}" ] || [ -z "${OWNER:-}" ] || [ -z "${WRITERS:-}" ] || [ -z "${UPDATER_APP:-}" ]; then
        die "$facts must set DB, OWNER, WRITERS and UPDATER_APP"
      fi
      INSTALL_DIR_DEFAULT=$INSTALL_DIR
      ;;
  esac
  NETWORK="foxden-postgres-$1"
}

# ── small helpers ────────────────────────────────────────────────────────────
NAME_RE='^[a-z_][a-z0-9_]{0,62}$'
check_name() { [[ $1 =~ $NAME_RE ]] || die "'$1' is not a plain Postgres name"; }
# The owner's password goes to psql on stdin inside a quoted literal: refuse anything that could leave it.
check_password() {
  [ -n "$1" ] || die "no $PW_KEY in ${INSTALL_DIR:-$INSTALL_DIR_DEFAULT}/.env for $OWNER's password"
  [[ $1 =~ ^[A-Za-z0-9._~+/=-]{16,}$ ]] || die "$PW_KEY is not a plain 16+ character secret; set a hex one first"
}
# up -d, then the migrate one-shot's exit code, then the app running: `up --wait` is not used, because a one-shot
# that exits (as migrate does) reads to some compose versions as a service that failed to stay up.
up_and_wait() { # compose-prefix
  # shellcheck disable=SC2086
  # --force-recreate: a container compose judged unchanged kept its old DATABASE_URL on the first real move (Fennec).
  $1 up -d --force-recreate || return 1
  # shellcheck disable=SC2086
  if [ -n "$MIGRATE" ]; then
    # `compose wait` finds no container once the one-shot has exited, so read its exit code from `ps -a`.
    local code="" _w
    for _w in $(seq 1 150); do
      # shellcheck disable=SC2086
      code=$($1 ps -a --status exited --format '{{.ExitCode}}' $MIGRATE 2>/dev/null | tail -1)
      [ -n "$code" ] && break
      sleep 2
    done
    [ "$code" = 0 ] || { say "the migrate one-shot did not exit 0 (${code:-still running})"; return 1; }
  fi
  local _
  for _ in $(seq 1 60); do
    # shellcheck disable=SC2086
    [ -n "$($1 ps --status running -q "$APP")" ] && return 0
    sleep 2
  done
  return 1
}

# A value from an .env file, read the way compose reads it (no quotes, no export); empty when absent.
env_get() { # file key
  [ -f "$1" ] || return 0
  sed -n "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*//p" "$1" | tail -1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}
env_set() { # file key value: replace the line or append it
  local tmp; tmp=$(mktemp)
  if grep -q "^[[:space:]]*$2[[:space:]]*=" "$1"; then
    awk -v k="$2" -v v="$3" 'BEGIN{FS=OFS="="} $0 ~ "^[[:space:]]*" k "[[:space:]]*=" {print k "=" v; next} {print}' "$1" > "$tmp"
  else
    cat "$1" > "$tmp"; printf '%s=%s\n' "$2" "$3" >> "$tmp"
  fi
  cat "$tmp" > "$1"; rm -f "$tmp"
}
env_unset() { # file key
  local tmp; tmp=$(mktemp)
  grep -v "^[[:space:]]*$2[[:space:]]*=" "$1" > "$tmp" || true
  cat "$tmp" > "$1"; rm -f "$tmp"
}

# psql inside the box server as its superuser, over the container's socket; SQL on stdin.
box_sql() { # db
  # shellcheck disable=SC2086 # a command prefix, split on purpose
  $BOX_PG_EXEC sh -c 'exec psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1"' sh "$1"
}

# ── the box updater's pause ─────────────────────────────────────────────────
# While the data moves, no update of the product may start: it would snapshot and migrate the database being moved.
# The pause is the product's own apply lock in the box updater (packages/updater, handler.sh start_update), the
# directory every update claims with mkdir before it starts, so a signed /apply and the automatic loop both answer
# "an update is already running" and nothing in the updater's contract changes. Taken with the same mkdir, so an
# update already running (or waiting in the box's queue) refuses the move instead; lifted on every exit by the trap.
# A box updater that restarts drops the pause with its other stale locks (entrypoint.sh), as it drops a dead update's.
PAUSED=""
updater_pause() {
  local rc=0
  # shellcheck disable=SC2086 # a command prefix, split on purpose
  $UPDATER_EXEC sh -c 'd=${UPDATER_STATE_DIR:-/var/lib/updater}/apps/$1
    mkdir -p "$d" || exit 1
    mkdir "$d/apply.lock" 2>/dev/null || exit 75' sh "$UPDATER_APP" || rc=$?
  case "$rc" in
    0) PAUSED=$UPDATER_APP; trap updater_resume EXIT; say "paused $UPDATER_APP in $UPDATER_CONTAINER" ;;
    75) die "an update of $1 is running in $UPDATER_CONTAINER; move it once the update has finished" ;;
    *)
      # docker exec says no for a box updater that is not there and for one it could not reach: only the first may go on.
      if [ "$($DOCKER inspect --format '{{.State.Running}}' "$UPDATER_CONTAINER" 2>/dev/null)" = true ]; then
        fail "could not pause $UPDATER_APP in $UPDATER_CONTAINER; nothing was changed"
      fi
      say "no box updater is running ($UPDATER_CONTAINER), so no update can start; nothing to pause"
      ;;
  esac
}
updater_resume() {
  [ -n "$PAUSED" ] || return 0
  # shellcheck disable=SC2086
  $UPDATER_EXEC sh -c 'rmdir "${UPDATER_STATE_DIR:-/var/lib/updater}/apps/$1/apply.lock"' sh "$PAUSED" \
    || say "could not lift the pause on $PAUSED; restarting $UPDATER_CONTAINER lifts it"
  PAUSED=""
}

# ── up ───────────────────────────────────────────────────────────────────────
cmd_up() {
  local running; running=$(server_major "$BOX_CONTAINER")
  if [ -n "$running" ]; then
    local image wanted; image=$(compose_image "$HERE/compose.yml")
    $DOCKER image inspect "$image" >/dev/null 2>&1 || $DOCKER pull -q "$image" >/dev/null || fail "could not pull $image"
    wanted=$(image_major "$image")
    [ "$running" = "$wanted" ] || die "$BOX_CONTAINER runs Postgres $running and this compose file runs $wanted: box-postgres.sh upgrade moves it"
  fi
  mkdir -p "$BOX_DIR/hba"
  install -m 0644 "$HERE/compose.yml" "$BOX_DIR/compose.yml"
  install -m 0644 "$HERE/pg_hba.conf" "$BOX_DIR/hba/pg_hba.conf"
  if [ ! -f "$BOX_DIR/.env" ]; then
    umask 077
    printf 'BOX_POSTGRES_SUPERUSER_PASSWORD=%s\nCOMPOSE_FILE=compose.yml:tenants.compose.yml\n' "$(openssl rand -hex 32)" > "$BOX_DIR/.env"
    say "wrote $BOX_DIR/.env (the superuser's password; no product ever holds it)"
  fi
  write_tenants
  (cd "$BOX_DIR" && $DOCKER compose up -d --wait) || fail "the box server did not become healthy"
  say "up: $BOX_CONTAINER"
}

# The networks the server joins, one per provisioned product, declared so a recreate of the server keeps them.
write_tenants() {
  local f="$BOX_DIR/tenants.compose.yml" p
  touch "$BOX_DIR/tenants"
  {
    echo "# Written by box-postgres.sh from ./tenants: one network per product on this server. Do not edit."
    if [ -s "$BOX_DIR/tenants" ]; then
      echo "services:"
      echo "  db:"
      echo "    networks:"
      while read -r p; do
        [ -n "$p" ] && printf '      foxden-postgres-%s:\n        aliases: [foxden-postgres]\n' "$p"
      done < "$BOX_DIR/tenants"
      echo "networks:"
      while read -r p; do
        [ -n "$p" ] && printf '  foxden-postgres-%s:\n    external: true\n' "$p"
      done < "$BOX_DIR/tenants"
    else
      echo "services: {}"
    fi
  } > "$f"
}

# ── provision ────────────────────────────────────────────────────────────────
# provision <product> [extension...] with OWNER_PASSWORD and the source's locale (SRC_LOCALE_*) in the environment
# when adopt calls it; alone, the password is read from the product's .env and the locale is the server's default.
cmd_provision() {
  local product=$1; shift
  product_facts "$product"
  check_name "$DB"; check_name "$OWNER"
  # The extensions named (adopt passes what the source holds), else the product's own; a fresh install has no source.
  # shellcheck disable=SC2086
  [ $# -gt 0 ] || set -- $EXTENSIONS
  local pw=${OWNER_PASSWORD:-}
  if [ -z "$pw" ]; then
    pw=$(env_get "${INSTALL_DIR:-$INSTALL_DIR_DEFAULT}/.env" "$PW_KEY")
  fi
  check_password "$pw"

  if [ "${BOX_PG_SKIP_NETWORK:-0}" != 1 ]; then
    $DOCKER network inspect "$NETWORK" >/dev/null 2>&1 \
      || $DOCKER network create --internal "$NETWORK" >/dev/null || fail "could not create $NETWORK"
    grep -qx "$product" "$BOX_DIR/tenants" 2>/dev/null || echo "$product" >> "$BOX_DIR/tenants"
    write_tenants
    if ! $DOCKER inspect --format '{{json .NetworkSettings.Networks}}' "$BOX_CONTAINER" | grep -q "\"$NETWORK\""; then
      $DOCKER network connect --alias "$BOX_CONTAINER" "$NETWORK" "$BOX_CONTAINER" || fail "could not join $NETWORK"
    fi
  fi

  local create_db="CREATE DATABASE \"$DB\" OWNER \"$OWNER\""
  if [ -n "${SRC_LOCALE_PROVIDER:-}" ]; then
    # The source's five locale fields, so text sorts and matches as it did (Arctic runs builtin C.UTF-8).
    create_db="$create_db TEMPLATE template0 ENCODING '${SRC_ENCODING}' LOCALE_PROVIDER ${SRC_LOCALE_PROVIDER}"
    create_db="$create_db LC_COLLATE '${SRC_COLLATE}' LC_CTYPE '${SRC_CTYPE}'"
    case "$SRC_LOCALE_PROVIDER" in
      builtin) create_db="$create_db BUILTIN_LOCALE '${SRC_LOCALE}'" ;;
      icu) create_db="$create_db ICU_LOCALE '${SRC_LOCALE}'" ;;
    esac
  fi

  box_sql postgres <<SQL || fail "could not provision $DB"
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS', '$OWNER')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$OWNER') \gexec
ALTER ROLE "$OWNER" LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$pw';
SELECT \$q\$$create_db\$q\$ WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '$DB') \gexec
ALTER DATABASE "$DB" OWNER TO "$OWNER";
REVOKE CONNECT, TEMPORARY ON DATABASE "$DB" FROM PUBLIC;
GRANT CONNECT ON DATABASE "$DB" TO "$OWNER";
REVOKE CONNECT, TEMPORARY ON DATABASE postgres, template1 FROM PUBLIC;
SQL
  local e
  for e in "$@"; do
    check_name "$e"
    # Untrusted ones (pgvector) only a superuser may create; made here, before the owner's restore needs them.
    printf 'CREATE EXTENSION IF NOT EXISTS "%s";\n' "$e" | box_sql "$DB" || fail "could not create extension $e in $DB"
  done
  say "provisioned $DB (owner $OWNER) on $BOX_CONTAINER${*:+ with $*}"
}

# ── the data move, both ways ─────────────────────────────────────────────────
# Every table's exact row count, one line each, sorted: the fingerprint both sides must agree on.
FINGERPRINT_SQL="SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
ORDER BY 1 \\gexec"
fingerprint() { # exec-prefix user db
  # shellcheck disable=SC2086
  printf '%s\n' "$FINGERPRINT_SQL" | $1 sh -c 'exec psql -X -q -At -v ON_ERROR_STOP=1 -U "$1" -d "$2"' sh "$2" "$3"
}

# Restore a dump (stdin) into an EMPTY database as its owner, leaving out the extension entries a superuser made, and
# without the dump's grants: they name the product's runtime login, which does not exist on this server until the
# migrate one-shot makes it (roles are server-wide), and that same step grants it everything again on every run.
restore_as_owner() { # exec-prefix owner db
  # shellcheck disable=SC2016,SC2086
  $1 sh -c 'o=$1; d=$2; f=$(mktemp) && l=$(mktemp) || exit 1
    trap "rm -f \"$f\" \"$l\"" EXIT
    cat > "$f" || exit 1
    n=$(psql -X -At -U "$o" -d "$d" -c "SELECT count(*) FROM pg_class WHERE relnamespace = '"'"'public'"'"'::regnamespace")
    [ "$n" = 0 ] || { echo "the target database is not empty ($n relations in public)" >&2; exit 3; }
    pg_restore -l "$f" | grep -Ev "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT - EXTENSION) " > "$l" &&
    exec pg_restore -U "$o" -d "$d" --exit-on-error --no-privileges -L "$l" "$f"' sh "$2" "$3"
}

extensions_of() { # exec-prefix user db
  # shellcheck disable=SC2086
  $1 sh -c 'exec psql -X -At -U "$1" -d "$2" -c "SELECT extname FROM pg_extension WHERE extname <> '"'"'plpgsql'"'"' ORDER BY 1"' sh "$2" "$3"
}

compose_flags() { # install-dir files(colon-separated)
  local out="" f IFS=:
  # A relative file is the install's: compose reads -f against the current directory, not --project-directory.
  for f in $2; do case "$f" in /*) out="$out -f $f" ;; *) out="$out -f $1/$f" ;; esac; done
  printf '%s' "--project-directory $1$out"
}

# ── adopt ────────────────────────────────────────────────────────────────────
cmd_adopt() {
  local product=$1; shift
  product_facts "$product"
  INSTALL_DIR=${INSTALL_DIR:-$INSTALL_DIR_DEFAULT}
  local envf="$INSTALL_DIR/.env"
  [ -f "$envf" ] || die "no $envf: is $product installed in $INSTALL_DIR?"
  [ -f "$INSTALL_DIR/$OVERLAY" ] || die "$INSTALL_DIR/$OVERLAY is missing: deploy a build that ships it first"
  [ -z "$(env_get "$envf" BOX_POSTGRES)" ] || die "$product already names BOX_POSTGRES in $envf"
  local files; files=$(env_get "$envf" COMPOSE_FILE); files=${files:-$BASE_COMPOSE}
  local compose; compose="$DOCKER compose $(compose_flags "$INSTALL_DIR" "$files")"
  SRC_PG_EXEC=${SRC_PG_EXEC:-$compose exec -T $SRC_SERVICE}
  OWNER_PASSWORD=$(env_get "$envf" "$PW_KEY"); export OWNER_PASSWORD
  check_password "$OWNER_PASSWORD"
  if [ "${BOX_PG_SKIP_NETWORK:-0}" != 1 ]; then
    [ "$($DOCKER inspect --format '{{.State.Health.Status}}' "$BOX_CONTAINER" 2>/dev/null)" = healthy ] \
      || die "$BOX_CONTAINER is not running and healthy: box-postgres.sh up"
  fi

  # The source's locale, so the new database sorts as the old one did.
  local loc
  # shellcheck disable=SC2086
  loc=$($SRC_PG_EXEC sh -c 'exec psql -X -At -F "|" -U "$1" -d postgres -c "SELECT pg_encoding_to_char(encoding), datlocprovider, datcollate, datctype, coalesce(datlocale, '"''"') FROM pg_database WHERE datname = '"'"'$2'"'"'"' sh "$OWNER" "$DB") \
    || fail "could not read $DB's locale from its own server"
  IFS='|' read -r SRC_ENCODING p SRC_COLLATE SRC_CTYPE SRC_LOCALE <<< "$loc"
  case "$p" in b) SRC_LOCALE_PROVIDER=builtin ;; i) SRC_LOCALE_PROVIDER=icu ;; *) SRC_LOCALE_PROVIDER=libc ;; esac
  export SRC_ENCODING SRC_LOCALE_PROVIDER SRC_COLLATE SRC_CTYPE SRC_LOCALE

  local stamp; stamp=$(date -u +%Y%m%dT%H%M%SZ)
  local dump="$INSTALL_DIR/backups/box-adopt-$stamp.dump"
  mkdir -p "$INSTALL_DIR/backups"; chmod 700 "$INSTALL_DIR/backups"
  ( umask 077; : > "$dump" ) # the whole database in the clear: only the owner may read it

  # Downtime starts: no update of the product may start, and the writers stop.
  updater_pause "$product"
  if [ "${BOX_PG_SKIP_COMPOSE:-0}" != 1 ]; then
    say "stopping $WRITERS"
    # shellcheck disable=SC2086
    $compose stop $WRITERS || fail "could not stop $WRITERS"
  fi
  local exts; exts=$(extensions_of "$SRC_PG_EXEC" "$OWNER" "$DB" | tr '\n' ' ')
  say "dumping $DB from its own server"
  # shellcheck disable=SC2086
  $SRC_PG_EXEC pg_dump -U "$OWNER" -Fc "$DB" > "$dump" || fail "pg_dump failed; nothing was changed (start $WRITERS again)"
  head -c5 "$dump" | grep -q '^PGDMP' || fail "the dump is not a custom-format archive; nothing was changed"
  # shellcheck disable=SC2086
  cmd_provision "$product" $exts
  say "restoring into $BOX_CONTAINER as $OWNER"
  restore_as_owner "$BOX_PG_EXEC" "$OWNER" "$DB" < "$dump" || fail "the restore failed; $product still points at its own db (start $WRITERS again)"
  local want got
  want=$(fingerprint "$SRC_PG_EXEC" "$OWNER" "$DB" | sort)
  got=$(fingerprint "$BOX_PG_EXEC" "$OWNER" "$DB" | sort)
  [ "$want" = "$got" ] || fail "row counts differ between the two servers; $product still points at its own db"
  say "row counts agree ($(printf '%s\n' "$want" | grep -c .) tables)"

  # The switch: two .env lines, the old file kept beside it.
  cp -p "$envf" "$envf.pre-box-$stamp"
  env_set "$envf" BOX_POSTGRES "$BOX_CONTAINER"
  env_set "$envf" COMPOSE_FILE "$files:$OVERLAY"
  if [ "${BOX_PG_SKIP_COMPOSE:-0}" != 1 ]; then
    local switched; switched="$DOCKER compose $(compose_flags "$INSTALL_DIR" "$files:$OVERLAY")"
    # migrate runs first (as the owner, on the box server) and makes the runtime login there.
    up_and_wait "$switched" || fail "$product did not come up on $BOX_CONTAINER: box-postgres.sh release $product puts it back"
    $compose stop "$SRC_SERVICE" || say "its own db did not stop; stop it by hand (its volume is kept either way)"
  fi
  say "adopted: $product runs on $BOX_CONTAINER; its own db is stopped and its volume kept. The dump is $dump."
}

# ── release ──────────────────────────────────────────────────────────────────
cmd_release() {
  local product=$1; shift
  product_facts "$product"
  INSTALL_DIR=${INSTALL_DIR:-$INSTALL_DIR_DEFAULT}
  local envf="$INSTALL_DIR/.env"
  [ -n "$(env_get "$envf" BOX_POSTGRES)" ] || die "$product does not name BOX_POSTGRES in $envf: nothing to release"
  local files; files=$(env_get "$envf" COMPOSE_FILE)
  local base=${files//:$OVERLAY/}
  local switched; switched="$DOCKER compose $(compose_flags "$INSTALL_DIR" "$files")"
  local compose; compose="$DOCKER compose $(compose_flags "$INSTALL_DIR" "$base")"
  SRC_PG_EXEC=${SRC_PG_EXEC:-$compose exec -T $SRC_SERVICE}
  local stamp; stamp=$(date -u +%Y%m%dT%H%M%SZ)
  local dump="$INSTALL_DIR/backups/box-release-$stamp.dump"
  mkdir -p "$INSTALL_DIR/backups"; chmod 700 "$INSTALL_DIR/backups"
  ( umask 077; : > "$dump" ) # the whole database in the clear: only the owner may read it

  updater_pause "$product"
  if [ "${BOX_PG_SKIP_COMPOSE:-0}" != 1 ]; then
    # shellcheck disable=SC2086
    $switched stop $WRITERS || fail "could not stop $WRITERS"
    $compose up -d --wait "$SRC_SERVICE" || fail "its own db did not start; if its log says the data directory is another Postgres major, that volume is the copy from the day it moved here: rename it aside and run release again (start $WRITERS to go on as before)"
  fi
  # shellcheck disable=SC2086
  $BOX_PG_EXEC pg_dump -U "$OWNER" -Fc "$DB" > "$dump" || fail "pg_dump from $BOX_CONTAINER failed; nothing was changed"
  # Its own server: POSTGRES_USER is that server's superuser, as it always was. The stale copy it kept goes.
  # shellcheck disable=SC2016,SC2086
  $SRC_PG_EXEC sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$1" -d postgres -c "DROP DATABASE IF EXISTS \"$2\" WITH (FORCE)" -c "CREATE DATABASE \"$2\" OWNER \"$1\""' sh "$OWNER" "$DB" \
    || fail "could not recreate $DB on its own server"
  # shellcheck disable=SC2086
  $SRC_PG_EXEC pg_restore -U "$OWNER" -d "$DB" --exit-on-error < "$dump" || fail "the restore into its own db failed; the box copy is untouched"
  [ "$(fingerprint "$BOX_PG_EXEC" "$OWNER" "$DB" | sort)" = "$(fingerprint "$SRC_PG_EXEC" "$OWNER" "$DB" | sort)" ] \
    || fail "row counts differ; .env still points at $BOX_CONTAINER"
  cp -p "$envf" "$envf.pre-release-$stamp"
  env_unset "$envf" BOX_POSTGRES
  env_set "$envf" COMPOSE_FILE "$base"
  if [ "${BOX_PG_SKIP_COMPOSE:-0}" != 1 ]; then
    up_and_wait "$compose" || fail "$product did not come up on its own db"
  fi
  say "released: $product runs on its own db again. Its copy on $BOX_CONTAINER stays until: box-postgres.sh forget $product"
}

# ── forget ───────────────────────────────────────────────────────────────────
cmd_forget() {
  local product=$1
  product_facts "$product"
  INSTALL_DIR=${INSTALL_DIR:-$INSTALL_DIR_DEFAULT}
  [ -z "$(env_get "$INSTALL_DIR/.env" BOX_POSTGRES)" ] || die "$product still names BOX_POSTGRES: release it first"
  box_sql postgres <<SQL || fail "could not drop $DB"
DROP DATABASE IF EXISTS "$DB" WITH (FORCE);
-- The roles the owner made (its runtime login): Postgres 16+ records the creator as an ADMIN member of each.
SELECT format('DROP ROLE %I', r.rolname) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid
  JOIN pg_roles o ON o.oid = m.member WHERE o.rolname = '$OWNER' AND m.admin_option \gexec
DROP ROLE IF EXISTS "$OWNER";
SQL
  if [ "${BOX_PG_SKIP_NETWORK:-0}" != 1 ]; then
    $DOCKER network disconnect "$NETWORK" "$BOX_CONTAINER" 2>/dev/null || true
    $DOCKER network rm "$NETWORK" >/dev/null 2>&1 || true
    grep -vx "$product" "$BOX_DIR/tenants" > "$BOX_DIR/tenants.new" 2>/dev/null || true
    mv -f "$BOX_DIR/tenants.new" "$BOX_DIR/tenants"
    write_tenants
  fi
  say "forgot $product on $BOX_CONTAINER"
}

# ── upgrade ──────────────────────────────────────────────────────────────────
# The whole server to a new major, by dump and restore into a NEW volume. The old volume is never written to and never
# removed: the way back is the old compose file and .env (`rollback`). Never pg_upgrade: it carries the old catalogs
# along, damage included.
#
# Down for as long as the dump and restore take: every container on a product's network to this server is stopped
# first and started again at the end (the suite's one container, or each product's own). An upgrade that fails before
# the switch starts the old server's clients again and leaves nothing but the unused new volume.
server_major() { # container: the major it was made with, empty when there is none
  { $DOCKER inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null || true; } | sed -n 's/^PG_MAJOR=//p' | head -1
}
image_major() { $DOCKER image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" | sed -n 's/^PG_MAJOR=//p' | head -1; }
# The db image a compose file names, its ${VAR:-default} resolved from BOX_DIR/.env.
compose_image() {
  local set_image; set_image=$(env_get "$BOX_DIR/.env" BOX_POSTGRES_IMAGE)
  [ -z "$set_image" ] || { printf '%s\n' "$set_image"; return; }
  sed -n 's/^    image: \${BOX_POSTGRES_IMAGE:-\(.*\)}$/\1/p' "$1" | head -1
}
# Every container on a tenant's network but the server itself, running ones only, one name a line.
client_containers() {
  local p
  while read -r p; do
    [ -n "$p" ] || continue
    $DOCKER network inspect --format '{{range .Containers}}{{println .Name}}{{end}}' "foxden-postgres-$p" || return 1
  done < "$BOX_DIR/tenants" | { grep -v -e '^$' -e "^$BOX_CONTAINER\$" || true; } | sort -u
}
# Every database of the server but its own three.
server_databases() { # container
  $DOCKER exec -i "$1" psql -X -At -U postgres -d postgres -v ON_ERROR_STOP=1 \
    -c "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY 1"
}
# What both servers must agree on, a database at a time: every table's rows and checksum, every sequence's state,
# every object count by kind, and no invalid index.
UPGRADE_FINGERPRINT_SQL="SET timezone = 'UTC'; SET datestyle = 'ISO, YMD'; SET intervalstyle = 'postgres'; SET extra_float_digits = 1; SET bytea_output = 'hex';
SELECT format('SELECT %L, count(*), coalesce(sum(hashtextextended(t::text, 0)), 0) FROM ONLY %I.%I t', 'table ' || n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' ORDER BY n.nspname, c.relname \\gexec
SELECT format('SELECT %L, last_value, is_called FROM %I.%I', 'sequence ' || n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'S' ORDER BY n.nspname, c.relname \\gexec
SELECT 'objects', c.relkind, count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' GROUP BY c.relkind ORDER BY c.relkind;
SELECT 'constraint', contype, convalidated, count(*) FROM pg_constraint WHERE contype IN ('p', 'u', 'f', 'c', 'x') GROUP BY 2, 3 ORDER BY 2, 3;
SELECT 'trigger', count(*) FROM pg_trigger WHERE NOT tgisinternal;
SELECT 'extension', extname FROM pg_extension ORDER BY 2;
SELECT 'invalid index', indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
SELECT 'database', pg_get_userbyid(datdba), encoding, datlocprovider, datcollate, datctype, datlocale, (SELECT string_agg(a::text, ' ' ORDER BY a::text) FROM unnest(coalesce(datacl, acldefault('d', datdba))) a)
FROM pg_database WHERE datname = current_database();"
upgrade_fingerprints() { # container databases outdir: one file a database, side by side
  local d pids="" pid rc=0
  mkdir -p "$3"
  for d in $2; do
    printf '%s\n' "$UPGRADE_FINGERPRINT_SQL" | $DOCKER exec -i "$1" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d "$d" > "$3/$d" & pids="$pids $!"
  done
  for pid in $pids; do wait "$pid" || rc=1; done
  $DOCKER exec -i "$1" psql -X -q -At -U postgres -d postgres -v ON_ERROR_STOP=1 > "$3/_roles" <<'SQL' || rc=1
SELECT 'role', rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconnlimit, md5(coalesce(rolpassword, '')) FROM pg_authid WHERE rolname !~ '^pg_' ORDER BY 2;
SELECT 'member', r.rolname, m.rolname, a.admin_option, a.inherit_option, a.set_option FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member WHERE r.rolname !~ '^pg_' ORDER BY 2, 3;
SELECT 'setting', coalesce(d.datname, '*'), coalesce(r.rolname, '*'), s.setconfig FROM pg_db_role_setting s LEFT JOIN pg_database d ON d.oid = s.setdatabase LEFT JOIN pg_roles r ON r.oid = s.setrole ORDER BY 2, 3;
SQL
  return $rc
}

UPGRADE_CLIENTS="" UPGRADE_NEXT="" UPGRADE_WORK=""
upgrade_undo() { # on every exit before the switch: the old server never stopped, so its clients simply start again
  [ -z "$UPGRADE_NEXT" ] || $DOCKER rm -f "$UPGRADE_NEXT" >/dev/null 2>&1 || true
  # shellcheck disable=SC2086
  [ -z "$UPGRADE_CLIENTS" ] || { say "starting again: $UPGRADE_CLIENTS"; $DOCKER start $UPGRADE_CLIENTS >/dev/null || say "start them by hand: $DOCKER start $UPGRADE_CLIENTS"; }
  [ -z "$UPGRADE_WORK" ] || rm -rf "$UPGRADE_WORK"
}

cmd_upgrade() {
  local from to image stamp volume next dbs clients work d pids pid others
  [ -f "$BOX_DIR/compose.yml" ] || die "no server in $BOX_DIR"
  [ "$($DOCKER inspect --format '{{.State.Health.Status}}' "$BOX_CONTAINER" 2>/dev/null)" = healthy ] || die "$BOX_CONTAINER is not running and healthy"
  image=$(compose_image "$HERE/compose.yml"); [ -n "$image" ] || die "no db image in $HERE/compose.yml"
  $DOCKER image inspect "$image" >/dev/null 2>&1 || $DOCKER pull -q "$image" >/dev/null || die "could not pull $image"
  from=$(server_major "$BOX_CONTAINER"); to=$(image_major "$image")
  if [ -z "$from" ] || [ -z "$to" ]; then die "could not read the two majors (running: '$from', $image: '$to')"; fi
  [ "$from" != "$to" ] || { say "$BOX_CONTAINER already runs Postgres $to: nothing to do"; return 0; }
  [ "$from" -lt "$to" ] || die "$BOX_CONTAINER runs Postgres $from, newer than $image ($to)"
  stamp=$(date -u +%Y%m%dT%H%M%SZ); volume="$BOX_CONTAINER-pg$to-$stamp"; next="$BOX_CONTAINER-next"
  # The new volume holds a copy of everything, and the dumps beside it, on docker's own disk.
  local need free
  need=$($DOCKER exec -i "$BOX_CONTAINER" psql -X -At -U postgres -d postgres -c 'SELECT 2 * sum(pg_database_size(oid)) / 1024 / 1024 + 1024 FROM pg_database' | cut -d. -f1)
  free=$($DOCKER exec -i "$BOX_CONTAINER" df -Pm /var/lib/postgresql/data | awk 'NR == 2 { print $4 }')
  [ "$free" -gt "$need" ] || die "$free MB free on docker's disk, the upgrade wants $need MB"
  dbs=$(server_databases "$BOX_CONTAINER" | tr '\n' ' ')
  [ -n "${dbs// /}" ] || die "no database on $BOX_CONTAINER: remove its volume and run up instead"
  clients=$(client_containers | tr '\n' ' ') || die "could not read who is on this server's networks"
  umask 077; work=$(mktemp -d); UPGRADE_WORK=$work; trap upgrade_undo EXIT

  # The new server first, with nobody on it: a private container with no network, on its own volume.
  $DOCKER volume create "$volume" >/dev/null || fail "could not create $volume"
  $DOCKER rm -f "$next" >/dev/null 2>&1 || true
  UPGRADE_NEXT=$next
  $DOCKER run -d --name "$next" --network none --shm-size 256m -v "$volume:/var/lib/postgresql/data" -e PGDATA=/var/lib/postgresql/data \
    -e "POSTGRES_PASSWORD=$(env_get "$BOX_DIR/.env" BOX_POSTGRES_SUPERUSER_PASSWORD)" "$image" \
    postgres -c password_encryption=scram-sha-256 -c maintenance_work_mem=256MB -c max_wal_size=4GB >/dev/null || fail "could not start $image"
  # The entrypoint's own first server listens on the socket too; only the second one also listens on TCP.
  local up=0 _w
  for _w in $(seq 1 60); do $DOCKER exec "$next" pg_isready -q -h 127.0.0.1 -U postgres && { up=1; break; }; sleep 1; done
  [ "$up" = 1 ] || fail "the new server did not start"

  say "Postgres $from to $to: $dbs"
  say "stopping: ${clients:-nobody}"
  UPGRADE_CLIENTS=$clients
  # shellcheck disable=SC2086
  [ -z "${clients// /}" ] || $DOCKER stop $clients >/dev/null || fail "could not stop $clients"
  others=$($DOCKER exec -i "$BOX_CONTAINER" psql -X -At -U postgres -d postgres \
    -c "SELECT string_agg(datname || ':' || coalesce(usename, '') || ':' || application_name, ', ') FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()") || fail "could not read the sessions"
  [ -z "$others" ] || fail "still connected: $others"

  upgrade_fingerprints "$BOX_CONTAINER" "$dbs" "$work/before" || fail "could not read the old server"
  # The roles, password hashes and memberships included, from one server to the other and never to disk. The superuser is
  # already there with the same password.
  $DOCKER exec -i "$BOX_CONTAINER" pg_dumpall -U postgres --globals-only | sed '/^CREATE ROLE postgres;$/d' \
    | $DOCKER exec -i "$next" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres >/dev/null || fail "could not copy the roles"
  pids=""
  for d in $dbs; do
    ( $DOCKER exec -i "$BOX_CONTAINER" pg_dump -U postgres -Fc --create "$d" | $DOCKER exec -i "$next" sh -c 'cat > "/tmp/$1.dump" \
        && pg_restore -U postgres -d postgres --create --exit-on-error "/tmp/$1.dump" && rm -f "/tmp/$1.dump" \
        && psql -X -q -U postgres -d "$1" -c ANALYZE' sh "$d" ) || { say "could not move $d"; exit 1; } & pids="$pids $!"
  done
  local bad=0
  for pid in $pids; do wait "$pid" || bad=1; done
  [ "$bad" = 0 ] || fail "a database did not move; the old server is as it was"
  printf 'REVOKE CONNECT, TEMPORARY ON DATABASE postgres, template1 FROM PUBLIC;\n' | $DOCKER exec -i "$next" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres || fail "could not shut the server's own databases"
  upgrade_fingerprints "$next" "$dbs" "$work/after" || fail "could not read the new server"
  diff -r "$work/before" "$work/after" >&2 || fail "the two servers differ (above); the old one is as it was"
  say "every row, sequence, role and object agrees"
  $DOCKER stop -t 60 "$next" >/dev/null || fail "the new server did not stop cleanly"
  $DOCKER rm "$next" >/dev/null; UPGRADE_NEXT=""

  # The switch. From here the way back is `rollback`.
  cp -p "$BOX_DIR/compose.yml" "$BOX_DIR/compose.yml.pre-upgrade"
  cp -p "$BOX_DIR/.env" "$BOX_DIR/.env.pre-upgrade"
  (cd "$BOX_DIR" && $DOCKER compose stop) || fail "the old server did not stop"
  install -m 0644 "$HERE/compose.yml" "$BOX_DIR/compose.yml"
  env_set "$BOX_DIR/.env" BOX_POSTGRES_VOLUME "$volume"
  if ! (cd "$BOX_DIR" && $DOCKER compose up -d --wait); then
    say "the upgraded server did not become healthy; putting the old one back"
    restore_server || fail "the old server did not come back either: see $BOX_DIR/compose.yml.pre-upgrade"
    exit 1
  fi
  say "done: $BOX_CONTAINER runs Postgres $to on $volume. The Postgres $from volume is kept, untouched."
  say "to go back (writes made from now on stay on $volume): box-postgres.sh rollback"
}

restore_server() {
  cp -p "$BOX_DIR/compose.yml.pre-upgrade" "$BOX_DIR/compose.yml" && cp -p "$BOX_DIR/.env.pre-upgrade" "$BOX_DIR/.env" \
    && write_tenants && (cd "$BOX_DIR" && $DOCKER compose up -d --wait)
}
cmd_rollback() {
  [ -f "$BOX_DIR/compose.yml.pre-upgrade" ] || die "no upgrade to undo in $BOX_DIR"
  UPGRADE_CLIENTS=$(client_containers | tr '\n' ' ') || die "could not read who is on this server's networks"
  trap upgrade_undo EXIT
  # shellcheck disable=SC2086
  [ -z "${UPGRADE_CLIENTS// /}" ] || $DOCKER stop $UPGRADE_CLIENTS >/dev/null || fail "could not stop $UPGRADE_CLIENTS"
  restore_server || fail "the server from before the upgrade did not become healthy"
  rm -f "$BOX_DIR/compose.yml.pre-upgrade" "$BOX_DIR/.env.pre-upgrade"
  say "rolled back: $BOX_CONTAINER runs Postgres $(server_major "$BOX_CONTAINER") again; the upgraded volume is kept"
}

cmd_status() {
  box_sql postgres <<'SQL'
SELECT d.datname || ' owner=' || pg_get_userbyid(d.datdba) || ' size=' || pg_size_pretty(pg_database_size(d.datname))
  || ' connections=' || (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname)
FROM pg_database d WHERE NOT d.datistemplate AND d.datname <> 'postgres' ORDER BY 1;
SQL
}

main() {
  local cmd=${1:-}; shift || true
  local product="" rest=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --install-dir) INSTALL_DIR=${2:?--install-dir needs a directory}; shift 2 ;;
      --install-dir=*) INSTALL_DIR=${1#*=}; shift ;;
      -*) die "unknown option $1" ;;
      *) if [ -z "$product" ]; then product=$1; else rest+=("$1"); fi; shift ;;
    esac
  done
  case "$cmd" in
    up) cmd_up ;;
    provision) [ -n "$product" ] || die "provision <product>"; cmd_provision "$product" ${rest[@]+"${rest[@]}"} ;;
    adopt) [ -n "$product" ] || die "adopt <product>"; cmd_adopt "$product" ;;
    release) [ -n "$product" ] || die "release <product>"; cmd_release "$product" ;;
    forget) [ -n "$product" ] || die "forget <product>"; cmd_forget "$product" ;;
    upgrade) cmd_upgrade ;;
    rollback) cmd_rollback ;;
    status) cmd_status ;;
    *) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; [ -z "$cmd" ] || exit 2 ;;
  esac
}
main "$@"
