#!/usr/bin/env bash
# Install what you need to work on a product — including the dependency that
# is not in its lockfile.
#
#   scripts/bootstrap.sh admin        # that product, plus packages/shared
#   scripts/bootstrap.sh admin crm    # several
#   scripts/bootstrap.sh --changed    # whatever this branch touches
#   scripts/bootstrap.sh --all        # everything (slow: several minutes)
#
# Why this exists: `packages/shared` is consumed through in-repo symlinks and
# has its OWN lockfile and dev dependencies. Install a product alone and its
# tests fail to collect with `Cannot find module 'zod'` inside shared — which
# reads as broken code, in files you did not touch, and costs ten minutes in
# every fresh worktree. The Dockerfiles know this; nothing else said so.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=scripts/_products.sh
. scripts/_products.sh

usage() {
  echo "usage: scripts/bootstrap.sh [--all|--changed|<product>...]"
  echo "products: ${PRODUCTS[*]}"
}

[ $# -gt 0 ] || { usage; exit 2; }

targets=()
case "${1:-}" in
  --all) targets=("${PRODUCTS[@]}") ;;
  # No mapfile: macOS ships bash 3.2, and these scripts run on a Mac more
  # often than anywhere else.
  --changed) while IFS= read -r p; do targets+=("$p"); done < <(scripts/changed-products.sh) ;;
  -h | --help) usage; exit 0 ;;
  *) targets=("$@") ;;
esac

if [ ${#targets[@]} -eq 0 ]; then
  echo "bootstrap: nothing to do"
  exit 0
fi

for product in "${targets[@]}"; do
  echo "== bootstrap ${product}"
  bootstrap_product "$product"
done
echo "bootstrap: done (${targets[*]})"
