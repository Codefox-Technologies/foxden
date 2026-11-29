# Multi-stage build for the Codefox CRM app + worker (same image, two commands).
FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
# The @codefox/shared submodule ships raw TypeScript with its own deps (e.g.
# next-auth). `next build` compiles it via the tsconfig path alias, so those deps
# must be installed here or the build fails with "Cannot find module 'next-auth'".
# Mirrors the CI verify job's `npm --prefix packages/shared ci`. Install it from
# just its lockfiles BEFORE copying app source, so this layer caches across
# source-only changes instead of reinstalling on every edit.
COPY packages/shared/package.json packages/shared/package-lock.json ./packages/shared/
RUN npm --prefix packages/shared ci

FROM deps AS builder
COPY . .
# Placeholders satisfy typed env parsing during page-data collection;
# real values come from the runtime environment, never the image.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum
# 1 skips next build's type check; crm-deploy.yml type-checks in its own job.
ARG SKIP_BUILD_TYPECHECK=0
RUN SKIP_BUILD_TYPECHECK=$SKIP_BUILD_TYPECHECK npm run build

# The build without the dependency folders, which have layers of their own in the
# runner. Next's standalone output carries a traced subset of them.
FROM builder AS app-files
RUN rm -rf .next/standalone/node_modules .next/standalone/packages/shared/node_modules packages/shared/node_modules

FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202 AS runner
WORKDIR /app
ENV NODE_ENV=production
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

# Dependencies first and from the stage that installed them: these layers change
# only with the lockfiles, so a source change neither rebuilds nor re-pulls them.
COPY --from=deps --chown=crm:crm /app/node_modules ./node_modules
COPY --from=deps --chown=crm:crm /app/packages/shared/node_modules ./packages/shared/node_modules

# Next standalone server
COPY --from=app-files --chown=crm:crm /app/.next/standalone ./
COPY --from=builder --chown=crm:crm /app/.next/static ./.next/static
COPY --from=builder --chown=crm:crm /app/public ./public

# Worker + scripts run from source via tsx (kept out of the Next bundle)
COPY --from=builder --chown=crm:crm /app/src ./src
COPY --from=builder --chown=crm:crm /app/scripts ./scripts
COPY --from=builder --chown=crm:crm /app/package.json ./package.json
COPY --from=builder --chown=crm:crm /app/tsconfig.json ./tsconfig.json
# The message catalogue: `common/catalogue.ts` reads messages/en.json, and the
# worker and MCP run from source, so without it both crash at start.
COPY --from=builder --chown=crm:crm /app/messages ./messages
# The MCP process reaches @codefox/shared through the tsconfig path alias at
# runtime (the Next bundle inlines it at build time; tsx does not).
COPY --from=app-files --chown=crm:crm /app/packages/shared ./packages/shared
# The same for @brand: the portal's accent check (modules/portal/accent.ts) reads
# contrast.mjs and the product tokens, and the MCP server imports it from source.
COPY --from=builder --chown=crm:crm /app/packages/brand/src ./packages/brand/src
COPY --from=builder --chown=crm:crm /app/packages/brand/tokens ./packages/brand/tokens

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
