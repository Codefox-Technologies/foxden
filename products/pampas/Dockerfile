# Multi-stage build for Pampas Forms: one image, three commands
# (app `npm run start`, worker `npm run worker`, migrate `npm run db:migrate`).
#
# The runner carries Next's standalone server plus only what the other commands
# import (the suite's one recipe, packages/shared/src/build/runtime-image.mjs);
# `npm run start` runs `node server.js` through the package.json it writes.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json ./
# pnpm from the one pin, package.json's packageManager, installed with npm: no
# corepack, which Node 25 and later no longer ship.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/pnpm-lock.yaml packages/core/pnpm-workspace.yaml packages/core/
COPY packages/react/package.json packages/react/pnpm-lock.yaml packages/react/pnpm-workspace.yaml packages/react/
RUN pnpm install --frozen-lockfile
# The root install above only symlinks node_modules/@codefoxai/pampas-core
# and .../pampas-react to packages/core and packages/react (the `link:`
# deps): it does NOT install those packages' own dependencies. Tried
# `npm ci --omit=dev` in each package first: it still fails `next build`,
# because `next build`'s type-check step walks the whole tsconfig `include`
# glob (`**/*.tsx`), which reaches packages/*/test/*.test.tsx too, and those
# test files need @testing-library/react, @testing-library/user-event, and
# @types/react-dom, all devDependencies, so `--omit=dev` never installs
# them. A full install in each package (its devDependencies too) is what
# actually makes `next build` succeed.
#
# Each package has its own lockfile and its own pnpm-workspace.yaml, the
# settings pnpm reads for it. packages/react's turns off pnpm's automatic peer
# install: it declares `@codefoxai/pampas-core` as a peerDependency, which is
# never published, so fetching it would 404 (npm's --legacy-peer-deps, before).
# It doesn't need installing anyway: TypeScript/vitest resolve the bare
# specifier by walking up the directory tree from packages/react/src, which
# reaches the root install's symlink at /app/node_modules/@codefoxai/pampas-core
# regardless of what's (or isn't) inside packages/react/node_modules.
RUN pnpm --dir packages/core install --frozen-lockfile && pnpm --dir packages/react install --frozen-lockfile
# packages/shared ships buildless TypeScript with no compiled output — its own
# devDependencies must be installed so `next build`'s typecheck can resolve
# what the shared modules this app imports pull in.
COPY packages/shared/package.json packages/shared/pnpm-lock.yaml packages/shared/pnpm-workspace.yaml ./packages/shared/
RUN pnpm --dir packages/shared install --frozen-lockfile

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
RUN pnpm run build

# The runtime tree, by the suite's one recipe: Next's standalone server, plus every package
# the other commands import, read from their sources with esbuild and copied whole with what
# they depend on. The other commands are the compose files' (`npm run db:migrate`, `npm run
# worker`, `npm run dev-seed`) and every script an operator runs in the container (`scripts/`,
# `npm run provision-admin`, `export-csv`, ...). tsx is named because a command runs it and no
# source imports it. @codefoxai/pampas-core and -react are tsconfig paths to their sources
# (packages/core/src, packages/react/src), which ship with the app files and are read by tsx.
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry 'scripts/*.{ts,mjs,cjs}' --entry lib/jobs/worker.ts \
      --package tsx

# The document reader (packages/doc-reader-rs), for this image's own architecture: Alpine's Rust links it static
# against musl. The toolchain is the suite image's pin.
FROM rust:1-alpine@sha256:68c96a48cf7f805dc474b7f73379b03b79753d9894bf35d2fbdfa5c59b06e8b0 AS reader
WORKDIR /crate
COPY packages/doc-reader-rs/Cargo.toml packages/doc-reader-rs/Cargo.lock ./
COPY packages/doc-reader-rs/src ./src
RUN cargo build --release --locked

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
# Next's standalone server binds to $HOSTNAME, which Docker sets to the container's own
# name; bind to every interface so the updater's health probe and nginx reach it.
ENV HOSTNAME=0.0.0.0
RUN addgroup -S pampas && adduser -S pampas -G pampas
# Default STORAGE_DIR mount point (compose mounts the shared pampas-data
# volume here); owned by the app user so first boot can write to it.
RUN mkdir /data && chown pampas:pampas /data
# The document reader, where packages/shared/src/files/read-document.ts looks for it: root's file, run by the app's
# user. It has to answer a job here, or the build stops.
COPY --from=reader /crate/target/release/foxden-doc-reader /usr/local/bin/foxden-doc-reader
RUN echo '{"text":"Hello","maxInputBytes":1024,"maxChars":100,"keepFileText":true}' \
    | /usr/local/bin/foxden-doc-reader --max-memory-mb 512 --max-cpu-seconds 60 | grep -q '"text":"Hello"'

# Dependencies first: this layer changes only when the lockfile or what the commands import
# does, so a source change neither rebuilds nor re-pulls it.
COPY --from=build --chown=pampas:pampas /runtime/node_modules ./node_modules
# The app: its sources (the worker and the scripts run from them through tsx, with
# tsconfig.json, packages/core, packages/react and packages/shared), then the standalone
# server (server.js, .next/server), .next/static, and a package.json whose `start` is
# `node server.js`.
COPY --from=build --chown=pampas:pampas /runtime/app ./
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
