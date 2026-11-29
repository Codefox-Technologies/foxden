#!/usr/bin/env bash

# Compose gives exported shell variables precedence over --env-file. Remove every
# input owned by the smoke so its private file is the only source of those values.
run_smoke_compose() {
  local environment_file="$1"
  shift
  env \
    -u APP_SECRET \
    -u POSTGRES_DB \
    -u POSTGRES_USER \
    -u POSTGRES_PASSWORD \
    -u COMMUNICATIONS_BIND \
    -u COMMUNICATIONS_PORT \
    -u POSTGRES_PORT \
    -u BASE_URL \
    -u ORG_NAME \
    -u COMMUNICATIONS_IMAGE \
    -u CODEFOX_AUTH_ORIGIN \
    -u CODEFOX_AUTH_FEED_SECRET \
    -u ACCESS_ENFORCEMENT \
    -u COMMUNICATIONS_CONNECTORS \
    -u SLACK_BOT_TOKEN \
    -u SLACK_SIGNING_SECRET \
    -u SLACK_APP_TOKEN \
    -u COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS \
    -u COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE \
    -u COMMUNICATIONS_KNOWLEDGE_LANGUAGE \
    -u COMMUNICATIONS_EMBED_ORIGINS_MAX \
    -u COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES \
    -u COMMUNICATIONS_TURNSTILE_SITE_KEY \
    -u COMMUNICATIONS_TURNSTILE_SECRET_KEY \
    -u COMMUNICATIONS_TURNSTILE_HOSTNAMES \
    -u COMMUNICATIONS_RESEND_API_KEY \
    -u COMMUNICATIONS_EMAIL_FROM \
    -u COMMUNICATIONS_EMBED_POLICY_TTL_SECONDS \
    docker compose --env-file "$environment_file" "$@"
}
