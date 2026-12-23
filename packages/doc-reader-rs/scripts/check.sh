#!/usr/bin/env bash
# The one gate for packages/doc-reader-rs, run by hand (no workflow runs these checks; the images that carry the binary
# build it from this crate and check only that it answers). It needs a Rust toolchain with the
# x86_64-unknown-linux-musl target, Node, and `scripts/bootstrap.sh shared` for the packages the fixtures use.
#
#   format and lint, the unit tests, the static build, then every synthetic fixture read and compared with
#   expected.json, the answers the Node reader gave before it was removed (fixtures.mjs).
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== format"
cargo fmt --check

echo "== lint"
cargo clippy --release --all-targets -- -D warnings

echo "== unit tests"
cargo test --release

echo "== static build"
cargo build --release --target x86_64-unknown-linux-musl
bin=target/x86_64-unknown-linux-musl/release/foxden-doc-reader
if command -v ldd >/dev/null && ldd "$bin" 2>&1 | grep -q '=>'; then
  echo "$bin links a shared library; it must be static" >&2
  exit 1
fi

echo "== against the recorded answers"
node scripts/fixtures.mjs --binary "$bin"
