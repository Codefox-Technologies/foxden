/**
 * The one third-party image `foxden init` runs OUTSIDE a product's own compose
 * file, pinned by digest.
 * A tag is a mutable pointer somebody else controls: whoever moves it gets the
 * Basic-Auth password piped into `docker run … caddy hash-password` and a
 * root-privileged container on 80/443. `products/arctic/docker-compose.yml`
 * pins the same digest; keeping it here once stops the two drifting and lets
 * check 3 of scripts/security-check.sh hold every `docker run`/`image:` to it.
 * Bumping it: change the digest here and in the Recall compose together.
 */
export const CADDY_IMAGE = "caddy@sha256:eb4d35b7452d1ab6171fbdbe8d9275b2301dad6dad92115d91e19fb9b24d510f";
