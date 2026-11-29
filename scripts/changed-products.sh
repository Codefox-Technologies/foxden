#!/usr/bin/env bash
# Which products this branch touches, one per line — the same mapping CI's
# `paths:` filters encode, read from git instead of from the workflow files.
#
# Base is origin/main's merge-base, so it answers "what have I changed", not
# "what is dirty right now"; uncommitted work counts too.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=scripts/_products.sh
. scripts/_products.sh

base="${1:-origin/main}"
merge_base="$(git merge-base HEAD "$base" 2>/dev/null || echo HEAD)"
changed="$( { git diff --name-only "$merge_base"; git diff --name-only; git ls-files --others --exclude-standard; } | sort -u)"

[ -n "$changed" ] || exit 0

# A row may hold a glob (`products/*/deploy/`), matched as a shell pattern
# against each path: noglob keeps the word split from expanding it against the
# working tree first.
set -f
for product in "${PRODUCTS[@]}"; do
  hit=false
  for prefix in $(paths_for "$product"); do
    while IFS= read -r file; do
      # shellcheck disable=SC2254  # the prefix is a pattern on purpose.
      case "$file" in ${prefix}*) hit=true; break ;; esac
    done <<<"$changed"
    if $hit; then
      echo "$product"
      break
    fi
  done
done
