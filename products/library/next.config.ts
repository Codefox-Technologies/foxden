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
  // The image runs Next's standalone server (Dockerfile; packages/shared/src/build/runtime-image.mjs).
  output: "standalone",
  // Only the image build sets it: the deploy's `verified` job has already type-checked this code.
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
  // A header here REPLACES one a route sends, and a file's own CSP must survive, so frame-ancestors is not
  // set on /api and X-Frame-Options covers it. The artifact paths (`/_f/`, `/_m/`, `/r/_f/`, `/r/_m/`) send
  // their own policy (csp.ts), so every rule here skips them. A room's `/preview` sends its own
  // Referrer-Policy. `/r/**` sends no referrer, because its URLs carry the token.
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
  // Where the job of each address that is gone is done now, so a link kept in a page, a mail or a notification still
  // arrives. Every one is a page a signed-in person opened; nothing an outsider holds (/r/**) is here.
  async redirects() {
    const to = (source: string, destination: string) => ({ source, destination, permanent: false });
    return [
      to("/inbox", "/"),
      to("/changes", "/"),
      to("/graph", "/"),
      to("/clients", "/spaces"),
      { ...to("/spaces", "/trash"), has: [{ type: "query" as const, key: "view", value: "deleted" }] },
      to("/spaces/:key", "/spaces?type=:key"),
      to("/s/:slug/trash", "/trash?space=:slug"),
      to("/s/:slug/contents", "/s/:slug"),
      to("/s/:slug/briefing", "/rooms?space=:slug"),
      to("/s/:slug/settings/:part", "/s/:slug/settings"),
      to("/p/:id/proposals", "/p/:id"),
      to("/rooms/:id/gate", "/rooms/:id?panel=activity"),
      to("/settings/brain", "/settings/ai"),
      to("/settings/search", "/settings/ai"),
      to("/settings/brand", "/settings/organisation"),
      to("/settings/email", "/settings/notifications"),
      to("/settings/setup", "/settings/organisation"),
      to("/settings/ai-sessions", "/settings"),
      to("/settings/templates", "/settings/space-types"),
      to("/settings/space-types/:key", "/settings/space-types"),
      to("/settings/room-types", "/rooms"),
    ];
  },
};
export default config;
