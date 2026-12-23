# syntax=docker/dockerfile:1
#
# The suite's one Postgres image: the pinned postgres:19-alpine (IMAGE_BASE_DIGEST in
# scripts/check-postgres-pin.sh), with pgvector added. Nothing else changes: the same server binary, the same
# musl libc and the same collations, so a data directory made by the plain image starts here untouched and every
# text index sorts as it did. (pgvector's own image is Debian: glibc collations sort text differently, which would
# quietly corrupt every existing text index after a switch. This image exists so no stack ever makes that switch.)
#
# pgvector is built from its release tarball, checked against the SHA-256 below, for any CPU of the architecture
# (OPTFLAGS="", never -march=native) and without LLVM bitcode (with_llvm=no: no clang needed, and JIT inlining of
# pgvector's functions is not worth a compiler in the build). Only its installed files reach the image.
#
# Built and published by .github/workflows/postgres-image.yml (.github/actions/build-postgres). Re-pinning the base
# is one edit here and the same edit in check-postgres-pin.sh, which fails until they agree; a new pgvector is the two
# ARGs below and the tag in .github/actions/build-postgres.

# postgres:19-alpine, 19.0 (alpine 3.25): the digest check-postgres-pin.sh holds every stack to.
FROM postgres@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8 AS build
# pgvector 1.0.0 (8 Dec 2026, commit 5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc).
ARG PGVECTOR_VERSION=1.0.0
ARG PGVECTOR_SHA256=4c51677b5620bce4544f06b34e354805ce05662be58927ae6119ce54c4d15952
ADD --checksum=sha256:${PGVECTOR_SHA256} https://github.com/pgvector/pgvector/archive/refs/tags/v${PGVECTOR_VERSION}.tar.gz /tmp/pgvector.tar.gz
RUN set -eux; \
    apk add --no-cache build-base; \
    mkdir /tmp/pgvector; \
    tar -xzf /tmp/pgvector.tar.gz -C /tmp/pgvector --strip-components=1; \
    make -C /tmp/pgvector OPTFLAGS="" with_llvm=no; \
    make -C /tmp/pgvector OPTFLAGS="" with_llvm=no DESTDIR=/out install

FROM postgres@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8
COPY --from=build /out/ /
LABEL org.opencontainers.image.title="codefox-postgres" \
      org.opencontainers.image.description="postgres:19-alpine (19.0) with pgvector 1.0.0" \
      org.opencontainers.image.source="https://github.com/codefox-technologies/foxden"
