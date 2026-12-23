# Codefox bot-service: the meeting-bot fleet. One headful Google Chrome on Xvfb
# per meeting, plus PulseAudio + ffmpeg for audio capture. Transcription is
# off-box: the stack's own speech server (the stt service in
# docker-compose.yml), so no whisper.cpp or weights are baked in.
#
# Debian 13 with Node 26 (the major CI tests on), pinned by digest. Google
# Chrome runs on amd64; Debian Chromium runs on arm64 at the same channel
# path. Both use the existing Playwright browser flow and audio services.
#
# The first stage compiles src/ to dist/ once. The image then runs
# `node dist/boot.js`: no npm parent, no tsx loader and no esbuild service
# resident beside every bot, about 150 MB per container measured on 6 Oct 2026.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /app
COPY package.json ./
# pnpm from the one pin, package.json's packageManager, installed with npm: no
# corepack, which Node 25 and later no longer ship.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm run build

FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

# eMudhra incident (17 Oct 2026): eight emSign intermediates under
# "emSign ECC Root CA - G3" had trivially recoverable keys. Node verifies TLS
# against the root list compiled into its binary, so the only fix is a Node
# release that dropped the root (22.23.4). This refuses an image whose Node
# still trusts it, so a stale base or digest cannot ship it again.
RUN node -e "const {X509Certificate}=require('crypto'); \
  if (require('tls').rootCertificates.some(p=>new X509Certificate(p).subject.includes('emSign ECC Root CA - G3'))) { \
    console.error('FATAL: Node '+process.version+' still trusts emSign ECC Root CA - G3'); process.exit(1); }"

ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive
# pulseaudio+ffmpeg: audio capture. xvfb/x11vnc/novnc/websockify: the Connect
# flow (headful Chrome streamed to the browser). rsync: mirror the signed-in
# profile to/from the shared master across the fleet. The fonts are the set
# Playwright's image carried, so names in any script still render in the tile
# and the recording.
RUN apt-get update && apt-get install -y --no-install-recommends \
      pulseaudio pulseaudio-utils ffmpeg wget ca-certificates rsync gnupg procps \
      xvfb x11vnc novnc websockify \
      fonts-liberation fonts-noto-color-emoji fonts-unifont fonts-ipafont-gothic \
      fonts-wqy-zenhei fonts-tlwg-loma-otf fonts-freefont-ttf xfonts-scalable \
    && if [ "$TARGETARCH" = arm64 ]; then \
         apt-get install -y --no-install-recommends chromium; \
         mkdir -p /opt/google/chrome; \
         ln -s /usr/bin/chromium /opt/google/chrome/chrome; \
       elif [ "$TARGETARCH" = amd64 ]; then \
         wget -qO- https://dl.google.com/linux/linux_signing_key.pub \
           | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg; \
         echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
           > /etc/apt/sources.list.d/google-chrome.list; \
         apt-get update && apt-get install -y --no-install-recommends google-chrome-stable; \
       else exit 1; fi \
    && mkdir -p /opt/novnc-runtime /usr/local/share/licenses/novnc \
    && cp -aL /usr/share/novnc/. /opt/novnc-runtime/ \
    && cp /usr/share/doc/novnc/copyright /usr/local/share/licenses/novnc/copyright \
    && apt-get purge -y --auto-remove novnc \
    && mv /opt/novnc-runtime /usr/share/novnc \
    && /opt/google/chrome/chrome --version \
    && test -f /usr/share/novnc/vnc.html \
    && websockify --help >/dev/null \
    && rm -rf /var/lib/apt/lists/*

# websockify serves the noVNC browser assets directly. The noVNC Debian package
# installs a second Node runtime and build tools, which the bot never invokes.
# Keep dereferenced static assets and their notice, not that dependency tree.

ENV NODE_ENV=production \
    PORT=8787 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

EXPOSE 6080

WORKDIR /app
# The lockfile, so every build installs the versions the tests ran against.
# pnpm comes from the pin as in the build stage, and leaves with npm and its
# store in the same step: the image runs Node only.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")" \
    && pnpm install --prod --frozen-lockfile --store-dir /tmp/pnpm-store \
    && rm -rf /tmp/pnpm-store /root/.cache/pnpm /root/.local/share/pnpm \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/pnpm /usr/local/lib/node_modules/corepack /opt/yarn* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/pn /usr/local/bin/pnx \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Run the fleet as a non-root user. This container renders UNTRUSTED content —
# it drives a real Chrome into arbitrary meeting URLs — and it ran everything,
# Chrome included, as uid 0. That is the worst container in the stack to leave
# as root, and Chrome's own sandbox is happier without it (a root Chrome needs
# --no-sandbox, which is how the sandbox gets turned off "temporarily" forever).
#
# `pwuser` is uid 1000, the owner of every existing box's profile volumes since
# the Playwright base image named it. The node image's own uid 1000 user is
# renamed to it, so those volumes and entrypoint.sh's APP_USER carry over.
# HOME/XDG_RUNTIME_DIR move with the user: PulseAudio writes a per-user
# runtime dir and a durable cookie, and leaving HOME at /root would put both
# somewhere the process can no longer write.
#
# The entrypoint still starts as root to chown the writable mounts (profile,
# profile-master, debug, recordings — root-owned on every box that ran an
# older image — and state, a host bind Docker creates root-owned) and then
# drops with setpriv. See entrypoint.sh.
ENV APP_USER=pwuser \
    HOME=/home/pwuser \
    XDG_RUNTIME_DIR=/tmp/runtime-pwuser
RUN usermod --login pwuser --home /home/pwuser --move-home node \
    && groupmod --new-name pwuser node \
    && mkdir -p /app/profile /app/profile-master /app/debug /app/recordings /app/state "$XDG_RUNTIME_DIR" \
    && chown -R pwuser:pwuser /app "$XDG_RUNTIME_DIR" \
    && chmod 700 "$XDG_RUNTIME_DIR"

# The `chown -R` above walks node_modules, so it stays ahead of the source: the app
# arrives already owned, and a source change leaves that layer cached.
COPY --from=build --chown=pwuser:pwuser /app/dist ./dist
# The sources and tsx stay for the tier-2 rig, which runs its drivers in this
# image (`node_modules/.bin/tsx /app/rig/...`, importing ../src). The bot
# itself never loads them.
COPY --chown=pwuser:pwuser src ./src
COPY --chown=pwuser:pwuser assets ./assets
COPY --chown=pwuser:pwuser LICENSE NOTICE ./
COPY --chown=pwuser:pwuser entrypoint.sh ./
RUN chmod +x entrypoint.sh

# The stamp comes last, and nothing that runs goes below it: it changes on every
# commit, so a RUN after it would rebuild, and with it every layer that follows.
# Build provenance: the commit this image was built from, surfaced by /health
# as `version`. CI passes --build-arg GIT_SHA=<sha> (arctic-deploy.yml); a local
# build leaves it empty and /health reports version:null.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA

EXPOSE 8787
ENTRYPOINT ["./entrypoint.sh"]
