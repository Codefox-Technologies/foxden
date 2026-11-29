#!/usr/bin/env bash
# Run the fast half of the gate for whatever this branch touches.
#
#   scripts/verify.sh              # typecheck + unit tests for changed products
#   scripts/verify.sh admin        # one product
#   scripts/verify.sh --list       # just say what would run
#
# This is NOT the whole of CI, but as of 10 Sep 2026 it is most of it: the four
# e2e jobs were removed from the verify workflows, so nothing runs Playwright on
# a merge any more. The suites are still in-repo and still worth running by hand
# when you touch their surfaces — see AGENTS.md for which are self-contained.
# CI stays the net for the rest. Derived from the same table CI's path filters
# are mirrored into (scripts/_products.sh).
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=scripts/_products.sh
. scripts/_products.sh

list_only=false
targets=()
for arg in ${@+"$@"}; do
  case "$arg" in
    --list) list_only=true ;;
    -h | --help) echo "usage: scripts/verify.sh [--list] [<product>...]"; exit 0 ;;
    *) targets+=("$arg") ;;
  esac
done

if [ ${#targets[@]} -eq 0 ]; then
  # No mapfile: macOS ships bash 3.2 (see bootstrap.sh).
  while IFS= read -r p; do targets+=("$p"); done < <(scripts/changed-products.sh)
fi

if [ ${#targets[@]} -eq 0 ]; then
  echo "verify: nothing changed against origin/main"
  exit 0
fi

if $list_only; then
  printf '%s\n' "${targets[@]}"
  exit 0
fi

failed=()
# The ci row checks the public copy's classification; a run without it checks it here, since a new file in any
# product needs its rule and the ci row runs only when CI files change.
case " ${targets[*]} " in
  *" ci "*) ;;
  *)
    echo
    echo "== verify public copy"
    if check_public_copy; then echo "== public copy: green"; else echo "== public copy: RED"; failed+=("public-copy"); fi
    ;;
esac
for product in "${targets[@]}"; do
  echo
  echo "== verify ${product}"
  if verify_product "$product"; then
    echo "== ${product}: green"
  else
    echo "== ${product}: RED"
    failed+=("$product")
  fi
done

echo
if [ ${#failed[@]} -gt 0 ]; then
  echo "verify: ${#failed[@]} red — ${failed[*]}"
  exit 1
fi
echo "verify: green (${targets[*]})"
