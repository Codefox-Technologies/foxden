import { fileURLToPath } from "node:url";
import { baseSecurityHeaders } from "./packages/shared/src/http/security-headers.mjs";
import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";

// See products/admin/apps/auth/next.config.mjs: the same platform-vs-standalone
// dance. The root is pinned to the platform repo only when packages/shared is the
// monorepo symlink; Docker builds materialize it and keep the default root.
//
// next-auth is an OPTIONAL PEER dependency of @codefox/shared, which means
// "resolve to the host app's copy". Nothing does that for us: no root
// workspace, independent installs, so no hoisting and no dedupe. Unmapped,
// resolution from packages/shared/src finds the copy installed for that
// package's own tests and bundles a second next-auth resolving a different
// `next`. The tsconfig paths entry covers the typechecker and
// vitest.config.ts covers tests; this covers the bundle. Same rule for the
// hasher behind @codefox/shared/auth/password.
const sym = nextSymlinkConfig({
  dir: fileURLToPath(new URL(".", import.meta.url)),
  pins: ["next-auth", "@node-rs/argon2"],
});

// Served under a path of a shared origin (the playground: https://playground.codefox.ai/meet) only when the build
// sets NEXT_PUBLIC_BASE_PATH. Unset, there is no `basePath` key at all and nothing changes. Normalized as
// packages/shared/src/http/base-path.ts does (that file is .ts, which this .mjs cannot import); the client and
// server code read the same variable through it. Next applies the base to the `headers()` sources below itself.
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").trim().replace(/\/+$/, "");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // AGENTS.md is hand-written here (see root AGENTS.md); Next's generated agent
  // rules would fight it, so keep them off, as Cape, Pampas and Library do.
  agentRules: false,
  // No `X-Powered-By: Next.js` on any response, as every other product.
  poweredByHeader: false,
  ...(basePath ? { basePath } : {}),
  // The image build skips `next build`'s own type check (SKIP_BUILD_TYPECHECK=1,
  // set by the deploy's build-push): verify type-checked this code, and the
  // deploy's `verified` job holds the rollout until it has.
  // Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  // Self-hosted production build: emit a standalone server (.next/standalone)
  // with a minimal traced node_modules, so the Docker image stays small and
  // doesn't need the full dependency tree at runtime.
  output: "standalone",
  // Arctic has no ESLint setup; keep `next build` from looking for one.
  eslint: {
    ignoreDuringBuilds: true,
  },
  ...(sym.root ? { outputFileTracingRoot: sym.root } : {}),
  // The baseline (packages/shared/src/http/security-headers.mjs) everywhere. The public share link (`/s/<token>`)
  // and its recording stream (`/api/s/<token>/recording`) are the one place a third party may plausibly embed a
  // page, and nothing here has ever said whether they do, so they keep today's behaviour (no framing header).
  // The noVNC viewer the connect page frames is served by the edge proxy, not by Next, and is unaffected.
  async headers() {
    return [
      // The app's own pages record audio in the browser (Import recordings, Record); the public share pages never do.
      { source: "/((?!s/|api/s/).*)", headers: baseSecurityHeaders({ framing: "deny", permissions: { microphone: true } }) },
      { source: "/((?:s/|api/s/).*)", headers: baseSecurityHeaders({ framing: "leave" }) },
    ];
  },
  // The aliases hold under Docker too: there they name the app's own copy, where it resolves anyway.
  turbopack: { ...sym.turbopack, resolveAlias: sym.resolveAlias },
};

export default nextConfig;
