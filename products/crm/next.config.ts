import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { baseSecurityHeaders } from "./packages/shared/src/http/security-headers.mjs";
import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";

// In the codefox-platform monorepo packages/shared is a SYMLINK out of this
// app's directory, and Turbopack refuses to compile through an alias that
// escapes its inferred root — so pin the root to the platform repo. In the
// standalone repo and in Docker builds (context materialized with
// dereferenced symlinks) the directory is real and the default root holds.
// `packages/shared` is a SYMLINK out of this app's directory, and Turbopack
// refuses to compile through an alias that escapes its inferred root, so the
// shared helper pins the root to the platform repo. In the standalone repo and
// in Docker builds (context materialized with dereferenced symlinks) the
// directory is real and the default root holds. Fennec pins no peers.
const sym = nextSymlinkConfig({ pins: [] });

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

// Baseline security response headers for a session-cookie app behind
// Cloudflare + nginx. The CSP deliberately does NOT restrict script-src/
// style-src — Next's inline hydration would break without per-request
// nonces (a separate middleware change); it still shuts down framing,
// plugins, base-tag hijacking, and mixed content. HSTS is ignored by
// browsers over plain HTTP, so it's a no-op for local dev.
const securityHeaders = [
  ...baseSecurityHeaders({ framing: "deny", hardenedCsp: true }),
  // Internal tool: never index (SEO) and signal no AI use (GEO). robots.ts
  // handles crawler opt-out; this header also covers redirects/API/assets.
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
];

/** Every old page's address, and the page that does its job now. */
const MOVED: Record<string, string> = {
  "/dashboard": "/reports",
  "/deals/new": "/deals?new=1",
  "/deals/win-back": "/deals?view=table&status=lost",
  "/acquisition/:path*": "/",
  "/sequences": "/settings/rules",
  "/leads/import": "/import?type=leads",
  "/contacts/import": "/import?type=contacts",
  "/companies/import": "/import?type=companies",
  "/deals/import": "/import?type=deals",
  "/tasks/import": "/import?type=tasks",
  "/notes/import": "/import?type=notes",
  "/partners/import": "/import?type=partners",
  "/partner-leads/import": "/import?type=partnerLeads",
  "/settings/catalogue/import": "/import?type=catalogue",
  "/settings/options": "/settings",
  "/settings/currencies": "/settings#currencies",
  "/settings/picklists": "/settings/customize",
  "/settings/customize/:object(leads|contacts|companies|deals)": "/settings/customize?object=:object",
  "/settings/company-matching": "/companies",
  "/settings/webhooks": "/settings/integrations#addresses",
  "/settings/synced-email": "/settings/integrations",
  "/settings/sharing": "/settings/people",
  "/settings/organization": "/settings",
};

const nextConfig: NextConfig = {
  // AGENTS.md is hand-written here (see root AGENTS.md); Next's generated agent
  // rules would fight it, so keep them off, as Cape, Pampas and Library do.
  agentRules: false,
  output: "standalone",
  ...(sym.root ? { outputFileTracingRoot: sym.root, turbopack: { root: sym.root } } : {}),
  poweredByHeader: false,
  // The image build skips `next build`'s own type check (SKIP_BUILD_TYPECHECK=1,
  // set by the deploy's build-push): verify type-checked this code, and the
  // deploy's `verified` job holds the rollout until it has.
  // 84 s off a deploy's critical path; every other build still checks.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  serverExternalPackages: ["@node-rs/argon2", "postgres", "web-push"],
  experimental: {
    proxyClientMaxBodySize: "27mb",
  },
  // `/settings/users` became `/settings/people`, the suite's slug (`ACCESS_SETTINGS_IA`). The old address is still
  // answered because it is in bookmarks and in Slack.
  // Settings, Pages held one switch and Settings, API keys the browser extension's keys: the switch is on Settings,
  // Workspace and the keys are on Integrations. The extension's "Get a Fennec key" link in installed
  // copies still opens the old address.
  async redirects() {
    return [
      { source: "/settings/users", destination: "/settings/people", permanent: true },
      { source: "/settings/pages", destination: "/settings#modules", permanent: true },
      { source: "/settings/mcp", destination: "/settings/integrations#extension-keys", permanent: true },
      // One address each for the pages folded into another.
      ...Object.entries(MOVED).map(([source, destination]) => ({ source, destination, permanent: true })),
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The one route that may be framed, and only by this origin.
      //
      // `/portal/leads/new` frames the hosted referral form, and that form
      // redirects BACK here on submit to draw the receipt — inside the frame,
      // because a sandboxed frame's own navigation stays in the frame. Under the
      // blanket `frame-ancestors 'none'` above, that receipt is a blank box: the
      // partner submits a referral and watches nothing happen.
      //
      // `'self'` rather than a removal: a page framing itself on its own origin
      // is not a clickjacking surface, and everything else in the app stays
      // unframeable. The override must repeat the whole CSP and re-state
      // X-Frame-Options, because Next matches the most specific source and does
      // not merge header sets.
      {
        source: "/portal/leads/new",
        headers: [
          ...baseSecurityHeaders({ framing: "sameorigin", hardenedCsp: true }),
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      // Partner Portal (PRD P-9). Nothing partner-scoped may sit in a shared
      // cache: these pages are one partner's own commercial data, and a proxy
      // or a browser back-button serving a stale copy to the next person on a
      // shared machine is the whole failure this rule exists to prevent. The
      // pages are dynamic anyway — they read a session cookie — but stating it
      // in the response is what makes it true for every hop in between.
      {
        source: "/portal/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, must-revalidate" },
          { key: "Vary", value: "Cookie" },
        ],
      },
    ];
  },
  // Fennec serves no well-known document of its own (its MCP OAuth server was
  // retired: people connect through the codefox gateway).
  async rewrites() {
    return [
      // Any well-known path a client probes (`oauth-protected-resource`,
      // `openid-configuration`) answers the API's JSON 404, never the CRM's
      // catch-all page and its sign-in redirect.
      { source: "/.well-known/:path*", destination: "/api/.well-known/:path*" },
    ];
  },
};

export default withNextIntl(nextConfig);
