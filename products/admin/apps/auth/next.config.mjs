import { fileURLToPath } from "node:url";
import { baseSecurityHeaders } from "./packages/shared/src/http/security-headers.mjs";
import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";

/**
 * The repo root, two levels up. Both settings below need it and both need an
 * absolute path.
 *
 * `turbopack.root` is not optional here: this app imports `@codefox/shared`
 * through a tsconfig path that escapes the app directory, and Turbopack refuses
 * to compile through an alias pointing outside its inferred root. Next also
 * infers the root from the nearest lockfile, and with three lockfiles in this
 * repo (apps/auth, apps/crm, packages/shared) that inference is a coin flip.
 *
 * `outputFileTracingRoot` has to agree with it, or the standalone bundle traces
 * files relative to a different root than the one the compiler used.
 *
 * CONSEQUENCE, and the reason this comment is long: pinning the root to the
 * repo moves the standalone entrypoint from `.next/standalone/server.js` to
 * `.next/standalone/apps/auth/server.js`. The Dockerfile CMD points there. Do
 * not "fix" the Dockerfile back to the flat path that apps/crm uses.
 */
// In the monorepo packages/shared is a symlink out of this product, so the root is four up. In Docker builds
// the directory is real and the product root (two up) is right.
const twoUp = fileURLToPath(new URL("../../", import.meta.url));
const sym = nextSymlinkConfig({
  dir: fileURLToPath(new URL(".", import.meta.url)),
  linkedIn: twoUp,
  root: fileURLToPath(new URL("../../../../", import.meta.url)),
  // packages/shared has its own node_modules. Unmapped, its imports bundle a second copy of these peers, and a
  // second next-auth resolves a different `next`. The tsconfig paths and the vitest configs carry the same
  // mapping.
  pins: ["zod", "zod/*", "next-auth", "file-type"],
});
const repoRoot = sym.root ?? twoUp;

// The CSP does not restrict script-src or style-src: Next's inline hydration would need per-request nonces.
const securityHeaders = baseSecurityHeaders({ framing: "deny", hardenedCsp: true });
// The setup link (`/welcome?token=…`) carries a secret in its address, so it is sent to nobody as a referrer.
// Listed after the baseline below, so it wins for that path. Nothing in `redirects()` may name `/welcome`: a
// redirect answers before the route and carries the query on.
const setupLinkHeaders = baseSecurityHeaders({ framing: "deny", hardenedCsp: true, referrer: "no-referrer" });

/** @type {import("next").NextConfig} */
const nextConfig = {
  // AGENTS.md is hand-written; Next's generated agent rules would fight it.
  agentRules: false,
  // The image build skips the type check: the deploy's `verified` job holds the rollout until verify has
  // type-checked this code.
  typescript: { ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1" },
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["postgres"],
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot, resolveAlias: sym.resolveAlias },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/welcome", headers: setupLinkHeaders },
    ];
  },
  /**
   * The address people guess for the MCP page. It answers before any layout runs, so it works signed out and for
   * a member.
   */
  async redirects() {
    return [
      { source: "/mcp", destination: "/connections", permanent: false },
      // Kept addresses: old links still reach the page that took the content over.
      { source: "/organizations", destination: "/settings/company", permanent: false },
      { source: "/organizations/:id", destination: "/settings/company", permanent: false },
      // Old addresses that saved links and older products' rows still use.
      { source: "/setup", destination: "/products", permanent: false },
      { source: "/setup/settings", destination: "/products", permanent: false },
      { source: "/people/removed-earlier", destination: "/people#removed-earlier", permanent: false },
      { source: "/updates", destination: "/products#updates", permanent: false },
      { source: "/setup/connections", destination: "/server/connections#links", permanent: false },
      { source: "/settings/services", destination: "/usage#providers", permanent: false },
      { source: "/server/commands", destination: "/server/system", permanent: false },
      { source: "/developers", destination: "/assistants", permanent: false },
      { source: "/settings", destination: "/settings/company", permanent: false },
      // Connected products link here for the company's name and brand.
      { source: "/settings/workspace", destination: "/settings/company", permanent: false },
      { source: "/access", destination: "/people", permanent: false },
      { source: "/invitations", destination: "/people?invite", permanent: false },
      { source: "/directory", destination: "/people?directory#directory", permanent: false },
      { source: "/feed", destination: "/products", permanent: false },
      { source: "/settings/models", destination: "/usage", permanent: false },
      { source: "/mcp/failures", destination: "/assistants?status=failed", permanent: false },
      { source: "/mcp/activity/:id", destination: "/assistants", permanent: false },
      { source: "/mcp/:page(activity|controls|scheduled)", destination: "/assistants", permanent: false },
      { source: "/events", destination: "/assistants", permanent: false },
      { source: "/profile/:tab(access|usage|activity)", destination: "/profile", permanent: false },
    ];
  },
  /**
   * Next's file router ignores directories whose name starts with a dot, so the route is `/api/jwks`. The shared
   * assertion and file-grant clients default to `<issuer>/.well-known/jwks.json`.
   */
  async rewrites() {
    return [
      { source: "/.well-known/jwks.json", destination: "/api/jwks" },
      /** A rewrite for the same reason: the spec fixes the path. */
      {
        source: "/.well-known/openid-configuration",
        destination: "/api/openid-configuration",
      },
      /**
       * The CLI installer (`curl -fsSL <this Admin>/cli | bash`): the file is public/install.sh, which the
       * Dockerfile copies into the runner.
       */
      { source: "/cli", destination: "/install.sh" },
      /**
       * OAuth discovery (RFC 8414, RFC 9728) for the assistant gateway, so a connector needs only the URL. Not the
       * suite sign-in's `openid-configuration` above.
       */
      {
        source: "/.well-known/oauth-authorization-server",
        destination: "/api/oauth/metadata/authorization-server",
      },
      {
        source: "/.well-known/oauth-protected-resource",
        destination: "/api/oauth/metadata/protected-resource/suite",
      },
      {
        source: "/.well-known/oauth-protected-resource/api/suite/mcp",
        destination: "/api/oauth/metadata/protected-resource/suite",
      },
    ];
  },
};

export default nextConfig;
