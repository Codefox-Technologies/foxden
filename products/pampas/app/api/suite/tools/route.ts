import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { problem } from "@codefox/shared/http/problems";
import { serveToolEndpoint } from "@codefox/shared/mcp/server.ts";
import { pampasMcpHooks } from "@/lib/mcp/directives";
import { PAMPAS_GONE, pampasFolders } from "@/lib/mcp/folders";
import { pampasPrompts } from "@/lib/mcp/prompts";
import { handleToolRequest } from "@/lib/mcp/server";
import { suiteBearer, suiteGate } from "@/lib/mcp/suite-auth";
import { pampasToolset } from "@/lib/mcp/tools";

/**
 * For Admin's `foxden` gateway only: the one accepted credential is its per-call suite token, and a `pfk_`
 * API key is refused.
 * The audit rail's hooks (lib/mcp/directives.ts) must never fail the request path.
 */

export async function POST(req: Request): Promise<Response> {
  return serveToolEndpoint(req, {
    authenticate: async (r) => {
      const suite = suiteBearer(readMcpCredential((name) => r.headers.get(name)));
      if (suite) return suiteGate(suite);
      return problem(401, "Unauthorized", "This server is reached only through the Codefox MCP gateway", {
        "www-authenticate": "Bearer",
      });
    },
    dispatch: (body, gate) =>
      handleToolRequest(body, { key: gate.key }, pampasToolset, pampasPrompts, pampasMcpHooks, { folders: pampasFolders, gone: PAMPAS_GONE }),
    responseHeaders: (gate) => gate.headers,
  });
}
