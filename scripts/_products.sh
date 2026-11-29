#!/usr/bin/env bash
# The product table scripts/bootstrap.sh, scripts/verify.sh and .github/workflows/land.yml read.
#
# It decides what a landing checks: in main's merge queue, land.yml calls the verify
# workflow of every row a change reaches, on the CI box, before a pull request
# reaches main. Every row has a <row>-verify.yml. scripts/verify.sh
# runs a row's typecheck and unit tests on your own machine while you work; it
# gates nothing. The verify workflows use the same installs, so when you change
# a workflow's install step, change the matching row here.
#
# Deliberately NOT a package manager abstraction: this repo has npm, pnpm and
# bun in it on purpose (own lockfiles, own CI, own deploys), and a wrapper that
# hid that would be a fifth thing to keep in sync.

# Every product name this repo knows. Order is display order.
# shellcheck disable=SC2034  # read by the scripts that source this file.
PRODUCTS=(ci shared brand updater admin crm arctic corsac pampas cape communications library foxden docs)

# Path prefixes that select a product: a folder (`dir/`), a file, or a glob like
# `products/*/deploy/`. This is the one list (until 17 Nov 2026 each verify
# workflow held a copy as its `paths:` filter). `packages/shared` and
# `packages/brand` deliberately appear in several: land.yml then asks
# scripts/package-reach.mjs which of those products use a file the change reaches.
paths_for() {
  case "$1" in
    # The second line is what host-key-pin.yml's checks read (ci-verify.yml calls it).
    ci) echo ".github/workflows/ .github/actions/ scripts/_products.sh scripts/check-ci-shape.py scripts/package-reach.mjs scripts/check-package-reach.sh .claude/hooks/ .claude/settings.json" \
      ".github/host-key scripts/check-host-key-pin.sh scripts/check-nginx-vhost-install.sh scripts/check-deploy-reclaims-first.sh scripts/check-no-on-box-builds.sh scripts/check-image-retention.sh scripts/prune-images.sh scripts/host-disk-guard.sh scripts/check-host-disk-status.sh scripts/host-disk-status.sh scripts/check-box-scripts-installed.sh scripts/check-disk-guard.sh products/arctic/scripts/disk-guard.sh scripts/check-fleet-backup-status.sh scripts/fleet-backup-status.sh scripts/check-fleet-footprint.sh scripts/fleet-footprint.sh scripts/check-pg-major-guard.sh scripts/pg-major-upgrade.sh scripts/check-postgres-pin.sh scripts/check-node-pin.sh products/*/Dockerfile packages/*/Dockerfile products/*/docker-compose.deploy.yml products/*/docker-compose.prod.yml products/*/compose.prod.y products/arctic/docker-compose.yml products/arctic/deploy/restore-verify.sh" ;;
    shared) echo "packages/shared/ products/ .github/workflows/shared-verify.yml .github/actions/js-setup/" ;;
    brand)  echo "packages/brand/ tools/den-showroom/ packages/shared/ .github/workflows/brand-verify.yml products/*/public/brand/ products/*/apps/*/public/brand/ products/*/app/icon.svg products/*/src/app/icon.svg products/*/apps/*/src/app/icon.svg products/web/public/*.svg" ;;
    updater) echo "packages/updater/ .github/workflows/updater-verify.yml scripts/pg-major-upgrade.sh scripts/check-pg-major-upgrade.sh" ;;
    # Admin's MCP gateway tests read every product's tool definitions from disk (`SOURCES` in
    # products/admin/apps/auth/src/suite-mcp/toolcatalogue.testkit.ts), so a change to one runs Admin.
    admin)  echo "products/admin/ packages/shared/ packages/brand/ .github/workflows/admin-verify.yml products/arctic/deploy/monitor.sh products/arctic/lib/mcp-* products/crm/src/mcp/ products/corsac/lib/mcp/ products/pampas/lib/mcp/ products/library/lib/mcp/ products/cape/lib/mcp/ products/pulse/apps/api/src/mcp/ products/communications/lib/mcp/" ;;
    crm)    echo "products/crm/ packages/shared/ packages/brand/ .github/workflows/crm-verify.yml .github/actions/install-nginx-vhost/" ;;
    arctic) echo "products/arctic/ packages/shared/ packages/brand/ packages/updater/ .github/workflows/arctic-verify.yml" ;;
    corsac) echo "products/corsac/ packages/shared/ packages/brand/ .github/workflows/corsac-verify.yml" ;;
    pampas) echo "products/pampas/ packages/shared/ packages/brand/ .github/workflows/pampas-verify.yml" ;;
    cape)   echo "products/cape/ packages/shared/ packages/brand/ .github/workflows/cape-verify.yml products/arctic/deploy/monitor.sh" ;;
    communications) echo "products/communications/ packages/shared/ packages/brand/ .github/workflows/communications-verify.yml" ;;
    library) echo "products/library/ packages/shared/ packages/brand/ packages/renderer/ .github/workflows/library-verify.yml products/arctic/deploy/monitor.sh products/corsac/lib/api/openapi.json instances/codefox/library/ packages/postgres/" ;;
    # The portal and what its generated reference pages are read from (docs/portal/scripts/generate.mjs).
    docs) echo "docs/portal/ .github/workflows/docs-verify.yml tools/foxden/manifests/ tools/foxden/src/ packages/shared/src/contracts/suite-events.ts products/*/lib/mcp/mcp-contract.json products/*/src/mcp/mcp-contract.json products/*/lib/mcp-contract.json" ;;
    foxden) echo "tools/foxden/ .github/workflows/foxden-verify.yml packages/shared/ products/admin/apps/auth/public/install.sh products/*/docker-compose*.yml products/*/deploy/ products/*/.env*.example products/arctic/infra/caddy/Caddyfile products/arctic/scripts/disk-guard.sh products/admin/apps/auth/docker-compose.deploy.yml products/admin/apps/auth/.env.example products/admin/apps/auth/deploy/ products/corsac/compose.prod.yaml scripts/backup-restore.sh" ;;
    *)      return 1 ;;
  esac
}

# Install what a local run needs. `packages/shared` is installed alongside every
# product that consumes it — THE trap this file exists for: shared is a symlink
# into each product, its dev deps (zod, next-auth) are a separate `npm ci`, and
# without them a product's tests fail to collect with "Cannot find module 'zod'"
# pointing at files nobody touched. It reads as a code break and is not one.
# Does what changed between two commits reach a product? Without a fourth
# argument it asks about a branch's own change (base...head, from where they
# parted); with `--tree` it compares the two commits as they stand (main before
# and after it moved, or what shipped against what main holds now).
# The products whose rows hold a package ask scripts/package-reach.mjs the
# narrower question, as their verify's `changes` job does.
PRODUCTS_NARROWED=" admin arctic cape communications corsac crm library pampas "
product_reached() {
  local product="$1" base="$2" head="$3" tree="${4:-}" files file prefix hit=false
  if [ -n "$tree" ]; then files="$(git diff --name-only --no-renames "$base" "$head")"; else files="$(git diff --name-only "$base...$head")"; fi
  [ -n "$files" ] || return 1
  set -f # a row may hold a glob, matched as a pattern and never against the tree
  for prefix in $(paths_for "$product"); do
    while IFS= read -r file; do
      # shellcheck disable=SC2254  # the prefix is a pattern on purpose.
      case "$file" in ${prefix}*) hit=true; break ;; esac
    done <<<"$files"
    $hit && break
  done
  set +f
  $hit || return 1
  case "$PRODUCTS_NARROWED" in
    *" $product "*)
      # shellcheck disable=SC2086  # $tree is one flag or nothing.
      [ "$(node scripts/package-reach.mjs "$product" "$base" "$head" $tree 2>/dev/null)" != "run=false" ]
      ;;
  esac
}

bootstrap_product() {
  case "$1" in
    ci) : ;; # bash, python3 with PyYAML and node; nothing to install
    shared) (cd packages/shared && npm ci) ;;
    # The brand tests render React through the showroom's dependencies, and the
    # showroom's typecheck reaches packages/shared.
    brand)  bootstrap_product shared; (cd packages/brand && npm ci) && (cd tools/den-showroom && npm ci) ;;
    updater) : ;; # POSIX sh and a docker CLI; nothing to install
    admin)  bootstrap_product shared; (cd products/admin/apps/auth && npm ci) ;;
    crm)    bootstrap_product shared; (cd products/crm && npm ci) ;;
    arctic)
      bootstrap_product shared
      (cd products/arctic && pnpm install --frozen-lockfile)
      (cd products/arctic/bot-service && npm ci)
      ;;
    corsac) bootstrap_product shared; (cd products/corsac && npm ci) ;;
    pampas)
      bootstrap_product shared
      (cd products/pampas && npm ci)
      (cd products/pampas/packages/core && npm ci)
      (cd products/pampas/packages/react && npm ci --legacy-peer-deps)
      ;;
    cape)   bootstrap_product shared; (cd products/cape && npm ci) ;;
    communications) bootstrap_product shared; (cd products/communications && npm ci) ;;
    library) bootstrap_product shared; (cd products/library && npm ci) ;;
    foxden) bootstrap_product shared; (cd tools/foxden && bun install --frozen-lockfile) ;;
    docs) (cd docs/portal && npm ci) ;;
    *) echo "unknown product '$1'" >&2; return 1 ;;
  esac
}

# The FAST half of each product's gate: typecheck and unit tests. Deliberately
# not the whole workflow — though since 10 Sep 2026 the gap is smaller, because
# CI no longer runs e2e either. Playwright still wants browsers, a migrated
# database and (for corsac) six minutes, which is why it stays a by-hand step
# rather than moving in here. CI is still the net for everything else.
# Every file committed at HEAD has a rule in the checkout's tools/public-repo/policy.json (commit a new file first).
# A copy without tools/public-repo has nothing to classify.
check_public_copy() {
  [ ! -f tools/public-repo/export.py ] ||
    python3 tools/public-repo/export.py --source . --ref HEAD --policy tools/public-repo/policy.json --classify-only
}

verify_product() {
  case "$1" in
    # actionlint runs in CI only (a docker image).
    # The agent guard still refuses what it must, and every committed file has a rule in the public
    # copy's policy (a second, no export).
    ci)
      scripts/check-package-reach.sh && python3 scripts/check-ci-shape.py &&
        node --test .claude/hooks/land-guard.test.mjs && check_public_copy
      ;;
    # The package's own suite runs when the package changed. A change to a product
    # reaches this row too (the rules every product is held to live here), and
    # then only the tests that read the products from disk run: 48 files of 202.
    shared)
      if [ -n "$(git diff --name-only "$(git merge-base HEAD origin/main 2>/dev/null || echo HEAD)" -- packages/shared .github/actions/js-setup; git ls-files --others --exclude-standard -- packages/shared)" ]; then
        (cd packages/shared && npm run typecheck && npm test)
      else
        echo "shared: nothing under packages/shared changed, so only the tests that read the products run"
        # shellcheck disable=SC2046  # one argument per test file.
        (cd packages/shared && npx vitest run $(grep -rlE 'products/|tools/|\.github/' tests --include='*.test.ts'))
      fi
      ;;
    brand)
      (cd packages/brand && npm test) &&
        (cd tools/den-showroom && npm run typecheck && npm run proof && node --test scripts/*.test.mjs)
      ;;
    # The contract test only: pg-e2e.sh wants a docker daemon and minutes, and
    # updater-verify.yml runs it.
    # A machine without shellcheck (Windows, a fresh Mac) runs the contract test alone; the verify run before a deploy lints.
    updater)
      (cd packages/updater &&
        { ! command -v shellcheck >/dev/null || shellcheck -e SC1091 ./*.sh; } &&
        sh tests/contract.sh)
      ;;
    admin)  (cd products/admin/apps/auth && npm run typecheck && npx vitest run) ;;
    # Fennec's unit tests read its environment at import. Nothing connects, so any value will do.
    crm)
      (cd products/crm && npm run typecheck &&
        DATABASE_URL="${DATABASE_URL:-postgres://unit:unit@127.0.0.1:1/unit}" \
          APP_SECRET="${APP_SECRET:-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx}" npm test)
      ;;
    arctic) (cd products/arctic && pnpm test) ;;
    corsac) (cd products/corsac && npm run typecheck && npm test) ;;
    pampas) (cd products/pampas && npm run typecheck && npm test) ;;
    cape)   (cd products/cape && npm run typecheck && npm test) ;;
    # The last build goes first: tsc reads every .js under the folder, a built dist/ included, and fails on it.
    communications) (cd products/communications && npm run typecheck && npm test) ;;
    library) (cd products/library && npm run typecheck && npm test) ;;
    foxden) tools/foxden/scripts/check.sh ;;
    docs) (cd docs/portal && npm run check) ;;
    *) echo "unknown product '$1'" >&2; return 1 ;;
  esac
}
