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
#
# --coverage, plus the floor below: without one, a module can land with no
# test at all and the run stays green: which is how src/term/pause.ts was
# absent from the report entirely and SshFs's write paths, the code that puts
# a customer's secrets on their box, sat at 22% of lines (audit 07, 7.1/7.24).
# The floor is enforced here and not in bunfig.toml because bun's own
# coverageThreshold cannot express it: see the comment there. Measured
# 2026-11-17 at 83.50% lines / 81.46% funcs, after the suite was cut to the
# tests that matter (it was 93.5/91.0 before); the floor sits just under, so
# ordinary noise does not fail a run and a real drop does.
COVERAGE_MIN_LINES=83.0
COVERAGE_MIN_FUNCS=81.0
cov_log=$(mktemp)
trap 'rm -f "$cov_log"' EXIT
# stderr to a file first, then replayed: not `tee` in a process substitution,
# whose write can still be in flight when the grep below runs.
set +e
bun test --coverage 2>"$cov_log"
tests_rc=$?
set -e
cat "$cov_log" >&2
[ "$tests_rc" -eq 0 ] || exit "$tests_rc"

# The report's last "All files" row: `<name> | % funcs | % lines |`.
# -a: the run's stderr carries terminal escapes, and grep would otherwise
# call the log binary and print "Binary file matches" instead of the row.
all_files=$(grep -aE "^All files" "$cov_log" | tail -1)
if [ -z "$all_files" ]; then
  echo "check.sh: bun test --coverage printed no 'All files' row — the coverage gate cannot run" >&2
  exit 1
fi
funcs=$(echo "$all_files" | awk -F'|' '{gsub(/ /,"",$2); print $2}')
lines=$(echo "$all_files" | awk -F'|' '{gsub(/ /,"",$3); print $3}')
echo "coverage: ${lines}% lines, ${funcs}% funcs (floor ${COVERAGE_MIN_LINES}/${COVERAGE_MIN_FUNCS})"
awk -v l="$lines" -v f="$funcs" -v ml="$COVERAGE_MIN_LINES" -v mf="$COVERAGE_MIN_FUNCS" '
  BEGIN {
    fail = 0
    if (l + 0 < ml) { printf "coverage: lines %.2f%% is below the %.1f%% floor\n", l, ml > "/dev/stderr"; fail = 1 }
    if (f + 0 < mf) { printf "coverage: funcs %.2f%% is below the %.1f%% floor\n", f, mf > "/dev/stderr"; fail = 1 }
    if (fail) {
      print "  Add tests for what you added, or — if the floor is genuinely wrong — move it in this file" > "/dev/stderr"
      print "  in the same commit, with the reason. Never lower it to make a red run green." > "/dev/stderr"
      exit 1
    }
  }'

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
