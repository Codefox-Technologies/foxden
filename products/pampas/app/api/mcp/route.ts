import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { problem } from "@codefox/shared/http/problems";
import { mcpGetResponse, serveMcpPost } from "@codefox/shared/mcp/server.ts";
import { pampasMcpHooks } from "@/lib/mcp/directives";
import { pampasPrompts } from "@/lib/mcp/prompts";
import { handleMcpMessage } from "@/lib/mcp/server";
import { suiteBearer, suiteGate } from "@/lib/mcp/suite-auth";
import { pampasToolset } from "@/lib/mcp/tools";

/**
 * POST /api/mcp: Streamable HTTP transport, stateless flavor (the house
 * MCP pattern, `serveMcpPost` in @codefox/shared/mcp/server.ts): one JSON-RPC
 * message per POST, answered with a single JSON body.
 *
 * this endpoint is the `foxden` gateway's backend only
 * (Admin, `/api/suite/mcp`): nobody connects to it directly. The one accepted
 * credential is the gateway's per-call suite token (lib/mcp/suite-auth.ts),
 * which acts as the person it names. A `pfk_` API key is a REST key
 * (/api/v1) and is refused here like any other non-suite bearer. With
 * `CODEFOX_AUTH_ISSUER` unset every request is refused (401, a bare `Bearer`
 * challenge: there is no sign-in to discover). A 200 carries the gate's
 * rate-limit headers.
 *
 * The audit rail's hooks (lib/mcp/directives.ts) are cheap no-ops when the
 * console isn't wired, and none is allowed to fail the request path.
 */

export async function POST(req: Request): Promise<Response> {
  return serveMcpPost(req, {
    authenticate: async (r) => {
      const suite = suiteBearer(readMcpCredential((name) => r.headers.get(name)));
      if (suite) return suiteGate(suite);
      return problem(401, "Unauthorized", "This server is reached only through the Codefox MCP gateway", {
        "www-authenticate": "Bearer",
      });
    },
    dispatch: (body, gate) =>
      handleMcpMessage(body, { key: gate.key }, pampasToolset, pampasPrompts, pampasMcpHooks),
    responseHeaders: (gate) => gate.headers,
  });
}

export function GET(): Response {
  return mcpGetResponse();
}
