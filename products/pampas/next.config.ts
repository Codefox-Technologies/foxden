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
  pins: ["zod", "zod/*", "jose", "drizzle-orm", "@node-rs/argon2", "file-type", "yaml"],
});

// Pages that became part of another one: a bookmark, and a link in a mail already sent, still land where the job is done.
const MOVED: [from: string, to: string][] = [
  ["/", "/forms"],
  ["/activity", "/settings#activity"],
  ["/forms/:id/logic", "/forms/:id/build?view=logic"],
  ["/forms/:id/versions", "/forms/:id/build?history=1"],
  ["/forms/:id/summary", "/forms/:id/responses?view=summary"],
];

const config: NextConfig = {
  // The image build skips this check (SKIP_BUILD_TYPECHECK=1): the deploy's `verified` job has type-checked the code.
  // Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  ...(sym.linked ? { turbopack: sym.turbopack } : {}),
  // The image's runner copies the standalone server and a traced node_modules, not the install.
  output: "standalone",
  reactStrictMode: true,
  transpilePackages: ["@codefoxai/pampas-core", "@codefoxai/pampas-react"],
  poweredByHeader: false,
  // This repo carries its own AGENTS.md/CLAUDE.md governance (see root AGENTS.md); Next's
  // auto-generated per-product copies fight that, so keep them off.
  agentRules: false,
  redirects: async () => MOVED.map(([source, destination]) => ({ source, destination, permanent: false })),
};
export default config;
