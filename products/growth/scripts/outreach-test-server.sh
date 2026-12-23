#!/usr/bin/env bash
# A local SMTP and IMAP test server for outreach's mail lanes (GreenMail, Apache-2.0), with a keystore this box
# generates so TLS verifies against it through NODE_EXTRA_CA_CERTS.
#   scripts/outreach-test-server.sh up     make the keystore, start the container (growth-b-outbound-mail-greenmail)
#   scripts/outreach-test-server.sh down   remove the container by name
#   scripts/outreach-test-server.sh env    print the exports the test reads
# The suite's own runner never starts it: lib/outbound/mail/smtp.int.test.ts skips itself with a notice unless
# GROWTH_TEST_MAIL_HOST is set, and this script's `env` output is what sets it.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME="growth-b-outbound-mail-greenmail"
STATE="${TMPDIR:-/tmp}/growth-outreach-mail"
mkdir -p "$STATE"
KEYSTORE="$STATE/greenmail.p12"
CERT="$STATE/greenmail.crt"
ENVFILE="$STATE/env.sh"
# The names the mailboxes connect to (the test's lookup stands in for DNS, and the operator-named private targets
# allow them); both must be in the certificate.
SMTP_HOST="smtp.greenmail.test"
IMAP_HOST="imap.greenmail.test"
PASSWORD="growth-test-mail-password-0123456789abcdef"
USER="jo@cold.example"

make_keystore() {
  if [ ! -f "$KEYSTORE" ]; then
    keytool -genkeypair -alias greenmail -keyalg RSA -keysize 2048 -validity 3650 \
      -dname "CN=${SMTP_HOST}" \
      -ext "SAN=dns:${SMTP_HOST},dns:${IMAP_HOST},dns:localhost,ip:127.0.0.1" \
      -keystore "$KEYSTORE" -storetype PKCS12 -storepass changeit -noprompt >/dev/null
  fi
  keytool -exportcert -rfc -alias greenmail -keystore "$KEYSTORE" -storetype PKCS12 -storepass changeit -file "$CERT" >/dev/null 2>&1
  cat >"$ENVFILE" <<EXPORTS
export GROWTH_TEST_MAIL_HOST="${SMTP_HOST}"
export GROWTH_TEST_MAIL_IMAP_HOST="${IMAP_HOST}"
export GROWTH_TEST_MAIL_TLS_PORT=3565
export GROWTH_TEST_MAIL_IMAPS_PORT=3593
export GROWTH_TEST_MAIL_STARTTLS_PORT=3525
export GROWTH_TEST_MAIL_IMAP_PORT=3526
export GROWTH_TEST_MAIL_USER="${USER}"
export GROWTH_TEST_MAIL_PASSWORD="${PASSWORD}"
export OUTREACH_MAIL_PRIVATE_TARGETS="${SMTP_HOST} ${IMAP_HOST}"
export NODE_EXTRA_CA_CERTS="${CERT}"
EXPORTS
}

case "${1:-}" in
  up)
    if ! docker image inspect greenmail/standalone:2.1.17 >/dev/null 2>&1; then docker pull greenmail/standalone:2.1.17 >/dev/null; fi
    make_keystore
    docker rm -f -v "$NAME" >/dev/null 2>&1 || true
    docker run -d --name "$NAME" \
      -p 127.0.0.1:3525:3025 -p 127.0.0.1:3526:3143 -p 127.0.0.1:3565:3465 -p 127.0.0.1:3593:3993 \
      -v "$KEYSTORE":/greenmail.p12:ro \
      -e GREENMAIL_OPTS="-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=${USER}:${PASSWORD} -Dgreenmail.tls.keystore.file=/greenmail.p12 -Dgreenmail.tls.keystore.password=changeit" \
      greenmail/standalone:2.1.17 >/dev/null
    for _ in $(seq 60); do
      if (exec 3<>/dev/tcp/127.0.0.1/3565) 2>/dev/null; then exec 3>&- 3<&-; echo "greenmail: SMTPS 3565, STARTTLS 3525, IMAPS 3593, IMAP 3526 (cert $CERT)"; exit 0; fi
      sleep 1
    done
    echo "greenmail did not open SMTPS" >&2
    docker logs "$NAME" | tail -20 >&2
    exit 1
    ;;
  down)
    docker rm -f -v "$NAME" >/dev/null 2>&1 || true
    echo "removed $NAME"
    ;;
  env)
    make_keystore
    cat "$ENVFILE"
    ;;
  *)
    echo "usage: scripts/outreach-test-server.sh up|down|env" >&2
    exit 2
    ;;
esac
