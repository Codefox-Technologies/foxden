FROM node:22-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS app

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY products/communications/package.json products/communications/package-lock.json ./
RUN npm ci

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
RUN npm run build && rm -rf .next/cache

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

ENV NODE_ENV=production
EXPOSE 3000
CMD ["sh", "-c", "npm run db:migrate && exec npm start -- --hostname 0.0.0.0 --port 3000"]
