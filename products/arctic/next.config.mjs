import { fileURLToPath } from "node:url";
import { baseSecurityHeaders } from "./packages/shared/src/http/security-headers.mjs";
import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";

// The same as products/admin/apps/auth/next.config.mjs. The aliases are needed because next-auth is an
// optional peer of @codefox/shared and nothing is hoisted: unmapped, the bundle gets a second next-auth that
// resolves a different `next`. tsconfig's paths cover the type checker and vitest.config.ts the tests; this
// covers the bundle.
const sym = nextSymlinkConfig({
  dir: fileURLToPath(new URL(".", import.meta.url)),
  pins: ["next-auth", "@node-rs/argon2"],
});

// Normalized as packages/shared/src/http/base-path.ts does, which this .mjs cannot import. Unset, there is no
// `basePath` at all. Next applies it to the `headers()` sources below itself.
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").trim().replace(/\/+$/, "");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // AGENTS.md is written by hand here; Next's generated rules would fight it.
  agentRules: false,
  poweredByHeader: false,
  ...(basePath ? { basePath } : {}),
  // The image build sets SKIP_BUILD_TYPECHECK=1, because the deploy's `verified` job has type-checked the code.
  // Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  output: "standalone",
  eslint: {
    ignoreDuringBuilds: true,
  },
  ...(sym.root ? { outputFileTracingRoot: sym.root } : {}),
  // The public share link (`/s/<token>`) and its recording stream get no framing header, because a third party
  // may embed them. The live browser on the connect page is served by the edge proxy, not by Next.
  async headers() {
    return [
      // The app's own pages record audio in the browser; the public share pages never do.
      { source: "/((?!s/|api/s/).*)", headers: baseSecurityHeaders({ framing: "deny", permissions: { microphone: true } }) },
      { source: "/((?:s/|api/s/).*)", headers: baseSecurityHeaders({ framing: "leave" }) },
    ];
  },
  async redirects() {
    const moved = {
      "/secret": "/encrypted",
      "/connect": "/settings/notetaker",
      "/settings/account": "/settings/calendar",
      "/settings/email": "/settings/notifications",
      "/settings/workspace": "/settings/people",
      "/settings/sharing": "/settings/organization",
      "/settings/branding": "/settings/organization",
      "/settings/setup": "/onboarding",
      "/settings/install": "/settings/updates",
      "/settings/system": "/settings/updates",
    };
    return Object.entries(moved).map(([source, destination]) => ({ source, destination, permanent: true }));
  },
  // Under Docker too: there they name the app's own copy.
  turbopack: { ...sym.turbopack, resolveAlias: sym.resolveAlias },
};

export default nextConfig;
