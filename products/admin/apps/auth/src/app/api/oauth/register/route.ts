import { REGISTER_RATE_LIMIT, createRegisterRoute } from "@codefox/shared/mcp/oauth-routes.ts";
import { env } from "@/config/env";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { mcpOAuth } from "@/modules/mcp-oauth/instance";

/**
 * Dynamic Client Registration (RFC 7591). Anonymous, and safe only because of what a registration can NOT do:
 * it grants nothing (a person still signs in and clicks Allow), issues no secret, and the redirect-URI rule
 * refuses schemes a browser runs, remote http, credentials and fragments.
 * A stranger can name an https callback of their own, so the consent screen shows the name as unverified with
 * the callback host, and an Allow for an unknown callback needs the box naming that host ticked
 * (`decideAuthorization`). A registration still grows a table, hence the per-IP limit.
 */
export const dynamic = "force-dynamic";

const limiter = rateLimiter({ limit: REGISTER_RATE_LIMIT.max, windowMs: REGISTER_RATE_LIMIT.windowMs });

export const POST = createRegisterRoute({
  oauth: () => mcpOAuth,
  disabled: () => Boolean(env().MCP_DISABLED),
  allow: (request) => !limiter.limited(clientIp(request), Date.now()),
});
