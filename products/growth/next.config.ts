import type { NextConfig } from "next";
import { baseSecurityHeaders } from "./packages/shared/src/http/security-headers.mjs";
import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";
import { PUBLIC_PATHS } from "./lib/public/paths";
import { REACH_REDIRECTS } from "./lib/redirects/reach";
import { RESULTS_REDIRECTS } from "./lib/redirects/results";
import { SETUP_REDIRECTS } from "./lib/redirects/setup";

// In this monorepo `packages/shared` is a SYMLINK out of this app's directory. Turbopack refuses to compile through
// an alias that escapes its inferred root, so the shared helper pins the root to the repo. In Docker (context
// materialized with symlinks dereferenced) the directory is real and the default root holds.
//
// Same symlink, second consequence: with the root pinned to the repo, `packages/shared`'s peer imports resolve from
// the REAL directory, whose ancestors hold no node_modules. Each pin points a peer at the copy this app installs. The
// list is what this app reaches (see `SYMLINK_PEER_PINS` for every peer): zod (the environment's fragments and the
// contracts), drizzle-orm (the shared stores), jose (sign-in's assertions), @node-rs/argon2 (passwords) and yaml (the
// files its content is read and written as).
const sym = nextSymlinkConfig({ pins: ["zod", "zod/*", "drizzle-orm", "jose", "@node-rs/argon2", "yaml"] });

const config: NextConfig = {
  // The image build skips `next build`'s own type check (SKIP_BUILD_TYPECHECK=1), since verify
  // type-checked this code. Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  ...(sym.linked ? { turbopack: sym.turbopack } : {}),
  // The image's runner copies the standalone server and a traced node_modules, not the install
  // (Dockerfile).
  output: "standalone",
  // The server counts a PDF's pages with pdfjs, from node_modules as it ships.
  serverExternalPackages: ["pdfjs-dist"],
  reactStrictMode: true,
  poweredByHeader: false,
  // Next's auto-generated agent files would fight the repository's own AGENTS.md.
  agentRules: false,
  // `forbidden()`: a member on a manager's settings page gets app/(app)/settings/forbidden.tsx.
  experimental: { authInterrupts: true },
  async redirects() {
    return [...REACH_REDIRECTS, ...RESULTS_REDIRECTS, ...SETUP_REDIRECTS].map(({ from, to }) => ({ source: from, destination: to, permanent: false }));
  },
  // A later rule's header wins, so each public address's own profile (lib/public/paths.ts) comes after the
  // suite's baseline. No referrer leaves an address that carries a token, and no search engine lists it.
  // An address with headers of its own (`/s`) is left out of the baseline and gets them from proxy.ts.
  async headers() {
    const reader = [...baseSecurityHeaders({ referrer: "no-referrer" }), { key: "X-Robots-Tag", value: "noindex, nofollow" }];
    const image = [{ key: "Content-Security-Policy", value: "sandbox; default-src 'none'; frame-ancestors 'none'" }];
    const own = [...new Set(PUBLIC_PATHS.filter((p) => p.headers === "own").map((p) => p.source.split("/")[1]!))];
    return [
      { source: `/:path((?!${own.map((first) => `${first}/`).join("|")}).*)`, headers: baseSecurityHeaders() },
      ...PUBLIC_PATHS.filter((p) => p.headers === "image").map((p) => ({ source: p.source, headers: image })),
      ...PUBLIC_PATHS.filter((p) => p.headers === "reader").map((p) => ({ source: p.source, headers: reader })),
    ];
  },
};
export default config;
