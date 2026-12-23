import { serveToolEndpoint } from "@codefox/shared/mcp/server.ts";
import { authenticateTools } from "@/lib/mcp/auth";
import { libraryMcpHooks } from "@/lib/mcp/directives";
import { handleToolRequest } from "@/lib/mcp/server";
import { libraryToolset } from "@/lib/mcp/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The `foxden` gateway's backend and nothing else; it speaks no MCP. The one credential is the gateway's
 * per-call token (lib/mcp/auth.ts), and a refusal is a bare 401. The AI session comes from the
 * `x-foxden-session` header, so an AI's writes can be reverted as one; a client with none names one with
 * `start_ai_session` and passes it as `session_id`.
 */
export async function POST(req: Request): Promise<Response> {
  return serveToolEndpoint(req, {
    authenticate: authenticateTools,
    dispatch: (body, { ctx }) => handleToolRequest(body, ctx, libraryToolset, libraryMcpHooks()),
    responseHeaders: ({ headers }) => headers,
  });
}
