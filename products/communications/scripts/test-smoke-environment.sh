#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
source scripts/smoke-compose.sh

temporary_directory="$(mktemp -d)"
trap 'rm -rf "$temporary_directory"' EXIT
cat > "$temporary_directory/environment" <<'ENV'
APP_SECRET=isolated-secret
POSTGRES_DB=communications_smoke
POSTGRES_USER=communications_smoke
POSTGRES_PASSWORD=isolated-password
COMMUNICATIONS_BIND=127.0.0.1
COMMUNICATIONS_PORT=41001
POSTGRES_PORT=41002
BASE_URL=http://127.0.0.1:41001
ORG_NAME=Isolated smoke
COMMUNICATIONS_IMAGE=isolated-smoke-image
SLACK_BOT_TOKEN=
SLACK_SIGNING_SECRET=
SLACK_APP_TOKEN=
ACCESS_ENFORCEMENT=
COMMUNICATIONS_CONNECTORS=
COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS=45
COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE=9
COMMUNICATIONS_EMBED_ORIGINS_MAX=30
COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES=500
COMMUNICATIONS_EMBED_POLICY_TTL_SECONDS=120
ENV

export APP_SECRET=inherited-secret POSTGRES_DB=communications POSTGRES_USER=communications POSTGRES_PASSWORD=inherited-password
export COMMUNICATIONS_BIND=0.0.0.0 COMMUNICATIONS_PORT=3024 POSTGRES_PORT=54425 BASE_URL=https://unsafe.example ORG_NAME=Inherited
export COMMUNICATIONS_IMAGE=inherited-image ANTHROPIC_API_KEY=real-key COMMUNICATIONS_AI_API_KEY=real-legacy-key COMMUNICATIONS_AI_PROVIDER=anthropic
export CODEFOX_AUTH_ORIGIN=https://inherited-admin.example CODEFOX_AUTH_FEED_SECRET=inherited-feed-secret
export SLACK_BOT_TOKEN=xoxb-inherited-0000000000-elsewhere SLACK_SIGNING_SECRET=inherited-signing-secret
export SLACK_APP_TOKEN=xapp-1-A0INHERITED-0000000000-elsewhere
export ACCESS_ENFORCEMENT=enforce COMMUNICATIONS_CONNECTORS=none
export AI_MODEL_FAST=real-fast AI_MODEL_BEST=real-best AI_PROVIDER=openai AI_API_KEY=real-provider-key AI_BASE_URL=https://inherited.example/v1
export COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS=7 COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE=1
export COMMUNICATIONS_EMBED_ORIGINS_MAX=1 COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES=1 COMMUNICATIONS_EMBED_POLICY_TTL_SECONDS=1

rendered="$(run_smoke_compose "$temporary_directory/environment" -p communications-smoke-env-test -f compose.yml -f compose.smoke.yml config --format json)"
RENDERED="$rendered" node <<'NODE'
const config = JSON.parse(process.env.RENDERED);
const app = config.services.app;
const worker = config.services.worker;
if (app.image !== "isolated-smoke-image" || worker.image !== "isolated-smoke-image") throw new Error("inherited image escaped isolation");
for (const service of [app, worker]) {
  const env = service.environment;
  // A vendor key in the operator's shell must never reach the stack: Culpeo reads none, and compose passes none.
  for (const key of ["ANTHROPIC_API_KEY", "AI_MODEL_FAST", "AI_MODEL_BEST", "AI_PROVIDER", "AI_API_KEY", "AI_BASE_URL", "COMMUNICATIONS_AI_API_KEY", "COMMUNICATIONS_AI_PROVIDER"]) {
    if (key in env) throw new Error(`inherited retired AI key ${key} reached the smoke stack`);
  }
  if (env.CODEFOX_AUTH_ORIGIN !== "" || env.CODEFOX_AUTH_FEED_SECRET !== "") throw new Error("inherited admin gateway pair escaped isolation");
  // A real workspace's Slack credentials must not reach the smoke stack, which posts for real if they do.
  if (env.SLACK_BOT_TOKEN !== "" || env.SLACK_SIGNING_SECRET !== "" || env.SLACK_APP_TOKEN !== "") throw new Error("inherited Slack credentials escaped isolation");
  // Both of these change what the stack DOES, which is why they are isolated like a credential: an inherited
  // `enforce` would have the smoke stack deny its own operator, and an inherited `none` would switch off surfaces
  // the suite is there to exercise. Blank is each one's own default (shadow, and every connector available).
  if (env.ACCESS_ENFORCEMENT !== "" || env.COMMUNICATIONS_CONNECTORS !== "") throw new Error("inherited behaviour flag escaped isolation");
  if (env.COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS !== "45") throw new Error("evaluation window not forwarded from the smoke environment");
  if (env.COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE !== "9") throw new Error("operator rate not forwarded from the smoke environment");
  if (env.DATABASE_URL !== "postgres://communications_smoke@postgres:5432/communications_smoke") throw new Error("inherited database escaped isolation");
}
if (app.environment.COMMUNICATIONS_EMBED_ORIGINS_MAX !== "30" || app.environment.COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES !== "500" || app.environment.COMMUNICATIONS_EMBED_POLICY_TTL_SECONDS !== "120") throw new Error("widget knobs not forwarded from the smoke environment");
if (config.services.postgres.environment.POSTGRES_DB !== "communications_smoke" || config.services.postgres.environment.POSTGRES_USER !== "communications_smoke") throw new Error("inherited database identity escaped isolation");
if (config.services.postgres.ports[0].published !== "41002" || app.ports[0].published !== "41001") throw new Error("inherited port escaped isolation");
NODE

cat >> "$temporary_directory/environment" <<'ENV'
CODEFOX_AUTH_ORIGIN=http://model-fixture:3026
CODEFOX_AUTH_FEED_SECRET=isolated-fixture-feed-secret-of-32-chars
ENV
rendered="$(run_smoke_compose "$temporary_directory/environment" -p communications-smoke-env-test -f compose.yml -f compose.smoke.yml config --format json)"
RENDERED="$rendered" node <<'NODE'
const config = JSON.parse(process.env.RENDERED);
for (const service of [config.services.app, config.services.worker]) {
  const env = service.environment;
  if (env.CODEFOX_AUTH_ORIGIN !== "http://model-fixture:3026" || env.CODEFOX_AUTH_FEED_SECRET !== "isolated-fixture-feed-secret-of-32-chars") throw new Error("inherited admin gateway pair replaced fixture phase");
  if ("ANTHROPIC_API_KEY" in env || "AI_MODEL_FAST" in env) throw new Error("inherited retired AI key reached the fixture phase");
}
NODE

echo "smoke environment: inherited Compose inputs isolated"
