import type { NextConfig } from "next";
import { baseSecurityHeaders } from "./packages/shared/src/http/security-headers.mjs";
import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";

// `packages/shared` is a symlink, so its own imports resolve from the REAL directory, whose ancestors hold none
// of this app's node_modules. `auth/password.ts` (argon2), `assertions/client.ts` (jose) and `mcp/audit-rail.ts`
// (drizzle's operators) are pointed at the copies this app installs, the ones Docker, which materializes the
// directory, finds anyway. (drizzle-orm joined the list when the pins moved to the shared helper: the audit rail
// was already imported from `lib/mcp/directives.ts`.)
const sym = nextSymlinkConfig({ pins: ["zod", "zod/*", "@node-rs/argon2", "jose", "drizzle-orm"] });

const config: NextConfig = {
  // The image build skips `next build`'s own type check (SKIP_BUILD_TYPECHECK=1,
  // set by the deploy's build-push): verify type-checked this code, and the
  // deploy's `verified` job holds the rollout until it has.
  // Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  ...(sym.linked ? { turbopack: sym.turbopack } : {}),
  // The PDF worker (lib/knowledge/pdf-worker.mjs) runs outside the bundle and reads the shared extractor's source and
  // its parser from disk, so tracing is told to carry them.
  outputFileTracingIncludes: { "/*": ["./lib/knowledge/pdf-worker.mjs", "./packages/shared/src/files/extract.ts", "./node_modules/unpdf/**/*", "./node_modules/file-type/**/*"] },
  reactStrictMode: true,
  devIndicators: false,
  poweredByHeader: false,
  agentRules: false,
  // The baseline (packages/shared/src/http/security-headers.mjs) everywhere. The one real difference is the embeddable
  // widget: `/embed/**` is framed by the origins an inbox lists, and proxy.ts answers that `frame-ancestors`, so those
  // paths get the baseline without a framing header (an X-Frame-Options here would veto the listed origins). Every
  // other path, the hosted chat included, is unframeable.
  // Addresses that moved, answered with a 308. Channels left Settings, and Settings became one
  // screen with five tabs on 30 October (a tab is a query, not a path). The old paths stay answered because they are
  // in bookmarks, in docs/, and in Slack notices Culpeo has already posted.
  async redirects() {
    return [
      { source: "/settings/channels", destination: "/channels", permanent: true },
      ...["data", "slack", "staff", "whatsapp", "widget"].map((tab) => ({ source: `/settings/${tab}`, destination: `/settings?tab=${tab}`, permanent: true })),
    ];
  },
  async headers() {
    return [
      { source: "/embed.js", headers: [{ key: "cache-control", value: "public, max-age=3600, stale-while-revalidate=86400" }] },
      { source: "/((?!embed/).*)", headers: baseSecurityHeaders({ framing: "deny" }) },
      { source: "/embed/:path*", headers: baseSecurityHeaders({ framing: "leave" }) },
    ];
  },
};

export default config;
