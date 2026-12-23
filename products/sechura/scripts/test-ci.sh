#!/usr/bin/env bash
# A run gets its own database and mail ports, even on a shared runner.
set -euo pipefail
cd "$(dirname "$0")/.."
password=$(openssl rand -hex 16)
db="sechura-ci-$(openssl rand -hex 8)"
docker run -d --name "$db" -p 127.0.0.1::5432 -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=sechura_test \
  --tmpfs /var/lib/postgresql/data:rw,size=1g -e PGDATA=/var/lib/postgresql/data postgres:19-alpine \
  -c max_wal_size=256MB -c min_wal_size=64MB -c jit=off
trap 'docker rm -fv "$db"' EXIT
for i in {1..30}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d sechura_test; then break; fi
  sleep 1
done
port=$(docker port "$db" 5432/tcp | cut -d: -f2)
export TEST_DATABASE_URL="postgres://postgres:$password@127.0.0.1:$port/sechura_test"
export SECHURA_TEST_ROLE_PASSWORD="$password"
for pass in 1 2; do
  DATABASE_URL="$TEST_DATABASE_URL" WL_OWNER_PASSWORD="$password" WL_APP_PASSWORD="$password" WL_PORTAL_PASSWORD="$password" npm run db:migrate
done
read -r SECHURA_TEST_IMAP_PORT SECHURA_TEST_SMTP_PORT < <(python3 - <<'PY'
import socket
ports = [socket.socket(), socket.socket()]
for s in ports:
    s.bind(("127.0.0.1", 0))
print(*(s.getsockname()[1] for s in ports))
PY
)
export SECHURA_TEST_IMAP_PORT SECHURA_TEST_SMTP_PORT
npm run test:integration
