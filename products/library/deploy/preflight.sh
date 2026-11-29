#!/usr/bin/env bash
# Library's configuration gate: refuse a .env the stack cannot run on BEFORE anything stops. Cape's
# preflight, with Library's contract.
#
# Two callers, one script:
#   - anyone standing Library up:  ENV_FILE=.env bash deploy/preflight.sh
#   - library-deploy.yml, on the box, before the roll while the previous build still serves:
#                                              sudo -n deploy/preflight.sh
#     (EXPECT_BASE_URL=https://… is the origin that deploy serves)
#
# Three kinds of line (GitHub annotations, plain text on a terminal):
#   ::error::    the stack would not start, or must not: exit 1
#   ::warning::  works, but something an operator should fix
#   ::notice::   a switch that is off, and what turns it on
# Backups and alerts only ever warn, so a hotfix is never blocked by them. Each check that mirrors
# lib/config/env.ts says what the schema does with the same value.
set -euo pipefail

ENV_FILE=${ENV_FILE:-$(dirname "$(dirname "$(readlink -f "$0")")")/.env}
[ -f "$ENV_FILE" ] || { echo "::error::preflight: no .env at $ENV_FILE. Copy .env.prod.example to .env and fill it in"; exit 1; }

fail=0
# A non-empty value counts as set: .env.prod.example lists every key blank. The last assignment wins.
# The file is read once, in bash: a sed, tail and tr per lookup was over 600 processes a run (13 Nov 2026).
# Quotes, spaces and carriage returns are dropped from a value, as that pipeline's tr did.
declare -A env_value=()
cr=$'\r'
while IFS= read -r line || [ -n "$line" ]; do
  key=${line%%=*}
  [[ "$line" == *=* && "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
  v=${line#*=}; env_value[$key]=${v//[\"\' $cr]/}
done < "$ENV_FILE"
val() { printf '%s\n' "${env_value[$1]-}"; }
have() { [ -n "${env_value[$1]-}" ]; }
err() { echo "::error::$1"; fail=1; }
need() { have "$1" || err "$1 is unset in $ENV_FILE. $2"; }
warn() { have "$1" || echo "::warning::$1 is unset in $ENV_FILE. $2"; }
note() { echo "::notice::$1"; }
all_or_none() { # all_or_none <label> KEY...: 0 when all are set
  local label=$1 n=0 k; shift
  for k in "$@"; do have "$k" && n=$((n + 1)); done
  [ "$n" -eq 0 ] && return 1
  [ "$n" -eq "$#" ] && return 0
  err "$label: $n of $# set ($*). All or none, or Library refuses to start"
  return 1
}
at_least() { # at_least KEY CHARS
  ! have "$1" || [ "$(val "$1" | wc -c)" -gt "$2" ] || err "$1 is shorter than $2 characters. Library refuses to start; use \`openssl rand -hex 32\`"
}
whole() { ! have "$1" || [[ "$(val "$1")" =~ ^[0-9]+$ ]] || err "$1 is '$(val "$1")'. A whole number, or blank"; }
loopback() { case "$1" in http://127.0.0.1|http://127.0.0.1:*|http://localhost|http://localhost:*) return 0 ;; *) return 1 ;; esac; }
host_of() { local h=${1#*://}; h=${h%%/*}; h=${h%%:*}; echo "${h,,}"; }

# ── REQUIRED ────────────────────────────────────────────────────────────────────────────────
need APP_SECRET "It signs sessions and the collab tokens: \`openssl rand -hex 32\`, and keep a copy (it is in no backup)"
at_least APP_SECRET 32
need POSTGRES_PASSWORD "The database owner's password; compose will not start without it"
need LIBRARY_DB_APP_PASSWORD "The runtime login library_app's password (\`openssl rand -hex 32\`); compose will not start without it"
at_least LIBRARY_DB_APP_PASSWORD 16
need BASE_URL "The public https:// origin (e.g. https://library.example.com): every redirect and sign-in callback is built on it"
base=$(val BASE_URL)
if [ -n "$base" ]; then
  case "$base" in
    https://*) ;;
    *) if loopback "$base"; then echo "::warning::BASE_URL is this machine ($base): fine to look around, but nobody else can reach it"
       else err "BASE_URL is $base. It must be https:// (browsers keep the session cookie and live editing's wss:// only over HTTPS)"; fi ;;
  esac
fi
if [ -n "${EXPECT_BASE_URL:-}" ] && have BASE_URL && [ "$base" != "$EXPECT_BASE_URL" ]; then
  err "BASE_URL is $base, but this deploy serves $EXPECT_BASE_URL. Sign-in callbacks and the collab token would name the wrong origin"
fi
if have LIBRARY_SETUP_TOKEN; then
  [ "$(val LIBRARY_SETUP_TOKEN | wc -c)" -gt 16 ] || err "LIBRARY_SETUP_TOKEN is shorter than 16 characters. Library refuses to start; use \`openssl rand -hex 16\`"
fi
# The first admin: with Codefox sign-in, whoever signs in as SEED_OWNER_EMAIL; without it, /setup's password form.
if have CODEFOX_AUTH_ISSUER; then
  have SEED_OWNER_EMAIL || echo "::warning::SEED_OWNER_EMAIL is unset in $ENV_FILE. Fine once the first admin exists; before that, with Codefox sign-in, nobody can become it"
elif ! have LIBRARY_SETUP_TOKEN && ! have SEED_OWNER_EMAIL; then
  echo "::warning::LIBRARY_SETUP_TOKEN is unset in $ENV_FILE. Fine once the first admin exists; before that, nobody can open /setup"
fi
if have COLLAB_URL; then
  case "$(val COLLAB_URL)" in
    ws://*|wss://*) note "Live editing at $(val COLLAB_URL), not /collab on BASE_URL: that origin must reach the collab service" ;;
    *) err "COLLAB_URL is $(val COLLAB_URL). A ws:// or wss:// URL, or blank behind this repo's vhost; Library refuses to start otherwise" ;;
  esac
fi

# ── the image and the stack ─────────────────────────────────────────────────────────────────
case ",$(val COMPOSE_PROFILES)," in
  *,updater,*)
    need UPDATER_SECRET "COMPOSE_PROFILES includes updater, and \`foxden update\` signs its requests with it (\`openssl rand -hex 32\`)"
    need UPDATER_REGISTRY_USERNAME "The updater pulls with its own docker client; \`foxden update\` refuses while it is blank"
    need UPDATER_REGISTRY_TOKEN "The updater pulls with its own docker client; \`foxden update\` refuses while it is blank" ;;
  *)
    have LIBRARY_REGISTRY || echo "::warning::LIBRARY_REGISTRY is unset: the image is pulled from ghcr.io/codefox-technologies/foxden-suite, which needs Codefox's pull token (docker login ghcr.io)" ;;
esac
warn TAG "Compose runs the :latest tag. Set it to the tag you built or were given"
for k in LIBRARY_PORT LIBRARY_COLLAB_PORT UPDATER_MIN_FREE_GB LIBRARY_MAX_FILE_MB LIBRARY_EXTRACT_CONCURRENCY \
  LIBRARY_BLOB_RETENTION_DAYS BACKUP_KEEP_DAYS MONITOR_BACKUP_MAX_AGE_HOURS; do whole "$k"; done
doc_mb=$(val LIBRARY_MAX_DOC_MB)
if [ -n "$doc_mb" ] && ! { [[ "$doc_mb" =~ ^[0-9]+(\.[0-9]+)?$ ]] && [[ "$doc_mb" =~ [1-9] ]]; }; then
  err "LIBRARY_MAX_DOC_MB is '$doc_mb'. A number of MB above 0 (fractions allowed), or blank for 2; Library refuses to start otherwise"
fi

# ── the file store and its clean-up (§15.3) ─────────────────────────────────────────────────
if all_or_none "The S3 file store" LIBRARY_S3_ENDPOINT LIBRARY_S3_BUCKET LIBRARY_S3_ACCESS_KEY_ID LIBRARY_S3_SECRET_ACCESS_KEY; then
  note "Files: in the bucket $(val LIBRARY_S3_BUCKET) at $(val LIBRARY_S3_ENDPOINT); the library-files volume only spools uploads"
  warn BACKUP_FILES_SOURCE "With an S3 store, deploy/backup.sh copies the files from rclone's name for the bucket (library-s3:<bucket>), and fails every night without it"
else
  note "Files: the library-files volume. LIBRARY_S3_* put them in a bucket instead"
fi
retention=$(val LIBRARY_BLOB_RETENTION_DAYS); retention=${retention:-35}
keep=$(val BACKUP_KEEP_DAYS); keep=${keep:-14}
if [[ "$retention" =~ ^[0-9]+$ ]] && [[ "$keep" =~ ^[0-9]+$ ]] && [ "$retention" -le "$keep" ]; then
  err "LIBRARY_BLOB_RETENTION_DAYS ($retention) is not above BACKUP_KEEP_DAYS ($keep): the sweeper would delete bytes a kept dump still refers to, and that dump would not restore (§15.3)"
fi

# ── sign-in and the suite: pairs that boot together or not at all ───────────────────────────
all_or_none "Google sign-in" GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET || true
all_or_none "Microsoft sign-in" ENTRA_CLIENT_ID ENTRA_CLIENT_SECRET ENTRA_ALLOWED_TENANTS || true
for k in CODEFOX_AUTH_FEED_SECRET PULSE_BUG_INTAKE_SECRET; do at_least "$k" 32; done
if have ACCESS_ENFORCEMENT; then
  case "$(val ACCESS_ENFORCEMENT)" in off|shadow|enforce) ;; *) err "ACCESS_ENFORCEMENT is '$(val ACCESS_ENFORCEMENT)'. Blank, or one of: off shadow enforce" ;; esac
fi
if have CODEFOX_AUTH_ISSUER; then
  note "Sign-in: passwords and \"Continue with Codefox\" through $(val CODEFOX_AUTH_ISSUER); its \`library\` client must list $base/api/auth/codefox/callback"
else
  note "Sign-in: Library's own doors (passwords, and Google or Microsoft where configured). CODEFOX_AUTH_ISSUER signs in through Foxden Admin"
fi

# ── phase 2's integrations: each off until its own keys are set (an apex fills only origins) ─
if have LIBRARY_ROOMS_ORIGIN; then
  rooms=$(val LIBRARY_ROOMS_ORIGIN)
  rest=${rooms#*://}
  if [[ ! "$rooms" =~ ^https?:// ]] || [[ "$rest" == */?* ]]; then
    err "LIBRARY_ROOMS_ORIGIN is $rooms. An origin with no path, such as https://rooms.example.com; Library refuses to start otherwise"
  elif [ -n "$base" ] && [ "$(host_of "$rooms")" = "$(host_of "$base")" ]; then
    err "LIBRARY_ROOMS_ORIGIN ($rooms) is on BASE_URL's host. Another host, or the app's cookies reach the rooms; Library refuses to start otherwise"
  elif [[ "$rooms" != https://* ]] && ! loopback "$rooms"; then
    err "LIBRARY_ROOMS_ORIGIN is $rooms. It must be https://, as BASE_URL is"
  else
    note "Rooms: room and share links are served at $rooms (its vhost passes only /r/ and /_next/static/), and BASE_URL sends /r/ there"
  fi
else
  note "Rooms: room and share links are served on BASE_URL. LIBRARY_ROOMS_ORIGIN gives them a host of their own"
fi
if have SMTP_URL && ! have RESEND_API_KEY; then
  all_or_none "Email by SMTP" SMTP_URL LIBRARY_EMAIL_FROM && note "Email: sent by SMTP as $(val LIBRARY_EMAIL_FROM) (it needs the nodemailer package in the image)"
else
  all_or_none "Email" RESEND_API_KEY LIBRARY_EMAIL_FROM && note "Email: sent through Resend as $(val LIBRARY_EMAIL_FROM)"
fi
at_least LIBRARY_FENNEC_SECRET 32
if have LIBRARY_FENNEC_SECRET && ! have FENNEC_ORIGIN && ! have CODEFOX_APEX; then
  echo "::warning::LIBRARY_FENNEC_SECRET is set but Fennec's origin is not (FENNEC_ORIGIN, or CODEFOX_APEX for crm.<apex>): the link stays off"
fi
if have CORSAC_WEBHOOK_SECRET; then
  [ "$(val CORSAC_WEBHOOK_SECRET | wc -c)" -gt 16 ] || err "CORSAC_WEBHOOK_SECRET is shorter than 16 characters. Library refuses to start; copy the secret Corsac shows"
fi
if have CORSAC_API_KEY && ! have CORSAC_ORIGIN && ! have CODEFOX_APEX; then
  echo "::warning::CORSAC_API_KEY is set but Corsac's origin is not (CORSAC_ORIGIN, or CODEFOX_APEX for sign.<apex>): the link stays off"
fi
if have CORSAC_WEBHOOK_SECRET && ! have CORSAC_API_KEY; then
  echo "::warning::CORSAC_WEBHOOK_SECRET is set without CORSAC_API_KEY: Corsac's events are ignored until Library can reach Corsac"
fi
whole LIBRARY_DELIVERY_ATTEMPTS
if [ "$(val LIBRARY_DELIVERY_ATTEMPTS)" = "0" ]; then err "LIBRARY_DELIVERY_ATTEMPTS is 0. At least 1, or blank for 12"; fi

# ── artifacts: whole numbers, the last three at least 1 ──────────────────────────────────────
whole LIBRARY_ARTIFACT_INLINE_KB
for k in LIBRARY_ARTIFACT_MAX_FILES LIBRARY_FRAME_TOKEN_SECONDS LIBRARY_MEDIA_TOKEN_HOURS; do
  whole "$k"
  if [ "$(val "$k")" = "0" ]; then err "$k is 0. At least 1, or blank for its default"; fi
done

# ── PDF export: whole numbers at least 1, the deadline at most 900 s ─────────────────────────
for k in LIBRARY_RENDER_TIMEOUT_SECONDS LIBRARY_RENDER_MAX_PAGES LIBRARY_RENDER_MAX_MB LIBRARY_BRAND_LOGO_KB LIBRARY_RENDERER_PIDS LIBRARY_RENDERER_TMP_MB; do
  whole "$k"
  if [ "$(val "$k")" = "0" ]; then err "$k is 0. At least 1, or blank for its default"; fi
done
if have LIBRARY_RENDER_TIMEOUT_SECONDS && [[ "$(val LIBRARY_RENDER_TIMEOUT_SECONDS)" =~ ^[0-9]+$ ]] && [ "$(val LIBRARY_RENDER_TIMEOUT_SECONDS)" -gt 900 ]; then
  err "LIBRARY_RENDER_TIMEOUT_SECONDS is $(val LIBRARY_RENDER_TIMEOUT_SECONDS). At most 900 (the renderer refuses a longer deadline), or blank for 60"
fi
! have LIBRARY_RENDERER_MEMORY || [[ "$(val LIBRARY_RENDERER_MEMORY)" =~ ^[0-9]+[kmgKMG]?$ ]] || err "LIBRARY_RENDERER_MEMORY is '$(val LIBRARY_RENDERER_MEMORY)'. A size compose reads, such as 1g or 768m, or blank for 1g"
! have LIBRARY_RENDERER_CPUS || [[ "$(val LIBRARY_RENDERER_CPUS)" =~ ^[0-9]+(\.[0-9]+)?$ ]] || err "LIBRARY_RENDERER_CPUS is '$(val LIBRARY_RENDERER_CPUS)'. A number of CPUs, such as 1 or 0.5, or blank for 1"
if have LIBRARY_RENDERER_URL; then note "PDFs: made by the renderer at $(val LIBRARY_RENDERER_URL)"
else note "PDFs: off. LIBRARY_RENDERER_URL=http://renderer:3482 turns export on (the renderer service runs either way)"; fi

# ── shares: whole numbers, all but the default expiry at least 1 ─────────────────────────────
whole LIBRARY_SHARE_EXPIRY_DAYS
for k in LIBRARY_VERIFY_CODE_MINUTES LIBRARY_VERIFY_CODE_TRIES LIBRARY_VERIFY_CODES_PER_ADDRESS LIBRARY_VERIFY_CODES_PER_LINK LIBRARY_SHARE_PASSWORD_TRIES LIBRARY_SHARE_VISIT_HOURS; do
  whole "$k"
  if [ "$(val "$k")" = "0" ]; then err "$k is 0. At least 1, or blank for its default"; fi
done
# ── the gate: whole numbers, at least 1 ────────────────────────────────────────────────────
for k in LIBRARY_GATE_RECONCILE_MINUTES LIBRARY_GATE_RECONCILE_BUDGET_MS; do
  whole "$k"
  if [ "$(val "$k")" = "0" ]; then err "$k is 0. At least 1, or blank for its default"; fi
done
# ── working together: read in one pass (the last assignment wins), checked in bash ─────────────────────
declare -A together=()
while IFS= read -r line; do
  v=${line#*=}; together[${line%%=*}]=${v//[\"\'[:space:]]/}
done < <(grep -E '^LIBRARY_(COMMENT_MAX_CHARS|MENTIONS_PER_COMMENT|THREADS_PER_PAGE|OPEN_PROPOSALS_PER_PAGE|CLOSED_PROPOSAL_DAYS|DIGEST_HOUR|DEFAULT_TIME_ZONE|NOTICE_STALE_HOURS|INBOX_RETENTION_DAYS|AI_SESSION_IDLE_MINUTES|REVERT_PAGES_PER_CALL|TEMPLATE_MAX_PAGES)=' "$ENV_FILE" || true)
for k in LIBRARY_COMMENT_MAX_CHARS LIBRARY_MENTIONS_PER_COMMENT LIBRARY_THREADS_PER_PAGE LIBRARY_OPEN_PROPOSALS_PER_PAGE LIBRARY_NOTICE_STALE_HOURS \
  LIBRARY_INBOX_RETENTION_DAYS LIBRARY_AI_SESSION_IDLE_MINUTES LIBRARY_REVERT_PAGES_PER_CALL LIBRARY_TEMPLATE_MAX_PAGES; do
  v=${together[$k]:-}
  [ -z "$v" ] || { [[ "$v" =~ ^[0-9]{1,9}$ ]] && [ "$v" -gt 0 ]; } || err "$k is '$v'. A whole number of at least 1, or blank for its default; Library refuses to start otherwise"
done
v=${together[LIBRARY_CLOSED_PROPOSAL_DAYS]:-}
[ -z "$v" ] || [[ "$v" =~ ^[0-9]{1,9}$ ]] || err "LIBRARY_CLOSED_PROPOSAL_DAYS is '$v'. A whole number of days, 0 to keep them, or blank for 0; Library refuses to start otherwise"
v=${together[LIBRARY_DIGEST_HOUR]:-}
[ -z "$v" ] || { [[ "$v" =~ ^[0-9]{1,2}$ ]] && [ "$v" -le 23 ]; } || err "LIBRARY_DIGEST_HOUR is '$v'. An hour from 0 to 23, or blank for 8; Library refuses to start otherwise"
v=${together[LIBRARY_DEFAULT_TIME_ZONE]:-}
[ -z "$v" ] || [[ "$v" =~ ^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$ ]] \
  || err "LIBRARY_DEFAULT_TIME_ZONE is '$v'. An IANA time zone such as Europe/London, or blank for UTC; Library refuses to start otherwise"
if have RESEND_API_KEY; then
  note "Shares: codes go out from $(val LIBRARY_EMAIL_FROM). Its domain must pass SPF and DKIM in Resend before clients are sent links that ask for one"
fi

# ── the graph, Ask and the suite ───────────────────────────────────────────────────────────
# AI by the suite's one rule: through Foxden Admin's gateway when it is connected (its origin or the apex, and the
# feed secret), otherwise off. No AI key or model is read (@codefox/shared/ai/mode.ts's RETIRED_AI_KEYS): one left in
# the file is named, never used, connected or not.
retired_ai=(AI_API_KEY ANTHROPIC_API_KEY AI_PROVIDER AI_BASE_URL AI_MODEL_FAST AI_MODEL_BEST AI_MODEL_REALTIME
  AI_TRANSCRIBE_API_KEY AI_TRANSCRIBE_API_URL AI_TRANSCRIBE_MODEL AI_SPEAK_API_KEY AI_SPEAK_API_URL AI_SPEAK_MODEL
  AI_EMBED_PROVIDER AI_EMBED_API_KEY AI_EMBED_BASE_URL AI_EMBED_MODEL)
if have CODEFOX_AUTH_FEED_SECRET && { have CODEFOX_AUTH_ORIGIN || have CODEFOX_APEX; }; then
  note "AI: through Foxden Admin's gateway, which chooses the model for each tier. An admin can switch Ask off on Settings"
else
  note "AI: off. Connect Foxden Admin (CODEFOX_AUTH_FEED_SECRET, and CODEFOX_AUTH_ORIGIN or CODEFOX_APEX) to turn it on"
fi
set_ai=""; for k in "${retired_ai[@]}"; do have "$k" && set_ai="$set_ai $k"; done
[ -z "$set_ai" ] || echo "::warning::AI goes only through Foxden Admin's gateway:${set_ai} no longer read. Remove them from $ENV_FILE"
for k in LIBRARY_ASK_PAGES LIBRARY_ASK_PASSAGE_CHARS LIBRARY_ASK_CONTEXT_CHARS LIBRARY_ASK_ANSWER_TOKENS LIBRARY_ASK_PAGE_TOKENS LIBRARY_ASK_PER_MINUTE LIBRARY_ASK_LOG_DAYS \
  LIBRARY_SUITE_TIMEOUT_MS LIBRARY_SUITE_REFS_PER_VIEW; do
  whole "$k"
  if [ "$(val "$k")" = "0" ]; then err "$k is 0. At least 1, or blank for its default"; fi
done
passage=$(val LIBRARY_ASK_PASSAGE_CHARS); passage=${passage:-2000}
context=$(val LIBRARY_ASK_CONTEXT_CHARS); context=${context:-24000}
if [[ "$passage" =~ ^[0-9]+$ ]] && [[ "$context" =~ ^[0-9]+$ ]] && [ "$passage" -gt "$context" ]; then
  err "LIBRARY_ASK_PASSAGE_CHARS ($passage) is longer than LIBRARY_ASK_CONTEXT_CHARS ($context). Library refuses to start"
fi
if have RECALL_ORIGIN && [[ ! "$(val RECALL_ORIGIN)" =~ ^https?:// ]]; then
  err "RECALL_ORIGIN is $(val RECALL_ORIGIN). Arctic's origin, such as https://meet.example.com, or blank; Library refuses to start otherwise"
fi
at_least LIBRARY_CORSAC_SECRET 32
if have LIBRARY_CORSAC_SECRET && ! have CORSAC_ORIGIN && ! have CODEFOX_APEX; then
  echo "::warning::LIBRARY_CORSAC_SECRET is set but Corsac's origin is not (CORSAC_ORIGIN, or CODEFOX_APEX for sign.<apex>): rooms show no Corsac document"
fi

# ── the thresholds (§15.5): numbers, read by the app at boot ────────────────────────────────
for k in $(grep -oE '^LIBRARY_ALERT_[A-Z0-9_]+=' "$ENV_FILE" | tr -d '=' | sort -u); do
  ! have "$k" || [[ "$(val "$k")" =~ ^[0-9]+(\.[0-9]+)?$ ]] || err "$k is '$(val "$k")'. A number, or blank for the default; Library refuses to start otherwise"
done

# ── durability and alerting: warnings ───────────────────────────────────────────────────────
warn BACKUP_PASSPHRASE_FILE "deploy/backup.sh refuses to run (it never writes an unencrypted backup)"
pass=$(val BACKUP_PASSPHRASE_FILE)
if [ -n "$pass" ] && [ ! -s "$pass" ]; then echo "::warning::BACKUP_PASSPHRASE_FILE=$pass is missing or empty on this machine: deploy/backup.sh refuses to run"; fi
warn BACKUP_RCLONE_REMOTE "The dumps stay on this server: a lost server is a lost library"
warn LIBRARY_FILES_REMOTE "The copy of the file store stays on this server"
warn BACKUP_ALERT_CMD "A failed backup or restore drill tells nobody"
warn MONITOR_ALERT_CMD "deploy/monitor.sh has nowhere to report a problem or a crossed threshold"
warn MONITOR_HEARTBEAT_CMD "No dead man's switch: a server that stops checking in looks the same as a healthy one"

[ "$fail" -eq 0 ] || { echo "preflight: refusing. Fix the errors above in $ENV_FILE"; exit 1; }
echo "preflight: nothing in $ENV_FILE stops Library. The warnings and notices above are what is still off"
