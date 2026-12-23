import { serveToolEndpoint } from "@codefox/shared/mcp/server.ts";
import { growthMcpHooks } from "@/lib/mcp/directives";
import { GROWTH_GONE, growthFolders } from "@/lib/mcp/folders";
import { handleMcpMessage } from "@/lib/mcp/server";
import { authenticateMcp } from "@/lib/mcp/suite-auth";
import { growthToolset } from "@/lib/mcp/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The `foxden` gateway's backend and nothing else; it speaks no MCP. The one credential is the gateway's
 * per-call token (lib/mcp/suite-auth.ts), and a refusal is a bare 401 with nothing to discover. The audit hooks
 * never fail a call.
 */
export async function POST(req: Request): Promise<Response> {
  return serveToolEndpoint(req, {
    authenticate: authenticateMcp,
    dispatch: (body, { ctx }) => handleMcpMessage(body, ctx, growthToolset, growthMcpHooks(), { folders: growthFolders, gone: GROWTH_GONE }),
    responseHeaders: ({ headers }) => headers,
  });
}
