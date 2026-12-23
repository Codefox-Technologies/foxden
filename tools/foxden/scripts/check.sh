#!/usr/bin/env bash
# The single local gate for tools/foxden: foxden-verify.yml runs exactly this.
# Mirrors the tools/codefox-flow check.sh ↔ flow-verify.yml pattern.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -f bun.lock ]; then
  bun install --frozen-lockfile
else
  bun install
fi

echo "== typecheck"
bunx tsc --noEmit

echo "== tests"
# Scoped to ./tests: a bare `bun test` follows the packages/ symlinks into
# @codefox/shared's own suite, which has its own runner and deps.
bun test

# Fox determinism (PRD §9.8: generated, not drawn). Only once the generator
# and its committed output both exist.
if [ -f scripts/gen-fox.ts ] && [ -f src/fox/fox.data.ts ]; then
  echo "== fox determinism"
  # --check renders into memory and diffs; it does NOT write into the tree.
  # The old form regenerated the file and ran `git diff --exit-code`, so an
  # already-dirty fox.data.ts failed the gate for a drift the gate itself had
  # just written, and a clean run left the tree modified (audit 07, 7.4).
  bun scripts/gen-fox.ts --check
fi

# The catalog's manifest facts (name + sizing floor), generated so `catalog()`
# does not YAML-parse all six manifests on every invocation. Stale here means a
# manifest's `name` or `sizing` changed without `bun scripts/gen-catalog.ts`.
if [ -f scripts/gen-catalog.ts ] && [ -f src/catalog.data.ts ]; then
  echo "== catalog facts"
  bun scripts/gen-catalog.ts --check
fi

# Stack-file fingerprints (doctor's `stack-files` row), generated from the
# foxden-v* release tags. The script skips itself in a clone with no tags:
# CI's shallow checkout: since a table missing the newest release only makes
# doctor quieter; locally, a release tagged since the last regeneration fails
# here until `bun scripts/gen-stack-shipped.ts` is re-run and committed.
if [ -f scripts/gen-stack-shipped.ts ] && [ -f src/stack/shipped.data.ts ]; then
  echo "== stack fingerprints"
  bun scripts/gen-stack-shipped.ts --check
fi

# The security gate: eight regressions that have already happened once, or were
# one commit from happening. See scripts/security-check.sh.
echo "== security"
scripts/security-check.sh

echo "check.sh: green"
