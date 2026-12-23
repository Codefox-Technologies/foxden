import { protectedResourceResponse } from "@codefox/shared/mcp/oauth.ts";
import { appUrl } from "@/lib/app-url";
import { SUITE_MCP_PATH } from "@/modules/mcp-oauth/service";

/**
 * RFC 9728, the gateway's resource document. The gateway's 401 names it. Consenting mints a `cfs_` key, which
 * only the gateway accepts.
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  const origin = appUrl("/").replace(/\/+$/, "");
  return protectedResourceResponse(origin, SUITE_MCP_PATH, {
    scopes: ["suite"],
    cacheControl: "public, max-age=300, must-revalidate",
  });
}
