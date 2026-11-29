# Library: one image, four commands. The app (`npm run start`, port 3480), the collab service
# (`npm run collab`, port 3481: design §15.1), the extractor (`npm run extractor`) and the migration
# one-shot (`npm run db:migrate`).
#
# Built from a materialized context (`rsync -aL`, so packages/shared and packages/brand are real
# directories), as every product's deploy builds. No `output: "standalone"`: the collab service and
# the migration runner run from source (tsx, node) and need the production node_modules anyway, so
# the image carries the built .next beside the source and runs `next start`, as Cape's does. What it
# does not carry: devDependencies, packages/shared's own node_modules (installed for the build only)
# and Next's build cache.
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# What the image ships. The build stage prunes its own copy too, because the link check below runs
# against it, but that copy sits behind `next build`: this one is the same on every build with the
# same lockfile, so its layer stays cached.
FROM deps AS prod-deps
RUN npm prune --omit=dev

FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# packages/shared is buildless TypeScript: its own dependencies must be installed for the typecheck
# `next build` runs over the shared modules this app imports.
COPY packages/shared/package.json packages/shared/package-lock.json ./packages/shared/
RUN npm --prefix packages/shared ci
COPY . .
# Placeholders satisfy the env schema while `next build` imports modules; real values come from the
# runtime environment, never the image. Nothing is prerendered against this database.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum
# 1 skips next build's own type check (the deploy passes it; next.config).
ARG SKIP_BUILD_TYPECHECK=0
RUN npm run build
RUN npm prune --omit=dev && rm -rf packages/shared/node_modules .next/cache
# Turbopack links each server-external package it resolved from shared code at
# packages/shared/node_modules, just deleted: point those links at the app's own copy, and fail the
# build on any left dangling (Cape's rule, after production served 500s on one). A build that
# externalised nothing has no .next/node_modules at all.
RUN set -e; [ -d .next/node_modules ] || exit 0; for l in $(find .next/node_modules -type l 2>/dev/null); do \
      t=$(readlink "$l"); \
      case "$t" in *packages/shared/node_modules/*) \
        pkg=${t#*packages/shared/node_modules/}; \
        [ -d "node_modules/$pkg" ] || { echo "dangling: $l -> $t (no node_modules/$pkg)"; exit 1; }; \
        ln -sfn "/app/node_modules/$pkg" "$l"; echo "relinked $l -> /app/node_modules/$pkg";; \
      esac; \
    done; \
    bad=$(find .next/node_modules -type l ! -exec test -e {} \; -print 2>/dev/null); \
    [ -z "$bad" ] || { echo "dangling links: $bad"; exit 1; }

# The build folder without node_modules, which has a layer of its own in the runner.
FROM build AS app-files
RUN rm -rf node_modules

FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS runner
WORKDIR /app
ENV NODE_ENV=production
# `npm run` would otherwise ask the registry for a newer npm on every start.
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
# git (and ssh, for a deploy key) for mirrored spaces: the extractor fetches each mirror's repository
# (lib/mirror/remote.ts, design §5.7).
RUN apk add --no-cache git openssh-client
# A uid no other product's image has. The file store's and the mirrors' mount points are theirs, so
# the library-files and library-mirrors volumes are created owned by them on first mount.
RUN addgroup -S -g 10480 library && adduser -S -u 10480 -G library library \
    && mkdir -p /data/files /data/mirrors && chown library:library /data/files /data/mirrors
# Dependencies first: this layer changes only with the lockfile, so a source change neither rebuilds
# nor re-pulls it.
COPY --from=prod-deps --chown=library:library /app/node_modules ./node_modules
COPY --from=app-files --chown=library:library /app ./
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
