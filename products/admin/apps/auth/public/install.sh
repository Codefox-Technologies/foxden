#!/usr/bin/env bash
# install.sh: installs the foxden command line. It is served at
# https://admin.codefox.ai/cli, and its source is
# products/admin/apps/auth/public/install.sh in
# https://github.com/Codefox-Technologies/foxden.
#
# What it does, in order:
#
#   1. Picks the binary for this machine: Linux or macOS, x64 or arm64.
#   2. Finds the newest `foxden-vX.Y.Z` release (by version number) of
#      https://github.com/Codefox-Technologies/foxden. No sign-in, account or
#      install code: the releases are public.
#   3. Downloads the binary and the release's SHA256SUMS, and stops unless
#      the binary's SHA-256 matches its line there.
#   4. Prints the verified digest (sha256:...).
#   5. When cosign is installed, checks the keyless (Sigstore) signature on
#      SHA256SUMS, which must come from Codefox's release workflow on GitHub
#      Actions. A signature that fails, or cannot be downloaded, stops the
#      install. Without cosign, the checksum check stands alone.
#   6. Installs the binary as `foxden` in /usr/local/bin, or in
#      $FOXDEN_INSTALL_DIR when that is set, using sudo when the folder is
#      not writable.
#   7. Prints the installed version and the commands to check the signature
#      yourself with cosign.
#
# Nothing this script downloads runs before the checksum check passes, and
# nothing it downloads is passed to eval or piped into a shell.
#
# Needs curl, and sha256sum or shasum.
#
# Usage:
#   curl -fsSL https://admin.codefox.ai/cli | bash
#
# Read it first:
#   curl -fsSL https://admin.codefox.ai/cli -o install.sh && less install.sh && bash install.sh

set -euo pipefail

# The public release (FL-40): the public repository, and the workflow that
# signs its releases from the private repository (foxden-private, or foxden
# for a release cut before the rename). Both lines must equal
# tools/foxden/src/public-release.json.
PUBLIC_REPO="Codefox-Technologies/foxden"
PUBLIC_COSIGN_IDENTITY_REGEXP='^https://github.com/Codefox-Technologies/(foxden|foxden-private)/\.github/workflows/public-release\.yml@refs/heads/main$'
DEST_DIR="${FOXDEN_INSTALL_DIR:-/usr/local/bin}"
DEST="${DEST_DIR}/foxden"

die() {
  echo "install.sh: $*" >&2
  exit 1
}

detect_os() {
  case "$(uname -s)" in
    Linux) echo "linux" ;;
    Darwin) echo "darwin" ;;
    *) die "unsupported OS '$(uname -s)': foxden ships linux and darwin binaries only" ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    x86_64) echo "x64" ;;
    aarch64 | arm64) echo "arm64" ;;
    *) die "unsupported architecture '$(uname -m)': foxden ships x64 and arm64 binaries only" ;;
  esac
}

sha256_check() {
  # $1 = the one SHA256SUMS line to check, run from inside the download dir
  # so the relative filename in that line resolves.
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s\n' "$1" | sha256sum -c - >/dev/null
  else
    printf '%s\n' "$1" | shasum -a 256 -c - >/dev/null
  fi
}

command -v curl >/dev/null 2>&1 || die "curl is required"

# Every request is a curl config on stdin (`curl -K -`), so a URL never has to
# survive a shell. No request carries a credential: the releases are public.
fetch() {
  # $1 = url, $2 = output path ("-" for stdout).
  local cfg
  cfg="url = \"$1\"
silent
show-error
fail
location"
  if [ "$2" = "-" ]; then
    printf '%s\n' "$cfg" | curl -K -
  else
    printf '%s\noutput = \"%s\"\n' "$cfg" "$2" | curl -K -
  fi
}

# $1 = asset name, $2 = destination path.
fetch_asset() {
  fetch "https://github.com/${PUBLIC_REPO}/releases/download/${TAG}/$1" "$2"
}

# newest_public_tag: GitHub's releases JSON on stdin, the highest foxden-v tag
# on stdout. By version, not by list position: GitHub orders by tag name, so
# rc.9 sits above rc.10, and a final release outranks every rc of its version
# (the same rule as `foxden self-update` and the console). A tag that is not a
# version (foxden-v0.0.0-test) is never newest. Fixed-width keys keep it to
# awk's string compare, which every awk has.
newest_public_tag() {
  grep -o '"tag_name"[[:space:]]*:[[:space:]]*"foxden-v[0-9A-Za-z.+-]*"' \
    | sed 's/.*"\(foxden-v[^"]*\)"$/\1/' \
    | awk '
        { v = $0; sub(/^foxden-v/, "", v)
          if (v !~ /^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$/) next
          n = split(v, a, /[.-]/)
          rc = (n == 5) ? a[5] : 999999
          key = sprintf("%06d%06d%06d%06d", a[1], a[2], a[3], rc)
          if (key > best) { best = key; tag = $0 } }
        END { if (tag != "") print tag }'
}

OS="$(detect_os)"
ARCH="$(detect_arch)"
BINARY="foxden-${OS}-${ARCH}"

echo "install.sh: resolving the latest foxden release at github.com/${PUBLIC_REPO}..." >&2
RELEASE_JSON="$(fetch "https://api.github.com/repos/${PUBLIC_REPO}/releases?per_page=30" -)" \
  || die "could not read the foxden releases at github.com/${PUBLIC_REPO}.
    Check that this machine can reach api.github.com and github.com, then run this installer again.
    GitHub allows an anonymous caller sixty requests an hour; if this machine made more, wait an hour."
# No match must reach the message below, not end the script under pipefail.
TAG="$(printf '%s' "$RELEASE_JSON" | newest_public_tag)" || TAG=""
[ -n "$TAG" ] || die "github.com/${PUBLIC_REPO} lists no published foxden release. Try again later."
# The tag is spliced into a URL below, so it must be a plain tag.
printf '%s' "$TAG" | grep -Eq '^foxden-v[0-9A-Za-z.+-]{1,64}$' \
  || die "unexpected release tag from github.com/${PUBLIC_REPO}: ${TAG}"

echo "install.sh: latest release is ${TAG} (${OS}/${ARCH})" >&2

WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

BASE_URL="https://github.com/${PUBLIC_REPO}/releases/download/${TAG}"

fetch_asset "$BINARY" "${WORKDIR}/${BINARY}" \
  || die "failed to download ${BINARY} for ${TAG}"
fetch_asset SHA256SUMS "${WORKDIR}/SHA256SUMS" \
  || die "failed to download SHA256SUMS for ${TAG}"

CHECKSUM_LINE="$(grep -F "  ${BINARY}" "${WORKDIR}/SHA256SUMS" || true)"
[ -n "$CHECKSUM_LINE" ] || die "${BINARY} is not listed in SHA256SUMS for ${TAG}"

(cd "$WORKDIR" && sha256_check "$CHECKSUM_LINE") \
  || die "checksum verification FAILED for ${BINARY}, refusing to install"

DIGEST="$(printf '%s\n' "$CHECKSUM_LINE" | awk '{print $1}')"
echo "install.sh: verified sha256:${DIGEST}"

# The checksum above proves transfer integrity (the bytes match SHA256SUMS).
# Authenticity — that Codefox's release workflow, and nothing else, produced
# those sums — is the cosign signature (W1). When cosign is on the box we
# verify it here rather than only pointing at the manual steps below; when it
# is not, the checksum stands and the printed pointer lets the operator verify
# out of band. With cosign present, a signature that FAILS is fatal and so is
# one that never arrives: "the gate that matters is the one that never
# arrived" is exactly the downgrade that must not happen quietly.
#
# A public release is signed by the public release workflow on main, and by
# nothing else (the same pin `foxden self-update` uses).
COSIGN_IDENTITY_REGEXP="$PUBLIC_COSIGN_IDENTITY_REGEXP"
if command -v cosign >/dev/null 2>&1; then
  if ! fetch_asset SHA256SUMS.sig "${WORKDIR}/SHA256SUMS.sig" \
    || ! fetch_asset SHA256SUMS.pem "${WORKDIR}/SHA256SUMS.pem"; then
    die "cosign is installed but the signature for ${TAG} could not be downloaded. Refusing to install on the checksum alone.
    Run this installer again; if it keeps failing, check that this machine can reach github.com."
  fi
  (cd "$WORKDIR" && cosign verify-blob \
    --certificate SHA256SUMS.pem \
    --signature SHA256SUMS.sig \
    --certificate-identity-regexp "$COSIGN_IDENTITY_REGEXP" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    SHA256SUMS >/dev/null 2>&1) \
    || die "cosign signature verification FAILED for ${TAG}, refusing to install"
  echo "install.sh: verified cosign signature (keyless/OIDC)"
fi

chmod 755 "${WORKDIR}/${BINARY}"

# Install to a sibling path and rename over the destination. macOS caches a
# binary's code signature against its inode: overwriting an existing foxden in
# place makes the kernel SIGKILL the next run against the stale cache. The
# rename gives every install a fresh inode, and is atomic on both platforms.
#
# /usr/local/bin does not exist on a Mac that has never had Homebrew or the
# Command Line Tools, so the directory is created first — under sudo when the
# parent is not ours — instead of letting `install` die on the missing path.
STAGED="${DEST}.new-$$"
if [ -w "$DEST_DIR" ] || [ "$(id -u)" -eq 0 ]; then
  mkdir -p "$DEST_DIR" || die "could not create ${DEST_DIR}"
  install -m 755 "${WORKDIR}/${BINARY}" "$STAGED"
  mv -f "$STAGED" "$DEST"
else
  command -v sudo >/dev/null 2>&1 || die "need root or sudo to write to ${DEST_DIR}"
  sudo mkdir -p "$DEST_DIR" || die "could not create ${DEST_DIR} (sudo mkdir failed)"
  sudo install -m 755 "${WORKDIR}/${BINARY}" "$STAGED"
  sudo mv -f "$STAGED" "$DEST"
fi

# The darwin binaries are ad-hoc signed, not notarized. Bytes that came
# through curl carry no quarantine attribute and run; a copy that arrived by
# browser, AirDrop or Slack does, and Gatekeeper refuses it. Say how to clear
# it only when the attribute is actually on the installed file.
if [ "$OS" = "darwin" ] && xattr -p com.apple.quarantine "$DEST" >/dev/null 2>&1; then
  echo "install.sh: ${DEST} carries the macOS quarantine attribute and Gatekeeper will refuse it; clear it with: xattr -d com.apple.quarantine ${DEST}" >&2
fi

INSTALLED_VERSION="$("$DEST" --version)"
echo "install.sh: installed foxden ${INSTALLED_VERSION} (${TAG}) to ${DEST}"
echo ""
echo "install.sh: to verify the release signature yourself instead of trusting this script:"
echo "  curl -fsSL '${BASE_URL}/SHA256SUMS' -o SHA256SUMS"
echo "  curl -fsSL '${BASE_URL}/SHA256SUMS.sig' -o SHA256SUMS.sig"
echo "  curl -fsSL '${BASE_URL}/SHA256SUMS.pem' -o SHA256SUMS.pem"
echo "  cosign verify-blob --certificate SHA256SUMS.pem --signature SHA256SUMS.sig \\"
echo "    --certificate-identity-regexp '${COSIGN_IDENTITY_REGEXP}' \\"
echo "    --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS"
