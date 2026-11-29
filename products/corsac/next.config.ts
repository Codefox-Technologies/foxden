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

// Served under a path of a shared origin (the playground's https://playground.codefox.ai/sign) only when built
// with NEXT_PUBLIC_BASE_PATH; unset, Corsac is at the root of its own host as always.
// packages/shared/src/http/base-path.ts covers what Next does not prefix.
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").trim().replace(/\/+$/, "");

const nextConfig: NextConfig = {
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
  ...(sym.linked ? { turbopack: sym.turbopack } : {}),
  // Auto field detection (lib/autofields) reads the PDF text layer with
  // pdfjs on the server. Bundled, pdfjs's fake-worker path tries to import
  // `pdf.worker.mjs` as a sibling of its own emitted chunk and fails at
  // runtime; left external, Node resolves it from node_modules as the
  // library expects. Server-only — the builder's browser copy is bundled
  // normally and uses the real worker (components/pdf/PdfPages.tsx).
  serverExternalPackages: ["pdfjs-dist"],
  // The upload form posts the PDF through a server action, whose body parser
  // defaults to 1 MB — so every scanned contract over that died on Next's
  // error page while the form, /api/verify and lib/documents all promised
  // 25 MB. Set above the promise so a 25 MB file arrives and MAX_UPLOAD_BYTES
  // is what refuses it, with the message the user can act on. nginx
  // (deploy/nginx-sign.codefox.ai.conf) allows 30m, so this is the tight cap.
  // `authInterrupts` turns on `forbidden()`: a member on an admin-only settings
  // page gets app/(dashboard)/settings/forbidden.tsx, in the shell, with a 403
  // (lib/auth/require-page-user.ts), instead of a silent redirect.
  experimental: { serverActions: { bodySizeLimit: "26mb" }, authInterrupts: true },
  // Pages get their framing headers from proxy.ts (which lets /sign/* answer
  // for the embedding allowlist); the proxy does not run for /api, so route
  // handlers, the signing PDF among them, deny framing here.
  // `/settings/users` became `/settings/people`, the suite's slug (`ACCESS_SETTINGS_IA`). The old address is still
  // answered because it is in bookmarks and in Slack.
  async redirects() {
    return [{ source: "/settings/users", destination: "/settings/people", permanent: true }];
  },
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
