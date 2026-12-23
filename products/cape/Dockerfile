# Multi-stage build for Cape Calls: one image, three commands
# (app `npm run start`, engine `npm run engine`, migrate `npm run db:migrate`).
# The engine runs all background work; there is no separate worker.
#
# `output: "standalone"`: the app runs Next's traced server (`node server.js`, which
# the runtime recipe makes `npm run start`), and the engine and the migration runner
# run from source via tsx/node on the few packages their sources import. The recipe
# (packages/shared/src/build/runtime-image.mjs) works that set out in the build stage.
# Node 26: the suite's one Node major (the spike, stage 11 P1e, ran on 24).
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json ./
# pnpm from the one pin, package.json's packageManager, installed with npm: no
# corepack, which Node 25 and later no longer ship.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
# The build runs through pnpm too, from the same pin. The runner copies files
# out of the build stage, never /usr/local, so pnpm does not reach it.
COPY package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY --from=deps /app/node_modules ./node_modules
# packages/shared ships buildless TypeScript with no compiled output — its own
# devDependencies must be installed so `next build`'s typecheck can resolve
# what the shared modules this app imports pull in.
COPY packages/shared/package.json packages/shared/pnpm-lock.yaml packages/shared/pnpm-workspace.yaml ./packages/shared/
RUN pnpm --dir packages/shared install --frozen-lockfile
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
RUN pnpm run build
# The runtime tree, by the suite's one recipe: Next's standalone server, plus every package
# the other commands import (read from their sources with esbuild, copied whole with what
# they depend on). The other commands are the compose file's (`npm run db:migrate`, `npm run
# engine`), the two worker threads the engine starts by path (lib/ai/audio-worker.ts and
# lib/recording/import-worker.ts, which load mpg123-decoder's wasm) and what an operator runs
# in the container (`scripts/`, the compose smoke's scripts/smoke/audio-worker.ts). tsx is
# named because commands run it and no source imports it. What it leaves out: typescript,
# vitest, playwright, tailwind, every @types package, Next's compiler binaries and
# packages/shared's build-only install.
#
# The loop that used to be here re-pointed .next/node_modules links (Turbopack's hashed links
# into packages/shared/node_modules) at the app's copy after that folder was deleted. With
# standalone output Next copies each traced external into .next/standalone/node_modules
# itself, so nothing links into packages/shared/node_modules at run time, and the recipe
# fails the build on a link it cannot resolve.
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry 'scripts/*.{ts,mjs,cjs}' --entry scripts/smoke/audio-worker.ts \
      --entry lib/worker/engine-start.ts --entry lib/ai/audio-worker.ts \
      --entry lib/recording/import-worker.ts --package tsx

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
# Next's standalone server binds to $HOSTNAME, which Docker sets to the container's own name.
ENV HOSTNAME=0.0.0.0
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
# Dependencies first: this layer changes only when the lockfile or what the commands import
# does, so a source change neither rebuilds nor re-pulls it.
COPY --from=build --chown=cape:cape /runtime/node_modules ./node_modules
# The app: its sources (the engine, the workers and the scripts run from them through tsx),
# then the standalone server and .next/static, and a package.json whose `start` is `node server.js`.
COPY --from=build --chown=cape:cape /runtime/app ./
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
