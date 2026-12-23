# Codefox suite: the updater (packages/updater).
#
# One image for every product: pull, snapshot, apply, health-gate, roll back
# on failure, on the box, triggered by a signed /apply from `foxden update`
# (and, on Arctic, from Settings -> Updates). One container serves every
# product on the box (box/compose.yml): each product's row and its own .env
# are read per request by app-run.sh, and config.sh resolves them. This is
# `docker:cli` + busybox httpd + POSIX sh rather than a second Node runtime
# or a poll-based file-drop protocol (both rejected) because this is the
# highest-privilege container in the stack (docker.sock mounted,
# root-equivalent), so every line of it has to be auditable end-to-end rather
# than routed through a runtime with its own dependency tree and CVE stream.
# Pinned by digest: this is the highest-privilege container in the stack
# (docker.sock mounted, root-equivalent), and a floating tag would let its
# base change under a stack that never rebuilt it.
FROM docker:cli@sha256:5e6baf67325a79f64ed3bed6863954d5e05d0f3d4e57cbdb14809346814bbfdb

# openssl: HMAC for the blinded auth compare and the /apply signature check
#   (POSIX sh has no timingSafeEqual — see handler.sh's why-comment).
# postgresql-client is NOT here: a Postgres snapshot runs pg_dump inside the
#   product's own database container (update.sh), so the dump is always made
#   by the server's own major version.
# sqlite: the pre-update snapshot (`.backup` + `PRAGMA integrity_check`),
#   the same tool deploy/backup.sh throws away a container to get; baked in
#   here because the updater runs this on every update, not once a night.
# curl: health-endpoint polling (the "version" the app reports).
# No bash: every script is POSIX sh on purpose (auditability, above),
#   and this is the root-equivalent container — nothing rides along "in
#   case". Re-add it the day a script actually needs it.
# busybox-extras: Alpine's default busybox usually ships the `httpd` applet
#   already (FEATURE_HTTPD_CGI on), but the applet split between busybox and
#   busybox-extras has moved before across Alpine releases. This guarantees
#   `httpd` is present rather than discovering its absence on a self-hosted
#   box at 2am; harmless if it turns out to be redundant on this base image.
RUN apk upgrade --no-cache \
    && apk add --no-cache openssl sqlite curl busybox-extras \
    && rm -f /usr/local/libexec/docker/cli-plugins/docker-buildx
# Updates pull prebuilt images. They never build images, so buildx is not shipped.

# Matches products/arctic/Dockerfile and bot-service/Dockerfile: CI passes
# --build-arg GIT_SHA=<sha> so the updater's own image is traceable back to
# the commit it was built from, even though nothing here reads it at
# runtime today.
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA

COPY LICENSE NOTICE /app/
COPY entrypoint.sh handler.sh update.sh journal.sh config.sh auto.sh box.sh app-run.sh fence.sh /app/
RUN chmod +x /app/entrypoint.sh /app/handler.sh /app/update.sh /app/journal.sh /app/config.sh /app/auto.sh /app/box.sh /app/app-run.sh /app/fence.sh

# No `ports:` mapping in compose — reachable only on the compose network,
# never published, not even on loopback. EXPOSE here is documentation, not
# a publish.
EXPOSE 9010
ENTRYPOINT ["/app/entrypoint.sh"]
