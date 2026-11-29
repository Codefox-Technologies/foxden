# Multi-stage build for Cape Calls: one image, three commands
# (app `npm run start`, engine `npm run engine`, migrate `npm run db:migrate`).
# The engine runs all background work; there is no separate worker.
#
# No `output: "standalone"`: the engine and the migration runner
# execute from source via tsx/node and need the production node_modules anyway,
# so the standalone bundle would save little — the runtime image carries the
# built .next plus the source tree and runs `next start`. What it does not carry
# (review F2 I5, 2.16 GB before): devDependencies, packages/shared's own
# node_modules (installed for the typecheck only; at run time the shared source
# resolves Cape's copies, the same ones the bundle uses) and Next's build cache.
# Node 22: the suite's one Node major; the spike (stage 11 P1e) ran on 24.
FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# What the image ships. The build stage prunes its own copy too, because the link
# check below runs against it, but that copy sits behind `next build`: this one is
# the same on every build with the same lockfile, so its layer stays cached.
FROM deps AS prod-deps
RUN npm prune --omit=dev

FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# packages/shared ships buildless TypeScript with no compiled output — its own
# devDependencies must be installed so `next build`'s typecheck can resolve
# what the shared modules this app imports pull in.
COPY packages/shared/package.json packages/shared/package-lock.json ./packages/shared/
RUN npm --prefix packages/shared ci
COPY . .
# Placeholders satisfy typed env parsing (lib/config/env.ts) while modules are
# imported during `next build`; real values come from the runtime environment,
# never the image. No route is prerendered, so nothing connects to this URL.
# Note what is NOT here: no Twilio credentials. An image that could originate a
# call from its own build arguments is a worse failure than a build that cannot.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum \
    BASE_URL=http://localhost:3000 \
    ORG_NAME="Cape Build" \
    EMAIL_BACKEND=none
# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
RUN npm run build
RUN npm prune --omit=dev && rm -rf packages/shared/node_modules .next/cache
# Turbopack links each server-external package it resolved from shared code
# (e.g. @node-rs/argon2, imported by packages/shared's auth) at
# packages/shared/node_modules — just deleted. Point those links at the app's
# own copy, and fail the build on any link left dangling: production served
# 500 on /setup and /api/auth/login when one did (19 Oct 2026).
RUN set -e; for l in $(find .next/node_modules -type l 2>/dev/null); do \
      t=$(readlink "$l"); \
      case "$t" in *packages/shared/node_modules/*) \
        pkg=${t#*packages/shared/node_modules/}; \
        [ -d "node_modules/$pkg" ] || { echo "dangling: $l -> $t (no node_modules/$pkg)"; exit 1; }; \
        ln -sfn "/app/node_modules/$pkg" "$l"; echo "relinked $l -> /app/node_modules/$pkg";; \
      esac; \
    done; \
    bad=$(find .next/node_modules -type l ! -exec test -e {} \; -print 2>/dev/null); \
    [ -z "$bad" ] || { echo "dangling links: $bad"; exit 1; }

# The build folder without node_modules, which has a layer of its own in the runner.
FROM build AS app-files
RUN rm -rf node_modules

FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS runner
WORKDIR /app
ENV NODE_ENV=production
# `npm run` would otherwise ask the registry for a newer npm on every start.
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
# Review F2 C1/I6: a uid no other product's image has. Every other runtime
# user on the box is Alpine's first free system uid (100); a shared uid is one
# more thing between containers that nothing needs. Pinned, so a host directory
# for recordings can be chowned to it once (CAPE_DATA_DIR: chown 10420:10420).
RUN addgroup -S -g 10420 cape && adduser -S -u 10420 -G cape cape
# Default STORAGE_DIR mount point (compose mounts cape-data, or CAPE_DATA_DIR,
# here). The sentinel says "this is the recordings volume": a named volume
# starts as a copy of this directory, so it has one; a host directory must be
# given one at provisioning (touch .cape-volume), so an unmounted mountpoint
# has none and the engine refuses to start on it (review F2 I6).
# /run/cape holds the engine's RPC socket, on a volume app and engine share
# (review F2 I1); a named volume starts with this directory's owner and mode.
RUN mkdir /data /run/cape && touch /data/.cape-volume \
    && chown -R cape:cape /data /run/cape && chmod 700 /run/cape
# Dependencies first: this layer changes only with the lockfile, so a source change
# neither rebuilds nor re-pulls it.
COPY --from=prod-deps --chown=cape:cape /app/node_modules ./node_modules
COPY --from=app-files --chown=cape:cape /app ./
# The stamps come last, and nothing that runs goes below them: they change on every
# commit, so a RUN after them would rebuild, and with it every layer that follows.
# Build provenance: the commit this image was built from, surfaced by
# /api/healthz as `version`. CI passes --build-arg GIT_SHA=<sha>
# (cape-deploy.yml); a local build leaves it empty and /api/healthz answers
# version:null rather than guessing.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
# The same build said the way a person reads it: a number that only goes up (CI's run
# number) and when the image was built. Surfaced by /api/healthz as `build` and `builtAt`.
# Nothing mechanical compares these; an unstamped build falls back to the short SHA
# (packages/shared/src/updates/build-stamp.ts).
ARG BUILD_NUMBER=""
ENV BUILD_NUMBER=$BUILD_NUMBER
ARG BUILD_TIME=""
ENV BUILD_TIME=$BUILD_TIME
# package.json's version; with BUILD_NUMBER it makes the "0.1.0.143" a person reads in
# Settings > Updates.
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION
USER cape
EXPOSE 3000
CMD ["npm", "run", "start"]
