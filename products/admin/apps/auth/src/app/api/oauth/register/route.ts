import { REGISTER_RATE_LIMIT, createRegisterRoute } from "@codefox/shared/mcp/oauth-routes.ts";
import { env } from "@/config/env";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { mcpOAuth } from "@/modules/mcp-oauth/instance";

/**
 * `POST /api/oauth/register` — Dynamic Client Registration (RFC 7591) for MCP
 * clients that do not use a Client ID Metadata Document; the route is
 * `createRegisterRoute`.
 *
 * Anonymous by definition, which is why it is safe to have at all only
 * because of what a registration can NOT do: it grants nothing (a person still
 * signs in and clicks Allow), it issues no secret, and the shared redirect-URI
 * rule refuses schemes a browser runs itself, remote http, credentials and
 * fragments. Every MCP client may register, so a stranger can
 * name an https callback of their own: the consent screen shows the registered
 * name as unverified with the callback host, and an Allow for a callback
 * Codefox does not recognise is refused unless the person ticked the box
 * naming that host (`decideAuthorization`). What a registration can do is grow
 * a table, hence the per-IP limit.
 */
export const dynamic = "force-dynamic";

const limiter = rateLimiter({ limit: REGISTER_RATE_LIMIT.max, windowMs: REGISTER_RATE_LIMIT.windowMs });

export const POST = createRegisterRoute({
  oauth: () => mcpOAuth,
  disabled: () => Boolean(env().MCP_DISABLED),
  allow: (request) => !limiter.limited(clientIp(request), Date.now()),
});
