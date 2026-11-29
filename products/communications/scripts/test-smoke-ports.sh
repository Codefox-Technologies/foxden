#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
source scripts/smoke-ports.sh

exec 9<<< $'41000\n41000\n42000'
free_port() {
  local port
  IFS= read -r -u 9 port
  printf '%s\n' "$port"
}

read -r app_port postgres_port < <(allocate_distinct_ports)
test "$app_port" = 41000
test "$postgres_port" = 42000
test "$app_port" != "$postgres_port"

echo "smoke ports: equality retried and distinct pair returned"
