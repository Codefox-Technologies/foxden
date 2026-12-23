import type { NextConfig } from "next";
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

// Addresses that moved: each leads to the page that does its job now, for bookmarks and old links. The query goes along.
const MOVED: [from: string, to: string][] = [
  ["/dialer", "/console"],
  ["/contacts/:id", "/contacts?contact=:id"],
  ["/lead/label", "/lead"],
  ["/reports/sound", "/reports"],
  ["/admin/numbers", "/admin"],
  ["/admin/transfers", "/admin"],
  ["/admin/queue", "/admin/hours"],
  ["/admin/lists", "/outreach"],
  ["/admin/campaigns", "/outreach"],
  ["/admin/do-not-call", "/admin/calling?tab=do-not-call"],
  ["/admin/outcome-sets", "/admin/calling?tab=outcomes"],
  ["/admin/ai", "/admin/recording"],
  ["/admin/fennec", "/admin/recording"],
];

const config: NextConfig = {
  // The image build skips this type check because the deploy's `verified` job holds the rollout until the code is
  // type-checked. Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  ...(sym.linked ? { turbopack: sym.turbopack } : {}),
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  // This repo carries its own AGENTS.md, and Next's auto-generated copies fight it.
  agentRules: false,
  redirects: async () => MOVED.map(([source, destination]) => ({ source, destination, permanent: false })),
};
export default config;
