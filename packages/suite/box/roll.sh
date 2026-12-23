#!/usr/bin/env bash
# Apply a build of the suite container on this box (compose.yml here), or say what runs.
#
#   roll.sh <image@digest>   pull it, put it in place of the running build, and wait until every program is up and
#                            answering (the image's healthcheck). If it never gets there, the previous build is started
#                            again and the run fails.
#
#                            A build that brings migrations takes the careful way: stop the suite, dump the databases
#                            they are for, start the new build with no port published, and open it to people once it is
#                            healthy. If it never is, every database it had migrated is put back as it was.
#   roll.sh status           the build that runs, whether it is open to people, and what each program is doing.
#
# Each product migrates its own database as it starts (its `before` step), so the dumps are taken before the new build
# starts, and after the old one has stopped: from the dump until the new build has passed, nobody can write, so going
# back never takes away something a person did. The price is a longer stop: the dumps, and one more start.
#
# Only a build that migrates pays it, and only for the databases it migrates (22 Dec 2026; before, every roll closed
# every product for the dump of all eight). Which those are: each image carries a fingerprint of each product's migration
# files (build.mjs `capture`), and the running build, being healthy, has applied its own. A product whose fingerprint is
# the same in both has nothing to migrate, so going back has nothing to put back. Anything not known for certain (an
# older image, a build that is not healthy, a program no product is found for) is dumped.
# One roll at a time (flock). Run as a user in the docker group with passwordless sudo.
set -euo pipefail

DIR=${SUITE_DIR:-/opt/foxden-suite}
SNAPSHOTS=$DIR/snapshots
KEEP=${SUITE_KEEP_SNAPSHOTS:-3}
WAIT_SECONDS=${SUITE_WAIT_SECONDS:-900}
PG=${SUITE_PG_CONTAINER:-foxden-postgres}
DUMPS_AT_ONCE=${SUITE_DUMPS_AT_ONCE:-3}

note() { echo "OK      $*"; }
die() { echo "REFUSE  $*" >&2; exit 1; }
dc() { (cd "$DIR" && docker compose "$@"); }
# The same project with no port published: the build runs and checks itself, and nothing outside can reach it.
held() {
  printf 'services:\n  suite:\n    ports: !reset []\n' > "$DIR/held.yml"
  local files; files=$(sed -n 's/^COMPOSE_FILE=//p' "$DIR/.env" | tail -1)
  (cd "$DIR" && COMPOSE_FILE="${files:-compose.yml}:held.yml" docker compose "$@")
}
running_image() { sed -n 's/^SUITE_IMAGE=//p' "$DIR/.env" | tail -1; }
set_image() { # ref: SUITE_IMAGE in .env, everything else kept
  { grep -v '^SUITE_IMAGE=' "$DIR/.env" || true; printf 'SUITE_IMAGE=%s\n' "$1"; } > "$DIR/.env.new"
  mv -f "$DIR/.env.new" "$DIR/.env"
}
# The box server as its superuser, over the container's own socket: SQL on stdin, bare values out.
sql() { # database
  docker exec -i "$PG" sh -c 'exec psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1"' _ "$1"
}
# What a database's migration ledger holds (the shared runner's, or drizzle's), as one value; empty without a ledger.
ledger() { # database
  sql "$1" <<'SQL'
SELECT format('SELECT %L || md5(string_agg(t::text, '','' ORDER BY t::text)) FROM %s t', c.relname || ' ', c.oid::regclass)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r' AND (n.nspname, c.relname) IN (('public', 'schema_migrations'), ('drizzle', '__drizzle_migrations'))
ORDER BY 1 \gexec
SQL
}
health() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$(dc ps -q suite)" 2>/dev/null || echo missing; }

if [ "${1:-}" = status ]; then
  echo "build   $(running_image)"
  echo "health  $(health)"
  c=$(dc ps -q suite)
  [ -z "$c" ] || [ -n "$(docker port "$c")" ] || echo "closed  no port is open: a roll was cut off; run it again"
  [ -n "$c" ] && docker exec "$c" node /opt/foxden-suite/healthcheck.mjs || true
  exit 0
fi

IMAGE=${1:?usage: roll.sh <image@digest> | status}
[[ "$IMAGE" =~ ^[a-z0-9./_-]+(:[A-Za-z0-9._-]+)?(@sha256:[0-9a-f]{64})?$ ]] || die "not an image reference: $IMAGE"
[ -f "$DIR/compose.yml" ] && [ -f "$DIR/.env" ] || die "$DIR has no compose.yml or .env (adopt.sh env writes .env)"

exec 9>"$DIR/.roll.lock"
flock -w 1800 9 || die "another roll held $DIR/.roll.lock for 30 minutes"

docker pull --quiet "$IMAGE" >/dev/null || die "could not pull $IMAGE; nothing changed"
note "pulled $IMAGE"

PREVIOUS=$(running_image)

# "<product> <fingerprint>" lines of an image's products; empty for an image made before it carried them.
# shellcheck disable=SC2016  # expanded in the container
FINGERPRINTS='cd /opt/foxden-suite/images 2>/dev/null && for p in *; do [ ! -s "$p/migrations" ] || echo "$p $(cat "$p/migrations")"; done'
OLD="" NEW=""
if [ "$(health)" = healthy ]; then
  OLD=$(docker exec "$(dc ps -q suite)" sh -c "$FINGERPRINTS" 2>/dev/null) || OLD=""
  NEW=$(docker run --rm --network none --entrypoint sh "$IMAGE" -c "$FINGERPRINTS" 2>/dev/null) || NEW=""
fi
# Whether the new build may migrate this program's database: yes, unless both builds carry its product with one fingerprint.
migrates() { # program, its env file's name: library-collab is a program of library
  local p=$1 old new
  while :; do
    old=$(sed -n "s/^$p //p" <<< "$OLD")
    new=$(sed -n "s/^$p //p" <<< "$NEW")
    if [ -n "$old$new" ]; then [ "$old" != "$new" ] || [ "$old" = none ]; return; fi
    case "$p" in *-*) p=${p%-*} ;; *) return 0 ;; esac
  done
}

# Every database a suite product uses, from its own env file (the database is the last part of its DATABASE_URL), what
# its migration ledger holds, and whether this roll dumps it. Read while the old build still serves.
DATABASES=() TO_DUMP=()
declare -A LEDGER DUMPED
for f in $(sudo -n sh -c "ls $DIR/env/*.env"); do
  name=$(basename "$f" .env)
  # A program with no database (its env file has no DATABASE_URL) has nothing to dump.
  sudo -n grep -q '^DATABASE_URL=' "$f" || { note "$name: no database, nothing to dump"; continue; }
  db=$(sudo -n sed -n 's/^DATABASE_URL="\{0,1\}postgres[a-z]*:\/\/[^/]*\/\([A-Za-z0-9_]*\).*/\1/p' "$f" | head -1)
  [ -n "$db" ] || die "$name: no database in its DATABASE_URL; nothing changed"
  if [ -z "${LEDGER[$db]+seen}" ]; then
    LEDGER[$db]=$(ledger "$db") || die "could not read $db's migrations; nothing changed"
    DATABASES+=("$db")
  fi
  # Two programs on one database: one of them migrating is enough, and it is dumped once.
  if [ -z "${DUMPED[$db]:-}" ] && migrates "$name"; then DUMPED[$db]=1; TO_DUMP+=("$db"); fi
done

# A roll cut off part way (a dump that fails, a lost connection) opens whichever build .env names again: the old one
# before the new one started, else the new one, as it stands.
trap 'exit 1' HUP INT TERM PIPE
trap '[ -z "$(running_image)" ] || dc up -d suite >/dev/null 2>&1 || true' EXIT
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
dump() { # database
  local out=$SNAPSHOTS/$STAMP/$1.dump
  ( umask 077; : > "$out" )
  # zstd: a fifth of gzip's time on this suite's databases, and no larger.
  docker exec "$PG" sh -c 'pg_dump -U "$POSTGRES_USER" -Fc --compress=zstd:1 "$1"' _ "$1" > "$out" \
    || { echo "REFUSE  could not dump $1" >&2; return 1; }
  [ "$(stat -c %s "$out")" -gt 1024 ] || { echo "REFUSE  the dump of $1 is $(stat -c %s "$out") bytes" >&2; return 1; }
  note "dumped $1 ($(du -h "$out" | cut -f1))"
}
if [ "${#TO_DUMP[@]}" -gt 0 ]; then
  note "may migrate, so dumped first: ${TO_DUMP[*]}"
  dc stop suite >&2 || die "could not stop the suite"
  # A dump is a whole database in the clear: the folders and files are this user's alone.
  ( umask 077; mkdir -p "$SNAPSHOTS/$STAMP" )
  chmod 700 "$SNAPSHOTS"
  pids=() failed=0
  for db in "${TO_DUMP[@]}"; do
    dump "$db" &
    pids+=($!)
    # The oldest is waited for first, so no more than DUMPS_AT_ONCE run together.
    if [ "${#pids[@]}" -ge "$DUMPS_AT_ONCE" ]; then wait "${pids[0]}" || failed=1; pids=("${pids[@]:1}"); fi
  done
  for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
  [ "$failed" = 0 ] || die "a database could not be dumped"
  ls -1d "$SNAPSHOTS"/*/ 2>/dev/null | sort | head -n -"$KEEP" | xargs -r rm -rf
else
  note "nothing to migrate: no dump, and the suite is not closed for one"
fi

# A program, or its migration, that has failed this often in a row (the supervisor's back-off makes it about a minute) will not come up by waiting,
# and while the new build is held every product is closed.
GIVE_UP_AFTER=6
crash_looping() {
  local c; c=$(dc ps -q suite); [ -n "$c" ] || return 1
  docker exec "$c" node -e 'const {programs={}} = JSON.parse(require("fs").readFileSync("/run/foxden-suite/status.json", "utf8"));
    const down = Object.entries(programs).filter(([, p]) => !p.ready && p.failures >= Number(process.argv[1])).map(([n]) => n);
    if (down.length) console.log("keeps failing: " + down.join(", ")); process.exit(down.length ? 0 : 1)' "$GIVE_UP_AFTER" 2>/dev/null
}

wait_healthy() { # [held]: give up early on a program that keeps failing
  local deadline=$((SECONDS + WAIT_SECONDS)) s
  while [ "$SECONDS" -lt "$deadline" ]; do
    s=$(health)
    [ "$s" = healthy ] && return 0
    if [ "${1:-}" = held ] && crash_looping >&2; then break; fi
    sleep 1
  done
  echo "health  still $(health)" >&2
  local c; c=$(dc ps -q suite); [ -n "$c" ] && docker exec "$c" node /opt/foxden-suite/healthcheck.mjs >&2 || true
  return 1
}

# Puts one database back from this roll's dump. The restore goes into a new database beside the live one, made with the
# live one's owner, locale and extensions and filled by its owner (a product's dump never runs with more rights than the
# product has), and the two swap names in one transaction. Any failure before the swap leaves the live one as it was.
# The runtime login's grants come back with the product's migrate step, which gives them on every start.
put_back() { # database
  local db=$1 back="$1_back" failed="$1_failed_${STAMP,,}" create
  create=$(sql postgres <<SQL
SELECT format('CREATE DATABASE %I OWNER %I TEMPLATE template0 ENCODING %L LOCALE_PROVIDER %s LC_COLLATE %L LC_CTYPE %L%s',
  '$back', pg_get_userbyid(d.datdba), pg_encoding_to_char(d.encoding),
  CASE d.datlocprovider WHEN 'i' THEN 'icu' WHEN 'b' THEN 'builtin' ELSE 'libc' END, d.datcollate, d.datctype,
  CASE d.datlocprovider WHEN 'i' THEN format(' ICU_LOCALE %L', l) WHEN 'b' THEN format(' BUILTIN_LOCALE %L', l) ELSE '' END)
FROM pg_database d, LATERAL (SELECT coalesce(to_jsonb(d) ->> 'datlocale', to_jsonb(d) ->> 'daticulocale') AS l) x
WHERE d.datname = '$db';
SQL
  ) && [ -n "$create" ] || return 1
  if ! { sql postgres <<SQL
DROP DATABASE IF EXISTS "$back";
$create;
REVOKE CONNECT, TEMPORARY ON DATABASE "$back" FROM PUBLIC;
SQL
  } || ! docker exec -i "$PG" sh -c '
      su=$POSTGRES_USER; from=$1; to=$2; f=$(mktemp) && l=$(mktemp) || exit 1
      trap "rm -f \"$f\" \"$l\"" EXIT
      cat > "$f" || exit 1
      owner=$(psql -X -At -U "$su" -d postgres -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '"'"'$to'"'"'") || exit 1
      psql -X -At -U "$su" -d "$from" -c "SELECT format('"'"'CREATE EXTENSION IF NOT EXISTS %I;'"'"', extname) FROM pg_extension WHERE extname <> '"'"'plpgsql'"'"'" \
        | psql -X -q -v ON_ERROR_STOP=1 -U "$su" -d "$to" || exit 1
      pg_restore -l "$f" | grep -Ev "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT - EXTENSION) " > "$l" &&
      exec pg_restore -U "$owner" -d "$to" --exit-on-error -L "$l" "$f"' _ "$db" "$back" < "$SNAPSHOTS/$STAMP/$db.dump" \
    || [ "$(ledger "$back")" != "${LEDGER[$db]}" ]; then
    echo "DROP DATABASE IF EXISTS \"$back\" WITH (FORCE);" | sql postgres || true
    return 1
  fi
  # No new session may start on the live database while the two swap, whoever else on the box uses it.
  if ! sql postgres >/dev/null <<SQL
ALTER DATABASE "$db" ALLOW_CONNECTIONS false;
SELECT pg_terminate_backend(pid, 10000) FROM pg_stat_activity WHERE datname IN ('$db', '$back');
BEGIN;
ALTER DATABASE "$db" RENAME TO "$failed";
ALTER DATABASE "$back" RENAME TO "$db";
COMMIT;
SQL
  then
    # The swap is one transaction, so a failure leaves the live database under its own name: let it be used again.
    printf 'ALTER DATABASE "%s" ALLOW_CONNECTIONS true;\nDROP DATABASE IF EXISTS "%s" WITH (FORCE);\n' "$db" "$back" | sql postgres || true
    return 1
  fi
  echo "DROP DATABASE \"$failed\";" | sql postgres || echo "roll    $db: the failed build's copy is still on the server as $failed" >&2
}

set_image "$IMAGE"
if [ "${#TO_DUMP[@]}" -eq 0 ]; then
  if dc up -d --remove-orphans suite && wait_healthy held; then
    trap - EXIT
    note "the suite runs $IMAGE and every program answers"
    exit 0
  fi
elif held up -d --remove-orphans suite && wait_healthy held; then
  # Proved: the same build again, now with its ports.
  dc up -d suite
  trap - EXIT
  wait_healthy || { echo "roll    $IMAGE passed, then stopped answering once it was opened: it is left running, and nothing was put back" >&2; exit 1; }
  note "the suite runs $IMAGE and every program answers"
  exit 0
fi

dc logs --no-color --tail 80 suite >&2 || true
held stop suite >&2 || true
trap - EXIT # what follows starts the previous build itself
stuck=0
for db in "${DATABASES[@]}"; do
  if [ "$(ledger "$db")" = "${LEDGER[$db]}" ] && { [ -n "${LEDGER[$db]}" ] || [ -z "${DUMPED[$db]:-}" ]; }; then continue; fi
  if [ -z "${DUMPED[$db]:-}" ]; then
    stuck=1
    echo "roll    $db: migrated though its migration files had not changed, so there is no dump of it from this roll" >&2
    continue
  fi
  if put_back "$db"; then
    echo "roll    $db: put back as it was before this roll" >&2
  else
    stuck=1
    echo "roll    $db: could NOT be put back, so it stays as the new build left it; its dump is $SNAPSHOTS/$STAMP/$db.dump" >&2
  fi
done
if [ -n "$PREVIOUS" ]; then
  echo "roll    $IMAGE is not healthy: starting $PREVIOUS again" >&2
  set_image "$PREVIOUS"
  dc up -d suite
  wait_healthy && echo "roll    $PREVIOUS runs again" >&2 || echo "roll    $PREVIOUS is not healthy either" >&2
fi
[ "$stuck" = 0 ] || echo "roll    a database above still needs a person" >&2
exit 1
