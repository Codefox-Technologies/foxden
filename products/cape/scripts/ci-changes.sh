#!/usr/bin/env bash
# Which of Cape verify's suites a set of changed files can reach (.github/workflows/cape-verify.yml, `changes`).
#   git diff --name-only A B | EVENT=push|pull_request bash products/cape/scripts/ci-changes.sh
# prints `integration=true|false` and `browser=true|false`, one per line. Run from the repository root.
#
#   integration  the engine against a real Postgres: any Cape change outside its screens, their browser checks and its
#                static files; on a push to main, any change to packages/shared as well (a PR that touches only
#                packages/shared runs Cape's typecheck and unit tests alone, and its merge runs the rest).
#   browser      the real screens in Chromium: packages/brand, and Cape outside the folders in
#                scripts/browser/server-only.txt, which check.cjs holds the bundle to.
# Markdown never selects a suite, nor do Cape's unit tests (the typecheck and unit tests always run).
set -euo pipefail
mapfile -t server_only < <(grep -vE '^[[:space:]]*(#|$)' products/cape/scripts/browser/server-only.txt)
integration=false browser=false
while IFS= read -r f; do
  case "$f" in
    "" | *.md) continue ;;
    .github/workflows/cape-verify.yml | products/cape/scripts/ci-changes.sh) integration=true browser=true ;;
    products/arctic/deploy/monitor.sh) integration=true ;;
    packages/shared/*) [ "${EVENT:-push}" = push ] && integration=true ;;
    packages/brand/*) browser=true ;;
    products/cape/*)
      rel=${f#products/cape/}
      case "$rel" in
        *.int.test.ts) integration=true; continue ;;
        *.test.ts | *.test.tsx) continue ;;
      esac
      case "$rel" in
        app/api/*) integration=true ;;
        app/* | scripts/browser/* | public/*) ;;
        *) integration=true ;;
      esac
      ui=true
      for prefix in "${server_only[@]}"; do [[ "$rel" == "$prefix"* ]] && { ui=false; break; }; done
      if [ "$ui" = true ]; then browser=true; fi ;;
  esac
done
echo "integration=$integration"
echo "browser=$browser"
