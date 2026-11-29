# Codefox Arctic — Next.js control-plane app (production, self-hosted).
# Multi-stage: install deps → build standalone → minimal runner.
# syntax=docker/dockerfile:1

# Node 22 (LTS), NOT 24 — pinned deliberately. better-sqlite3 11.x's
# `Statement` destructor calls `node::RemoveEnvironmentCleanupHook`, which
# Node 24 hardened to assert `env != nullptr`. On Node 24 the assert fires the
# moment GC finalizes any prepared statement, aborting the process (SIGABRT,
# "Assertion failed: (env) != nullptr" at hooks.cc:142) with no JS stack. That
# took prod down on 11 Aug: the app crash-looped ~13 times behind nginx (502)
# because `node:24-bookworm-slim` is a floating tag that rolled onto a Node
# with the assert. Raise this to 24 only together with better-sqlite3 >= 12.
FROM node:22-trixie-slim@sha256:8eb619e402eaede1748a3c8173bffab391592812e85136452f781741c7242ddf AS base
WORKDIR /app
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@9.6.0 --activate

# ---- deps: install from the frozen lockfile ----
# better-sqlite3 is a native module — python3 + build-essential lets pnpm build
# it from source if the platform prebuild isn't available. On the common
# targets (linux/amd64, linux/arm64) the prebuild is picked up and these tools
# are a no-op; on anything else, the install still succeeds.
FROM base AS deps
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 build-essential \
    && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# Keep migration dependencies and native bindings without shipping the test runner.
FROM deps AS runtime-deps
RUN CI=true pnpm prune --prod

# ---- build: produce the standalone server ----
FROM base AS build
COPY package.json pnpm-lock.yaml ./
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# packages/shared ships buildless TypeScript with no compiled output — its own
# devDependencies (zod, jose, next-auth types) must be installed here or
# `next build`'s project-wide typecheck fails on modules like
# ./assertions/client.ts with "Cannot find module 'jose'". This bit a real
# deploy: CI's own SUBMODULE_TOKEN-gated pipeline never caught it because the
# guard job silently skips build/deploy when that secret is unset.
RUN npm --prefix packages/shared ci
# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
# Serve under a path of a shared origin (the playground's /meet; next.config.mjs).
# Empty, the default, is the root as always. Next inlines it at build, so an image
# built with it serves only under that path.
ARG NEXT_PUBLIC_BASE_PATH=""
RUN pnpm build

# The build without the standalone bundle's traced node_modules: the runner's own
# copy from runtime-deps covers it, in a layer that only changes with the lockfile.
# That copy is pruned, so a devDependency the server code reached would be traced
# but not in it: that fails here, not at run time.
FROM build AS app-files
COPY --from=runtime-deps /app/node_modules /tmp/runtime-modules
RUN cd .next/standalone/node_modules \
    && find . ! -type d | while read -r f; do \
         [ -e "/tmp/runtime-modules/$f" ] || [ -L "/tmp/runtime-modules/$f" ] \
           || { echo "traced but not in runtime-deps: $f"; exit 1; }; \
       done \
    && rm -rf /app/.next/standalone/node_modules

# ---- runner: minimal image that runs the standalone server ----
# Must match `base` above — see the Node 22 pin rationale there.
FROM node:22-trixie-slim@sha256:8eb619e402eaede1748a3c8173bffab391592812e85136452f781741c7242ddf AS runner
WORKDIR /app

# eMudhra incident (17 Oct 2026): eight emSign intermediates under
# "emSign ECC Root CA - G3" had trivially recoverable keys. Node verifies TLS
# against the root list compiled into its binary, so the only fix is a Node
# release that dropped the root (22.23.4). This refuses an image whose Node
# still trusts it, so a stale base or digest cannot ship it again.
RUN node -e "const {X509Certificate}=require('crypto'); \
  if (require('tls').rootCertificates.some(p=>new X509Certificate(p).subject.includes('emSign ECC Root CA - G3'))) { \
    console.error('FATAL: Node '+process.version+' still trusts emSign ECC Root CA - G3'); process.exit(1); }"

# ffmpeg + ffprobe: the brand-moment feature composes a short branded clip and
# then PROVES what it made (features/sidecar/brand-moment/server/compose.ts).
#
# Both halves are load-bearing and neither is optional:
#   - The encode must be VP9-in-WebM. The bot runs Playwright's Chromium, which
#     is built without proprietary codecs and cannot decode H.264 at all — the
#     first cut of the shipped beat library was H.264 and was completely dead in
#     production behind a perfectly-rendered idle tile, with nothing in any log
#     (bot-service/assets/README.md).
#   - ffprobe is how the app checks the artifact — duration, dimensions, codec,
#     and the ABSENCE of an audio track — instead of trusting the flags it just
#     passed. That distinction is the whole reason the above shipped unnoticed.
#
# ~90 MB installed, and inert on a distribution with the feature off: nothing
# else in the image invokes it.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp (+ yt-dlp-ejs): the recording import's "Link" door reads YouTube,
# Vimeo and Loom through it (lib/import/download.ts). It is inert unless
# someone imports such a link: nothing else in the image runs it, and a direct
# media link never touches it. yt-dlp-ejs is YouTube's JS challenge solver; it
# runs on this image's own Node (`--js-runtimes node`), so no other runtime is
# installed.
#
# Two pinned pure-Python wheels, sha256-checked in this step (python3's own
# urllib and hashlib: the `# syntax=` line is not on line 1, so BuildKit
# ignores it and `ADD --checksum` is not safe to rely on), imported straight
# from the zip files through PYTHONPATH.
#
# YouTube breaks old yt-dlp builds every few weeks. When imports of YouTube
# links start failing, bump BOTH pins: take the new URL and sha256 from
# https://pypi.org/pypi/yt-dlp/json (and yt-dlp-ejs's) and rebuild.
RUN apt-get update && apt-get install -y --no-install-recommends python3 ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /opt/yt-dlp \
    && for pin in \
      "https://files.pythonhosted.org/packages/30/1e/f4bf64ca733135e609696c6df77a6c22c6d4909b6e293e4563ae51ea335c/yt_dlp-2026.11.23-py3-none-any.whl e9188e0c559905f7ee05acc1ba0b6fb3f310e7565bf6dea5f62b5300e0775e35" \
      "https://files.pythonhosted.org/packages/e3/bd/520769863744b669440a924271a6159ddd82ad5ae26b4ac4d4b69e9f8d44/yt_dlp_ejs-0.8.0-py3-none-any.whl 79300e5fca7f937a1eeede11f0456862c1b41107ce1d726871e0207424f4bdb4"; do \
      set -- $pin; \
      python3 -c "import hashlib, sys, urllib.request as u; d = u.urlopen(sys.argv[1], timeout=60).read(); assert hashlib.sha256(d).hexdigest() == sys.argv[2], 'sha256 mismatch for ' + sys.argv[1]; open('/opt/yt-dlp/' + sys.argv[1].rsplit('/', 1)[1], 'wb').write(d)" "$1" "$2"; \
    done \
    && printf '%s\n' '#!/bin/sh' \
      'PYTHONPATH=/opt/yt-dlp/yt_dlp-2026.11.23-py3-none-any.whl:/opt/yt-dlp/yt_dlp_ejs-0.8.0-py3-none-any.whl exec python3 -m yt_dlp "$@"' > /usr/local/bin/yt-dlp \
    && chmod 755 /usr/local/bin/yt-dlp

ENV NODE_ENV=production
ENV PORT=3000
# Bind to all interfaces so the published 127.0.0.1:3000 mapping reaches it.
ENV HOSTNAME=0.0.0.0
# Production entrypoints run Node directly; package managers are build tools.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Run the server as a non-root user. The container previously ran everything
# as root: a bug in the app (or in anything it renders) started with uid 0
# inside the container, one kernel or runtime escape away from uid 0 on the
# box. crm/, corsac/ and pampas/ have always dropped privileges here; this
# image was the outlier.
#
# The entrypoint still STARTS as root, on purpose: `recall-data` is an
# existing named volume on every box already running Arctic, and its contents
# are root-owned from the years this image ran as root. The entrypoint chowns
# the data dir and then drops to `arctic` with setpriv (util-linux, already in
# the base image) — so an upgrade fixes the ownership in place rather than
# leaving the app unable to read the SQLite file its first Postgres boot
# imports.
RUN useradd --system --create-home --uid 10001 arctic \
    && mkdir -p /app/data \
    && chown -R arctic:arctic /app/data
ENV APP_USER=arctic

# The migration scripts import `postgres` (the client) and `better-sqlite3`
# (only to read an older box's SQLite file), and better-sqlite3's native
# binding needs a proper node_modules layout at runtime. Next standalone's tracer can't follow
# better-sqlite3's `bindings` -> pnpm virtual-store symlink, and hand-picking
# individual top-level packages (as an earlier build tried) breaks under
# pnpm's non-hoisted layout — pnpm keeps transitive deps like `bindings` and
# `file-uri-to-path` inside `.pnpm/<pkg>@<ver>/node_modules/` rather than at
# the top level, so `COPY node_modules/bindings` misses on CI. Copying the
# production-pruned node_modules keeps the pnpm virtual store intact — the same
# symlinks that let it work in the build stage work at runtime too.
COPY --from=runtime-deps /app/node_modules ./node_modules

# Standalone server bundle + static assets + public dir.
COPY --from=app-files /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public

# Migration scripts run as standalone Node (not part of the Next bundle):
#   - scripts/migrate.mjs        — apply the Postgres schema at every boot
#   - scripts/sqlite-import.mjs  — called by migrate.mjs: imports a pre-Postgres
#                                  box's SQLite file (DATABASE_PATH) once, into
#                                  an empty database, reading it read-only
#   - scripts/set-role.mjs       — operator role bootstrap (a row's explicit
#                                  role beats ADMIN_EMAILS, so a fresh install
#                                  can strand itself with no admin)
#   - scripts/reset-link.mjs     — operator password-reset link (and first
#                                  admin on an empty install), with the core it
#                                  shares with the People page's button
# All live in the image so they can be `docker exec`'d without a checkout.
COPY --from=build /app/scripts/migrate.mjs ./scripts/migrate.mjs
COPY --from=build /app/scripts/sqlite-import.mjs ./scripts/sqlite-import.mjs
COPY --from=build /app/scripts/set-role.mjs ./scripts/set-role.mjs
COPY --from=build /app/scripts/reset-link.mjs ./scripts/reset-link.mjs
COPY --from=build /app/lib/password-reset-link.mjs ./lib/password-reset-link.mjs
COPY --from=build /app/lib/schema.pg.sql ./lib/schema.pg.sql
# Distribution-owned feature manifests and schemas (features/**/schema.pg.sql)
# are data inputs to the generic migration runner. An open Arctic distribution
# can ship an empty manifest without changing this image contract.
COPY --from=build /app/features ./features

COPY LICENSE NOTICE ./
COPY --from=build /app/packages/shared/LICENSE /app/packages/shared/NOTICE ./licenses/shared/
COPY --from=build /app/packages/brand/LICENSE /app/packages/brand/NOTICE ./licenses/brand/
COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

# The stamps come last, and nothing that runs goes below them: they change on every
# commit, so a RUN after them would rebuild, and with it every layer that follows.
# Build provenance: the commit this image was built from, surfaced by
# /api/health as `version`. CI passes --build-arg GIT_SHA=<sha> (arctic-deploy.yml);
# a local build leaves it empty and /api/health reports version:null.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
# The same build said the way a person reads it: a number that only goes up
# (CI's run number) and when the image was built. Surfaced by /api/health as
# `build` and `builtAt`, and what the update bar and Settings → Version show
# instead of the SHA. Nothing mechanical compares these — an unstamped build
# falls back to the short SHA (products/arctic/lib/build-stamp.ts).
ARG BUILD_NUMBER=""
ENV BUILD_NUMBER=$BUILD_NUMBER
ARG BUILD_TIME=""
ENV BUILD_TIME=$BUILD_TIME
# package.json's version; with BUILD_NUMBER it makes the "0.2.0.143" a person
# reads in Settings → Updates (lib/build-stamp.ts).
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION

EXPOSE 3000
ENTRYPOINT ["./docker-entrypoint.sh"]
