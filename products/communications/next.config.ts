import type { NextConfig } from "next";
import { baseSecurityHeaders } from "./packages/shared/src/http/security-headers.mjs";
import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";

// `packages/shared` is a symlink, so its own imports resolve from the real directory, whose ancestors hold none of
// this app's node_modules. These are pointed at the copies this app installs.
const sym = nextSymlinkConfig({ pins: ["zod", "zod/*", "@node-rs/argon2", "jose", "drizzle-orm", "file-type"] });

const config: NextConfig = {
  output: "standalone",
  // The image build skips this check (SKIP_BUILD_TYPECHECK=1): the deploy's `verified` job has type-checked the code.
  // Every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  ...(sym.linked ? { turbopack: sym.turbopack } : {}),
  reactStrictMode: true,
  devIndicators: false,
  poweredByHeader: false,
  agentRules: false,
  // `/embed/**` gets the baseline headers without a framing one: proxy.ts answers its `frame-ancestors` with the
  // origins an inbox lists, and an X-Frame-Options here would veto them. Every other path is unframeable.
  // The moved addresses below are in bookmarks and in other apps' links.
  async redirects() {
    const settingsTab = (value: string, destination: string) => ({ source: "/settings", has: [{ type: "query" as const, key: "tab", value }], destination, permanent: false });
    return [
      { source: "/people", destination: "/overview", permanent: true },
      { source: "/overview/team", destination: "/overview", permanent: true },
      { source: "/settings/:page(channels|widget|slack|whatsapp)", destination: "/channels", permanent: true },
      { source: "/settings/data", destination: "/settings/staff", permanent: true },
      settingsTab("(?:widget|slack|whatsapp)", "/channels"),
      settingsTab("updates", "/settings/updates"),
      { source: "/settings", destination: "/settings/staff", permanent: false },
      { source: "/embed/:slug/preview", destination: "/chat/:slug", permanent: true },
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
