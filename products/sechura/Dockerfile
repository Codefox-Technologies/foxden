# Sechura: one image, three commands, as Pampas does
# (app `node server.js`, worker `npm run worker`, migrate `npm run db:migrate`).
#
# Build from a materialized context: Docker COPY does not follow the
# packages/shared and packages/brand symlinks out of the context, so CI (like
# pampas-deploy.yml) runs
#   rsync -aL --exclude node_modules --exclude .next --exclude data products/sechura/ "$CTX/"
# and builds "$CTX".
#
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# packages/shared ships buildless TypeScript; its own dependencies (drizzle,
# argon2 …) must be installed where `next build` resolves them from its real path.
RUN npm install -g "$(node -p "require('./packages/shared/package.json').packageManager")"
RUN pnpm --dir packages/shared install --frozen-lockfile
# Placeholders satisfy typed env parsing (lib/config/env.ts) while modules are
# imported during `next build`; real values come from the runtime environment.
# SECHURA_STANDALONE asks next.config.ts for the standalone server.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_SECRET=build-time-placeholder-secret-32-chars-minimum \
    BASE_URL=http://localhost:3000 \
    SECHURA_STANDALONE=1
RUN npm run build
# Next traces the web server. The worker and operator commands also run from source.
RUN node packages/shared/src/build/runtime-image.mjs --out /runtime \
      --entry 'scripts/*.{ts,mjs}' --entry lib/jobs/worker.ts --package tsx
RUN cd /runtime/app && rm -rf lib/test \
    && find lib scripts packages/shared/src -type d -name fixtures -prune -exec rm -rf {} +

# The vendor route reads these files by path, outside the server import graph.
COPY --from=deps /app/node_modules/dhtmlx-gantt/package.json /runtime/node_modules/dhtmlx-gantt/
COPY --from=deps /app/node_modules/dhtmlx-gantt/codebase/dhtmlxgantt.es.js /runtime/node_modules/dhtmlx-gantt/codebase/

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runner
WORKDIR /app
ENV NODE_ENV=production
# server.js listens on $HOSTNAME, which Docker sets to the container's id (so
# on its own address only); every interface, as `next start` did.
ENV HOSTNAME=0.0.0.0
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
ARG BUILD_NUMBER=""
ARG BUILD_TIME=""
ARG APP_VERSION=""
ENV BUILD_NUMBER=$BUILD_NUMBER BUILD_TIME=$BUILD_TIME APP_VERSION=$APP_VERSION
RUN addgroup -S sechura && adduser -S sechura -G sechura
COPY --from=build --chown=sechura:sechura /runtime/node_modules ./node_modules
COPY --from=build --chown=sechura:sechura /runtime/app ./
# STORAGE_DIR mount point (file attachments, export files), shared by app and
# worker through one volume; owned by the app user so first boot can write it.
RUN mkdir /data && chown sechura:sechura /data
# The maintenance fence's mount points (docker-compose.deploy.yml, PRD §8.9):
# a fresh named volume copies this ownership, so the app and worker can
# register and acknowledge in acks/ even before the updater sidecar has run.
RUN mkdir -p /fence/signal /fence/acks && chown sechura:sechura /fence/acks
USER sechura
EXPOSE 3000
CMD ["node", "server.js"]
