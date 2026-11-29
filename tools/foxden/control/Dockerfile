# The control service, as a container in Admin's stack.
#
# It carries the foxden binary built at the same commit as the console that talks to it, so the two can never
# drift, and it is how the service is always on wherever Admin runs: no step for an operator, no binary to put on
# the box. The binary is compiled by the workflow (.github/actions/build-control), as the release is, because the
# build reads the products' own compose files; this image only wraps it. It runs on the host, in the host's
# namespaces (entrypoint.sh), so nothing but a shell and a copy has to work inside the container.
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.revision=$GIT_SHA
COPY dist/foxden /opt/foxden/foxden
COPY entrypoint.sh /entrypoint.sh
RUN chmod 0755 /opt/foxden/foxden /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
