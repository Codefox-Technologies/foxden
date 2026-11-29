import { mcpGetResponse, serveMcpPost } from "@codefox/shared/mcp/server.ts";
import { eq } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import { codefoxAuthConfig } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { corsacMcpHooks } from "@/lib/mcp/directives";
import { handleMcpMessage } from "@/lib/mcp/server";
import { createMcpAuthenticate } from "@/lib/mcp/suite-auth";
import { corsacToolset } from "@/lib/mcp/tools";

/**
 * POST /api/mcp: Streamable HTTP transport, stateless flavor (the house
 * MCP pattern, `serveMcpPost` in @codefox/shared/mcp/server.ts): one JSON-RPC
 * message per POST, answered with a single JSON body.
 *
 * Reached only through the `codefox` suite MCP gateway (Admin's
 * /api/suite/mcp), which forwards each `corsac_<tool>` call with its per-call
 * token (lib/mcp/suite-auth.ts). Nothing else authenticates here: a `csk_`
 * API key is a REST credential (/api/v1) and is refused, and with
 * CODEFOX_AUTH_ISSUER unset every call is a bare `Bearer` 401.
 *
 * The audit rail's hooks (lib/mcp/directives.ts) are cheap no-ops when the
 * console isn't wired, and none is allowed to fail the request path.
 */

const authenticate = createMcpAuthenticate({
  issuer: () => codefoxAuthConfig()?.issuer ?? null,
  findUser: async (id) =>
    (
      await db
        .select({ id: users.id, name: users.name, deactivatedAt: users.deactivatedAt })
        .from(users)
        .where(eq(users.id, id))
        .limit(1)
    )[0] ?? null,
  allowAccess: async (id) => (await decideAccess(id)).allow,
});

export function POST(req: Request): Promise<Response> {
  return serveMcpPost(req, {
    authenticate,
    dispatch: (body, key) => handleMcpMessage(body, key, corsacToolset, corsacMcpHooks),
  });
}

export function GET(): Response {
  return mcpGetResponse();
}
