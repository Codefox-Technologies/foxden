import { protectedResourceResponse } from "@codefox/shared/mcp/oauth.ts";
import { appUrl } from "@/lib/app-url";
import { SUITE_MCP_PATH } from "@/modules/mcp-oauth/service";

/**
 * `GET /.well-known/oauth-protected-resource/api/suite/mcp` and the bare
 * `/.well-known/oauth-protected-resource` (RFC 9728, both rewritten here): the
 * `codefox` gateway's resource document, scope `suite`. Consenting mints a
 * `cfs_` key, which only the gateway accepts. The gateway's 401 names this document.
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  const origin = appUrl("/").replace(/\/+$/, "");
  return protectedResourceResponse(origin, SUITE_MCP_PATH, {
    scopes: ["suite"],
    cacheControl: "public, max-age=300, must-revalidate",
  });
}
