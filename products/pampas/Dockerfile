# Multi-stage build for Pampas Forms: one image, three commands
# (app `npm run start`, worker `npm run worker`, migrate `npm run db:migrate`).
#
# No `output: "standalone"`: the worker and the migration runner execute from
# source via tsx/node and need the full node_modules anyway, so the standalone
# bundle would save nothing — the runtime image carries the built .next plus
# the source tree and runs `next start`.
FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/package-lock.json packages/core/
COPY packages/react/package.json packages/react/package-lock.json packages/react/
RUN npm ci
# The root `npm ci` above only symlinks node_modules/@codefoxai/pampas-core
# and .../pampas-react to packages/core and packages/react (the `file:`
# deps) — it does NOT install those packages' own devDependencies. Tried
# `npm ci --omit=dev` in each package first: it still fails `next build`,
# because `next build`'s type-check step walks the whole tsconfig `include`
# glob (`**/*.tsx`), which reaches packages/*/test/*.test.tsx too, and those
# test files need @testing-library/react, @testing-library/user-event, and
# @types/react-dom — all devDependencies, so `--omit=dev` never installs
# them. A full `npm ci` in each package (installing its devDependencies) is
# what actually makes `next build` succeed.
#
# `--legacy-peer-deps` is required here for a different reason:
# packages/react declares `@codefoxai/pampas-core` as a peerDependency, and
# without this flag npm 7+'s automatic peer install tries to fetch it from
# the public registry (it's never published there) and 404s. It doesn't
# need installing anyway — TypeScript/vitest resolve the bare specifier by
# walking up the directory tree from packages/react/src, which reaches the
# root `npm ci`'s symlink at /app/node_modules/@codefoxai/pampas-core
# regardless of what's (or isn't) inside packages/react/node_modules.
RUN npm ci --legacy-peer-deps --prefix packages/core && npm ci --legacy-peer-deps --prefix packages/react
# packages/shared ships buildless TypeScript with no compiled output — its own
# devDependencies must be installed so `next build`'s typecheck can resolve
# what the shared modules this app imports pull in.
COPY packages/shared/package.json packages/shared/package-lock.json ./packages/shared/
RUN npm --prefix packages/shared ci

FROM deps AS build
COPY . .
# Placeholders satisfy typed env parsing (lib/config/env.ts) while modules are
# imported during `next build`; real values come from the runtime environment,
# never the image. No route is prerendered, so nothing connects to this URL.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum \
    BASE_URL=http://localhost:3000 \
    ORG_NAME="Pampas Build" \
    ALLOWED_EMAIL_DOMAINS=build.invalid \
    EMAIL_BACKEND=none
# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
RUN npm run build

# The build folder without what must not ride in its layer: the dependency folders
# have one of their own in the runner, and .next/cache is build-only.
FROM build AS app-files
RUN rm -rf node_modules packages/*/node_modules .next/cache

FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S pampas && adduser -S pampas -G pampas
# Default STORAGE_DIR mount point (compose mounts the shared pampas-data
# volume here); owned by the app user so first boot can write to it.
RUN mkdir /data && chown pampas:pampas /data
# Dependencies first and from the stage that installed them, every node_modules in
# one copy: this layer changes only with the lockfiles, so a source change neither
# rebuilds nor re-pulls it. The manifests that come with it are the app's own.
COPY --from=deps --chown=pampas:pampas /app ./
COPY --from=app-files --chown=pampas:pampas /app ./
# The stamps come last, and nothing that runs goes below them: they change on every
# commit, so a RUN after them would rebuild, and with it every layer that follows.
# Build provenance: the commit this image was built from, surfaced by
# /api/healthz as `version`. CI passes --build-arg GIT_SHA=<sha>
# (pampas-deploy.yml); a local build leaves it empty and /api/healthz
# reports version:null.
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
USER pampas
EXPOSE 3000
CMD ["npm", "run", "start"]
