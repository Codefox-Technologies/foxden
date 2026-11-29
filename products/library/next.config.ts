import type { NextConfig } from "next";
import { baseSecurityHeaders } from "./packages/shared/src/http/security-headers.mjs";
import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";

// In this monorepo `packages/shared` is a SYMLINK out of this app's directory.
// Turbopack refuses to compile through an alias that escapes its inferred
// root, so the shared helper pins the root to the repo. In Docker (context
// materialized with symlinks dereferenced) the directory is real and the
// default root holds.
//
// Same symlink, second consequence: with the root pinned to the repo,
// `packages/shared`'s peer imports resolve from the REAL directory, whose
// ancestors hold no node_modules, so `import { z } from "zod/v3"` inside
// shared/contracts fails to resolve and every page behind requirePageUser
// dies on a build error. Each pin below points a peer at the copy this app
// installs, the one it would have found had the package not been a symlink.
// The list is what this app reaches (see `SYMLINK_PEER_PINS` for every peer).

const sym = nextSymlinkConfig({
  pins: ["zod", "zod/*", "jose", "drizzle-orm", "@node-rs/argon2"],
});

const config: NextConfig = {
  // The image build skips `next build`'s own type check (SKIP_BUILD_TYPECHECK=1,
  // set by the deploy's build-push): verify type-checked this code, and the
  // deploy's `verified` job holds the rollout until it has.
  // Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  ...(sym.linked ? { turbopack: sym.turbopack } : {}),
  // file-type reads a file through a dynamic import Turbopack cannot follow (lib/files/blobs.ts's sniff),
  // so it is loaded from node_modules at run time instead of bundled. yjs too: bundled, each route's server
  // chunk carried a copy of its own, and the second to load warned "Yjs was already imported" (its
  // constructor checks fail across copies). Loaded from node_modules, the process holds one.
  serverExternalPackages: ["file-type", "yjs"],
  reactStrictMode: true,
  // A room's home is `/r/<t>/` (the old data room's grammar), which Next's own rule would
  // redirect to `/r/<t>`. Off here, and kept for every path outside `/r/` by the proxy (lib/outside/host.ts).
  skipTrailingSlashRedirect: true,
  poweredByHeader: false,
  // Nothing here uses next/image; its optimiser stays off rather than fetching
  // and decoding images for anyone who asks.
  images: { unoptimized: true },
  // This repo carries its own AGENTS.md/CLAUDE.md governance (root AGENTS.md);
  // Next's auto-generated per-product copies fight that, so keep them off.
  agentRules: false,
  // No other site frames a page, a route or a file of this origin (clickjacking): X-Frame-Options
  // everywhere, and CSP's frame-ancestors on everything but /api. A header here REPLACES one a route
  // sends, and a file's own CSP (lib/files/serve.ts: default-src 'none'; sandbox) must survive, so
  // routes keep theirs and X-Frame-Options covers them.
  //
  // An artifact's frame and media (`/_f/`, `/_m/`, and `/r/_f/`, `/r/_m/` for rooms; lib/artifacts/) are
  // the one thing framed, and they loosen nothing else: each sends its own policy (csp.ts), whose
  // frame-ancestors names only this origin and the rooms', and whose sandbox makes the frame an opaque
  // origin with no cookies. Both rules here would replace that policy, so they skip those four paths.
  //
  // The rest of the baseline (HSTS, nosniff, referrer, permissions: packages/shared/src/http/security-headers.mjs) goes
  // on every path that does not send its own policy: the four artifact paths own theirs (csp.ts sets all of them), and
  // a room's `/preview` redirect sends `Referrer-Policy: no-referrer` itself, which a default here would replace.
  // `/r/**` is where the referrer stays off, because its URLs carry the token.
  async headers() {
    return [
      { source: "/((?!_f/|_m/|r/_f/|r/_m/).*)", headers: [{ key: "X-Frame-Options", value: "DENY" }] },
      { source: "/((?!api/|_f/|_m/|r/_f/|r/_m/).*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
      { source: "/((?!_f/|_m/|r/|rooms/[^/]+/preview).*)", headers: baseSecurityHeaders({ framing: "leave" }) },
      // Everything an outsider opens carries its token in its path: never indexed, never sending a referrer.
      {
        source: "/r/((?!_f/|_m/).*)",
        headers: [...baseSecurityHeaders({ framing: "leave", referrer: "no-referrer" }), { key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};
export default config;
