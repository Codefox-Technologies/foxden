# Growth: one image, four commands. The app (`npm run start`, port 3000), the worker (`npm run worker`), the sending
# worker (`npm run sender`) and the migration one-shot (`npm run db:migrate`).
#
# Built from a materialized context (`rsync -aL`, so packages/shared and packages/brand are real directories), as
# every product's image is. The runner carries Next's standalone server plus only what the other commands import (the
# suite's one recipe, packages/shared/src/build/runtime-image.mjs); `npm run start` runs `node server.js` through the
# package.json it writes.
#
# The build sets no environment at all, not even a placeholder: nothing reads one while modules load (lib/config/env.ts
# parses on first use, the database pool opens on first query) and nothing prerendered reads one. A page that does
# breaks this build, which is the point.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json ./
# pnpm from the one pin, package.json's packageManager, installed with npm: no corepack, which Node 25 and later no
# longer ship. The build stage below inherits it; the runner copies files out of /runtime, never /usr/local, so pnpm
# does not reach it.
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# 1 skips next build's own type check (an image build after verify has type-checked the same code; next.config).
ARG SKIP_BUILD_TYPECHECK=0
RUN pnpm run build

# The runtime tree, by the suite's one recipe: Next's standalone server, plus every package the other commands import,
# read from their sources with esbuild and copied whole with what they depend on. The other commands are the compose
# files' (`npm run db:migrate`, `npm run worker`, `npm run sender`) and every script an operator runs in the container
# (`scripts/`, the demo's seed among them). tsx is named because a command runs it and no source imports it.
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry 'scripts/*.{ts,mjs,cjs}' --entry lib/jobs/worker.ts --entry lib/jobs/sender.ts \
      --package tsx

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
# Next's standalone server binds to $HOSTNAME, which Docker sets to the container's own name; bind to every interface
# so the updater's health probe and the host's web server reach it.
ENV HOSTNAME=0.0.0.0
RUN addgroup -S growth && adduser -S growth -G growth
# Where compose mounts the data volume (STORAGE_DIR): the lists a member imports wait there until their import is over.
RUN mkdir /data && chown growth:growth /data
# Dependencies first: this layer changes only when the lockfile or what the commands import does, so a source change
# neither rebuilds nor re-pulls it.
COPY --from=build --chown=growth:growth /runtime/node_modules ./node_modules
# The app: its sources (the workers and the scripts run from them through tsx, with tsconfig.json, packages/shared and
# packages/brand), then the standalone server (server.js, .next/server), .next/static, and a package.json whose
# `start` is `node server.js`.
COPY --from=build --chown=growth:growth /runtime/app ./
# The stamps come last, and nothing that runs goes below them: they change on every commit, so a RUN after them would
# rebuild, and with it every layer that follows.
# The commit this image was built from, reported by /api/health as `version` (the updater's health gate compares it).
# CI passes --build-arg GIT_SHA=<sha>; a local build leaves it empty and /api/health reports version:null.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
# The same build said the way a person reads it: a number that only goes up (CI's run number) and when the image was
# built. Nothing mechanical compares these (packages/shared/src/updates/build-stamp.ts).
ARG BUILD_NUMBER=""
ENV BUILD_NUMBER=$BUILD_NUMBER
ARG BUILD_TIME=""
ENV BUILD_TIME=$BUILD_TIME
# package.json's version; with BUILD_NUMBER it makes the "0.1.0.143" a person reads.
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION
USER growth
EXPOSE 3000
CMD ["npm", "run", "start"]
