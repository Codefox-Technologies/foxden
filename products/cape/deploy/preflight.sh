#!/usr/bin/env bash
# Cape's configuration gate (plan 08 P6): refuse a .env the stack cannot run
# on, or one holding something a line that takes real callers must never
# have, BEFORE anything starts. Arctic's preflight, with Cape's contract.
#
# Two callers, one script:
#   - anyone standing Cape up: ENV_FILE=.env bash deploy/preflight.sh
#   - Codefox's cape-deploy.yml, on its box, before the roll while the previous
#     build still serves:                    sudo -n deploy/preflight.sh
#     (EXPECT_BASE_URL=https://… is the origin that deploy serves)
#
# Three kinds of line (GitHub annotations, plain text on a terminal):
#   ::error::    the stack would not start, or must not: exit 1
#   ::warning::  works, but something an operator should fix
#   ::notice::   a switch that is off, and what turns it on
# Warnings and notices print on every run, because a box nobody configured
# backups or calling for looks exactly like one that works.
#
# Every check that mirrors lib/config/env.ts says so: the schema refuses the
# same value at boot, and this says it first, by name.
set -euo pipefail

ENV_FILE=${ENV_FILE:-$(dirname "$(dirname "$(readlink -f "$0")")")/.env}
[ -f "$ENV_FILE" ] || { echo "::error::preflight: no .env at $ENV_FILE. Copy .env.prod.example to .env and fill it in"; exit 1; }

fail=0
# A non-empty value counts as set: .env.prod.example lists every key blank, so
# "present" would pass a template. The last assignment wins, as in compose.
val() { sed -n "s/^$1=\(.*\)$/\1/p" "$ENV_FILE" | tail -1 | tr -d '"'"'"' \r'; }
have() { [ -n "$(val "$1")" ]; }
err() { echo "::error::$1"; fail=1; }
need() { have "$1" || err "$1 is unset in $ENV_FILE. $2"; }
warn() { have "$1" || echo "::warning::$1 is unset in $ENV_FILE. $2"; }
note() { echo "::notice::$1"; }
# All of a set or none of it; returns 0 when all are set.
all_or_none() { # all_or_none <label> KEY...
  local label=$1 n=0 k; shift
  for k in "$@"; do have "$k" && n=$((n + 1)); done
  [ "$n" -eq 0 ] && return 1
  [ "$n" -eq "$#" ] && return 0
  err "$label: $n of $# set ($*). All or none, or Cape refuses to start"
  return 1
}
# Blank, or exactly one of the values (the schema's enums).
one_of() { # one_of KEY value...
  local key=$1 v ok; shift
  have "$key" || return 0
  v=$(val "$key")
  for ok in "$@"; do [ "$v" = "$ok" ] && return 0; done
  err "$key is '$v'. Blank, or one of: $*. Cape refuses to start otherwise"
}
prefixed() { # prefixed KEY PREFIX what
  ! have "$1" || case "$(val "$1")" in "$2"*) ;; *) err "$1 must start with $2 ($3). Cape refuses to start otherwise" ;; esac
}
at_least() { # at_least KEY CHARS
  ! have "$1" || [ "$(val "$1" | wc -c)" -gt "$2" ] || err "$1 is shorter than $2 characters. Use \`openssl rand -hex 32\`"
}
loopback() { case "$1" in http://127.0.0.1|http://127.0.0.1:*|http://localhost|http://localhost:*|http://\[::1\]*) return 0 ;; *) return 1 ;; esac; }
https_origin() { # https_origin KEY: https, or this machine's loopback (the schema's rule in production)
  local v; v=$(val "$1")
  [ -z "$v" ] || case "$v" in https://*) ;; *) loopback "$v" || err "$1 is $v. It must be https:// (or this machine's loopback); Cape refuses to start otherwise" ;; esac
}

# ── REQUIRED: the stack's own secrets ───────────────────────────────────────
need APP_SECRET "It seals stored documents and a phone account saved in Settings → Provider: \`openssl rand -hex 32\`, and keep a copy (it is in no backup)"
at_least APP_SECRET 32
need POSTGRES_PASSWORD "The database owner's password; compose will not start without it"
need CAPE_DB_APP_PASSWORD "The runtime login cape_app's password; compose will not start without it"
need CAPE_ENGINE_SECRET "The app ↔ engine secret; the engine refuses to start without it"
at_least CAPE_ENGINE_SECRET 32

# ── REQUIRED: this install ──────────────────────────────────────────────────
need ORG_NAME "Your organisation's name; Cape refuses to start without it"
need BASE_URL "The public https:// origin (e.g. https://calls.example.com): the console, and the URL your carrier signs its webhooks against"
base=$(val BASE_URL)
if [ -n "$base" ]; then
  case "$base" in
    https://*) ;;
    *) if loopback "$base"; then
         echo "::warning::BASE_URL is this machine ($base): fine to look around, but no carrier can reach it, so no call can come in"
       else
         err "BASE_URL is $base. It must be https://: browsers allow the agents' microphone only over HTTPS, and carriers sign against this exact origin"
       fi ;;
  esac
fi
if [ -n "${EXPECT_BASE_URL:-}" ] && have BASE_URL && [ "$base" != "$EXPECT_BASE_URL" ]; then
  err "BASE_URL is $base, but this deploy serves $EXPECT_BASE_URL. Every carrier signature would fail to verify"
fi
if have CAPE_SETUP_TOKEN; then
  [ "$(val CAPE_SETUP_TOKEN | wc -c)" -gt 16 ] || err "CAPE_SETUP_TOKEN is shorter than 16 characters. Cape refuses to start; use \`openssl rand -hex 16\`"
fi
# The first admin (@codefox/shared/auth/first-owner): with Codefox sign-in, whoever signs in as SEED_OWNER_EMAIL;
# without it, the password form at /setup?token=<CAPE_SETUP_TOKEN>.
if have SEED_OWNER_EMAIL; then
  case "$(val SEED_OWNER_EMAIL)" in
    ?*@?*.?*) ;;
    *) echo "::warning::SEED_OWNER_EMAIL is not an email address. Cape ignores it (and says so at boot), so nobody is named as the first admin" ;;
  esac
fi
if have CODEFOX_AUTH_ISSUER; then
  have SEED_OWNER_EMAIL || echo "::warning::SEED_OWNER_EMAIL is unset in $ENV_FILE. Fine once the first admin exists; before that, with Codefox sign-in, nobody can become it (set it to their address, and they sign in with Codefox)"
elif ! have CAPE_SETUP_TOKEN; then
  echo "::warning::CAPE_SETUP_TOKEN is unset in $ENV_FILE. Fine once the first admin exists; before that, nobody can open /setup (set it, then open /setup?token=<it>)"
fi

# ── the image and the stack ─────────────────────────────────────────────────
profiles=$(val COMPOSE_PROFILES)
case ",$profiles," in
  *,updater,*)
    need UPDATER_SECRET "COMPOSE_PROFILES includes updater, and \`foxden update\` signs its requests with it (\`openssl rand -hex 32\`)"
    need UPDATER_REGISTRY_USERNAME "The updater pulls with its own docker client; \`foxden update\` refuses while it is blank"
    need UPDATER_REGISTRY_TOKEN "The updater pulls with its own docker client; \`foxden update\` refuses while it is blank" ;;
  *)
    have CAPE_REGISTRY || echo "::warning::CAPE_REGISTRY is unset: the image is pulled from ghcr.io/codefox-technologies/foxden-suite, which needs Codefox's pull token (docker login ghcr.io). A self-built image (scripts/build-image.sh) sets CAPE_REGISTRY and TAG" ;;
esac
warn TAG "Compose runs the :latest tag. Set it to the tag you built or were given"
for k in CAPE_PORT UPDATER_MIN_FREE_GB; do
  ! have "$k" || [[ "$(val "$k")" =~ ^[0-9]+$ ]] || err "$k is '$(val "$k")'. A whole number, or blank"
done
data=$(val CAPE_DATA_DIR)
if [ -z "$data" ]; then
  echo "::warning::CAPE_DATA_DIR is unset: recordings go to the cape-data Docker volume, on the disk Docker uses. A separate disk for them is safer (see .env.prod.example)"
elif [ ! -d "$data" ]; then
  err "CAPE_DATA_DIR=$data does not exist. Is the disk mounted?"
elif [ ! -f "$data/.cape-volume" ]; then
  err "CAPE_DATA_DIR=$data has no .cape-volume file, so the engine refuses to start (storage_volume_not_mounted). Once the disk is mounted there: touch $data/.cape-volume and chown -R 10420:10420 $data"
fi

# ── the phone line ──────────────────────────────────────────────────────────
one_of CAPE_VOICE_DRIVER twilio telnyx
driver=$(val CAPE_VOICE_DRIVER); driver=${driver:-twilio}
for k in TWILIO_REGION TWILIO_EDGE; do
  have "$k" && err "$k is set. Cape refuses to start with it (the twilio library reads it and sends every REST call to that region's API, where a US1 key fails). Unset it; CAPE_TWILIO_CONFERENCE_REGION and CAPE_TWILIO_SDK_EDGE are where media goes"
done
one_of CAPE_TWILIO_CONFERENCE_REGION us1 ie1 de1 sg1 br1 au1 jp1
one_of CAPE_TWILIO_SDK_EDGE ashburn dublin frankfurt singapore sydney tokyo sao-paulo umatilla roaming
line=""
case "$driver" in
  twilio)
    if all_or_none "Twilio" TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_API_KEY_SID TWILIO_API_KEY_SECRET; then
      prefixed TWILIO_ACCOUNT_SID AC "the account SID"
      prefixed TWILIO_API_KEY_SID SK "a Standard API key's SID"
      # Without these two the line takes calls that nobody can answer: no softphone, and no agent passes the headset check.
      need TWILIO_TWIML_APP_SID "No agent can answer or place a call: create a TwiML App with Voice URL $base/api/voice/twilio/agent-join and Status Callback $base/api/voice/twilio/call-status, and set its AP… SID"
      need TWILIO_PREFLIGHT_APP_SID "No agent can go available (the console's headset check needs it): create a TwiML App with Voice URL $base/api/voice/twilio/preflight, and set its AP… SID"
      prefixed TWILIO_TWIML_APP_SID AP "a TwiML App's SID"
      prefixed TWILIO_PREFLIGHT_APP_SID AP "a TwiML App's SID"
      line="Twilio account $(val TWILIO_ACCOUNT_SID | cut -c1-8)…"
    elif ! have TWILIO_ACCOUNT_SID; then
      echo "::warning::CAPE_VOICE_DRIVER is twilio and no Twilio account is set: Cape starts, but takes and places no call. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET and the two TwiML App SIDs"
    fi
    ;;
  telnyx)
    # Either the whole account here, or none and it is saved in Settings → Provider (D38).
    if all_or_none "Telnyx" TELNYX_API_KEY TELNYX_PUBLIC_KEY TELNYX_TEXML_APP_ID TELNYX_CONNECTION_ID TELNYX_ACCOUNT_SID; then
      line="Telnyx account in .env"
    elif ! have TELNYX_API_KEY; then
      note "Phone line: no Telnyx account in .env. Save it in Settings → Provider once Cape is up; the engine binds it then"
    fi
    ;;
esac
[ -z "$line" ] || note "Phone line: $line. Attach a number in Settings → Provider, then work through Settings → Setup"

# ── switches: the schema's values, and what is off ──────────────────────────
one_of CAPE_OUTBOUND on 1
one_of CAPE_OWN_B2B_SALES allowed
one_of CAPE_PROVIDER_RECORDING_DELETE off after-import
one_of CAPE_WEBHOOK_POOL instructions callbacks all
one_of ACCESS_ENFORCEMENT off shadow enforce
# smtp and resend need keys compose never passes (SMTP_URL, RESEND_API_KEY): Cape would refuse to start.
one_of EMAIL_BACKEND none
if [ -n "$(val CAPE_OUTBOUND)" ]; then
  note "Outbound calls: on. Each dial still passes Settings → Hours and Settings → Calling (countries, purposes, budget)"
  # The account's own list of countries: Twilio refuses any other (21215). Settings → Provider's checklist reads it.
  if [ "$driver" = twilio ]; then
    note "Twilio geo permissions: tick each country Settings → Calling allows (Twilio Console → Voice → Settings → Geo permissions; ordinary numbers are enough)"
  fi
else
  note "Outbound calls: off (every dial is refused). CAPE_OUTBOUND=on turns them on; Settings → Hours and Settings → Calling then decide each call"
fi

# ── AI ──────────────────────────────────────────────────────────────────────
# All of Cape's AI runs through Codefox Admin's gateway (Admin's models, keys,
# prices and limits) whenever Codefox Admin is connected (the access feed's
# origin, or CODEFOX_APEX's, and its secret: as in Fennec), and sends nothing
# until an admin switches AI on in Settings → AI. While Admin isn't connected, AI is
# off: there is no own-key path (10 Nov 2026, below).
if have CODEFOX_AUTH_FEED_SECRET && { have CODEFOX_AUTH_ORIGIN || have CODEFOX_APEX; }; then
  note "AI: through Codefox Admin's gateway, which chooses the models and sets Cape's limits (Admin → Usage). Off until a manager switches it on in Settings → AI"
  [ "$(val CAPE_PROVIDER_RECORDING_DELETE)" = off ] || echo "::warning::Settings → AI cannot be switched on while CAPE_PROVIDER_RECORDING_DELETE deletes the carrier's copy of each recording: set it to off"
else
  note "AI: off. AI runs through Codefox Admin: set CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET; then Settings → AI"
fi
# Retired 21 Oct 2026: Cape no longer calls these vendors itself, so a key left in .env is read by nothing.
for k in GROQ_API_KEY ELEVENLABS_API_KEY; do
  have "$k" && echo "::warning::$k is set, but Cape no longer reads it: its AI runs through Codefox Admin's gateway, on Admin's keys. Remove the line"
done
# Retired 21 Oct 2026: connecting Codefox Admin is the whole switch, as in Fennec. Named, never refused: a box that
# still has the line keeps deploying.
if have CAPE_LLM_GATEWAY; then
  echo "::warning::CAPE_LLM_GATEWAY is set, but Cape no longer reads it: AI goes through Codefox Admin whenever Admin is connected (CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET), and stays off until an admin switches it on in Settings → AI. Remove the line"
fi
# Retired 10 Nov 2026 ("one LLM gateway only", lib/ai/mode.ts): Cape's AI goes through Codefox Admin's gateway or is
# off, so the standalone AI keys are read by nothing, connected or not. Named, never refused: a leftover line never
# stops a deploy.
own_ai=""
for k in AI_API_KEY ANTHROPIC_API_KEY AI_PROVIDER AI_BASE_URL AI_MODEL_FAST AI_MODEL_BEST AI_MODEL_REALTIME AI_TRANSCRIBE_API_KEY \
  AI_TRANSCRIBE_API_URL AI_TRANSCRIBE_MODEL AI_SPEAK_API_KEY AI_SPEAK_API_URL AI_SPEAK_MODEL AI_EMBED_PROVIDER AI_EMBED_API_KEY \
  AI_EMBED_BASE_URL AI_EMBED_MODEL; do have "$k" && own_ai="$own_ai${own_ai:+, }$k"; done
[ -z "$own_ai" ] || echo "::warning::AI goes only through Codefox Admin's gateway: $own_ai no longer read. Remove the line(s)"

# ── the Codefox suite: pairs that boot together or not at all ───────────────
# CODEFOX_APEX fills each suite origin left blank (originFor, as Cape's env does), so with an apex each pair's origin
# is set: only Admin's secret is still needed, and the check below asks for it.
have CODEFOX_APEX || all_or_none "Codefox Admin" CODEFOX_AUTH_ORIGIN CODEFOX_AUTH_FEED_SECRET || true
have CODEFOX_APEX || all_or_none "Fennec" FENNEC_ORIGIN CAPE_FENNEC_SECRET || true
if have CODEFOX_APEX && ! have CODEFOX_AUTH_FEED_SECRET; then
  err "CODEFOX_APEX fills CODEFOX_AUTH_ORIGIN, and Cape then needs CODEFOX_AUTH_FEED_SECRET. Set the secret first, or Cape refuses to start"
fi
for k in CODEFOX_AUTH_FEED_SECRET CAPE_FENNEC_SECRET LIBRARY_CAPE_SECRET PULSE_BUG_INTAKE_SECRET; do at_least "$k" 32; done
for k in CODEFOX_AUTH_ORIGIN FENNEC_ORIGIN; do https_origin "$k"; done
if have CODEFOX_AUTH_ISSUER; then
  note "Sign-in: passwords (invite links) and \"Continue with Codefox\" through $(val CODEFOX_AUTH_ISSUER). Its \`cape\` client must list $base/api/auth/codefox/callback. First boot: SEED_OWNER_EMAIL signs in with Codefox, and needs no password"
else
  note "Sign-in: passwords only (invite links). CODEFOX_AUTH_ISSUER adds \"Continue with Codefox\""
fi

# ── never on a line that takes real callers (plan 08 §5) ─────────────────────
seams=$(grep -oE '^(CAPE_TEST_ONLY_[A-Z0-9_]+|CAPE_M0_RECORDING_EXPERIMENT|CAPE_TWILIO_API_BASE|CAPE_TELNYX_API_BASE|OUTBOUND_ALLOW_PRIVATE)=' "$ENV_FILE" | tr -d '=' | sort -u || true)
for k in $seams; do
  have "$k" && err "$k is set: a test seam, never on a line that takes real calls (was a developer's .env copied?)"
done

# ── recordings: the carrier's copy is the second copy until a restore is tried
delete=$(val CAPE_PROVIDER_RECORDING_DELETE)
if [ "$delete" != "off" ]; then
  if have CAPE_RECORDINGS_REMOTE; then
    echo "::warning::CAPE_PROVIDER_RECORDING_DELETE is not 'off': the carrier deletes its copy after import. Only once a full restore of the recordings has been tried (D34)"
  else
    err "CAPE_PROVIDER_RECORDING_DELETE is not 'off' and CAPE_RECORDINGS_REMOTE is unset: every recording would have exactly one copy, on this server (D34). Set it to off"
  fi
fi

# ── durability and alerting: warnings, so a hotfix is never blocked by them ──
warn BACKUP_PASSPHRASE_FILE "deploy/backup.sh refuses to dump the database (it never writes an unencrypted backup)"
warn BACKUP_RCLONE_REMOTE "Database dumps stay on this server: a lost server is a lost call history"
warn CAPE_RECORDINGS_REMOTE "Recordings are not copied off this server"
warn BACKUP_ALERT_CMD "A failed backup or restore drill tells nobody"
warn MONITOR_ALERT_CMD "deploy/monitor.sh has nowhere to report: a dark phone line says nothing on its own"
warn MONITOR_HEARTBEAT_CMD "No dead man's switch: a server that stops checking in looks the same as a healthy one"

[ "$fail" -eq 0 ] || { echo "preflight: refusing. Fix the errors above in $ENV_FILE"; exit 1; }
echo "preflight: nothing in $ENV_FILE stops Cape (driver: $driver). The warnings and notices above are what is still off"
