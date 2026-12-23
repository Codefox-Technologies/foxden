# Multi-stage build for the Codefox CRM app + worker (same image). The production compose file
# runs both in the app container through scripts/run-app-and-worker.mjs; CMD below is the app alone.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json ./
# pnpm from the one pin, package.json's packageManager, installed with npm: no
# corepack, which Node 25 and later no longer ship.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
# The @codefox/shared submodule ships raw TypeScript with its own deps (e.g.
# next-auth). `next build` compiles it via the tsconfig path alias, so those deps
# must be installed here or the build fails with "Cannot find module 'next-auth'".
# Mirrors the CI verify job's install of packages/shared. Install it from
# just its manifests and lockfile BEFORE copying app source, so this layer caches across
# source-only changes instead of reinstalling on every edit.
COPY packages/shared/package.json packages/shared/pnpm-lock.yaml packages/shared/pnpm-workspace.yaml ./packages/shared/
RUN pnpm --dir packages/shared install --frozen-lockfile

FROM deps AS build
COPY . .
# Placeholders satisfy typed env parsing during page-data collection;
# real values come from the runtime environment, never the image.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum
# 1 skips next build's type check; crm-deploy.yml type-checks in its own job.
ARG SKIP_BUILD_TYPECHECK=0
RUN SKIP_BUILD_TYPECHECK=$SKIP_BUILD_TYPECHECK pnpm run build

# The runtime tree, by the suite's one recipe (packages/shared/src/build/runtime-image.mjs):
# Next's standalone server, plus every package the other commands import, read from their
# sources with esbuild and copied whole with what they depend on. The other commands are the
# compose file's (the migration one-shot, scripts/run-app-and-worker.mjs, which starts
# `node --import tsx src/worker/index.ts` beside the app) and every script an operator runs in the container (`scripts/`). tsx is
# named because a command runs it and no source imports it. What it leaves out: typescript,
# vitest, playwright-core, tailwind, every @types package, Next's compiler binaries and
# packages/shared's build-only install (the image's 642 MB layer until Dec 2026).
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry 'scripts/*.{ts,mjs,cjs}' --entry src/worker/index.ts \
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
# Next's standalone server binds to $HOSTNAME, which Docker sets to the
# container's own name. On more than one network that name resolves to one
# address only, so since the app joined the internal `render` network (the
# PDF renderer's) it could listen there alone, and the updater's health probe
# on the default network never reached it: the 3 Nov deploy rolled back. Bind
# to every interface instead.
ENV HOSTNAME=0.0.0.0
RUN addgroup -S crm && adduser -S crm -G crm

# Uploads dir (PROPOSALS_DIR) for proposal + partner-agreement files. Create it
# owned by crm BEFORE the volume mounts here: Docker seeds an *empty* named
# volume with this mount point's ownership, so the volume comes up crm-writable.
# Without this the fresh volume is root-owned and the non-root crm user hits
# EACCES on every upload (a 500). Existing volumes must be chowned once.
RUN mkdir -p /app/uploads && chown crm:crm /app/uploads

# The document reader, where packages/shared/src/files/read-document.ts looks for it: root's file, run by the app's
# user. It has to answer a job here, or the build stops.
COPY --from=reader /crate/target/release/foxden-doc-reader /usr/local/bin/foxden-doc-reader
RUN echo '{"text":"Hello","maxInputBytes":1024,"maxChars":100,"keepFileText":true}' \
    | /usr/local/bin/foxden-doc-reader --max-memory-mb 512 --max-cpu-seconds 60 | grep -q '"text":"Hello"'

# Dependencies first: this layer changes only when the lockfile or what the commands import
# does, so a source change neither rebuilds nor re-pulls it.
COPY --from=build --chown=crm:crm /runtime/node_modules ./node_modules
# The app: its sources (the worker and the scripts run from them through
# tsx, with tsconfig.json, messages/, packages/shared and packages/brand), then the
# standalone server (server.js, .next/server), .next/static, and a package.json whose
# `start` is `node server.js`.
COPY --from=build --chown=crm:crm /runtime/app ./

# The stamps come last, and nothing that runs goes below them: they change on every
# commit, so a RUN after them would rebuild, and with it every layer that follows.
# Build provenance: the commit this image was built from, surfaced by
# /api/health as `version`. CI passes --build-arg GIT_SHA=<sha> (crm-deploy.yml);
# a local build leaves it empty and /api/health reports version:null.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
# The same build said the way a person reads it: a number that only goes up
# (CI's run number) and when the image was built. Surfaced by /api/health as
# `build` and `builtAt`. Nothing mechanical compares these: an unstamped build
# falls back to the short SHA.
ARG BUILD_NUMBER=""
ENV BUILD_NUMBER=$BUILD_NUMBER
ARG BUILD_TIME=""
ENV BUILD_TIME=$BUILD_TIME
# package.json's version; with BUILD_NUMBER it makes the "0.2.0.143" a person
# reads in Settings > Updates.
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION

USER crm
EXPOSE 3000
CMD ["node", "server.js"]
