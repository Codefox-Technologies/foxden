#!/usr/bin/env bash
set -euo pipefail

# --- privilege drop -------------------------------------------------------
#
# This service drives a real Chrome into meeting URLs it did not choose, which
# makes it the container in this stack with the largest untrusted-input surface
# and the one that least belongs to root. It runs as $APP_USER (pwuser, from
# the Playwright base image); root is used only to take ownership of the
# writable mounts — four whose contents are root-owned on every box that ran an
# older image, plus /app/state, a host bind Docker creates root-owned when the
# directory is missing — and is then given up for good.
#
# Everything below this block therefore runs unprivileged: PulseAudio as a user
# daemon under $HOME, Chrome with its own sandbox intact.
APP_USER="${APP_USER:-pwuser}"
if [ "$(id -u)" = "0" ]; then
  for dir in /app/profile /app/profile-master /app/debug /app/recordings /app/state "${XDG_RUNTIME_DIR:-}"; do
    [ -n "$dir" ] && [ -d "$dir" ] && chown -R "$APP_USER":"$APP_USER" "$dir" 2>/dev/null || true
  done
  echo "entrypoint: dropping privileges to ${APP_USER}"
  exec setpriv --reuid "$APP_USER" --regid "$APP_USER" --clear-groups "$0" "$@"
fi

# `docker restart` keeps the writable layer, so a dead daemon's runtime state
# (pid file, socket) outlives the process that owned it. `--start` then reads a
# stale pid, concludes a daemon is already up, and silently no-ops — leaving the
# box with no audio at all. Clear the state first so `--start` always decides
# against a clean slate. Best-effort: a cold boot has nothing to remove, so no
# step here may fail the script.
pulseaudio --kill 2>/dev/null || true
rm -rf /tmp/pulse-* 2>/dev/null || true
if [ -n "${XDG_RUNTIME_DIR:-}" ]; then
  rm -rf "${XDG_RUNTIME_DIR}/pulse" 2>/dev/null || true
fi
# Only the runtime symlinks — the sibling `cookie` is durable client auth state.
rm -rf "${HOME:-/root}"/.config/pulse/*-runtime 2>/dev/null || true

# Start a user PulseAudio daemon so workers can create per-bot null sinks and
# Chromium has an audio output to route to. A non-zero exit here is not the
# gate: it most often just means a daemon is already running, which is healthy.
pulseaudio --start --exit-idle-time=-1 --disallow-exit 2>/dev/null || true

# `pactl info` succeeding is the real proof that audio works, so it is the gate.
# 20 × 0.5s absorbs a slow cold start; the bound is deliberate — on a systemic
# failure (bad image, missing device caps) exiting non-zero hands the retry to
# Docker's restart backoff, whereas spinning here forever would pin the
# container in the fake-alive state this check exists to remove.
ready=""
for _ in $(seq 1 20); do
  if pactl info >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.5
done

# Drop module-stream-restore. It remembers each app's last-used sink in a
# database and RE-ROUTES new streams there, overriding the per-bot `PULSE_SINK`
# the worker sets (lib profile.ts). On a headless bot box that silently sent
# Chromium's meeting audio to a remembered/default sink instead of the per-bot
# capture sink — so the recorded monitor was digital silence and every whisper
# chunk came back empty (VAD strips 100%), i.e. a blank transcript with a green
# status and no error. There is no legitimate need to restore per-app device
# routing on an ephemeral capture box; unloading it makes PULSE_SINK / the
# default sink authoritative again. Best-effort — a build without the module
# just no-ops.
if [ -n "$ready" ]; then
  pactl unload-module module-stream-restore 2>/dev/null || true
fi

# Fail closed. A server without audio still passes its own health check, accepts
# meetings, and fails every one of them deep inside `pactl load-module` — an
# instance that is visibly down and routed around beats one that eats real calls.
if [ -z "$ready" ]; then
  echo "entrypoint: PulseAudio not ready after 10s — 'pactl info' never succeeded." >&2
  echo "entrypoint: last 'pactl info' error follows; exiting rather than serving broken audio." >&2
  pactl info >&2 || true
  exit 1
fi

# Node itself, on the build's compiled output: no npm parent or tsx loader kept
# resident beside the bot (see the Dockerfile's build stage).
exec node dist/boot.js
