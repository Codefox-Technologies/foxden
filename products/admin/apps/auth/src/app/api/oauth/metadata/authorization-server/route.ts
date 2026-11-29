import { createAuthorizationServerMetadataRoute } from "@codefox/shared/mcp/oauth-routes.ts";
import { appUrl } from "@/lib/app-url";

/**
 * `GET /.well-known/oauth-authorization-server` (RFC 8414, rewritten here,
 * see `next.config.mjs`) for the MCP connector flow.
 *
 * **Not the suite IdP's discovery document.** `/.well-known/openid-configuration`
 * describes `/api/authorize`, which serves the closed registry of products and
 * mints 120-second assertions; this one describes `/oauth/authorize`, which
 * serves MCP clients (DCR or CIMD) and mints a `cfs_` key for the `codefox`
 * gateway. MCP clients probe this path first, so the two never meet. Same
 * issuer string, because both are this origin; the endpoints are what differ.
 *
 * One scope, `suite`: the gateway at `/api/suite/mcp`, the suite's one MCP
 * server (the console's own `/api/mcp` and its `mcp` scope
 * were retired that day).
 */
export const dynamic = "force-dynamic";

export const GET = createAuthorizationServerMetadataRoute({
  issuer: () => appUrl("/").replace(/\/+$/, ""),
  scopes: ["suite"],
  clientCredentials: true,
  cacheControl: "public, max-age=300, must-revalidate",
});
