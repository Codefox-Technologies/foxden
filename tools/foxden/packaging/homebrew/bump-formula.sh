#!/usr/bin/env bash
# bump-formula.sh — render packaging/homebrew/foxden.rb for a published release.
#
#   packaging/homebrew/bump-formula.sh foxden-v0.1.0-rc.2 [output.rb]
#
# Reads the release's own SHA256SUMS (authenticated, like everything else about
# this private distribution) and substitutes the version and the three digests
# into the template. Prints the rendered formula to stdout, or writes it to the
# path given as the second argument — which is what you commit to the tap repo
# as Formula/foxden.rb.
#
# It never guesses a digest: a missing line in SHA256SUMS is a hard error, so a
# half-published release cannot produce a formula that installs the wrong bytes.
set -euo pipefail

TAG="${1:?usage: bump-formula.sh <foxden-vX.Y.Z> [output.rb]}"
OUT="${2:-}"
REPO="Codefox-Technologies/foxden"
HERE="$(cd "$(dirname "$0")" && pwd)"

command -v gh >/dev/null 2>&1 || { echo "bump-formula.sh: gh is required" >&2; exit 1; }

VERSION="${TAG#foxden-v}"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

gh release download "$TAG" --repo "$REPO" --pattern SHA256SUMS --dir "$WORKDIR" --clobber

digest_for() {
  local line
  line="$(grep -F "  $1" "${WORKDIR}/SHA256SUMS" || true)"
  [ -n "$line" ] || { echo "bump-formula.sh: $1 is not listed in ${TAG}'s SHA256SUMS" >&2; exit 1; }
  printf '%s' "$line" | awk '{print $1}'
}

RENDERED="$(sed \
  -e "s/0\.0\.0-PLACEHOLDER/${VERSION}/" \
  -e "s/DARWIN_ARM64_SHA256/$(digest_for foxden-darwin-arm64)/" \
  -e "s/LINUX_ARM64_SHA256/$(digest_for foxden-linux-arm64)/" \
  -e "s/LINUX_X64_SHA256/$(digest_for foxden-linux-x64)/" \
  "${HERE}/foxden.rb")"

if [ -n "$OUT" ]; then
  printf '%s\n' "$RENDERED" > "$OUT"
  echo "bump-formula.sh: wrote ${OUT} for ${TAG}" >&2
else
  printf '%s\n' "$RENDERED"
fi
