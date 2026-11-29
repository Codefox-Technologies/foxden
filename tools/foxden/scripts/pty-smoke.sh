#!/usr/bin/env bash
# The pty smoke (plan §8): compile the binary for THIS machine and drive it
# through a real pseudo-terminal: scripts/pty-smoke.py has the script and the
# assertions. Every other gate runs the source under `bun test` against a fake
# terminal; this is the only one that observes the compiled binary's bytes on
# a terminal, so the alternate buffer being released and the exit codes are
# proven on the two platforms operators actually type into (audit 20: before
# this, only linux-x64 had ever been executed at all).
#
# foxden-verify.yml runs exactly this in its `check` job (Linux) and `pty-smoke-macos`.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -f bun.lock ]; then
  bun install --frozen-lockfile
else
  bun install
fi

echo "== build (host target)"
mkdir -p dist
# Same shape as build.sh's build_target, minus --target: bun compiles for the
# machine it runs on, which is the runner this smoke is about.
bun build --compile --splitting --bytecode --format=esm \
  --define 'process.env.FOXDEN_BUILD_TAG="pty-smoke"' \
  src/main.ts --outfile dist/foxden-smoke

echo "== pty smoke"
python3 scripts/pty-smoke.py dist/foxden-smoke
