#!/usr/bin/env bash
# Local mirror of .github/workflows/foxden-release.yml's build job: the same
# five cross-compile targets (bun compiles all of them from macOS), written
# to tools/foxden/dist/. Not signed, not published: for local verification
# of a release before tagging, or for a quick local binary.
set -euo pipefail
cd "$(dirname "$0")/.."

TAG="${FOXDEN_BUILD_TAG:-$(git rev-parse --short HEAD 2>/dev/null || echo dev)}"

mkdir -p dist
rm -f dist/foxden-* dist/SHA256SUMS

# --splitting --bytecode --format=esm: each command is its own chunk, loaded
# only when run, and shipped precompiled: `foxden --version` starts in about
# 40 ms instead of 95. Every script that compiles the binary uses the same
# three, so CI exercises what ships.

# FOXDEN_DEFAULT_ISSUER in the environment names the console `foxden login` and the free address ask by default
# (Codefox's release workflow sets its own console). Unset, the binary names none (src/version.ts BUILD_ISSUER).
ISSUER_DEFINE=()
if [ -n "${FOXDEN_DEFAULT_ISSUER:-}" ]; then
  ISSUER_DEFINE=(--define "process.env.FOXDEN_DEFAULT_ISSUER=\"${FOXDEN_DEFAULT_ISSUER}\"")
fi

build_target() {
  local target="$1" out="$2" entry="${3:-src/main.ts}"
  echo "== building ${out} (${target})"
  bun build --compile --splitting --bytecode --format=esm --target="$target" \
    --define "process.env.FOXDEN_BUILD_TAG=\"${TAG}\"" ${ISSUER_DEFINE[@]+"${ISSUER_DEFINE[@]}"} \
    "$entry" --outfile "dist/${out}"
}

build_target bun-linux-x64 foxden-linux-x64
build_target bun-linux-arm64 foxden-linux-arm64
build_target bun-darwin-arm64 foxden-darwin-arm64
build_target bun-darwin-x64 foxden-darwin-x64
build_target bun-windows-x64 foxden-windows-x64.exe
BINARIES="foxden-linux-x64 foxden-linux-arm64 foxden-darwin-arm64 foxden-darwin-x64 foxden-windows-x64.exe"
# foxden-admin (issue #734): Codefox's own fleet binary, built from src/admin.ts.
# Only the two targets an operator drives a fleet from; never installed on a box.
# The public copy leaves src/admin.ts out (FL-33), so there it is not built.
if [ -f src/admin.ts ]; then
  build_target bun-linux-x64 foxden-admin-linux-x64 src/admin.ts
  build_target bun-darwin-arm64 foxden-admin-darwin-arm64 src/admin.ts
  BINARIES="$BINARIES foxden-admin-linux-x64 foxden-admin-darwin-arm64"
fi

if command -v sha256sum >/dev/null 2>&1; then
  # shellcheck disable=SC2086 # the list is split on purpose
  (cd dist && sha256sum $BINARIES > SHA256SUMS)
else
  # shellcheck disable=SC2086
  (cd dist && shasum -a 256 $BINARIES > SHA256SUMS)
fi

echo "== binary sizes"
for f in dist/foxden-linux-x64 dist/foxden-linux-arm64 dist/foxden-darwin-arm64 dist/foxden-windows-x64.exe; do
  du -h "$f" | awk '{print $2 ": " $1}'
done
