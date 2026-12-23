# Multi-stage build for Codefox Auth.
#
# BUILD CONTEXT IS THE REPO ROOT, not this directory — packages/shared has to be
# inside the context for the app to import @codefox/shared:
#
#   docker build -f apps/auth/Dockerfile -t codefox-auth .
#
# The image mirrors the repo layout (/repo/apps/auth + /repo/packages/shared) so
# the tsconfig path `../../packages/shared/src` resolves the same way it does in
# a checkout. This app value-imports from shared (the app_id and
# revocation_reason enums come from the contract), so that resolution is not
# optional the way it is for a type-only importer.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /repo/apps/auth
COPY apps/auth/package.json ./
# pnpm from the one pin, package.json's packageManager, installed with npm: no
# corepack, which Node 25 and later no longer ship.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY apps/auth/pnpm-lock.yaml apps/auth/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# packages/shared is in this app's tsconfig `include`, so `next build`
# typechecks it — which needs the shared package's own dev deps, next-auth and
# zod. Build-stage only: never copied into the runner, so the runtime image
# keeps a single copy of every dependency.
COPY packages/shared/package.json packages/shared/pnpm-lock.yaml packages/shared/pnpm-workspace.yaml /repo/packages/shared/
RUN pnpm --dir /repo/packages/shared install --frozen-lockfile

FROM deps AS migrate-deps
COPY packages/shared/src/build/runtime-image.mjs /tmp/runtime-image.mjs
# The migration one-shot's `postgres` (the runner's comment says why), laid out
# by the suite's one recipe (packages/shared/src/build/runtime-image.mjs)
# at the top of a node_modules of its own.
RUN node /tmp/runtime-image.mjs --app /repo/apps/auth --modules-only \
      --package postgres --out /migrate

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS builder
WORKDIR /repo/apps/auth
# The build runs through pnpm too, from the same pin. The runner copies files
# out of the build stages, never /usr/local, so pnpm does not reach it.
COPY apps/auth/package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY --from=deps /repo/apps/auth/node_modules ./node_modules
COPY --from=deps /repo/packages/shared/node_modules /repo/packages/shared/node_modules
COPY packages/shared /repo/packages/shared
# @codefox/brand is a build-time dependency, not a runtime one: globals.css
# @imports its generated `dist/core.css` and layout.tsx loads the fleet's OFL
# faces from `scripts/fonts/` through next/font/local, both by relative path out
# of the app directory. Next inlines the tokens into the CSS bundle and the
# fonts into .next/static, so nothing here is copied into the runner. In CI the
# deploy workflow materializes the context with `rsync -aL`, which turns the
# products/admin/packages/brand symlink into a real directory.
COPY packages/brand /repo/packages/brand
COPY apps/auth ./
# Placeholders satisfy typed env parsing during page-data collection (the
# health route imports db/client, which builds the pool at module scope — same
# shape as apps/crm). Real values come from the runtime environment, never the
# image, and nothing here is a credential: this URL points at nothing.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum \
    HOME_ORG_ID=org_build
# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
RUN pnpm run build

# The document reader (packages/doc-reader-rs), for this image's own architecture: Alpine's Rust links it static
# against musl. The toolchain is the suite image's pin.
FROM rust:1-alpine@sha256:68c96a48cf7f805dc474b7f73379b03b79753d9894bf35d2fbdfa5c59b06e8b0 AS reader
WORKDIR /crate
COPY packages/doc-reader-rs/Cargo.toml packages/doc-reader-rs/Cargo.lock ./
COPY packages/doc-reader-rs/src ./src
RUN cargo build --release --locked

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runner
# WORKDIR is the repo root, not the app dir. next.config.mjs pins
# `outputFileTracingRoot`/`turbopack.root` to the repo (it must, or Turbopack
# refuses to compile through the @codefox/shared alias), which moves the
# standalone entrypoint to `.next/standalone/apps/auth/server.js`. Copying that
# tree to /repo reproduces the checkout layout, and the CMD names the path
# explicitly — apps/crm's flat `CMD ["node","server.js"]` would NOT work here.
WORKDIR /repo
ENV NODE_ENV=production
# Next's standalone server binds to process.env.HOSTNAME, and Docker sets that
# to the container id — so the server ends up listening on the container's own
# IP only. Traffic through the published port still works, which is why this
# hides well, but nothing inside the container can reach 127.0.0.1:3000 and the
# healthcheck fails forever. Bind all interfaces instead.
ENV HOSTNAME=0.0.0.0
RUN addgroup -S auth && adduser -S auth -G auth \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg

# The document reader, where packages/shared/src/files/read-document.ts looks for it: root's file, run by the app's
# user. It has to answer a job here, or the build stops.
COPY --from=reader /crate/target/release/foxden-doc-reader /usr/local/bin/foxden-doc-reader
RUN echo '{"text":"Hello","maxInputBytes":1024,"maxChars":100,"keepFileText":true}' \
    | /usr/local/bin/foxden-doc-reader --max-memory-mb 512 --max-cpu-seconds 60 | grep -q '"text":"Hello"'

# Next standalone server (contains its own traced node_modules under /repo).
COPY --from=builder --chown=auth:auth /repo/apps/auth/.next/standalone/ ./
COPY --from=builder --chown=auth:auth /repo/apps/auth/.next/static ./apps/auth/.next/static
# `output: "standalone"` traces server code only — it copies NEITHER .next/static
# NOR public/, both of which the standalone server expects to find relative to
# its own directory. Omitting this one made every product mark in the console a
# 404 in production while rendering
# fine in `next dev`, which serves public/ off the filesystem. Any future asset
# added to public/ has the same failure mode, so this copies the directory, not
# the two files.
COPY --from=builder --chown=auth:auth /repo/apps/auth/public ./apps/auth/public

# The migration one-shot (`node apps/auth/scripts/db-migrate.mjs`, see
# docker-compose.deploy.yml) runs from source, so the runner needs the script
# and the SQL files it reads.
#
# It also needs `postgres`, at `apps/auth/node_modules/postgres`, where Node's
# resolution from `apps/auth/scripts/` looks. `serverExternalPackages:
# ["postgres"]` makes Next trace the real package into the standalone tree, but
# under pnpm's layout only into `node_modules/.pnpm/`, linked from
# `.next/node_modules/` for the server and not from `node_modules/postgres`, so
# the one-shot failed with "Cannot find package 'postgres'". The migrate-deps
# stage lays out that link and the package (/migrate), copied over the
# standalone tree below. So the app's full node_modules is deliberately NOT
# copied: it is ~960 MB, and it would put vitest, typescript and every @types
# package inside the production identity service. (apps/crm copies its whole tree because its worker runs
# from source through tsx and imports far more than one module; this app has no
# worker.) Disk is the constraint on the box — see the plan amendments.
#
# YAGNI: if a future script here imports another package, name it with one
# more `--package` on that /migrate line, not a copy of the full tree.
COPY --from=builder --chown=auth:auth /repo/apps/auth/scripts ./apps/auth/scripts
COPY --from=migrate-deps --chown=auth:auth /migrate/node_modules ./apps/auth/node_modules
COPY --from=builder --chown=auth:auth /repo/apps/auth/src/db/migrations ./apps/auth/src/db/migrations

# @codefox/shared ships as source (it has no build step — every consumer reads
# it through a tsconfig path), at the relative depth tsconfig expects.
# YAGNI: shared's own runtime deps are not installed here; Next bundles the shared
# code it uses into the standalone server, and the migration entrypoint
# (db-migrate.mjs) imports just `src/db/migrate.mjs`, which has no bare imports:
# the script passes in its own `postgres` client. Note that
# `pnpm --dir /repo/packages/shared install --prod` installs nothing useful:
# shared's runtime packages are optional peers, so a package shared code run
# from source needs is copied from the app's install, as migrate-deps does.
COPY --from=builder --chown=auth:auth /repo/packages/shared/src ./packages/shared/src
COPY --from=builder --chown=auth:auth /repo/packages/shared/package.json ./packages/shared/package.json

# The gateway's files when standalone (STORAGE_DIR=/data, the `files` volume): a named volume
# takes this directory's owner when it is first created.
RUN mkdir /data && chown auth:auth /data
COPY apps/auth/LICENSE apps/auth/NOTICE ./licenses/admin/
COPY packages/shared/LICENSE packages/shared/NOTICE ./licenses/shared/
COPY packages/brand/LICENSE packages/brand/NOTICE ./licenses/brand/
# The stamps come last, and nothing that runs goes below them: they change on every
# commit, so a RUN after them would rebuild, and with it every layer that follows.
# Build provenance: the commit this image was built from, surfaced by
# /api/health as `version`. CI passes --build-arg GIT_SHA=<sha>
# (admin-deploy.yml); a local build leaves it empty and /api/health reports
# version:null.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
# The same build said the way a person reads it: a number that only goes up
# (CI's run number) and when the image was built. Surfaced by /api/health as
# `build` and `builtAt`, and what the update bar and the Updates page show
# instead of the SHA. Nothing mechanical compares these: an unstamped build
# falls back to the short SHA (packages/shared/src/updates/build-stamp.ts).
ARG BUILD_NUMBER=""
ENV BUILD_NUMBER=$BUILD_NUMBER
ARG BUILD_TIME=""
ENV BUILD_TIME=$BUILD_TIME
# package.json's version; with BUILD_NUMBER it makes the "0.1.0.143" a person
# reads on the Updates page.
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION
USER auth
EXPOSE 3000
CMD ["node", "apps/auth/server.js"]
