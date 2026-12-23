import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { hintChunks } from "./lib/build/compile-hints";
import { OLD_ADDRESSES } from "./lib/build/old-addresses";
import { surfaceHeaders } from "./lib/security-headers";

// `packages/shared` is a symlink out of this app; Turbopack must be rooted at
// the repo to compile through it, and the shared package's peer imports must
// resolve to this app's copies (the Pampas chassis, same reasons).
// A worktree whose node_modules are symlinks to a shared install outside the
// repo (Sechura's parallel lanes, to save disk) is rooted at the common
// ancestor of both, or Turbopack refuses each link as "out of the filesystem
// root". Without such links the root is the repo, as before.
const commonAncestor = (a: string, b: string): string => {
  const x = a.split(path.sep), y = b.split(path.sep);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return x.slice(0, i).join(path.sep) || path.sep;
};
const platformRoot = (() => {
  try {
    if (!lstatSync(path.join(process.cwd(), "packages/shared")).isSymbolicLink()) return undefined;
  } catch { return undefined; }
  let root = path.resolve(process.cwd(), "../..");
  for (const modules of ["node_modules", "packages/shared/node_modules"]) {
    const p = path.join(process.cwd(), modules);
    try { if (lstatSync(p).isSymbolicLink()) root = commonAncestor(root, realpathSync(p)); } catch {}
  }
  return root;
})();

const config: NextConfig = {
  ...(platformRoot
    ? { turbopack: { root: platformRoot, resolveAlias: { zod: "./node_modules/zod", "drizzle-orm": "./node_modules/drizzle-orm", nanoid: "./node_modules/nanoid", "@node-rs/argon2": "./node_modules/@node-rs/argon2" } } }
    : {}),
  // Only the container image's build emits the standalone server (the Dockerfile sets SECHURA_STANDALONE=1).
  ...(process.env.SECHURA_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  reactStrictMode: true,
  // V8's compile hint lets the browser compile a chunk off the main thread while it streams
  // (lib/build/compile-hints.ts). After the compile, before pages are built.
  compiler: { runAfterProductionCompile: async ({ distDir }) => { await hintChunks(distDir); } },
  // Nothing here uses next/image, so the unauthenticated optimizer at /_next/image answers 404 instead of
  // fetching and decoding images for anyone (SSRF, and code execution through SVG).
  images: { unoptimized: true },
  poweredByHeader: false,
  redirects: async () => OLD_ADDRESSES,
  agentRules: false,
  // No page of the app may be framed (clickjacking). Public links (/p/…) and public forms (/f/…) are left to
  // proxy.ts, because two CSP headers would intersect and break embeds.
  async headers() {
    return [{
      source: "/((?!p/|f/|portal(?:/|$)|approve/).*)",
      headers: surfaceHeaders(false),
    }, {
      // These two file routes are outside the proxy's matcher (the proxy cuts a body at 10 MB), so the headers the
      // proxy gives every other portal path come from here. Their answers carry their own no-store
      // (app/(portal)/portal/_ui/routes.ts).
      source: "/portal/r/:record/:route(comment|upload)",
      headers: surfaceHeaders(true),
    }];
  },
};
export default config;
