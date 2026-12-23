#!/usr/bin/env bash
# shellcheck shell=bash
# The fleet's ONE backup/restore body: the flow every den product's
# deploy/backup.sh and deploy/restore.sh run, with the per-product facts
# (names, stems, floors, wording) supplied by the product's thin scripts.
# Until Nov 2026 this flow existed as ten hand-maintained copies (five
# products x backup + restore) that drifted in wording and in bug fixes;
# this file is the collapse. Arctic, Cape, Library, Pulse and Cloud keep
# their own scripts: their backup designs are genuinely different (dual
# SQLite/Postgres stores, recordings modes, a content-addressed blob proof,
# an S3 mirror, a 16-line flock design), not parameterisations of this one.
#
# HOW A PRODUCT USES IT (the pg-major-upgrade.sh pattern):
#   products/<id>/deploy/backup.sh           thin shim: sets BR_* variables,
#                                           then . "$(dirname "$0")/backup-restore.sh"
#   products/<id>/deploy/restore.sh          same, with BR_ROLE=restore
#   products/<id>/deploy/backup-restore.sh   symlink to THIS file
# Deploys copy deploy/ with `rsync -aL` (the symlink arrives as the file),
# and `foxden init` stages all three from the bytes embedded in
# src/stack/files.ts. Cron and `foxden backup --now` run the shim; the shim
# sources its sibling, so none of them cares about the working directory.
#
# THE CONTRACT WITH THE CLI (tools/foxden/src/commands/backup.ts, restore.ts):
# spawned as an argv array with stdio inherited; COMPOSE_DIR arrives in the
# environment; the exit code is reported verbatim (2 = refused before docker,
# 1 = failed mid-run, 0 = done); nothing parses the script's stdout, but the
# artifact names are a contract: `<stem>-<stamp>.dump[.gpg]` plus the files
# sibling `<files-stem>-<stamp>.tar[.gpg]` in <installDir>/backups. The
# product contract tests (deploy/tests/*.sh) pin the messages; every string
# a product's shim can change is a BR_* variable, and a product's shim and
# this body must agree.
#
# THE SHIM CONTRACT. Variables (required unless noted; the body refuses,
# naming the variable, when one is missing):
#   both roles:
#     BR_ROLE                      backup | restore
#     BR_NOTIFY_FAIL_NAME          who the failure alert names    (codefox-crm)
#     BR_NOTIFY_LOCAL_NAME         who the local-only alert names (fennec)
#     BR_PASSPHRASE_DEFAULT        the suite's convention path, used only
#                                  when it exists (/etc/foxden/<id>-backup.pass)
#     BR_PGUSER, BR_PGDATABASE     the database
#     BR_DUMP_STEM                 artifact stem (codefox_crm): files are
#                                  `<stem>-<stamp>.dump[.gpg]`
#     BR_COMPOSE_FILE_DEFAULT      the deploy compose file
#     BR_FILES_MODE                app (tar via the app container) | volume
#                                  (tar via a throwaway container mounting the
#                                  data volume read-only) | none (database only)
#   backup:
#     BR_FILES_STEM                files artifact stem (codefox_crm-uploads);
#                                  required unless BR_FILES_MODE=none
#     BR_FILES_NOUN                uploads | artifact: the word in the backup's
#                                  files-half messages
#     BR_FILES_PATH_DEFAULT        /app/uploads, /data: where the files half
#                                  tars from, inside the container
#     BR_FILES_EMPTY_FMT           printf format of the empty-files-archive
#                                  refusal; app mode gets <path> <service>,
#                                  volume mode gets <volume>
#     BR_RETAIN_DUMP_GLOB          retention glob for dumps (codefox_crm-*;
#                                  Corsac's is corsac-2*, deliberately disjoint
#                                  from its compose backup service's sql.gz)
#     BR_RETAIN_FILES_GLOB         retention glob for the files half
#     BR_OFFSITE_WORD              off-site | off-box: Corsac's log wording
#     BR_OFFSITE_FAIL=yes          (optional) a failed rclone upload fails the
#                                  run (Admin: the identity crown jewel)
#     BR_APP_SERVICE               (app mode) the service that mounts the files
#     BR_DATA_VOLUME               (volume mode) the compose-namespaced volume
#     BR_VOLUME_IMAGE              (volume mode) the throwaway tar image
#   restore:
#     BR_APP_SERVICES              every service holding a connection
#     BR_ARCHIVE_WORD              CRM | Pampas | ...: "$base is not a <word>
#                                  archive"
#     BR_UP_PLAN_WORDS             the dry-run up -d line's bracketed words
#     BR_PRE_DB_ENCRYPT_FAIL       pre-restore gpg failure message
#     BR_PRE_DB_PLACE_FAIL         pre-restore mv failure message
#     BR_R_FILES_NOUN              (files modes) uploads | data: the restore's
#                                  files-half word
#     BR_R_FILES_LABEL             (files modes) the dry-run plan's label
#     BR_LOSE_WORDS                (files modes) what a dump-only restore loses
#                                  ("every proposal and partner agreement")
#     BR_PRE_COPY_NOUN             (files modes) the live copy-aside message's
#                                  noun (uploads | data volume)
#     BR_PRE_COPY_SHORT            (files modes) its short form (uploads | data)
#     BR_SIBLING_FETCH=yes         (optional) fetch a missing files sibling
#                                  from BACKUP_RCLONE_REMOTE (CRM)
#     BR_OVERLAY_TELL              (optional) a compose file whose presence
#                                  beside the stack means `up -d` needs it too
#                                  (docker-compose.foxden.yml, CRM)
#     BR_OFFSITE_RESTORE=yes       (optional) accept --offsite: pull the newest
#                                  archive from the remote first (Admin)
#     BR_RESTORE_ENV_EXTRA_KEYS    (optional) pipe-wrapped extra .env keys
#                                  (|MIN_TABLES|MIN_LEADS|...), so a floor a
#                                  box keeps in .env binds the live restore
#   restore hooks (functions the shim defines; the body calls them):
#     br_floor_defaults            apply the product's MIN_* defaults AFTER the
#                                  .env loader (so .env wins, as compose reads)
#     br_floors_plan_line          the dry-run plan's floors line
#     br_plan_extra_notes          (optional) extra dry-run plan lines
#     br_floor_checks              the product's floor queries and comparisons
#                                  (including, for files modes, the files
#                                  count), between the template's
#                                  tables/migrations floors and the OK line
#     br_ok_log                    the final OK line
#
# Env seams every product keeps (self-tests and drills point them at
# throwaway containers): COMPOSE_DIR, COMPOSE_FILE, DB_SERVICE, PGUSER,
# PGDATABASE, BACKUP_DIR, BACKUP_DB_EXEC, BACKUP_FILES_EXEC, RESTORE_COMPOSE,
# RESTORE_DB_EXEC, RESTORE_FILES_RUN, BACKUP_DATA_VOLUME, UPLOADS_PATH,
# DATA_PATH, and the MIN_* floors. The files path honours DATA_PATH first
# then UPLOADS_PATH, so both spellings of override keep working.

# ── the role and the product's facts ────────────────────────────────────────
case "${BR_ROLE:-}" in
  backup|restore) ;;
  *)
    echo "backup-restore.sh: sourced by a product's deploy/backup.sh or deploy/restore.sh," >&2
    echo "backup-restore.sh: which set BR_ROLE and the BR_* product variables first; run those." >&2
    exit 64 ;;
esac

br_need() { # <var> <what it is>: a missing shim variable names itself
  if [ -z "${!1:-}" ]; then
    echo "backup-restore.sh: $BR_ROLE shim did not set $1 ($2)" >&2
    exit 64
  fi
}
br_need BR_NOTIFY_FAIL_NAME    "who the failure alert names"
br_need BR_NOTIFY_LOCAL_NAME   "who the local-only alert names"
br_need BR_PASSPHRASE_DEFAULT  "the convention passphrase path"
br_need BR_PGUSER              "the database user"
br_need BR_PGDATABASE          "the database name"
br_need BR_DUMP_STEM           "the dump artifact stem"
br_need BR_COMPOSE_FILE_DEFAULT "the deploy compose file"
br_need BR_FILES_MODE          "app | volume | none"
case "$BR_FILES_MODE" in
  app|volume|none) ;;
  *) echo "backup-restore.sh: BR_FILES_MODE must be app, volume or none (got $BR_FILES_MODE)" >&2; exit 64 ;;
esac
if [ "$BR_ROLE" = backup ]; then
  br_need BR_RETAIN_DUMP_GLOB  "the dump retention glob"
  case "$BR_FILES_MODE" in
    app)    br_need BR_FILES_STEM       "the files artifact stem"
            br_need BR_APP_SERVICE      "the service that mounts the files"
            br_need BR_FILES_NOUN       "uploads | artifact"
            br_need BR_FILES_PATH_DEFAULT "the in-container files path" ;;
    volume) br_need BR_FILES_STEM       "the files artifact stem"
            br_need BR_DATA_VOLUME      "the data volume"
            br_need BR_VOLUME_IMAGE     "the throwaway tar image"
            br_need BR_FILES_NOUN       "uploads | artifact"
            br_need BR_FILES_PATH_DEFAULT "the in-container files path" ;;
  esac
else
  br_need BR_APP_SERVICES      "the services holding a connection"
  br_need BR_ARCHIVE_WORD      "the product's archive word"
  br_need BR_UP_PLAN_WORDS     "the dry-run up -d line's words"
  br_need BR_PRE_DB_ENCRYPT_FAIL "the pre-restore gpg failure message"
  br_need BR_PRE_DB_PLACE_FAIL   "the pre-restore mv failure message"
  case "$BR_FILES_MODE" in
    app|volume)
      br_need BR_R_FILES_NOUN   "uploads | data"
      br_need BR_R_FILES_LABEL  "the plan's files label"
      br_need BR_LOSE_WORDS     "what a dump-only restore loses"
      br_need BR_PRE_COPY_NOUN  "the copy-aside noun"
      br_need BR_PRE_COPY_SHORT "the copy-aside short noun" ;;
  esac
  type br_floor_defaults   >/dev/null 2>&1 || { echo "backup-restore.sh: restore shim must define br_floor_defaults" >&2; exit 64; }
  type br_floors_plan_line >/dev/null 2>&1 || { echo "backup-restore.sh: restore shim must define br_floors_plan_line" >&2; exit 64; }
  type br_floor_checks     >/dev/null 2>&1 || { echo "backup-restore.sh: restore shim must define br_floor_checks" >&2; exit 64; }
  type br_ok_log           >/dev/null 2>&1 || { echo "backup-restore.sh: restore shim must define br_ok_log" >&2; exit 64; }
fi

set -euo pipefail
umask 077   # dumps hold the whole database in the clear until encrypted

# The install dir the shim was staged into (deploy/ sits one level below the
# compose file), so the same file is right wherever it is staged: the fleet
# box's /opt/<product> or a `foxden init` install dir. An explicit COMPOSE_DIR
# in the environment still wins.
COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

# ── shared helpers ──────────────────────────────────────────────────────────
log()    { echo "$(date -Is) $BR_ROLE: $*"; }
notify() { [ -n "${BACKUP_ALERT_CMD:-}" ] && BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; }
if [ "$BR_ROLE" = restore ]; then
  # Two exits, two meanings: `refuse` fires before docker has been asked to do
  # anything (2); `fail` after (1). `foxden backup restore` reports the code
  # verbatim.
  refuse() { echo "$(date -Is) restore: refusing: $*" >&2; exit 2; }
fi
fail()   { echo "$(date -Is) $BR_ROLE: FATAL: $*" >&2; exit 1; }

# Cron runs with a bare environment, so pull the BACKUP_* config out of the
# deploy .env ourselves. Parsed, never executed (a stray value can't run); the
# real environment wins (keeps the self-test overridable). Handles a final
# line with no trailing newline and trims surrounding whitespace on key and
# value.
#
# A value is read the way compose reads the same file: one that opens with a
# quote is the text up to the matching quote, and any other ends at the first
# `#` that follows whitespace. (A loader that strips one quote off each end
# instead loads a quoted BACKUP_ALERT_CMD with its trailing comment as an
# unterminated quote, and every alert dies as a sh syntax error that notify()
# swallows. This is the fixed parser; four products carried the old one until
# the collapse, so their quoted .env values now read the way compose would
# read them.)
# No backslash escapes inside quotes; none of these values needs one.
load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v t
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"   # trim key
    # Membership by delimiter-wrapped substring, not a case pattern: bash
    # takes an arm's `|` separators from the source text only, never from an
    # expansion, so a pattern built from BR_ENV_KEYS would match nothing.
    case "$BR_ENV_KEYS" in
      *"|$k|"*)
        [ -n "${!k:-}" ] && continue                                # real env wins
        v=${v%%$'\r'}                                               # drop CR
        t="${v#"${v%%[![:space:]]*}"}"                              # leading space off
        case "$t" in
          \"*) t=${t#\"}; v=${t%%\"*} ;;                            # "quoted": up to the close
          \'*) t=${t#\'}; v=${t%%\'*} ;;                            # 'quoted': likewise
          *)   v=${v%%[[:space:]]#*}                                # drop a ` # comment`
               v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}" ;;  # trim value
        esac
        export "$k=$v" ;;
    esac
  done < "$f"
}
BR_ENV_KEYS="|BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD|COMPOSE_FILE|BOX_POSTGRES${BR_RESTORE_ENV_EXTRA_KEYS:-}|"
load_backup_env

# The suite's convention passphrase path when nothing names one: a box set up
# that way carries no line in .env, and a restore has to open what its
# backups wrote. BACKUP_PASSPHRASE_DEFAULT (an env override) moves it for the
# contract tests, which must not pick up the passphrase of whatever box they
# happen to run on. Only when it exists: a default that is missing must fall
# through to the no-passphrase refusal below, not be reported as a
# misconfigured file.
if [ -z "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -z "${BACKUP_PASSPHRASE:-}" ] \
   && [ -e "${BACKUP_PASSPHRASE_DEFAULT:-$BR_PASSPHRASE_DEFAULT}" ]; then
  BACKUP_PASSPHRASE_FILE=${BACKUP_PASSPHRASE_DEFAULT:-$BR_PASSPHRASE_DEFAULT}
fi

DB_SERVICE=${DB_SERVICE:-db}
BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}

# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║ THE BACKUP                                                                 ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
if [ "$BR_ROLE" = backup ]; then

# Never leave plaintext behind, and shout on any failure (cron mail can't see
# a swallowed log; an alert command, if set, is the active channel).
#
# A list rather than one `raw`, because there are two plaintexts and a run
# that dies between them must still not leave either on disk.
plaintexts=()

# What became of this run's off-site copy, left beside the backups for
# `foxden backup` and the Backups page of Codefox Admin that reads it: which
# run (its stamp, the one in every artifact's name), when, whether every
# artifact it tried reached the destination, and rclone's last line when one
# did not. Only a run that tried a copy writes it, so a run with no remote
# leaves the last answer as it was. Nothing here reads it back, and a box
# that cannot write it loses a status line, never a backup.
OFFSITE_RESULT=""
OFFSITE_DETAIL=""
write_offsite_state() {
  [ -n "$OFFSITE_RESULT" ] || return 0
  local f="$BACKUP_DIR/.offsite-copy"
  {
    printf 'stamp=%s\n' "$STAMP"
    printf 'at=%s\n' "$(date -Is)"
    printf 'result=%s\n' "$OFFSITE_RESULT"
    printf 'detail=%s\n' "$OFFSITE_DETAIL"
  } > "$f.part" 2>/dev/null && mv -f "$f.part" "$f" 2>/dev/null || true
}

on_exit() {
  local rc=$? p
  write_offsite_state
  if [ "$rc" -ne 0 ]; then
    # Shred the working plaintext ONLY on failure. On a successful
    # unencrypted run the plaintext IS the artifact: shredding it here
    # deleted every backup this script has ever "successfully" taken, while
    # still logging `ok:`. Three stacks (codefox-recall, acme-arctic,
    # codefox-auth) had zero retained backups on 28 Aug 2026 because of
    # this. The encrypted path already shreds the plaintext itself inside
    # encrypt(), so nothing is left behind there either way.
    for p in ${plaintexts+"${plaintexts[@]}"}; do
      [ -e "$p" ] && { shred -u "$p" 2>/dev/null || rm -f "$p"; }
    done
    echo "$(date -Is) backup: run FAILED (rc=$rc) on $(hostname)" >&2
    notify "$BR_NOTIFY_FAIL_NAME backup FAILED rc=$rc host=$(hostname)"
  fi
}
trap on_exit EXIT

# `-f <file>` explicitly on every compose call. Compose only auto-discovers
# compose.yaml / compose.yml / docker-compose.{yaml,yml}; without the flag a
# bare `docker compose exec` exits with "no configuration file provided: not
# found" and the script dies at its first data command, producing nothing
# while looking like a config problem.
COMPOSE_FILE=${COMPOSE_FILE:-$BR_COMPOSE_FILE_DEFAULT}
PGUSER=${PGUSER:-$BR_PGUSER}
PGDATABASE=${PGDATABASE:-$BR_PGDATABASE}

# How to reach pg_dump. Prod default runs it inside the db container; the
# self-test overrides this to a plain `docker exec` against a throwaway
# container. Left unquoted on purpose so the words split into argv.
# COMPOSE_FILE is colon-separated (an overlay, the box server's), so each file gets its own -f.
backup_compose="docker compose"
IFS=: read -ra _bfiles <<< "$COMPOSE_FILE"
for _f in "${_bfiles[@]}"; do backup_compose="$backup_compose -f $_f"; done
# On the box's one Postgres (BOX_POSTGRES, set by packages/postgres/box/box-postgres.sh adopt) the dump runs in that
# container by name, as this product's owner; its own `db` is stopped there and would dump a stale copy.
if [ -n "${BOX_POSTGRES:-}" ]; then
  DB_EXEC=${BACKUP_DB_EXEC:-docker exec -i $BOX_POSTGRES}
else
  DB_EXEC=${BACKUP_DB_EXEC:-$backup_compose exec -T $DB_SERVICE}
fi

# The files half, three ways. app: read the volume through the running app
# container, because it lives in a Docker named volume whose host path is
# under /var/lib/docker/volumes/<project>_<name>/_data, and hardcoding that
# means guessing the compose project prefix and reaching into Docker's own
# storage. volume: a throwaway container mounting it read-only, because a
# backup must not depend on the app container being up. none: this product's
# rows hang off nothing (Admin: `pgdata` is the whole product).
# `-u root` in app mode because a backup must not be defeated by file
# ownership; reading is all it does.
case "$BR_FILES_MODE" in
  app)
    # UPLOADS_PATH is the historical override name, DATA_PATH Corsac's; the
    # shim carries the default. Both spellings keep working.
    BR_FILES_PATH=${DATA_PATH:-${UPLOADS_PATH:-$BR_FILES_PATH_DEFAULT}}
    APP_SERVICE=${APP_SERVICE:-$BR_APP_SERVICE}
    FILES_EXEC=${BACKUP_FILES_EXEC:-$backup_compose exec -T -u root $APP_SERVICE} ;;
  volume)
    BR_FILES_PATH=${DATA_PATH:-${UPLOADS_PATH:-$BR_FILES_PATH_DEFAULT}}
    DATA_VOLUME=${BACKUP_DATA_VOLUME:-$BR_DATA_VOLUME}
    FILES_EXEC=${BACKUP_FILES_EXEC:-docker run --rm -v $DATA_VOLUME:$BR_FILES_PATH:ro $BR_VOLUME_IMAGE} ;;
  none) ;;
esac

# Passphrase: a root-only file wins over an inline var. If a file is named but
# missing/empty that's a misconfiguration: fail loudly rather than silently
# producing an unencrypted, un-shipped backup.
PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  [ -s "$BACKUP_PASSPHRASE_FILE" ] || fail "BACKUP_PASSPHRASE_FILE=$BACKUP_PASSPHRASE_FILE is missing or empty — refusing to run an unencrypted backup"
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi

# Fail closed when NO passphrase is configured at all.
#
# A set-but-empty BACKUP_PASSPHRASE_FILE has always been refused above; an
# absent one used to fall straight through and write a plaintext dump of the
# whole database, silently, on the nightly cron. The two cases are the same
# mistake and deserve the same answer. BACKUP_ALLOW_PLAINTEXT=1 is the
# explicit opt-out for a box where that is genuinely wanted (a scratch
# environment, a restore drill) — it has to be typed, which is the point.
if [ -z "$PASSPHRASE" ] && [ "${BACKUP_ALLOW_PLAINTEXT:-0}" != "1" ]; then
  fail "no BACKUP_PASSPHRASE_FILE or BACKUP_PASSPHRASE is set — refusing to write an unencrypted backup (set BACKUP_ALLOW_PLAINTEXT=1 if that is really what you want)"
fi

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

STAMP=$(date +%Y%m%d-%H%M%S)

# Encrypt one plaintext artifact and echo the file to keep and ship. Shreds
# the plaintext on success. A helper rather than a block written twice: the
# two artifacts differ only in how they are produced, never in how they are
# protected, and two copies of this would be two places to forget the shred.
encrypt() {
  local plain=$1
  if [ -z "$PASSPHRASE" ]; then printf '%s' "$plain"; return 0; fi
  # Written to `.part` and renamed only once gpg exits clean. A run killed
  # mid-encryption must not leave a truncated file under a name that looks
  # like a backup — restore-verify takes the NEWEST artifact, so a partial
  # would shadow the good one from the night before and turn a successful
  # backup into a failing verify.
  # Every step is checked by hand, because `set -e` does NOT reach inside
  # this function: it runs in the command substitution of an assignment
  # (`db_final=$(encrypt ...)`), and bash does not propagate -e into one. A
  # failed gpg or mv would otherwise leave `printf` as the last command, the
  # function would return 0, and the caller would log `encrypted ->` and
  # `ok:` for an artifact that was never written.
  printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes \
    --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$plain.gpg.part" "$plain" \
    || { rm -f "$plain.gpg.part"; return 1; }
  mv -f "$plain.gpg.part" "$plain.gpg" || return 1
  shred -u "$plain" 2>/dev/null || rm -f "$plain"
  printf '%s' "$plain.gpg"
}

# Copy one artifact off-site (Corsac's log word for it: off-box), encrypted
# only. Unencrypted never leaves the box.
offsite() {
  local artifact=$1 is_encrypted=$2
  # An unset remote is not "nothing to do" — it is the one gap that makes
  # every other guarantee in this script worthless against box loss. Record
  # it so the tail can refuse to report success (see the heartbeat block).
  if [ -z "${BACKUP_RCLONE_REMOTE:-}" ]; then
    OFFSITE_MISSING=yes
    return 0
  fi
  if [ "$is_encrypted" != "yes" ]; then
    log "WARNING: $BR_OFFSITE_WORD skipped for $(basename "$artifact") — refusing to upload unencrypted."
    return 0
  fi
  # rclone's own words are kept, and still reach the log, so a failed copy
  # can say why afterwards (write_offsite_state).
  local said rc=0
  said=$(rclone copy "$artifact" "$BACKUP_RCLONE_REMOTE" --no-traverse 2>&1) || rc=$?
  [ -z "$said" ] || printf '%s\n' "$said" >&2
  if [ "$rc" -ne 0 ]; then
    OFFSITE_RESULT=failed
    OFFSITE_DETAIL=$(printf '%s\n' "$said" | tail -n 1 | tr -d '\r' | cut -c1-300)
    if [ "${BR_OFFSITE_FAIL:-no}" = yes ]; then
      # Named, not left to the exit code: "run FAILED rc=1" says nothing about
      # which half broke, and this half is the one that decides whether box
      # loss is survivable (Admin: the identity crown jewel).
      fail "$BR_OFFSITE_WORD upload of $(basename "$artifact") to $BACKUP_RCLONE_REMOTE failed — this backup exists ONLY on this box"
    fi
    # rclone's own exit code, as when `set -e` ended the run on it.
    exit "$rc"
  fi
  OFFSITE_RESULT=ok
  log "$BR_OFFSITE_WORD -> $BACKUP_RCLONE_REMOTE/$(basename "$artifact")"
}

if [ -z "$PASSPHRASE" ]; then
  # Never silently ship plaintext off-site. Keep local copies (no worse than
  # the old behaviour), but refuse to upload and shout so the gap gets fixed.
  log "WARNING: no BACKUP_PASSPHRASE[_FILE] set — backups are UNENCRYPTED and stay local only."
  encrypted=no
else
  encrypted=yes
fi
[ -n "${BACKUP_RCLONE_REMOTE:-}" ] || log "WARNING: BACKUP_RCLONE_REMOTE unset — no $BR_OFFSITE_WORD copy (local-only backup)."

# ── 1. the database ──────────────────────────────────────────────────────────
# Each artifact is shipped as soon as it is good, rather than both at the
# end. Under `set -e` a failure in the files half would otherwise abort the
# run before the off-site block and leave the night's encrypted database
# dump sitting only on the box — the files half failing must not cost the
# database its copy off-site.
raw="$BACKUP_DIR/$BR_DUMP_STEM-$STAMP.dump"
plaintexts+=("$raw")

# shellcheck disable=SC2086
$DB_EXEC pg_dump -U "$PGUSER" --format=custom "$PGDATABASE" > "$raw"

# Sanity-gate before we trust this file: a non-empty, real custom-format
# archive (catches a 0-byte dump, an HTML/error body, or a write truncated at
# the head). Full-data completeness is proven separately by restore-verify.sh.
[ -s "$raw" ] || fail "pg_dump produced an empty file"
head -c5 "$raw" | grep -q '^PGDMP' || fail "dump is not a valid custom-format archive (no PGDMP header)"
log "dumped $(basename "$raw") ($(du -h "$raw" | cut -f1))"

db_final=$(encrypt "$raw") \
  || fail "encryption of $(basename "$raw") failed — refusing to record this run as a backup"
[ "$db_final" != "$raw" ] && log "encrypted -> $(basename "$db_final")"
offsite "$db_final" "$encrypted"

# ── 2. the files half (products whose rows point at a volume) ───────────────
if [ "$BR_FILES_MODE" != none ]; then
  # `tar -cf -` streamed out of the container, not `docker cp`: no temporary
  # copy inside the container, and an empty directory still produces a valid
  # (small) archive rather than an error.
  raw_files="$BACKUP_DIR/$BR_FILES_STEM-$STAMP.tar"
  plaintexts+=("$raw_files")
  # `docker run -v` makes a missing volume, empty: the run would log `ok:` for an archive of nothing.
  if [ "$BR_FILES_MODE" = volume ] && [ -z "${BACKUP_FILES_EXEC:-}" ]; then
    docker volume inspect "$DATA_VOLUME" >/dev/null || fail "no volume named $DATA_VOLUME on this box — its $BR_FILES_NOUN cannot be backed up"
  fi

  # shellcheck disable=SC2086
  $FILES_EXEC tar -cf - -C "$BR_FILES_PATH" . > "$raw_files"

  # Same shape of gate as the dump: non-empty, and a tar the tool can
  # actually read to the end. `tar -t` walks every header, so a stream
  # truncated part-way through fails here rather than at restore time.
  if [ "$BR_FILES_MODE" = app ]; then
    [ -s "$raw_files" ] || fail "$(printf "$BR_FILES_EMPTY_FMT" "$BR_FILES_PATH" "$APP_SERVICE")"
  else
    [ -s "$raw_files" ] || fail "$(printf "$BR_FILES_EMPTY_FMT" "$DATA_VOLUME")"
  fi
  tar -tf "$raw_files" >/dev/null 2>&1 || fail "$BR_FILES_NOUN archive is not a readable tar (truncated or an error body)"
  log "archived $(basename "$raw_files") ($(du -h "$raw_files" | cut -f1), $(tar -tf "$raw_files" | grep -cv '/$') files)"

  files_final=$(encrypt "$raw_files") \
    || fail "encryption of $(basename "$raw_files") failed — refusing to record this run as a backup"
  [ "$files_final" != "$raw_files" ] && log "encrypted -> $(basename "$files_final")"
  offsite "$files_final" "$encrypted"
fi

# ── 3. retention, local and off-site ─────────────────────────────────────────
# The globs are the shim's, and disjoint by construction: Corsac's dump glob
# is `corsac-2*` so it never matches its compose `backup` service's
# corsac-YYYY-MM-DD.sql.gz or the deploy's pre-deploy-*.gz, and neither glob
# can prune the other half's artifact.
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ] && [ "$encrypted" = "yes" ]; then
  if [ "$BR_FILES_MODE" != none ]; then
    # shellcheck disable=SC2086
    rclone delete "$BACKUP_RCLONE_REMOTE" --min-age "${KEEP_DAYS}d" \
      --include "$BR_RETAIN_DUMP_GLOB.dump.gpg" --include "$BR_RETAIN_FILES_GLOB.tar.gpg" 2>/dev/null || true
  else
    # shellcheck disable=SC2086
    rclone delete "$BACKUP_RCLONE_REMOTE" --min-age "${KEEP_DAYS}d" \
      --include "$BR_RETAIN_DUMP_GLOB.dump.gpg" 2>/dev/null || true
  fi
fi

# Local retention. -maxdepth 1: the backups directory is flat, and a nested
# match (a drill's workdir) is not this run's artifact.
if [ "$BR_FILES_MODE" != none ]; then
  find "$BACKUP_DIR" -maxdepth 1 \( -name "$BR_RETAIN_DUMP_GLOB.dump*" -o -name "$BR_RETAIN_FILES_GLOB.tar*" \) \
    -mtime +"$KEEP_DAYS" -delete
  log "ok: $(basename "$db_final") + $(basename "$files_final")"
else
  find "$BACKUP_DIR" -maxdepth 1 -name "$BR_RETAIN_DUMP_GLOB.dump*" -mtime +"$KEEP_DAYS" -delete
  log "ok: $(basename "$db_final")"
fi

# The dead-man's switch fires only for a backup that actually left the box.
# A local-only copy is not protection against losing the VM, and the whole
# value of a heartbeat is that its ABSENCE pages someone — so a run that
# never reached an off-site remote must not send one. With
# BACKUP_RCLONE_REMOTE unset this stack therefore reads as DOWN upstream,
# which is exactly true: nothing leaves this disk. Configure the remote
# (four .env lines) and it goes green.
if [ "${OFFSITE_MISSING:-no}" = yes ]; then
  log "WARNING: BACKUP_RCLONE_REMOTE is unset, so this backup is LOCAL ONLY and does not survive box loss. Success heartbeat deliberately suppressed."
  notify "$BR_NOTIFY_LOCAL_NAME backup is LOCAL ONLY: no off-site remote configured host=$(hostname)"
else
  [ -n "${BACKUP_HEARTBEAT_CMD:-}" ] && sh -c "$BACKUP_HEARTBEAT_CMD" >/dev/null 2>&1 || true
fi
exit 0
fi

# ╔═══════════════════════════════════════════════════════════════════════════╗
# ║ THE RESTORE                                                                ║
# ╚═══════════════════════════════════════════════════════════════════════════╝
# The CLI verifies the archive with restore-verify.sh first, then hands the
# SAME path to this script and treats exit 0 as "the product now runs on this
# box with that data". In order, and why in that order:
#   1. decrypt into a private workdir and check the headers: cheap refusals
#      first, and nothing on the box has changed if they fire.
#   2. stop every service holding a connection. A DROP under live
#      connections either fails or strands a writer mid-transaction. `db`
#      stays up: pg_restore needs it.
#   3. copy the LIVE data aside, encrypted with the same passphrase.
#      Nothing is dropped before it exists. It is itself a valid argument to
#      this script, so an unwanted restore is one command to undo. Retention
#      never prunes it (the backup's glob is `<stem>-*`).
#   4. drop + recreate the database and pg_restore with --exit-on-error —
#      exactly what restore-verify.sh does into its throwaway container.
#   5. replace the files volume's contents through a one-off app container
#      (it is a named volume; the backup's header says why not the host
#      path). Products with BR_FILES_MODE=none skip this and the pair
#      becomes the single database copy.
#   6. `docker compose up -d`: migrate runs forward over the restored schema
#      (an older archive on a newer image is the normal case), then the rest.
#   7. read restore-verify.sh's floors back off the LIVE stack, and refuse
#      to exit 0 below them.

work=""
stopped=no   # app services have been stopped
touched=no   # the live database has been dropped (the point of no return)
pre_db=""; pre_files=""
on_exit() {
  local rc=$?
  [ -n "$work" ] && rm -rf "$work"
  if [ "$rc" -ne 0 ]; then
    if [ "$touched" = yes ]; then
      if [ "$BR_FILES_MODE" != none ]; then
        echo "$(date -Is) restore: the live database was REPLACED and the app services are STOPPED." >&2
        echo "$(date -Is) restore: the data as it was before this run: $pre_db + $pre_files" >&2
      else
        echo "$(date -Is) restore: the live database was REPLACED and the app is STOPPED." >&2
        echo "$(date -Is) restore: the data as it was before this run: $pre_db" >&2
      fi
      echo "$(date -Is) restore: to go back: $0 $pre_db" >&2
    elif [ "$stopped" = yes ]; then
      # Nothing in the live data changed, so the product goes straight back
      # up — a refused archive must not cost an outage.
      if [ "$BR_FILES_MODE" != none ]; then
        echo "$(date -Is) restore: the live data was not changed; starting the app services again." >&2
      else
        echo "$(date -Is) restore: the live data was not changed; starting the app again." >&2
      fi
      # `start`, one service at a time, not `up -d`: it brings back exactly the
      # containers step 2 stopped, and never creates one a profile keeps off (an
      # in-app worker's `worker` service) beside the process already doing its job.
      for svc in $APP_SERVICES; do
        $COMPOSE start "$svc" >/dev/null 2>&1 || true
      done
    fi
    echo "$(date -Is) restore: run FAILED (rc=$rc) on $(hostname)" >&2
    # A refusal (2) changed nothing and is the operator's own typo to fix; the
    # alert channel is for a restore that started and did not finish.
    if [ "$rc" -ne 2 ]; then notify "$BR_NOTIFY_FAIL_NAME restore FAILED rc=$rc host=$(hostname)"; fi
  fi
}
trap on_exit EXIT

PGUSER=${PGUSER:-$BR_PGUSER}
PGDATABASE=${PGDATABASE:-$BR_PGDATABASE}
# Which compose files created this stack — and therefore what `up -d` must
# be told, or it recreates every container against a different config.
# COMPOSE_FILE is compose's own variable (colon-separated, read from the
# environment or the project .env), so an installer that sets it is obeyed
# as-is. Without it: the deploy file, plus the foxden overlay when the shim
# names one and it has been staged — `foxden init` applies the overlay on
# every install and the GitHub deploy never ships it, so its presence is
# the tell.
if [ -z "${COMPOSE_FILE:-}" ]; then
  COMPOSE_FILE=$BR_COMPOSE_FILE_DEFAULT
  if [ -n "${BR_OVERLAY_TELL:-}" ] && [ -f "$COMPOSE_DIR/$BR_OVERLAY_TELL" ]; then
    COMPOSE_FILE="$COMPOSE_FILE:$BR_OVERLAY_TELL"
  fi
fi
compose_flags=""
IFS=: read -ra compose_files <<< "$COMPOSE_FILE"
for f in "${compose_files[@]}"; do compose_flags="$compose_flags -f $f"; done
APP_SERVICES=${APP_SERVICES:-$BR_APP_SERVICES}

# The product's floors, defaults AFTER the .env loader (so a floor a box
# keeps in .env binds the live restore as it binds the drill).
br_floor_defaults

# The three seams, unquoted on purpose so the words split into argv — the
# same shape as the backup's BACKUP_DB_EXEC, so a self-test can point them
# at a throwaway container. FILES_RUN is a one-off container on the files
# volume rather than an exec into `app`, because the app is stopped while
# its files are replaced; `--entrypoint sh` so `-c` is the whole command.
COMPOSE=${RESTORE_COMPOSE:-docker compose$compose_flags}
if [ -n "${BOX_POSTGRES:-}" ]; then
  DB_EXEC=${RESTORE_DB_EXEC:-docker exec -i $BOX_POSTGRES}
else
  DB_EXEC=${RESTORE_DB_EXEC:-$COMPOSE exec -T $DB_SERVICE}
fi
# The login that may drop and create this database: on its own server the owner (that server's superuser); on the box
# server its superuser, over the container's socket, since an owner there has no CREATEDB and no CONNECT on postgres.
admin_psql() {
  # shellcheck disable=SC2086,SC2016
  if [ -n "${BOX_POSTGRES:-}" ]; then $DB_EXEC sh -c 'exec psql -U "$POSTGRES_USER" "$@"' sh "$@"
  else $DB_EXEC psql -U "$PGUSER" "$@"; fi
}
if [ "$BR_FILES_MODE" != none ]; then
  APP_SERVICE=${APP_SERVICE:-$BR_APP_SERVICE}
  FILES_RUN=${RESTORE_FILES_RUN:-$COMPOSE run --rm --no-deps -T -u root --entrypoint sh $APP_SERVICE}
  BR_FILES_PATH=${DATA_PATH:-${UPLOADS_PATH:-$BR_FILES_PATH_DEFAULT}}
fi

# A product the suite container runs (packages/suite/box/adopt.sh parks its updater row) has no app container to
# stop: the suite would keep writing while the database is replaced, and `up -d` would start a second copy beside it.
if grep -qsxF "UPDATER_STACK_DIR=$COMPOSE_DIR" "${SUITE_DIR:-/opt/foxden-suite}"/parked-updater-rows/*.env; then
  refuse "this product runs in the suite container, which this script cannot stop: run ${SUITE_DIR:-/opt/foxden-suite}/adopt.sh back (every product leaves it), restore, then adopt.sh env and adopt.sh move <image>"
fi

# ── 0. the argument ─────────────────────────────────────────────────────────
src=""; dry_run=no; offsite=no
if [ "${BR_OFFSITE_RESTORE:-no}" = yes ]; then
  USAGE_LINE="restore.sh <archive>|--offsite [--dry-run]"
else
  USAGE_LINE="restore.sh <archive> [--dry-run]"
fi
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=yes ;;
    --offsite) if [ "${BR_OFFSITE_RESTORE:-no}" != yes ]; then
                 refuse "unknown flag $arg (usage: $USAGE_LINE)"
               fi
               offsite=yes ;;
    --*)       refuse "unknown flag $arg (usage: $USAGE_LINE)" ;;
    *)         [ -z "$src" ] || refuse "one archive at a time (got '$src' and '$arg')"; src=$arg ;;
  esac
done
# Off-site (Admin): fetch first, then the fetched file goes through exactly
# the same refusals as a path would. Every failure here is still before
# docker, so 2.
if [ "$offsite" = yes ]; then
  [ -z "$src" ] || refuse "--offsite restores the newest off-site archive; do not also name one ($src)"
  [ -n "${BACKUP_RCLONE_REMOTE:-}" ] || refuse "--offsite but BACKUP_RCLONE_REMOTE is unset (set it in $COMPOSE_DIR/.env, after \`rclone config\`)"
  listing=$(rclone lsf "$BACKUP_RCLONE_REMOTE" --include "$BR_DUMP_STEM-*.dump.gpg") \
    || refuse "cannot list $BACKUP_RCLONE_REMOTE (rclone config or credentials?)"
  newest=$(printf '%s\n' "$listing" | sort | tail -1)
  [ -n "$newest" ] || refuse "no $BR_DUMP_STEM-*.dump.gpg at $BACKUP_RCLONE_REMOTE"
  work=$(mktemp -d)
  rclone copy "$BACKUP_RCLONE_REMOTE/$newest" "$work" --no-traverse \
    || refuse "download of $newest from $BACKUP_RCLONE_REMOTE failed"
  src="$work/$newest"
  log "pulled off-site $newest from $BACKUP_RCLONE_REMOTE"
fi
[ -n "$src" ] || refuse "no archive given (usage: $USAGE_LINE)"
[ -e "$src" ] || refuse "archive not found: $src"
{ [ -f "$src" ] && [ -r "$src" ]; } || refuse "archive is not a readable file: $src"
[ -s "$src" ] || refuse "archive is empty: $src"

# Only this product's artifacts: `<stem>-<stamp>.dump[.gpg]` from the backup,
# or `<stem>.pre-restore-<stamp>.dump[.gpg]` from a previous run of this
# script. Another product's dump would pg_restore without complaint and
# leave this product running on somebody else's rows.
base=$(basename "$src")
case "$base" in
  "$BR_DUMP_STEM"[-.]*.dump|"$BR_DUMP_STEM"[-.]*.dump.gpg) ;;
  *) refuse "$base is not $BR_ARCHIVE_WORD archive — expected $BR_DUMP_STEM-<stamp>.dump[.gpg] (from deploy/backup.sh)" ;;
esac

# The files sibling from the same run: the same stem with the dump stem
# swapped for the files stem and `.dump` for `.tar`, encrypted or not.
# Required for the products whose rows point at a volume, for the reason in
# each shim's header.
files_arch=""
if [ "$BR_FILES_MODE" != none ]; then
  stem=${base#"$BR_DUMP_STEM"}; stem=${stem%.gpg}; stem=${stem%.dump}
  srcdir=$(cd "$(dirname "$src")" && pwd)
  for cand in "$srcdir/$BR_FILES_STEM$stem.tar.gpg" "$srcdir/$BR_FILES_STEM$stem.tar"; do
    [ -f "$cand" ] && { files_arch="$cand"; break; }
  done
  # Not beside the dump, but a remote is set: the backup ships the pair
  # there together, so fetch the sibling in beside the dump. `foxden backup
  # restore --from-remote` pulls only the dump, and restore-verify.sh
  # fetches the sibling into its own workdir — so without this the verify
  # passed and the restore it had just vouched for refused. A manual restore
  # of a pulled dump gets the same. (CRM carries this; the other products'
  # shims do not set BR_SIBLING_FETCH.)
  if [ -z "$files_arch" ] && [ "${BR_SIBLING_FETCH:-no}" = yes ] && [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
    name="$BR_FILES_STEM$stem.tar.gpg"
    { rclone copy "$BACKUP_RCLONE_REMOTE/$name" "$srcdir" --no-traverse && [ -f "$srcdir/$name" ]; } \
      || refuse "no $BR_R_FILES_NOUN archive beside $base, and fetching $name from $BACKUP_RCLONE_REMOTE failed — a restore from the dump alone would lose $BR_LOSE_WORDS"
    files_arch="$srcdir/$name"
    log "fetched $name from $BACKUP_RCLONE_REMOTE"
  fi
  [ -n "$files_arch" ] || refuse "no $BR_R_FILES_NOUN archive beside $base (expected $BR_FILES_STEM$stem.tar[.gpg]) — a restore from the dump alone would lose $BR_LOSE_WORDS"
  [ -r "$files_arch" ] || refuse "$BR_R_FILES_NOUN archive is not readable: $files_arch"
fi

# The passphrase: needed to open a .gpg, and used to encrypt the pre-restore
# copy either way. Same fail-closed rule as the backup — a plaintext copy of
# the live database is written only when BACKUP_ALLOW_PLAINTEXT=1 says so.
PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi
if [ "$BR_FILES_MODE" != none ]; then
  case "$src$files_arch" in
    *.gpg*) [ -n "$PASSPHRASE" ] || refuse "encrypted archive but no BACKUP_PASSPHRASE[_FILE] to decrypt it (put the passphrase the archive was made with in $COMPOSE_DIR/.env first)" ;;
  esac
else
  case "$src" in
    *.gpg) [ -n "$PASSPHRASE" ] || refuse "encrypted archive but no BACKUP_PASSPHRASE[_FILE] to decrypt it (put the passphrase the archive was made with in $COMPOSE_DIR/.env first)" ;;
  esac
fi
if [ -z "$PASSPHRASE" ] && [ "${BACKUP_ALLOW_PLAINTEXT:-0}" != "1" ]; then
  refuse "no BACKUP_PASSPHRASE_FILE or BACKUP_PASSPHRASE is set — the pre-restore copy of the live database would be written unencrypted (set BACKUP_ALLOW_PLAINTEXT=1 if that is really what you want)"
fi

for f in "${compose_files[@]}"; do
  [ -f "$COMPOSE_DIR/$f" ] || refuse "$COMPOSE_DIR/$f not found — is $COMPOSE_DIR the install dir?"
done

STAMP=$(date +%Y%m%d-%H%M%S)
pre_db="$BACKUP_DIR/$BR_DUMP_STEM.pre-restore-$STAMP.dump"
if [ "$BR_FILES_MODE" != none ]; then
  pre_files="$BACKUP_DIR/$BR_FILES_STEM.pre-restore-$STAMP.tar"
  if [ -n "$PASSPHRASE" ]; then pre_db="$pre_db.gpg"; pre_files="$pre_files.gpg"; fi
else
  [ -n "$PASSPHRASE" ] && pre_db="$pre_db.gpg"
fi

if [ "$dry_run" = yes ]; then
  log "dry-run: plan for restoring $base into $COMPOSE_DIR (nothing will be run)"
  log "  archive        $src"
  if [ "$BR_FILES_MODE" != none ]; then
    log "$(printf '  %-14s %s' "$BR_R_FILES_LABEL" "$files_arch")"
  fi
  log "  database       $PGDATABASE (user $PGUSER, service $DB_SERVICE, $COMPOSE_FILE)"
  if [ "$BR_FILES_MODE" != none ]; then
    log "  1. decrypt both artifacts into a private workdir and check the headers"
    log "  2. stop: $APP_SERVICES"
    log "  3. copy the live data aside: $pre_db + $pre_files"
    log "  4. drop + recreate $PGDATABASE, pg_restore --exit-on-error"
    log "  5. replace $BR_FILES_PATH in the $BR_R_FILES_NOUN volume from the tar"
    log "  6. docker compose$compose_flags up -d ($BR_UP_PLAN_WORDS)"
  else
    log "  1. decrypt into a private workdir and check the header"
    log "  2. stop: $APP_SERVICES"
    log "  3. copy the live database aside: $pre_db"
    log "  4. drop + recreate $PGDATABASE, pg_restore --exit-on-error"
    log "  5. docker compose$compose_flags up -d ($BR_UP_PLAN_WORDS)"
  fi
  br_floors_plan_line
  if type br_plan_extra_notes >/dev/null 2>&1; then br_plan_extra_notes; fi
  log "dry-run: nothing was changed."
  exit 0
fi

# ── 1. decrypt + header-check (nothing on the box changes yet) ──────────────
# `work` may already exist: the --offsite pull above made it.
work=${work:-$(mktemp -d)}
decrypt() {   # <artifact> <plaintext-out>
  case "$1" in
    *.gpg)
      printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$2" "$1" \
        || fail "decryption of $(basename "$1") failed (wrong passphrase or corrupt file)"
      ;;
    *) cp "$1" "$2" ;;
  esac
}
dump="$work/restore.dump"
decrypt "$src" "$dump"
head -c5 "$dump" | grep -q '^PGDMP' || fail "$(basename "$src") is not a custom-format pg_dump archive (no PGDMP header)"
if [ "$BR_FILES_MODE" != none ]; then
  tarball="$work/files.tar"
  decrypt "$files_arch" "$tarball"
  tar -tf "$tarball" > "$work/files.list" 2>/dev/null || fail "$(basename "$files_arch") is not a readable tar (truncated or an error body)"
  files_in_tar=$(grep -cv '/$' "$work/files.list" || true)
  log "opened $base ($(du -h "$dump" | cut -f1)) + $(basename "$files_arch") ($files_in_tar files)"
else
  log "opened $base ($(du -h "$dump" | cut -f1))"
fi

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

# ── 2. stop the writers; make sure the database server is up ───────────────
log "stopping $APP_SERVICES"
# shellcheck disable=SC2086
if [ "$BR_FILES_MODE" != none ]; then
  $COMPOSE stop $APP_SERVICES || fail "could not stop the app services"
else
  $COMPOSE stop $APP_SERVICES || fail "could not stop the app"
fi
stopped=yes
# shellcheck disable=SC2086
if [ -z "${BOX_POSTGRES:-}" ]; then
  $COMPOSE up -d $DB_SERVICE || fail "could not start the $DB_SERVICE service"
fi
ready=""
# `postgres`, not $PGDATABASE: on a fresh box the target may not exist yet,
# and a real query rather than pg_isready — restore-verify.sh says why.
for _ in $(seq 1 60); do
  # shellcheck disable=SC2086
  if admin_psql -d postgres -tAc 'select 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || fail "the $DB_SERVICE service never became ready"

# ── 3. the live data, copied aside before anything is dropped ──────────────
# encrypt_in_place returns 1 when gpg failed and 2 when the finished ciphertext
# could not be moved into place: the caller's two messages (a shim variable
# each) keep the distinction the products' own words already drew.
encrypt_in_place() {   # <plaintext>: to <plaintext>.gpg; a no-op without a passphrase
  local plain=$1
  [ -n "$PASSPHRASE" ] || return 0
  printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes \
    --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$plain.gpg.part" "$plain" \
    || { rm -f "$plain.gpg.part"; return 1; }
  mv -f "$plain.gpg.part" "$plain.gpg" || return 2
  shred -u "$plain" 2>/dev/null || rm -f "$plain"
}
raw_pre_db=${pre_db%.gpg}
# shellcheck disable=SC2086
$DB_EXEC pg_dump -U "$PGUSER" --format=custom "$PGDATABASE" > "$raw_pre_db" \
  || fail "could not copy the live database aside (pg_dump failed) — nothing was dropped"
head -c5 "$raw_pre_db" | grep -q '^PGDMP' || fail "the pre-restore copy is not a valid dump — nothing was dropped"
rc=0; encrypt_in_place "$raw_pre_db" || rc=$?
[ "$rc" -eq 0 ] || fail "$( [ "$rc" -eq 1 ] && printf '%s' "$BR_PRE_DB_ENCRYPT_FAIL" || printf '%s' "$BR_PRE_DB_PLACE_FAIL" )"
if [ "$BR_FILES_MODE" != none ]; then
  raw_pre_files=${pre_files%.gpg}
  # shellcheck disable=SC2086
  $FILES_RUN -c 'tar -cf - -C "$1" .' sh "$BR_FILES_PATH" > "$raw_pre_files" \
    || fail "could not copy the live $BR_PRE_COPY_NOUN aside — nothing was dropped"
  tar -tf "$raw_pre_files" >/dev/null 2>&1 || fail "the pre-restore $BR_PRE_COPY_SHORT copy is not a readable tar — nothing was dropped"
  encrypt_in_place "$raw_pre_files" || fail "could not encrypt the pre-restore $BR_PRE_COPY_SHORT copy — nothing was dropped"
  log "live data copied aside: $(basename "$pre_db") + $(basename "$pre_files")"
else
  log "live database copied aside: $(basename "$pre_db")"
fi

# ── 4. the database ─────────────────────────────────────────────────────────
touched=yes
log "dropping and recreating $PGDATABASE"
# shellcheck disable=SC2086
box_exts=""
if [ -n "${BOX_POSTGRES:-}" ]; then
  box_exts=$(admin_psql -d "$PGDATABASE" -tAc "SELECT quote_ident(extname) FROM pg_extension WHERE extname <> 'plpgsql'" 2>/dev/null || true)
fi
admin_psql -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS \"$PGDATABASE\" WITH (FORCE);" \
  -c "CREATE DATABASE \"$PGDATABASE\" OWNER \"$PGUSER\";" >/dev/null \
  || fail "drop/recreate of $PGDATABASE failed"
if [ -n "${BOX_POSTGRES:-}" ]; then
  # Shut to the other tenants again, and the extensions it had put back by the superuser (pgvector is untrusted).
  admin_psql -d postgres -v ON_ERROR_STOP=1 -c "REVOKE CONNECT, TEMPORARY ON DATABASE \"$PGDATABASE\" FROM PUBLIC;" -c "GRANT CONNECT ON DATABASE \"$PGDATABASE\" TO \"$PGUSER\";" >/dev/null \
    || fail "could not shut $PGDATABASE to PUBLIC"
  for e in $box_exts; do
    admin_psql -d "$PGDATABASE" -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS $e;" >/dev/null || fail "could not recreate extension $e"
  done
fi
log "pg_restore $base"
# shellcheck disable=SC2086
if [ -n "${BOX_POSTGRES:-}" ]; then
  # The extension entries are the superuser's (made just above); the owner restores the rest.
  # shellcheck disable=SC2016
  restore_cmd() { $DB_EXEC sh -c 'f=$(mktemp) && l=$(mktemp) || exit 1; trap "rm -f \"$f\" \"$l\"" EXIT; cat > "$f" &&
    pg_restore -l "$f" | grep -Ev "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT - EXTENSION) " > "$l" &&
    exec pg_restore -U "$1" -d "$2" --no-owner --no-privileges --exit-on-error -L "$l" "$f"' sh "$PGUSER" "$PGDATABASE"; }
else
  restore_cmd() { $DB_EXEC pg_restore -U "$PGUSER" -d "$PGDATABASE" --no-owner --no-privileges --exit-on-error; }
fi
if ! restore_cmd < "$dump" 2>"$work/restore.err"; then
  log "pg_restore errors:"; sed 's/^/    /' "$work/restore.err" | head -20
  fail "pg_restore did not complete — the database is partially restored"
fi

# ── 5. the files half ───────────────────────────────────────────────────────
# Owner read off the mount point before the sweep, put back after the untar:
# the volume was chowned to the image's unprivileged user on first start and
# the app must still be able to write what a root one-off just unpacked.
if [ "$BR_FILES_MODE" != none ]; then
  log "replacing $BR_FILES_PATH from $(basename "$files_arch")"
  # shellcheck disable=SC2086
  $FILES_RUN -c 'set -e; d=$1; o=$(stat -c %u:%g "$d"); find "$d" -mindepth 1 -delete; tar -xf - -C "$d"; chown -R "$o" "$d"' sh "$BR_FILES_PATH" < "$tarball" \
    || fail "unpacking the $BR_R_FILES_NOUN archive into the volume failed"
fi

# ── 6. up ───────────────────────────────────────────────────────────────────
log "docker compose$compose_flags up -d"
$COMPOSE up -d || fail "docker compose up -d failed after the restore — check docker compose ps"

# ── 7. restore-verify.sh's floors, on the live stack ────────────────────────
# shellcheck disable=SC2086
q() { $DB_EXEC psql -U "$PGUSER" -d "$PGDATABASE" -tAc "$1"; }
tables=$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'") || fail "cannot query the restored database"
migrations=$(q "SELECT count(*) FROM schema_migrations" 2>/dev/null) || fail "schema_migrations missing — the restore did not produce a migrated schema"
[ "${tables:-0}"     -ge "$MIN_TABLES" ]       || fail "only ${tables:-0} tables (< $MIN_TABLES) — the restore is incomplete or the wrong database"
[ "${migrations:-0}" -ge "$MIN_MIGRATIONS" ]   || fail "schema_migrations has ${migrations:-0} rows (< $MIN_MIGRATIONS) — schema not fully applied"
# The product's own floors (users, leads, orgs, grants..., and for files modes
# the files count), from the shim.
br_floor_checks
br_ok_log
