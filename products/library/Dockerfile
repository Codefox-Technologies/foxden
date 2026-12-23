# Library: one image, four commands. The app (`npm run start`, port 3480), the collab service
# (`node --import tsx collab/server.ts`, port 3481: design §15.1), the files worker (`node --import tsx
# lib/files/worker.ts`) and the migration one-shot (`npm run db:migrate`).
#
# Built from a materialized context (`rsync -aL`, so packages/shared and packages/brand are real
# directories), as every product's deploy builds. The app runs Next's standalone server, and the
# runner carries what the suite's one recipe (packages/shared/src/build/runtime-image.mjs) lays out:
# the standalone trace plus every package the other three commands import (the collab service, the
# files worker and the migration runner run from source through tsx and node), read from their
# sources and copied whole with what they depend on. Not shipped: devDependencies, packages/shared's
# own node_modules (installed for the build only) and Next's build cache.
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
# packages/shared is buildless TypeScript: its own dependencies must be installed for the typecheck
# `next build` runs over the shared modules this app imports.
COPY packages/shared/package.json packages/shared/pnpm-lock.yaml packages/shared/pnpm-workspace.yaml ./packages/shared/
RUN pnpm --dir packages/shared install --frozen-lockfile
COPY . .
# Placeholders satisfy the env schema while `next build` imports modules; real values come from the
# runtime environment, never the image. Nothing is prerendered against this database.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum
# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
RUN pnpm run build

# The runtime tree, by the suite's recipe. The other commands are the compose files' (the migration
# one-shot, the collab service, the files worker) and every script an operator runs in the container
# (`scripts/`, which the demo's seed also joins). tsx is named because a command runs it and no source
# imports it. pdfjs-dist is named because nothing imports it on the server: the viewer's assets are
# served from node_modules/pdfjs-dist by a computed path (app/api/pdfjs and the rooms' copies of it).
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry 'scripts/*.{ts,mjs,cjs}' --entry collab/server.ts --entry lib/files/worker.ts \
      --package tsx --package pdfjs-dist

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
# Next's standalone server binds to $HOSTNAME, which Docker sets to the container's own name. Bind to
# every interface instead, so the updater's health probe and the proxy reach it.
ENV HOSTNAME=0.0.0.0
# git (and ssh, for a deploy key) for mirrored spaces: the extractor fetches each mirror's repository
# (lib/mirror/remote.ts, design §5.7).
RUN apk add --no-cache git openssh-client
# A uid no other product's image has. The file store's and the mirrors' mount points are theirs, so
# the library-files and library-mirrors volumes are created owned by them on first mount.
RUN addgroup -S -g 10480 library && adduser -S -u 10480 -G library library \
    && mkdir -p /data/files /data/mirrors && chown library:library /data/files /data/mirrors
# The document reader, where packages/shared/src/files/read-document.ts looks for it: root's file, run by the app's
# user. It has to answer a job here, or the build stops.
COPY --from=reader /crate/target/release/foxden-doc-reader /usr/local/bin/foxden-doc-reader
RUN echo '{"text":"Hello","maxInputBytes":1024,"maxChars":100,"keepFileText":true}' \
    | /usr/local/bin/foxden-doc-reader --max-memory-mb 512 --max-cpu-seconds 60 | grep -q '"text":"Hello"'

# Dependencies first: this layer changes only when the lockfile or what the commands import does, so a
# source change neither rebuilds nor re-pulls it.
COPY --from=build --chown=library:library /runtime/node_modules ./node_modules
# The app: its sources (the collab service, the files worker and the scripts run from them through
# tsx, with tsconfig.json, packages/shared and packages/brand), then the standalone server
# (server.js, .next/server), .next/static, and a package.json whose `start` is `node server.js`.
COPY --from=build --chown=library:library /runtime/app ./
# The stamps come last, and nothing that runs goes below them: they change on every
# commit, so a RUN after them would rebuild, and with it every layer that follows.
# The commit this image was built from: both health endpoints report it as `version`, and the
# collab service serves only once the app reports the same one. CI passes --build-arg GIT_SHA=<sha>.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
# The same build said the way a person reads it: a number that only goes up (CI's run
# number) and when the image was built. Surfaced by /api/health as `build` and `builtAt`.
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
USER library
EXPOSE 3480 3481
CMD ["npm", "run", "start"]
