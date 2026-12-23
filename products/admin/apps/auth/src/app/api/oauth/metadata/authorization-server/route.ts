import { createAuthorizationServerMetadataRoute } from "@codefox/shared/mcp/oauth-routes.ts";
import { appUrl } from "@/lib/app-url";

/**
 * RFC 8414, for the MCP connector flow. **Not the suite sign-in's discovery document**:
 * `/.well-known/openid-configuration` describes `/api/authorize` for the closed registry of products; this one
 * describes `/oauth/authorize`, which serves MCP clients and mints a `cfs_` key for the gateway.
 */
export const dynamic = "force-dynamic";

export const GET = createAuthorizationServerMetadataRoute({
  issuer: () => appUrl("/").replace(/\/+$/, ""),
  scopes: ["suite"],
  clientCredentials: true,
  cacheControl: "public, max-age=300, must-revalidate",
});
