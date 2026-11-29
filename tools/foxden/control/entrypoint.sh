#!/bin/sh
# The control service's container: what puts Admin's hands on the server.
#
# The service has to run foxden's own commands on the host (docker compose, each product's .env, the backup
# scripts), so this container does not try to be the host: it copies its foxden binary onto the host and starts it
# in the host's namespaces. The container is only the binary's ride and its switch: stop the container and the
# service stops with it.
#
# The key Admin signs with is derived from Admin's own APP_SECRET, on both sides, so there is no key to copy, no
# step to run and nothing to keep in step: sha256 of the secret, a newline and a label. Admin's app does the same
# sum (products/admin/apps/auth/src/modules/server-control/client.ts), and a test there holds the two to one vector.
#
# FOXDEN_CONTROL=off in Admin's .env turns the service off: the key and the socket are removed and this container
# idles, so Admin's pages go back to showing what is set without changing it.
set -eu

HOST=/proc/1/root
BIN_DIR=/usr/local/lib/foxden-control
KEY="$HOST/etc/foxden/control.key"
SOCKET="$HOST/run/foxden/control.sock"

if [ "${FOXDEN_CONTROL:-on}" = "off" ]; then
  rm -f "$KEY" "$SOCKET"
  echo "control: switched off (FOXDEN_CONTROL=off); idling"
  exec sleep infinity
fi

if [ -z "${APP_SECRET:-}" ]; then
  echo "control: APP_SECRET is not set, so there is nothing to derive Admin's key from" >&2
  exit 1
fi

# The binary, where the host can run it. Its name stays foxden: the service starts its own commands by that path.
[ -d "$HOST$BIN_DIR" ] || mkdir -p -m 0755 "$HOST$BIN_DIR"
cp /opt/foxden/foxden "$HOST$BIN_DIR/foxden.new"
chmod 0755 "$HOST$BIN_DIR/foxden.new"
mv -f "$HOST$BIN_DIR/foxden.new" "$HOST$BIN_DIR/foxden"

# The key: root only, written whole and then moved into place, so the service never reads half of it. printf is the
# shell's own, so the secret is in no command line.
[ -d "$HOST/etc/foxden" ] || mkdir -p -m 0700 "$HOST/etc/foxden"
umask 077
printf '%s\nfoxden-control-v1' "$APP_SECRET" | sha256sum | cut -d' ' -f1 > "$KEY.new"
mv -f "$KEY.new" "$KEY"
umask 022
[ -d "$HOST/run/foxden" ] || mkdir -p -m 0755 "$HOST/run/foxden"

# In the host's mount, hostname, IPC and network namespaces, with a clean environment: the service does not inherit
# Admin's secret, and its children see the host exactly as a person at its shell does.
exec env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
  nsenter -t 1 -m -u -i -n -- "$BIN_DIR/foxden" console serve
