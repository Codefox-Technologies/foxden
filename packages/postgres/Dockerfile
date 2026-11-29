# syntax=docker/dockerfile:1
#
# The suite's one Postgres image: the pinned postgres:17-alpine every stack on 17 runs
# (scripts/check-postgres-pin.sh), with pgvector added. Nothing else changes: the same server binary, the same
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

# postgres:17-alpine, 17.11 (alpine 3.24): the digest check-postgres-pin.sh holds every stack to.
FROM postgres@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b AS build
# pgvector 0.8.7 (1 Oct 2026, commit f37c13f68b57d2c3472b2214fbcff699d6d34876).
ARG PGVECTOR_VERSION=0.8.7
ARG PGVECTOR_SHA256=cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85
ADD --checksum=sha256:${PGVECTOR_SHA256} https://github.com/pgvector/pgvector/archive/refs/tags/v${PGVECTOR_VERSION}.tar.gz /tmp/pgvector.tar.gz
RUN set -eux; \
    apk add --no-cache build-base; \
    mkdir /tmp/pgvector; \
    tar -xzf /tmp/pgvector.tar.gz -C /tmp/pgvector --strip-components=1; \
    make -C /tmp/pgvector OPTFLAGS="" with_llvm=no; \
    make -C /tmp/pgvector OPTFLAGS="" with_llvm=no DESTDIR=/out install

FROM postgres@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b
COPY --from=build /out/ /
LABEL org.opencontainers.image.title="codefox-postgres" \
      org.opencontainers.image.description="postgres:17-alpine (17.11) with pgvector 0.8.7" \
      org.opencontainers.image.source="https://github.com/codefox-technologies/foxden"
