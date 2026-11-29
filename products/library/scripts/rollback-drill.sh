#!/usr/bin/env bash
# The update drill (design §15.2, phase 0's acceptance) with the real thing: Library's image built
# from this tree, its docker-compose.deploy.yml as a box runs it, and the suite's updater sidecar
# (packages/updater) driven by signed /apply, as packages/updater/tests/pg-e2e.sh drives it.
#
#   registry:2 on localhost   the sidecar pulls, so every build must be pullable
#   OLD                       this tree, GIT_SHA = HEAD
#   NEW_F                     OLD plus a migration that commits damage to the doc log and one that
#                             then fails: `up -d` fails with collab and app already stopped (F in
#                             pg-e2e.sh), so the updater restores the snapshot and starts OLD
#   NEW_B                     OLD plus the damaging migration, which succeeds, and an app that never
#                             starts: its collab never serves (it waits for the app to report its
#                             commit), the health gate times out, and the updater rolls back
#
# Three editors (scripts/rollback-drill-editors.ts, the real browser provider in Node) type the
# whole time. For each update: the updater's own pre-update snapshot holds every edit acknowledged
# before collab stopped; the failing build acknowledges nothing; afterwards every edit typed is in
# the doc exactly once and the damage is gone.
#
# Everything it makes is named library-drill-* (containers, volumes, the registry) or tagged under
# its own registry, and removed by name at the end. Needs docker with compose, and network for the
# image's npm ci. Run from anywhere: products/library/scripts/rollback-drill.sh
set -euo pipefail

LIB=$(cd "$(dirname "$0")/.." && pwd)
UPDATER_DIR=$(cd "$LIB/../../packages/updater" && pwd)
WORK=$(mktemp -d)
PROJECT="library-drill-$$"
REGISTRY="library-drill-registry-$$"
REGISTRY_PORT=${REGISTRY_PORT:-5056}
REG="localhost:$REGISTRY_PORT"
DB_PORT=${LIBRARY_DRILL_DB_PORT:-54466}
APP_PORT=${LIBRARY_DRILL_APP_PORT:-3484}
COLLAB_PORT=${LIBRARY_DRILL_COLLAB_PORT:-3485}
OLD=$(git -C "$LIB" rev-parse HEAD)
NEW_F=ffffffffffffffffffffffffffffffffffffffff
NEW_B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
SECRET="drill-updater-secret-$$"
APP_SECRET="library-drill-app-secret-$(date +%s)-$$-0000000000"
PG_PASSWORD="drill-$$"

# From the stack's own directory, as on a box: compose resolves COMPOSE_FILE against it.
compose() { (cd "$WORK/stack" && docker compose -p "$PROJECT" "$@"); }

cleanup() {
  echo "== cleanup"
  [ -d "$WORK/stack" ] && compose --profile updater down -v --remove-orphans || true
  docker rm -f "$REGISTRY" || true
  for t in "$OLD" "$NEW_F" "$NEW_B"; do docker rmi "$REG/codefox-library:$t" || true; done
  docker rmi "$REG/codefox-updater:$OLD" || true
  rm -rf "$WORK"
}
trap cleanup EXIT

echo "== registry"
docker run -d --name "$REGISTRY" -p "127.0.0.1:$REGISTRY_PORT:5000" registry:2

echo "== images"
# The build context every product's deploy builds from: the product with its symlinks dereferenced.
rsync -aL --exclude node_modules --exclude .next --exclude test-results --exclude playwright-report \
  --exclude '*.tsbuildinfo' "$LIB/" "$WORK/ctx/"
docker build -q --build-arg GIT_SHA="$OLD" -t "$REG/codefox-library:$OLD" "$WORK/ctx"
docker push -q "$REG/codefox-library:$OLD"

mkdir -p "$WORK/new"
cat > "$WORK/new/9998_drill_damage.sql" <<'EOF'
-- A new build's migration that commits damage to every doc log: the rollback must undo it.
CREATE TABLE drill_new_build_was_here (at timestamptz DEFAULT now());
DELETE FROM doc_updates WHERE seq % 2 = 0;
EOF
cat > "$WORK/new/9999_drill_fails.sql" <<'EOF'
SELECT 1 / 0;
EOF
cat > "$WORK/new/Dockerfile.f" <<EOF
FROM $REG/codefox-library:$OLD
ENV GIT_SHA=$NEW_F
COPY 9998_drill_damage.sql 9999_drill_fails.sql lib/db/migrations/
EOF
cat > "$WORK/new/Dockerfile.b" <<EOF
FROM $REG/codefox-library:$OLD
ENV GIT_SHA=$NEW_B
COPY 9998_drill_damage.sql lib/db/migrations/
CMD ["sh", "-c", "echo 'drill: this build never serves'; exit 1"]
EOF
docker build -q -f "$WORK/new/Dockerfile.f" -t "$REG/codefox-library:$NEW_F" "$WORK/new"
docker build -q -f "$WORK/new/Dockerfile.b" -t "$REG/codefox-library:$NEW_B" "$WORK/new"
docker push -q "$REG/codefox-library:$NEW_F"
docker push -q "$REG/codefox-library:$NEW_B"
docker build -q -t "$REG/codefox-updater:$OLD" "$UPDATER_DIR"

echo "== stack at $OLD"
mkdir -p "$WORK/stack"
cp "$LIB/docker-compose.deploy.yml" "$WORK/stack/"
# The one addition: the database on loopback, so the editors' driver can seed and check it.
cat > "$WORK/stack/drill.override.yml" <<EOF
services:
  db:
    ports: ["127.0.0.1:$DB_PORT:5432"]
EOF
cat > "$WORK/stack/.env" <<EOF
TAG=$OLD
COMPOSE_FILE=docker-compose.deploy.yml:drill.override.yml
COMPOSE_PROFILES=updater
LIBRARY_REGISTRY=$REG
LIBRARY_PORT=$APP_PORT
LIBRARY_COLLAB_PORT=$COLLAB_PORT
POSTGRES_PASSWORD=$PG_PASSWORD
APP_SECRET=$APP_SECRET
UPDATER_SECRET=$SECRET
UPDATER_POLL_SEC=2
UPDATER_MIN_FREE_GB=0
EOF
compose up -d
i=0
until curl -fsS "http://127.0.0.1:$COLLAB_PORT/health" 2>/dev/null | grep -q "\"version\":\"$OLD\""; do
  i=$((i + 1)); [ "$i" -lt 120 ] || { compose ps; compose logs --tail 50 app collab migrate; exit 1; }; sleep 1
done
i=0
until compose exec -T updater wget -qO- http://127.0.0.1:9010/cgi-bin/health >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 60 ] || { compose logs --tail 50 updater; exit 1; }; sleep 1
done

echo "== editors, and the updates"
cd "$LIB"
DATABASE_URL="postgres://library:$PG_PASSWORD@127.0.0.1:$DB_PORT/library" \
  APP_SECRET="$APP_SECRET" \
  DRILL_COLLAB_URL="ws://127.0.0.1:$COLLAB_PORT/collab" \
  DRILL_PROJECT="$PROJECT" DRILL_STACK="$WORK/stack" DRILL_SECRET="$SECRET" \
  DRILL_OLD="$OLD" DRILL_TAGS="$NEW_F $NEW_B" \
  node --import tsx scripts/rollback-drill-editors.ts
