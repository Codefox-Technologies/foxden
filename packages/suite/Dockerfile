# The suite image (codefox-suite): Admin, Fennec, Corsac, Pampas, Culpeo, Cape and Library in one container, each
# product's own published image laid side by side on the suite's one Node base and run by supervisor.mjs.
#
# Nothing is rebuilt. Each product's runtime tree is copied out of the image its own deploy built and verified (the
# *_IMAGE arguments, a tag or a digest), so the suite image runs the same bytes a product's own container ran:
#   Fennec   /app        (its code writes uploads to /app/uploads in production)
#   Admin    /repo       (its standalone server's own root)
#   the rest /srv/<product>, with the build root Next recorded moved there (build.mjs relocate)
# Every product's image is on this same base (scripts/check-product-images.sh holds them to the pin), so its native
# modules load here; `build.mjs check` refuses the build if one is not, before anything ships.
#
# The Rust document reader is the one thing built here (the `reader` stage). It has no image of its own: the
# products read documents through it (`packages/shared/src/files/read-document.ts`), so
# its crate, `packages/doc-reader-rs`, comes in as a second build context (`doc-reader`) and is built static for
# the base below.
#
# Each product runs as a user of its own (fixed uids, so a volume keeps its owner across builds), and reads only
# its own data directory under /data/<product> and its own env file (supervisor.mjs).
#
#   docker build -f packages/suite/Dockerfile packages/suite \
#     --build-context doc-reader=packages/doc-reader-rs \
#     --build-arg FENNEC_IMAGE=ghcr.io/codefox-technologies/foxden-suite/codefox-crm@sha256:... (one per product)

ARG REGISTRY=ghcr.io/codefox-technologies/foxden-suite
ARG ADMIN_IMAGE=${REGISTRY}/codefox-auth:latest
ARG FENNEC_IMAGE=${REGISTRY}/codefox-crm:latest
ARG CORSAC_IMAGE=${REGISTRY}/codefox-corsac:latest
ARG PAMPAS_IMAGE=${REGISTRY}/codefox-pampas:latest
ARG CULPEO_IMAGE=${REGISTRY}/codefox-culpeo:latest
ARG CAPE_IMAGE=${REGISTRY}/codefox-cape:latest
ARG LIBRARY_IMAGE=${REGISTRY}/codefox-library:latest
# The suite's one Node pin (scripts/check-product-images.sh SUITE_NODE): every product image above is built on it.
ARG NODE_IMAGE=node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
# Rust's own Alpine image builds the document reader: musl, the base's libc, so the binary is static. Pinned to its
# digest like the Node base, so the toolchain moves only when this line does (18 Dec 2026: Rust 1.100.1).
ARG RUST_IMAGE=rust:1-alpine@sha256:68c96a48cf7f805dc474b7f73379b03b79753d9894bf35d2fbdfa5c59b06e8b0
# What the products are laid on: the stage below, or a named build context (see `suite`).
ARG SUITE_ROOT=root

# ---- the suite's own runtime, which every product's is compared with ----
FROM ${NODE_IMAGE} AS runtime
COPY build.mjs /tmp/suite-build.mjs
RUN node /tmp/suite-build.mjs runtime /tmp/suite-runtime.json

# ---- each product's image, read: the environment it declares, the runtime its modules were built for (refused here
# when it is not the suite's), its migrations' fingerprint (box/roll.sh), and its build root moved to where it will live.
# All of it happens in the product's own stage, so a product whose image did not change is not even downloaded ----
FROM ${ADMIN_IMAGE} AS admin
USER root
COPY --from=runtime /tmp/suite-build.mjs /tmp/suite-runtime.json /tmp/
RUN node /tmp/suite-build.mjs capture /tmp/suite-image /repo \
 && node /tmp/suite-build.mjs check /tmp/suite-runtime.json /tmp/suite-image

FROM ${FENNEC_IMAGE} AS fennec
USER root
COPY --from=runtime /tmp/suite-build.mjs /tmp/suite-runtime.json /tmp/
RUN node /tmp/suite-build.mjs capture /tmp/suite-image /app \
 && node /tmp/suite-build.mjs check /tmp/suite-runtime.json /tmp/suite-image

FROM ${CORSAC_IMAGE} AS corsac
USER root
COPY --from=runtime /tmp/suite-build.mjs /tmp/suite-runtime.json /tmp/
RUN node /tmp/suite-build.mjs capture /tmp/suite-image /app \
 && node /tmp/suite-build.mjs check /tmp/suite-runtime.json /tmp/suite-image \
 && node /tmp/suite-build.mjs relocate /app /srv/corsac

FROM ${PAMPAS_IMAGE} AS pampas
USER root
COPY --from=runtime /tmp/suite-build.mjs /tmp/suite-runtime.json /tmp/
RUN node /tmp/suite-build.mjs capture /tmp/suite-image /app \
 && node /tmp/suite-build.mjs check /tmp/suite-runtime.json /tmp/suite-image \
 && node /tmp/suite-build.mjs relocate /app /srv/pampas

FROM ${CULPEO_IMAGE} AS culpeo
USER root
COPY --from=runtime /tmp/suite-build.mjs /tmp/suite-runtime.json /tmp/
RUN node /tmp/suite-build.mjs capture /tmp/suite-image /app \
 && node /tmp/suite-build.mjs check /tmp/suite-runtime.json /tmp/suite-image \
 && node /tmp/suite-build.mjs relocate /app /srv/culpeo

FROM ${CAPE_IMAGE} AS cape
USER root
COPY --from=runtime /tmp/suite-build.mjs /tmp/suite-runtime.json /tmp/
RUN node /tmp/suite-build.mjs capture /tmp/suite-image /app \
 && node /tmp/suite-build.mjs check /tmp/suite-runtime.json /tmp/suite-image \
 && node /tmp/suite-build.mjs relocate /app /srv/cape

FROM ${LIBRARY_IMAGE} AS library
USER root
COPY --from=runtime /tmp/suite-build.mjs /tmp/suite-runtime.json /tmp/
RUN node /tmp/suite-build.mjs capture /tmp/suite-image /app \
 && node /tmp/suite-build.mjs check /tmp/suite-runtime.json /tmp/suite-image \
 && node /tmp/suite-build.mjs relocate /app /srv/library

# ---- the Rust document reader, built from its crate (the `doc-reader` build context, packages/doc-reader-rs) ----
# Built as scripts/check.sh builds it (packages/doc-reader-rs): static, for x86_64 Linux, from the lockfile.
# Linux/amd64 only, like the suite image. The stage is `reader` and the context `doc-reader`: a copy names either,
# the context first, so they are never called the same.
FROM ${RUST_IMAGE} AS reader
WORKDIR /crate
COPY --from=doc-reader Cargo.toml Cargo.lock ./
COPY --from=doc-reader src ./src
RUN cargo build --release --locked --target x86_64-unknown-linux-musl

# ---- everything under the products: the base, its packages, the reader, the users and the data directories ----
FROM ${NODE_IMAGE} AS root

# Library's mirrors clone and push over git and ssh (its image's own apk line); nothing else is added to the base.
RUN apk add --no-cache git openssh-client

# The document reader, where read-document.ts looks for it by default. Root's file, so no product can replace it;
# every product's user can run it.
COPY --from=reader /crate/target/x86_64-unknown-linux-musl/release/foxden-doc-reader /usr/local/bin/foxden-doc-reader
# It answers in this image, as a product calls it (a job with text only, under the ceilings read-document.ts gives):
# a binary that will not start here, or answers anything else, stops the build.
RUN echo '{"text":"Hello","maxInputBytes":10485760,"maxChars":100000,"keepFileText":true}' \
    | /usr/local/bin/foxden-doc-reader --max-memory-mb 512 --max-cpu-seconds 60 | grep -q '"text":"Hello"'

# One user per product. Cape (10420), Culpeo (10430) and Library (10480) keep the uids their images already use, so
# their volumes keep their owner; the others had none fixed (`adduser -S`) and get theirs here.
RUN set -e; \
    for pair in admin:10401 fennec:10410 cape:10420 culpeo:10430 corsac:10440 pampas:10450 library:10480; do \
      name=${pair%%:*}; id=${pair##*:}; \
      addgroup -S -g "$id" "$name" && adduser -S -D -H -u "$id" -G "$name" -h "/home/$name" -s /sbin/nologin "$name"; \
      mkdir -p "/home/$name" && chown "$name:$name" "/home/$name"; \
    done

RUN set -e; \
    mkdir -p /data/admin /data/corsac /data/pampas /data/culpeo /data/cape /data/library/files /data/library/mirrors \
      /app/uploads /run/cape /run/foxden-suite /etc/foxden-suite/env; \
    touch /data/cape/.cape-volume; \
    for p in admin corsac pampas culpeo cape library; do chown -R "$p:$p" "/data/$p"; done; \
    chown fennec:fennec /app/uploads; chown cape:cape /run/cape; \
    mkdir -p /run/foxden-admin/run; chown root:admin /run/foxden-admin; chmod 0750 /run/foxden-admin; \
    ln -s /run/foxden-admin/run /run/foxden
WORKDIR /

# ---- the suite ----
# SUITE_ROOT is the stage (or named build context) the products are laid on: an image that adds programs of its own puts
# their packages under the products, never over them.
FROM ${SUITE_ROOT} AS suite

# From here on, only `COPY --link`: each is a layer of its own that depends on nothing before it, so a build in which one
# product changed makes that product's layers and takes every other one from the layer cache by name, without
# downloading or uploading it. One RUN, WORKDIR or COPY without --link below this line would download the whole image
# again (270 to 515 s a build until 22 Dec 2026). tests/image-layers.test.mjs holds this.
#
# --link cannot look a user up by name, so the owners are the uids `root` made.
COPY --link --from=admin   --chown=10401:10401 /repo /repo
COPY --link --from=fennec  --chown=10410:10410 /app /app
COPY --link --from=corsac  --chown=10440:10440 /app /srv/corsac
COPY --link --from=pampas  --chown=10450:10450 /app /srv/pampas
COPY --link --from=culpeo  --chown=10430:10430 /app /srv/culpeo
COPY --link --from=cape    --chown=10420:10420 /app /srv/cape
COPY --link --from=library --chown=10480:10480 /app /srv/library
# A --link layer makes its own parent directory, with the owner it gives the files: /srv is root's again, or the last
# product above could rename the others' trees.
COPY --link --from=runtime --chown=0:0 /srv /srv

COPY --link --from=admin   /tmp/suite-image /opt/foxden-suite/images/admin
COPY --link --from=fennec  /tmp/suite-image /opt/foxden-suite/images/fennec
COPY --link --from=corsac  /tmp/suite-image /opt/foxden-suite/images/corsac
COPY --link --from=pampas  /tmp/suite-image /opt/foxden-suite/images/pampas
COPY --link --from=culpeo  /tmp/suite-image /opt/foxden-suite/images/culpeo
COPY --link --from=cape    /tmp/suite-image /opt/foxden-suite/images/cape
COPY --link --from=library /tmp/suite-image /opt/foxden-suite/images/library

COPY --link LICENSE NOTICE build.mjs supervisor.mjs healthcheck.mjs loopback-fetch.mjs held-port.mjs programs.json /opt/foxden-suite/
COPY --link programs.json /etc/foxden-suite/programs.json

ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA

# /run/foxden, where the box's control socket is mounted, leads into a directory only Admin's user may enter: the
# socket's file is open to every user (tools/foxden/src/commands/console.ts), and the other products have no business
# with a service that changes the server. Docker mounts through the link, so no box's compose file changes.
# /data/cape/.cape-volume is Cape's own sentinel (its image's /data carries it): a fresh volume mounted there copies
# it, and Cape's engine refuses to record onto a mountpoint without it.
# The supervisor starts as root only to read each product's env file and hand each its data directory; every
# product's process runs as that product's user.
# The label is how the operator CLI finds this container on a box, whatever the compose project calls it.
LABEL ai.codefox.suite="1"
EXPOSE 3010 3020 3024 3100 3400 3410 3430 3480 3481
# Asked every 2 s while it starts (Docker 25 and later), so a roll sees the moment every program answers.
HEALTHCHECK --interval=15s --timeout=5s --start-period=120s --start-interval=2s --retries=5 CMD ["node", "/opt/foxden-suite/healthcheck.mjs"]
ENTRYPOINT ["node", "/opt/foxden-suite/supervisor.mjs"]
CMD ["/etc/foxden-suite/programs.json"]
