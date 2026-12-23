import { serveToolEndpoint } from "@codefox/shared/mcp/server.ts";
import { eq } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import { codefoxAuthConfig } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { corsacMcpHooks } from "@/lib/mcp/directives";
import { handleToolRequest } from "@/lib/mcp/server";
import { createMcpAuthenticate } from "@/lib/mcp/suite-auth";
import { corsacToolset } from "@/lib/mcp/tools";

/**
 * Reached only through Admin's `foxden` gateway, with its per-call token (lib/mcp/suite-auth.ts). Nothing else
 * authenticates here: a `csk_` API key is refused, and with CODEFOX_AUTH_ISSUER unset every call is a 401. No
 * audit hook (lib/mcp/directives.ts) may fail the request path.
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
  return serveToolEndpoint(req, {
    authenticate,
    dispatch: (body, key) => handleToolRequest(body, key, corsacToolset, corsacMcpHooks),
  });
}
