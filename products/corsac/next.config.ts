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
// `jose` is Corsac's addition here: `lib/auth/codefox.ts` reaches
// `assertions/client.ts`, which imports it, as it does in Cape and Library.

const sym = nextSymlinkConfig({
  pins: ["zod", "zod/*", "jose", "drizzle-orm", "@node-rs/argon2"],
});

// Set only for an app served under a path of a shared origin. packages/shared/src/http/base-path.ts covers
// what Next does not prefix.
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").trim().replace(/\/+$/, "");

const nextConfig: NextConfig = {
  // AGENTS.md is hand-written here, and Next's generated agent rules would fight it.
  agentRules: false,
  poweredByHeader: false,
  output: "standalone",
  ...(basePath ? { basePath } : {}),
  // The image build skips the type check (SKIP_BUILD_TYPECHECK=1): verify already ran it, and the deploy waits
  // for that. Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  ...(sym.linked ? { turbopack: sym.turbopack } : {}),
  // Bundled, pdfjs's fake-worker path fails at runtime, because it imports its worker as a sibling of its own
  // chunk. Server only: the builder's browser copy is bundled and uses the real worker
  // (components/pdf/PdfPages.tsx).
  serverExternalPackages: ["pdfjs-dist"],
  // Server actions default to 1 MB. Set above 25 MB so MAX_UPLOAD_BYTES is what refuses a large file, with a
  // readable message; nginx allows 30m. `authInterrupts` turns on `forbidden()`.
  experimental: { serverActions: { bodySizeLimit: "26mb" }, authInterrupts: true },
  async redirects() {
    return Object.entries({
      "/": "/documents",
      "/documents/archive": "/documents?status=archived",
      "/documents/new": "/documents?new=1",
      "/documents/:id/bulk": "/documents/:id",
      "/bulk/:id": "/documents?batch=:id",
      "/limitations": "/trust",
      "/settings/users": "/settings/people",
      "/settings/organization": "/settings",
      "/settings/sharing": "/settings",
      "/settings/webhooks/:id*": "/settings/api-keys",
      "/settings/jobs": "/documents",
    }).map(([source, destination]) => ({ source, destination, permanent: false }));
  },
  // Pages get their framing headers from proxy.ts, which does not run for /api, so route handlers, the signing
  // PDF among them, deny framing here.
  async headers() {
    return [
      {
        source: "/api/:path*",
        headers: baseSecurityHeaders({ framing: "deny" }),
      },
    ];
  },
};

export default nextConfig;
