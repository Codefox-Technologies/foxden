#!/usr/bin/env bash
# Build Cape's image from this checkout, the way cape-deploy.yml builds it, for
# anyone who cannot pull Codefox's (ghcr.io/codefox-technologies/foxden-suite is private).
#
#   bash scripts/build-image.sh                      # from products/cape
#   CAPE_REGISTRY=registry.example.com/me TAG=v1 bash scripts/build-image.sh
#
# packages/shared and packages/brand are symlinks out of products/cape, which
# `docker build` cannot follow, so the context is materialised first (rsync -aL),
# as CI does. The image's /api/healthz reports this checkout's commit
# (GIT_SHA overrides it). It ends by printing the two .env lines that point
# docker-compose.deploy.yml at the image: CAPE_REGISTRY and TAG. To run it on
# another machine, push it there (docker push, or docker save | docker load).
# CACHE_FROM (optional, a `docker build --cache-from` value) reads a layer
# cache besides this machine's own: Cape verify reads the one Cape's deploy
# reads, so a CI machine that has not built Cape lately skips the installs.
# scripts/compose-smoke.sh builds through this script, so CI proves it.
set -euo pipefail
cd "$(dirname "$0")/.."

REG=${CAPE_REGISTRY:-cape-local}
SHA=${GIT_SHA:-$(git rev-parse HEAD 2>/dev/null || true)}
# Uncommitted edits ship in the image too, so /api/healthz must not claim the bare commit for them.
if [ -z "${GIT_SHA:-}" ] && [ -n "$SHA" ] && [ -n "$(git status --porcelain -- . ../../packages/shared ../../packages/brand 2>/dev/null)" ]; then SHA="$SHA-dirty"; fi
TAG=${TAG:-${SHA:-dev}}
IMAGE="$REG/codefox-cape:$TAG"
CTX=$(mktemp -d)
trap 'rm -rf "$CTX"' EXIT

command -v rsync >/dev/null || { echo "build-image: needs rsync (to copy the symlinked packages into the build context)" >&2; exit 1; }
rsync -aL --exclude node_modules --exclude .next --exclude data ./ "$CTX/"
docker build ${QUIET:+-q} ${CACHE_FROM:+--cache-from "$CACHE_FROM"} --build-arg GIT_SHA="$SHA" --build-arg SKIP_BUILD_TYPECHECK="${SKIP_BUILD_TYPECHECK:-0}" -t "$IMAGE" "$CTX" >&2

echo "built $IMAGE. In .env:" >&2
echo "CAPE_REGISTRY=$REG"
echo "TAG=$TAG"
