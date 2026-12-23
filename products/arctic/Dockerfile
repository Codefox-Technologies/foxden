# Codefox Arctic — Next.js control-plane app (production, self-hosted).
# Multi-stage: install deps → build standalone → minimal runner.
# syntax=docker/dockerfile:1

# Node 26 (the current LTS), pinned by index digest. The Node 22 pin that stood here
# existed only for better-sqlite3 11, which aborted on Node 24; Arctic no longer reads
# SQLite, so nothing holds the runtime back.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
WORKDIR /app
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
COPY package.json ./
# pnpm from the one pin, package.json's packageManager, installed with npm: no
# corepack, which Node 25 and later no longer ship.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

# ---- deps: install from the frozen lockfile ----
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# ---- build: produce the standalone server ----
FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# packages/shared ships buildless TypeScript with no compiled output — its own
# devDependencies (zod, jose, next-auth types) must be installed here or
# `next build`'s project-wide typecheck fails on modules like
# ./assertions/client.ts with "Cannot find module 'jose'". This bit a real
# deploy: CI's own SUBMODULE_TOKEN-gated pipeline never caught it because the
# guard job silently skips build/deploy when that secret is unset.
RUN pnpm --dir packages/shared install --frozen-lockfile
# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
# Serve under a path of a shared origin (the playground's /meet; next.config.mjs).
# Empty, the default, is the root as always. Next inlines it at build, so an image
# built with it serves only under that path.
ARG NEXT_PUBLIC_BASE_PATH=""
RUN pnpm build

# The runtime tree, by the suite's one recipe (packages/shared/src/build/runtime-image.mjs):
# Next's standalone server, plus every package the other commands import, read from their
# sources with esbuild and copied whole with what they depend on, through the same pnpm
# symlinks as in the install. The other commands are the entrypoint's `scripts/migrate.mjs`
# (which imports `postgres`) and every script an operator `docker exec`s (`scripts/*.mjs`, with the core
# `lib/password-reset-link.mjs` shares with the People page's button). What it leaves out:
# vitest, typescript, tailwind, every @types package and Next's compiler binaries (the
# 581 MB pruned node_modules layer this image carried until Dec 2026). This replaces the
# `pnpm prune --prod` stage and the check that every traced file was in it: the standalone
# trace is in the runtime tree itself now.
# esbuild is not one of Arctic's own dependencies (vitest brings it); the script finds it in
# pnpm's hidden hoist (node_modules/.pnpm/node_modules).
# @node-rs/argon2 is named for the demo's seed (demo/seed/arctic-demo.mjs), which the demo and
# the playground mount into scripts/ at run time, so no entry here can see its imports. Next's
# trace keeps only the files the server reaches, not the package's main, and the seed failed
# with ERR_MODULE_NOT_FOUND on it.
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry 'scripts/*.mjs' --entry lib/password-reset-link.mjs \
      --package @node-rs/argon2

# ---- runner: minimal image that runs the standalone server ----
# Must match `base` above — see the Node pin there.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS runner
WORKDIR /app

# eMudhra incident (17 Oct 2026): eight emSign intermediates under
# "emSign ECC Root CA - G3" had trivially recoverable keys. Node verifies TLS
# against the root list compiled into its binary, so the only fix is a Node
# release that dropped the root (22.23.4 on the 22 line). This refuses an image whose Node
# still trusts it, so a stale base or digest cannot ship it again.
RUN node -e "const {X509Certificate}=require('crypto'); \
  if (require('tls').rootCertificates.some(p=>new X509Certificate(p).subject.includes('emSign ECC Root CA - G3'))) { \
    console.error('FATAL: Node '+process.version+' still trusts emSign ECC Root CA - G3'); process.exit(1); }"

# ffmpeg + ffprobe: an imported recording is read, converted and cut into parts with them (lib/import/media.ts).
#
# ~90 MB installed.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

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
# leaving the app unable to read the SQLite file the migration guard looks for.
RUN useradd --system --create-home --uid 10001 arctic \
    && mkdir -p /app/data \
    && chown -R arctic:arctic /app/data
ENV APP_USER=arctic

# Dependencies first: this layer changes only when the lockfile or what the commands import
# does, so a source change neither rebuilds nor re-pulls it. The recipe keeps pnpm's layout
# (the virtual store under .pnpm and the symlinks into it), which the migration scripts'
# `postgres` import depends on.
COPY --from=build /runtime/node_modules ./node_modules

# The app: its sources and data files (the migration scripts, lib/schema.pg.sql,
# the entrypoint), then the standalone server (server.js, .next/server), .next/static and public.
COPY --from=build /runtime/app ./

COPY --from=build /app/packages/shared/LICENSE /app/packages/shared/NOTICE ./licenses/shared/
COPY --from=build /app/packages/brand/LICENSE /app/packages/brand/NOTICE ./licenses/brand/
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
