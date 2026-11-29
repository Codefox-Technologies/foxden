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
// In the codefox-platform monorepo packages/shared is a SYMLINK out of this
// product's directory, so the effective root is the platform repo (four up).
// In the standalone repo — and in Docker builds, where the context is
// materialized with dereferenced symlinks — the directory is real and the
// product root (two up) stays correct.
const twoUp = fileURLToPath(new URL("../../", import.meta.url));
const sym = nextSymlinkConfig({
  dir: fileURLToPath(new URL(".", import.meta.url)),
  linkedIn: twoUp,
  root: fileURLToPath(new URL("../../../../", import.meta.url)),
  // Shared schemas must use the same patched Zod as Admin; next-auth is an
  // OPTIONAL PEER dependency of @codefox/shared, which means "resolve to the
  // host app's copy". Nothing does that for us: no root workspace, three
  // independent installs, so no hoisting and no dedupe. Unmapped, resolution
  // from packages/shared/src finds the copy installed for that package's own
  // tests and bundles a second next-auth resolving a different `next`. Recall
  // hit exactly this as a hard typecheck failure. The tsconfig paths entries
  // cover the typechecker, the vitest configs cover tests, and this covers
  // the bundle.
  //
  // The `codefox` gateway's files read a document's text through
  // `@codefox/shared/files/extract`, whose parsers (file-type, unpdf, mammoth)
  // are peers resolved to this app's copies, as in Pampas.
  pins: ["zod", "zod/*", "next-auth", "file-type", "unpdf", "mammoth"],
});
const repoRoot = sym.root ?? twoUp;

// Baseline security response headers (packages/shared/src/http/security-headers.mjs). This service holds
// the identity records for the whole suite, so the framing/plugin/base-tag
// lockdown matters more here than anywhere else. As in Fennec, the CSP does not
// restrict script-src/style-src — Next's inline hydration would need per-request
// nonces, which is a middleware change, not a config one.
const securityHeaders = baseSecurityHeaders({ framing: "deny", hardenedCsp: true });
// The setup link (`/welcome?token=…`, src/app/welcome/route.ts): its address carries a secret, so it is sent to
// nobody as a referrer. The same baseline otherwise; listed after it below, so this one wins for that path.
// Nothing in `redirects()` may name `/welcome`: a redirect answers before the route and carries the query on.
const setupLinkHeaders = baseSecurityHeaders({ framing: "deny", hardenedCsp: true, referrer: "no-referrer" });

/** @type {import("next").NextConfig} */
const nextConfig = {
  // AGENTS.md is hand-written here (see root AGENTS.md); Next's generated agent
  // rules would fight it, so keep them off, as Cape, Pampas and Library do.
  agentRules: false,
  // The image build skips `next build`'s own type check (SKIP_BUILD_TYPECHECK=1,
  // set by the deploy's build-push): verify type-checked this code, and the
  // deploy's `verified` job holds the rollout until it has.
  // Every other build still checks.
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
   * `/mcp` is the address people guess for the suite's one MCP page. It answers before any layout runs, so
   * it reaches the public `/connections` page signed out and for a member who is not a console admin (the
   * console group's `requireAdmin()` used to send both to sign-in first).
   */
  async redirects() {
    return [
      { source: "/mcp", destination: "/connections", permanent: false },
      // Admin manages one company: the Organizations pages are gone, and a link somebody kept
      // lands on the company's own page.
      { source: "/organizations", destination: "/settings/company", permanent: false },
      { source: "/organizations/:id", destination: "/settings/company", permanent: false },
      // The console's shape: Workspace and Server, a sidebar row a page, no tab strips. A link somebody
      // kept, and the row of a product built before this, land on the page that took the content over.
      { source: "/setup", destination: "/products", permanent: false },
      { source: "/setup/settings", destination: "/products", permanent: false },
      { source: "/updates", destination: "/products#updates", permanent: false },
      { source: "/setup/connections", destination: "/products#links", permanent: false },
      { source: "/settings/services", destination: "/usage#providers", permanent: false },
      { source: "/server/commands", destination: "/server/system", permanent: false },
      { source: "/developers", destination: "/assistants", permanent: false },
      { source: "/settings", destination: "/settings/company", permanent: false },
      // Company & sign-in became two pages. Connected products link here for the company's name and brand.
      { source: "/settings/workspace", destination: "/settings/company", permanent: false },
      // People and product access are one page.
      { source: "/access", destination: "/people", permanent: false },
    ];
  },
  /**
   * The JWKS lives at its RFC-mandated well-known path, but Next's file router
   * ignores directories whose name starts with a dot — so the route handler is
   * at `/api/jwks` and this rewrite puts it where every verifier looks. The
   * shared assertion and file-grant clients both default to
   * `<issuer>/.well-known/jwks.json`.
   */
  async rewrites() {
    return [
      { source: "/.well-known/jwks.json", destination: "/api/jwks" },
      /**
       * OIDC discovery. The path is fixed by the spec, so like the JWKS it is
       * a rewrite onto a route rather than a directory literally named
       * `.well-known` (which Next would not serve as a route segment).
       */
      {
        source: "/.well-known/openid-configuration",
        destination: "/api/openid-configuration",
      },
      /**
       * The foxden CLI installer, served from this app. `/cli` keeps the
       * one-liner extensionless (`curl -fsSL <this Admin>/cli | bash`); the
       * file itself is public/install.sh, which the Dockerfile copies into
       * the runner.
       */
      { source: "/cli", destination: "/install.sh" },
      /**
       * OAuth discovery (RFC 8414 / RFC 9728) for the `codefox` gateway, the suite's one MCP server,
       * so claude.ai's "Add custom connector" connects from the URL alone. Distinct from
       * `openid-configuration` above, which is the suite IdP's. The bare protected-resource path
       * describes the gateway too: the console's own `/api/mcp` was retired.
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
