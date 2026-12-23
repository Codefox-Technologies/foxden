#!/usr/bin/env bash
# The product table scripts/bootstrap.sh and scripts/verify.sh read.
#
# Every row has a <row>-verify.yml, which a deploy starts on the CI box.
# scripts/verify.sh runs a row's typecheck and unit tests on your own machine,
# the only check a change gets before it merges. The verify workflows use the
# same installs, so when you change
# a workflow's install step, change the matching row here.
#
# Deliberately NOT a package manager abstraction: this repo has npm, pnpm and
# bun in it on purpose (own lockfiles, own CI, own deploys), and a wrapper that
# hid that would be a fifth thing to keep in sync.

# Every product name this repo knows. Order is display order.
# shellcheck disable=SC2034  # read by the scripts that source this file.
PRODUCTS=(ci shared brand updater admin crm arctic corsac pampas cape communications library growth sechura foxden docs)

# Path prefixes that select a product: a folder (`dir/`), a file, or a glob like
# `products/*/deploy/`. This is the one list (until 17 Nov 2026 each verify
# workflow held a copy as its `paths:` filter). `packages/shared` and
# `packages/brand` deliberately appear in several; scripts/package-reach.mjs says
# which of those products use a file the change reaches.
paths_for() {
  case "$1" in
    # The second line is what host-key-pin.yml's checks read (ci-verify.yml calls it).
    ci) echo ".github/workflows/ .github/actions/ scripts/_products.sh scripts/check-ci-shape.py packages/suite/ instances/codefox/suite/ scripts/package-reach.mjs scripts/check-package-reach.sh .claude/hooks/ .claude/settings.json" \
      ".github/host-key scripts/check-host-key-pin.sh scripts/check-nginx-vhost-install.sh scripts/check-deploy-reclaims-first.sh scripts/check-no-on-box-builds.sh scripts/check-image-retention.sh scripts/prune-images.sh scripts/host-disk-guard.sh scripts/check-host-disk-status.sh scripts/host-disk-status.sh scripts/check-box-scripts-installed.sh scripts/check-disk-guard.sh products/arctic/scripts/disk-guard.sh scripts/check-fleet-backup-status.sh scripts/fleet-backup-status.sh scripts/check-pre-migration-db-name.sh scripts/check-fleet-footprint.sh scripts/fleet-footprint.sh scripts/check-pg-major-guard.sh scripts/pg-major-upgrade.sh scripts/check-postgres-pin.sh scripts/check-node-pin.sh scripts/check-product-images.sh packages/shared/src/build/runtime-image.mjs products/*/Dockerfile products/*/next.config.* products/admin/apps/auth/Dockerfile packages/*/Dockerfile products/*/docker-compose.deploy.yml products/*/docker-compose.prod.yml products/*/compose.prod.y products/arctic/docker-compose.yml products/arctic/deploy/restore-verify.sh" ;;
    shared) echo "packages/shared/ products/ .github/workflows/shared-verify.yml .github/actions/js-setup/ packages/doc-reader-rs/" ;;
    brand)  echo "packages/brand/ tools/den-showroom/ packages/shared/ .github/workflows/brand-verify.yml products/*/public/brand/ products/*/apps/*/public/brand/ products/*/app/icon.svg products/*/src/app/icon.svg products/*/apps/*/src/app/icon.svg products/web/public/*.svg" ;;
    updater) echo "packages/updater/ packages/postgres/box/ .github/workflows/updater-verify.yml scripts/pg-major-upgrade.sh scripts/check-pg-major-upgrade.sh" ;;
    # Admin's names.test.ts reads every product's committed mcp-contract.json (`CONTRACTS` in
    # products/admin/apps/auth/src/suite-mcp/contracts.testkit.ts), so a change to one runs Admin.
    admin)  echo "products/admin/ packages/shared/ packages/brand/ .github/workflows/admin-verify.yml products/arctic/deploy/monitor.sh products/arctic/lib/mcp-* products/crm/src/mcp/ products/corsac/lib/mcp/ products/pampas/lib/mcp/ products/library/lib/mcp/ products/cape/lib/mcp/ products/pulse/apps/api/src/mcp/ products/communications/lib/mcp/ products/growth/lib/mcp/ products/sechura/lib/mcp/ packages/doc-reader-rs/" ;;
    crm)    echo "products/crm/ packages/shared/ packages/brand/ .github/workflows/crm-verify.yml .github/actions/install-nginx-vhost/ packages/doc-reader-rs/" ;;
    arctic) echo "products/arctic/ packages/shared/ packages/brand/ packages/updater/ .github/workflows/arctic-verify.yml" ;;
    corsac) echo "products/corsac/ packages/shared/ packages/brand/ .github/workflows/corsac-verify.yml" ;;
    pampas) echo "products/pampas/ packages/shared/ packages/brand/ .github/workflows/pampas-verify.yml packages/doc-reader-rs/" ;;
    cape)   echo "products/cape/ packages/shared/ packages/brand/ .github/workflows/cape-verify.yml products/arctic/deploy/monitor.sh" ;;
    communications) echo "products/communications/ packages/shared/ packages/brand/ .github/workflows/communications-verify.yml packages/doc-reader-rs/" ;;
    library) echo "products/library/ packages/shared/ packages/brand/ packages/renderer/ .github/workflows/library-verify.yml products/arctic/deploy/monitor.sh instances/codefox/library/ packages/postgres/ packages/doc-reader-rs/" ;;
    growth) echo "products/growth/ packages/shared/ packages/brand/ .github/workflows/growth-verify.yml" ;;
    sechura) echo "products/sechura/ packages/shared/ packages/brand/ packages/renderer/ .github/workflows/sechura-verify.yml" ;;
    # The portal and what its generated reference pages are read from (docs/portal/scripts/generate.mjs).
    docs) echo "docs/portal/ .github/workflows/docs-verify.yml tools/foxden/manifests/ tools/foxden/src/ packages/shared/src/contracts/suite-events.ts products/*/lib/mcp/mcp-contract.json products/*/src/mcp/mcp-contract.json products/*/lib/mcp-contract.json" ;;
    foxden) echo "tools/foxden/ .github/workflows/foxden-verify.yml packages/shared/ products/admin/apps/auth/public/install.sh products/*/docker-compose*.yml products/*/deploy/ products/*/.env*.example products/arctic/infra/caddy/Caddyfile products/arctic/scripts/disk-guard.sh products/admin/apps/auth/docker-compose.deploy.yml products/admin/apps/auth/.env.example products/admin/apps/auth/deploy/ products/corsac/compose.prod.yaml scripts/backup-restore.sh scripts/restore-drill.sh" ;;
    *)      return 1 ;;
  esac
}

# Install what a local run needs. `packages/shared` is installed alongside every
# product that consumes it — THE trap this file exists for: shared is a symlink
# into each product, its dev deps (zod, next-auth) are a separate `pnpm install`, and
# without them a product's tests fail to collect with "Cannot find module 'zod'"
# pointing at files nobody touched. It reads as a code break and is not one.
# Does what changed between two commits reach a product? Without a fourth
# argument it asks about a branch's own change (base...head, from where they
# parted); with `--tree` it compares the two commits as they stand (main before
# and after it moved, or what shipped against what main holds now).
# The products whose rows hold a package ask scripts/package-reach.mjs the
# narrower question, as their verify's `changes` job does.
PRODUCTS_NARROWED=" admin arctic cape communications corsac crm growth library pampas sechura "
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

build_doc_reader() {
  command -v cargo >/dev/null || { echo "the document reader needs Rust: install it from https://rustup.rs, then run this again" >&2; return 1; }
  (cd packages/doc-reader-rs && cargo build --release --locked --quiet)
}

bootstrap_product() {
  case "$1" in
    ci) : ;; # bash, python3 with PyYAML and node; nothing to install
    # With the document reader (packages/doc-reader-rs), which the shared and product tests and a dev server run.
    shared) (cd packages/shared && pnpm install --frozen-lockfile) && build_doc_reader ;;
    # The brand tests render React through the showroom's dependencies, and the
    # showroom's typecheck reaches packages/shared.
    brand)  bootstrap_product shared; (cd packages/brand && pnpm install --frozen-lockfile) && (cd tools/den-showroom && pnpm install --frozen-lockfile) ;;
    updater) : ;; # POSIX sh and a docker CLI; nothing to install
    admin)  bootstrap_product shared; (cd products/admin/apps/auth && pnpm install --frozen-lockfile) ;;
    crm)    bootstrap_product shared; (cd products/crm && pnpm install --frozen-lockfile) ;;
    arctic)
      bootstrap_product shared
      (cd products/arctic && pnpm install --frozen-lockfile)
      (cd products/arctic/bot-service && pnpm install --frozen-lockfile)
      ;;
    corsac) bootstrap_product shared; (cd products/corsac && pnpm install --frozen-lockfile) ;;
    pampas)
      bootstrap_product shared
      (cd products/pampas && pnpm install --frozen-lockfile)
      (cd products/pampas/packages/core && pnpm install --frozen-lockfile)
      (cd products/pampas/packages/react && pnpm install --frozen-lockfile)
      ;;
    cape)   bootstrap_product shared; (cd products/cape && pnpm install --frozen-lockfile) ;;
    communications) bootstrap_product shared; (cd products/communications && pnpm install --frozen-lockfile) ;;
    library) bootstrap_product shared; (cd products/library && pnpm install --frozen-lockfile) ;;
    growth) bootstrap_product shared; (cd products/growth && pnpm install --frozen-lockfile) ;;
    sechura) bootstrap_product shared; (cd products/sechura && npm ci) ;;
    foxden) bootstrap_product shared; (cd tools/foxden && bun install --frozen-lockfile) ;;
    docs) (cd docs/portal && pnpm install --frozen-lockfile) ;;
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
        node --test .claude/hooks/land-guard.test.mjs && node --test packages/suite/tests/supervisor.test.mjs packages/suite/tests/loopback-fetch.test.mjs packages/suite/tests/roll-snapshots.test.mjs packages/suite/tests/roll-restore.test.mjs packages/suite/tests/image-layers.test.mjs instances/codefox/suite/tests/overlay.test.mjs && check_public_copy
      ;;
    shared) (cd packages/shared && pnpm run typecheck && pnpm test) ;;
    brand)
      (cd packages/brand && pnpm test) &&
        (cd tools/den-showroom && pnpm run typecheck && pnpm run proof)
      ;;
    # The contract test only: pg-e2e.sh wants a docker daemon and minutes, and
    # updater-verify.yml runs it.
    # A machine without shellcheck (Windows, a fresh Mac) runs the contract test alone; the verify run before a deploy lints.
    updater)
      (cd packages/updater &&
        { ! command -v shellcheck >/dev/null || shellcheck -e SC1091 ./*.sh; } &&
        sh tests/contract.sh)
      ;;
    admin)  (cd products/admin/apps/auth && pnpm run typecheck && pnpm exec vitest run) ;;
    # Fennec's unit tests read its environment at import. Nothing connects, so any value will do.
    crm)
      (cd products/crm && pnpm run typecheck &&
        DATABASE_URL="${DATABASE_URL:-postgres://unit:unit@127.0.0.1:1/unit}" \
          APP_SECRET="${APP_SECRET:-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx}" pnpm test)
      ;;
    arctic) (cd products/arctic && pnpm test) ;;
    corsac) (cd products/corsac && pnpm run typecheck && pnpm test) ;;
    pampas) (cd products/pampas && pnpm run typecheck && pnpm test) ;;
    cape)   (cd products/cape && pnpm run typecheck && pnpm test) ;;
    # The last build goes first: tsc reads every .js under the folder, a built dist/ included, and fails on it.
    communications) (cd products/communications && pnpm run typecheck && pnpm test) ;;
    library) (cd products/library && pnpm run typecheck && pnpm test) ;;
    growth) (cd products/growth && pnpm run typecheck && pnpm test) ;;
    sechura) (cd products/sechura && npm run typecheck && npm test -- --maxWorkers=3) ;;
    foxden) tools/foxden/scripts/check.sh ;;
    docs) (cd docs/portal && pnpm run check) ;;
    *) echo "unknown product '$1'" >&2; return 1 ;;
  esac
}
