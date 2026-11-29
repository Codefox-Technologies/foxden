#!/usr/bin/env bash
set -euo pipefail

unset NO_COLOR

cd "$(dirname "$0")/.."

project="communications-smoke-${PPID}-$$"
temporary_directory="$(mktemp -d)"
environment_file="$temporary_directory/environment"
source scripts/smoke-ports.sh
source scripts/smoke-compose.sh
compose_args=(-p "$project" -f compose.yml -f compose.smoke.yml)
compose() { run_smoke_compose "$environment_file" "${compose_args[@]}" "$@"; }
chmod 700 "$temporary_directory"

cleanup() {
  run_smoke_compose "$environment_file" "${compose_args[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$temporary_directory"
}
trap cleanup EXIT INT TERM

read -r app_port postgres_port < <(allocate_distinct_ports)
app_secret="$(openssl rand -hex 32)"
# Synthetic URL delimiters and percent sequences must reach PostgreSQL unchanged.
postgres_password="$(openssl rand -hex 24)"'/@:#?%25%zz&=+'
operator_password="$(openssl rand -base64 24 | tr -d '\n')"
operator_email="smoke-operator@example.test"
base_url="http://127.0.0.1:$app_port"

umask 077
{
  printf 'APP_SECRET=%s\n' "$app_secret"
  printf 'POSTGRES_DB=communications_smoke\n'
  printf 'POSTGRES_USER=communications_smoke\n'
  printf 'POSTGRES_PASSWORD=%s\n' "$postgres_password"
  printf 'COMMUNICATIONS_BIND=127.0.0.1\n'
  printf 'COMMUNICATIONS_PORT=%s\n' "$app_port"
  printf 'POSTGRES_PORT=%s\n' "$postgres_port"
  printf 'BASE_URL=%s\n' "$base_url"
  printf 'ORG_NAME=Standalone smoke · synthetic data\n'
  printf 'COMMUNICATIONS_IMAGE=%s\n' "$project-app"
  # Declared empty so this stack can never post to a real Slack workspace. Compose substitutes
  # `${SLACK_BOT_TOKEN:-}` from this file before the shell, so an operator running the smoke
  # suite with their own credentials exported does not have it send anything to their team.
  printf 'SLACK_BOT_TOKEN=\n'
  printf 'SLACK_SIGNING_SECRET=\n'
  printf 'SLACK_APP_TOKEN=\n'
} > "$environment_file"

echo "smoke: build and boot isolated stack"
compose up --build --detach --wait

echo "smoke: verify packaged Node, PDF.js and extraction worker"
compose exec -T app npm run runtime:self-check

echo "smoke: verify runtime migration and operator CLIs"
compose exec -T app npm run db:migrate >/dev/null
provision_output="$(compose exec -T \
  -e PROVISION_EMAIL="$operator_email" \
  -e PROVISION_NAME="Smoke operator" \
  -e PROVISION_PASSWORD="$operator_password" \
  -e PROVISION_ROLE=admin \
  app npm run provision-user)"
operator_id="$(printf '%s\n' "$provision_output" | grep -Eo '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1)"
test -n "$operator_id"

compose exec -T \
  -e PROVISION_EMAIL="smoke-member@example.test" \
  -e PROVISION_NAME="Smoke member" \
  -e PROVISION_PASSWORD="$operator_password" \
  -e PROVISION_ROLE=member \
  app npm run provision-user >/dev/null
compose exec -T app npm run inbox-access -- grant smoke-member@example.test general >/dev/null
compose exec -T app npm run inbox-access -- revoke smoke-member@example.test general >/dev/null
compose exec -T -e COMMUNICATIONS_DEMO_SEED=true app npm run dev-seed >/dev/null

echo "smoke: the app answers"
curl -fsS "$base_url/api/healthz" >/dev/null

echo "smoke: passed; isolated stack will be removed"
