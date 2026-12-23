# Multi-stage build for Corsac Sign: one image, three commands
# (app `npm run start`, worker `npm run worker`, migrate `npm run db:migrate`).
#
# The runner carries Next's standalone server plus the packages the worker and the
# migration runner import, laid out by the suite's one recipe
# (packages/shared/src/build/runtime-image.mjs), not the whole install.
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
# out of /runtime, never /usr/local, so pnpm does not reach it.
COPY package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Placeholders satisfy typed env parsing (lib/config/env.ts) while modules are
# imported during `next build`; real values come from the runtime environment,
# never the image. No route is prerendered, so nothing connects to this URL.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum \
    BASE_URL=http://localhost:3000 \
    ORG_NAME="Corsac Build" \
    ALLOWED_EMAIL_DOMAINS=build.invalid \
    EMAIL_BACKEND=none
# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
# Empty: served at the root of its host. The playground's image passes /sign
# (cloud-deploy.yml; packages/shared/src/http/base-path.ts). Baked in at build.
ARG NEXT_PUBLIC_BASE_PATH=""
ENV NEXT_PUBLIC_BASE_PATH=$NEXT_PUBLIC_BASE_PATH
RUN pnpm run build

# The runtime tree, by the suite's one recipe: Next's standalone server, plus every package
# the other commands import (read from their sources with esbuild, copied whole with what
# they depend on). The other commands are `npm run worker` (lib/jobs/worker.ts, run by tsx),
# `npm run db:migrate` (scripts/db-migrate.mjs) and every script an operator runs in the
# container (`scripts/`). tsx is named because a command runs it and no source imports it;
# pdf-lib is named because lib/seal/assemble.ts loads it by createRequire (a dependency of
# its own in package.json, aliased to the @cantoo fork, which pnpm-workspace.yaml's override
# makes the one @signpdf gets too), which esbuild does not read. pdfjs-dist comes whole through
# next.config's serverExternalPackages. The fonts (assets/fonts) and the brand lockup
# (packages/brand/assets) are read from the app's own files by cwd-relative path, so they ride
# in <out>/app.
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry lib/jobs/worker.ts --entry 'scripts/*.{ts,mjs,cjs}' \
      --package tsx --package pdf-lib

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
# Next's standalone server binds to $HOSTNAME, which Docker sets to the container's name.
ENV HOSTNAME=0.0.0.0
RUN addgroup -S corsac && adduser -S corsac -G corsac
# Default STORAGE_DIR mount point (compose mounts the shared corsac-data
# volume here); owned by the app user so first boot can write to it.
RUN mkdir /data && chown corsac:corsac /data
# Dependencies first: this layer changes only when the lockfile or what the commands import
# does, so a source change neither rebuilds nor re-pulls it.
COPY --from=build --chown=corsac:corsac /runtime/node_modules ./node_modules
# The app: its sources (the worker and the scripts run from them through tsx), then the
# standalone server, .next/static, and a package.json whose `start` is `node server.js`.
COPY --from=build --chown=corsac:corsac /runtime/app ./
# The same value the build stage took, kept in the image's environment as before (the
# standalone server carries the built config, and next.config.ts still ships in the app).
ARG NEXT_PUBLIC_BASE_PATH=""
ENV NEXT_PUBLIC_BASE_PATH=$NEXT_PUBLIC_BASE_PATH
# The stamps come last, and nothing that runs goes below them: they change on every
# commit, so a RUN after them would rebuild, and with it every layer that follows.
# Build provenance: the commit this image was built from, surfaced by
# /api/healthz as `version` (what `foxden status` compares the pinned TAG
# against). CI passes --build-arg GIT_SHA=<sha> (corsac-deploy.yml); a local
# build leaves it empty and /api/healthz reports version:null.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
# The same build said the way a person reads it: a number that only goes up
# (CI's run number) and when the image was built. Surfaced by /api/healthz as
# `build` and `builtAt`. Nothing mechanical compares these: an unstamped build
# falls back to the short SHA.
ARG BUILD_NUMBER=""
ENV BUILD_NUMBER=$BUILD_NUMBER
ARG BUILD_TIME=""
ENV BUILD_TIME=$BUILD_TIME
# package.json's version; with BUILD_NUMBER it makes the "0.1.0.143" a person
# reads in Settings > Updates.
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION
USER corsac
EXPOSE 3000
CMD ["npm", "run", "start"]
