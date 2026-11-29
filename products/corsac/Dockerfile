# Multi-stage build for Corsac Sign: one image, three commands
# (app `npm run start`, worker `npm run worker`, migrate `npm run db:migrate`).
#
# No `output: "standalone"`: the worker and the migration runner execute from
# source via tsx/node and need the full node_modules anyway, so the standalone
# bundle would save nothing — the runtime image carries the built .next plus
# the source tree and runs `next start`.
FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS build
WORKDIR /app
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
RUN npm run build

# The build folder without what must not ride in its layer: node_modules has one
# of its own in the runner, and .next/cache is build-only.
FROM build AS app-files
RUN rm -rf node_modules .next/cache

FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S corsac && adduser -S corsac -G corsac
# Default STORAGE_DIR mount point (compose mounts the shared corsac-data
# volume here); owned by the app user so first boot can write to it.
RUN mkdir /data && chown corsac:corsac /data
# Dependencies first and from the stage that installed them: this layer changes
# only with the lockfile, so a source change neither rebuilds nor re-pulls it.
COPY --from=deps --chown=corsac:corsac /app/node_modules ./node_modules
COPY --from=app-files --chown=corsac:corsac /app ./
# The same value the build stage took: `next start` reads next.config.ts again, and
# without it here the app would serve at the root while its pages link under the path.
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
