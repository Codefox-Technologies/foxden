#!/usr/bin/env bash
# Does every deploy of a product with its own database check the box's
# Postgres major before it ships the compose file?
#
#   ./scripts/check-pg-major-guard.sh
#
# WHY THIS EXISTS. A new Postgres major reaches every compose file in one
# commit. On a box whose data is still on the old one, that compose file must
# not arrive: the next `up -d` recreates `db` on an image that refuses the data, and the updater cannot roll
# it back. .github/actions/pg-major-guard refuses the deploy, but only where it
# runs, and only if it runs BEFORE the compose file is copied. A reordered step
# or a new rsync of the whole product dir silently undoes it, and nothing goes
# red until a box is down. So this asserts, with no box and no daemon:
#
#   1. each compose file pins the image the script upgrades to
#      (TARGET_IMAGE; Library its own arm's), so a re-pin cannot leave the script on another digest;
#   2. each product's deploy/pg-major-upgrade.sh is the symlink to
#      scripts/pg-major-upgrade.sh that `rsync -aL` turns into the file;
#   3. each deploy workflow runs the guard for its product and compose file,
#      and every line that ships that compose file comes after the guard; a
#      whole-directory rsync before it must exclude the compose file.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

fail=0
bad() { echo "FAIL $*" >&2; fail=1; }
ok()  { echo "ok   $*"; }

target=$(sed -n "s/^TARGET_IMAGE='\(.*\)'$/\1/p" scripts/pg-major-upgrade.sh)
[ -n "$target" ] || { echo "FAIL no TARGET_IMAGE in scripts/pg-major-upgrade.sh" >&2; exit 1; }

suite_target=$(sed -n "s/.*d_target='\(.*\)'.*/\1/p" scripts/pg-major-upgrade.sh)
[ -n "$suite_target" ] || { echo "FAIL no image for library in scripts/pg-major-upgrade.sh" >&2; exit 1; }

# product  compose file (relative to the product)  workflow
while read -r product compose workflow _; do
  file="products/$product/$compose"
  [ "$product" != admin ] || file="products/admin/apps/auth/$compose"
  img=$(scripts/pg-major-upgrade.sh --compose-db-image "$file" 2>/dev/null || true)
  # A registry a box may set is judged by its default, as check-postgres-pin.sh reads it.
  img=$(printf '%s' "$img" | sed -E 's/^\$\{[A-Z0-9_]+:-([^}]*)\}\//\1\//')
  want=$target
  [ "$product" != library ] || want=$suite_target
  if [ "$img" = "$want" ]; then ok "$file pins $want"; else bad "$file's db image is '$img', the upgrade script moves $product to '$want'"; fi

  dir="products/$product"
  [ "$product" != admin ] || dir=products/admin/apps/auth
  link="$dir/deploy/pg-major-upgrade.sh"
  if [ -L "$link" ] && [ "$link" -ef scripts/pg-major-upgrade.sh ]; then ok "$link links the script"
  else bad "$link is not a symlink to scripts/pg-major-upgrade.sh"; fi

  wf=".github/workflows/$workflow"
  guard=$(grep -n 'uses: ./.github/actions/pg-major-guard' "$wf" | head -1 | cut -d: -f1)
  if [ -z "$guard" ]; then bad "$wf does not run .github/actions/pg-major-guard"; continue; fi
  sed -n "$guard,$((guard + 6))p" "$wf" | grep -q "product: $product\$" || bad "$wf's guard is not for product $product"
  sed -n "$guard,$((guard + 6))p" "$wf" | grep -q "compose-file: $file\$" || bad "$wf's guard does not check $file"
  # Every other mention of the compose file is a copy of it, and must follow the guard.
  early=$(grep -n -F "$file" "$wf" | grep -v 'compose-file:' | awk -F: -v g="$guard" '$1 < g { print $1 }')
  [ -z "$early" ] || bad "$wf copies $file on line(s) $early, before the guard on line $guard"
  late=$(grep -n -F "$file" "$wf" | grep -v 'compose-file:' | awk -F: -v g="$guard" '$1 > g { print $1 }')
  [ -n "$late" ] || bad "$wf never copies $file after the guard"
  # A whole-product rsync to the box (a user@host target) before the guard
  # would carry the compose file along. The build context copy is not one.
  whole=$(grep -n "$dir/ .*@" "$wf" | awk -F: -v g="$guard" '$1 < g { print $1 }')
  if [ -n "$whole" ] && ! grep -qF -- "--exclude '$compose'" "$wf"; then
    bad "$wf rsyncs $dir/ before the guard without --exclude '$compose'"
  fi
  [ "$fail" = 1 ] || ok "$wf: guard on line $guard, compose copied after it"
done <<'EOF'
pampas docker-compose.deploy.yml pampas-deploy.yml
corsac compose.prod.yaml corsac-deploy.yml
cape docker-compose.deploy.yml cape-deploy.yml
admin docker-compose.deploy.yml admin-deploy.yml
arctic docker-compose.yml arctic-deploy.yml
communications docker-compose.deploy.yml communications-deploy.yml
crm docker-compose.deploy.yml crm-deploy.yml
growth docker-compose.deploy.yml growth-deploy.yml
library docker-compose.deploy.yml library-deploy.yml
sechura docker-compose.deploy.yml sechura-deploy.yml
EOF

grep -q -- '--check-major' .github/actions/pg-major-guard/action.yml || bad "the guard action does not run --check-major"

[ "$fail" = 0 ] && echo "pg-major guard: every deploy checks the box's Postgres major before it ships the compose file"
exit "$fail"
