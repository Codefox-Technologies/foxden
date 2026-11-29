#!/usr/bin/env bash
# Steady-state health check for the Admin stack — Arctic's watch, with Admin's
# three constants in front of it.
#
# Until this file the deploy health gate was the only check Admin had: it proves
# a rollout and says nothing about the weeks after. A db container stuck
# restarting, an app that lost Postgres (/api/health answers 503 {"ok":false}),
# or an app that quietly stopped serving on 127.0.0.1:3020 were all invisible
# until a sign-in failed — on the service every other product's sign-in goes
# through.
#
# The checks themselves are monitor-generic.sh, a symlink to
# products/arctic/deploy/monitor.sh (rsync -aL in admin-deploy.yml ships the
# real file). One watch across the fleet, not a copy per product that drifts:
# compose health for every running service, then that the health endpoint
# answers 2xx with "ok":true. Arctic's bot-fleet check is opt-in on
# EXPECTED_BOT_INSTANCES and its in-memory-DB check matches a field Admin's body
# never carries, so neither applies here.
#
# Cron (root), installed by admin-deploy.yml via install-backup-schedule:
#   */5 * * * * /opt/codefox-auth/deploy/monitor.sh >> /var/log/codefox-auth-monitor.log 2>&1
#
# What it pages on, for Admin:
#   - a service (app, db, updater) not running, or running but not healthy;
#   - /api/health not answering at all (app down, port gone);
#   - /api/health answering 503 {"ok":false} — the app is up but its `SELECT 1`
#     against Postgres failed: database trouble;
#   - no local backup newer than 26h in backups/ (codefox_auth-*.dump*), or
#     none at all — backup.sh alerts on its own failures, this catches it never
#     running.
#
# Configure in /opt/codefox-auth/.env (the same file compose reads):
#   MONITOR_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'  # on failure ($MONITOR_ALERT_MSG set)
#   MONITOR_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'   # on success
# Neither set = the result goes to the log only, and the log says so loudly
# (`ALERT NOT SENT`). Prove the destination with
#   sudo /opt/codefox-auth/deploy/monitor.sh --test-alert
#
# The constants live here, not in .env: a box whose .env forgot them would
# watch docker-compose.yml (not this stack — `ps` finds nothing) and port 3000
# (Arctic's app, on the shared box) and report healthy forever.
set -uo pipefail

export COMPOSE_DIR=${COMPOSE_DIR:-/opt/codefox-auth}
export COMPOSE_FILES=${COMPOSE_FILES:--f docker-compose.deploy.yml}
# Host port from docker-compose.deploy.yml, past nginx — same URL the foxden
# manifest's health check reads.
export APP_HEALTH_URL=${APP_HEALTH_URL:-http://127.0.0.1:3020/api/health}
# Where backup.sh writes (its BACKUP_DIR default) and what it names the dumps.
export MONITOR_BACKUP_DIR=${MONITOR_BACKUP_DIR:-$COMPOSE_DIR/backups}
export MONITOR_BACKUP_GLOB=${MONITOR_BACKUP_GLOB:-codefox_auth-*.dump*}

exec "$(dirname "$0")/monitor-generic.sh" "$@"
