FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY products/communications/package.json ./
# pnpm from the one pin, package.json's packageManager, installed with npm: no
# corepack, which Node 25 and later no longer ship. The build stage below starts
# from this one, so it has pnpm too; the runner copies files out of /runtime,
# never /usr/local, so pnpm does not reach it.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY products/communications/pnpm-lock.yaml products/communications/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
# Materialise the two selected repository packages. The source checkout uses
# relative symlinks, which would be dangling inside an isolated image.
COPY packages/shared/src ./packages/shared/src
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/brand/dist/core.css ./packages/brand/dist/core.css
COPY packages/brand/dist/product-communications.css ./packages/brand/dist/product-communications.css
COPY packages/brand/dist/v9/core.css ./packages/brand/dist/v9/core.css
COPY packages/brand/dist/v9/product-communications.css ./packages/brand/dist/v9/product-communications.css
COPY packages/brand/css ./packages/brand/css
COPY packages/brand/react ./packages/brand/react
# lib/embed/accent.ts measures contrast with the suite's one WCAG copy (src/contrast.mjs and its types).
COPY packages/brand/src ./packages/brand/src
# react/suite-head.ts reads its colours from these two token files.
COPY packages/brand/tokens/core.json packages/brand/tokens/products.json ./packages/brand/tokens/
# app/opengraph-image.tsx draws the share card from Culpeo's v9 den head (ShareCard.tsx's denHead).
COPY packages/brand/assets/den/v9/culpeo.svg ./packages/brand/assets/den/v9/culpeo.svg
COPY packages/brand/tsconfig.json ./packages/brand/tsconfig.json
COPY packages/brand/scripts/fonts ./packages/brand/scripts/fonts
COPY products/communications/ ./

# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
# In the same step as the build, or the cache stays in this layer: it is build-only.
RUN pnpm run build && rm -rf .next/cache

# The runtime tree, by the suite's one recipe (packages/shared/src/build/runtime-image.mjs):
# Next's standalone server, plus every package the other commands import, read from their
# sources with esbuild and copied whole with what they depend on. The other commands are
# the compose files' (`npm run db:migrate`, `node --import tsx scripts/ai-worker.ts`, the
# operator scripts `provision-user`, `create-inbox`, `inbox-access`, ...: all of `scripts/`).
# tsx is named because a command runs it and no source imports it. What it leaves out:
# typescript, vitest, the MCP SDK, every @types package and Next's compiler binaries.
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry 'scripts/*.{ts,mjs,cjs}' \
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
# Next's standalone server binds to $HOSTNAME (Docker sets it to the container's name) and
# $PORT; the compose commands' `--hostname 0.0.0.0 --port 3000` are ignored by `node server.js`.
ENV HOSTNAME=0.0.0.0 \
    PORT=3000
# Culpeo runs as its own user (a uid no other product's image has), dropped to by
# docker-entrypoint.sh after it hands the storage volume to that user: the image ran as root
# until Dec 2026, so every existing `culpeo-data` volume is root's. setpriv (util-linux) does
# the drop. /data is created culpeo's, so a new volume mounted there starts out culpeo's.
RUN apk add --no-cache setpriv \
    && addgroup -S -g 10430 culpeo && adduser -S -u 10430 -G culpeo -h /home/culpeo culpeo \
    && mkdir /data && chown culpeo:culpeo /data

# The document reader, where packages/shared/src/files/read-document.ts looks for it: root's file, run by the app's
# user. It has to answer a job here, or the build stops.
COPY --from=reader /crate/target/release/foxden-doc-reader /usr/local/bin/foxden-doc-reader
RUN echo '{"text":"Hello","maxInputBytes":1024,"maxChars":100,"keepFileText":true}' \
    | /usr/local/bin/foxden-doc-reader --max-memory-mb 512 --max-cpu-seconds 60 | grep -q '"text":"Hello"'

# Dependencies first: this layer changes only when the lockfile or what the commands import
# does, so a source change neither rebuilds nor re-pulls it.
COPY --from=build --chown=culpeo:culpeo /runtime/node_modules ./node_modules
# The app: its sources (the scripts and worker run from them through tsx, with tsconfig.json,
# packages/shared and packages/brand), then the standalone server and .next/static, and a
# package.json whose `start` is `node server.js`.
COPY --from=build --chown=culpeo:culpeo /runtime/app ./

# The stamps come last, and nothing that runs goes below them.
# The commit this image was built from. Read back at runtime by /api/healthz,
# which is how `foxden status` tells the build that is serving from the tag the
# box asked for. Empty on a local build, and the health body then says null.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
# The same build said the way a person reads it: a number that only goes up
# (CI's run number) and when the image was built. Surfaced by /api/healthz as
# `build` and `builtAt`. Nothing mechanical compares these; an unstamped build
# falls back to the short SHA (packages/shared/src/updates/build-stamp.ts).
ARG BUILD_NUMBER=""
ENV BUILD_NUMBER=$BUILD_NUMBER
ARG BUILD_TIME=""
ENV BUILD_TIME=$BUILD_TIME
# package.json's version; with BUILD_NUMBER it makes the "0.1.0.143" a person
# reads in Settings > Updates.
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION

EXPOSE 3000
# Every command (this CMD, or a compose file's `command`) runs through the entrypoint, as culpeo.
ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["sh", "-c", "npm run db:migrate && exec npm start -- --hostname 0.0.0.0 --port 3000"]
