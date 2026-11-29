import { mcpGetResponse, serveMcpPost } from "@codefox/shared/mcp/server.ts";
import { authenticateMcp, dispatchMcp } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";

/**
 * CC-25: Cape's MCP server — Streamable HTTP, stateless (the suite's `serveMcpPost`): one JSON-RPC message per POST,
 * answered with one JSON body; GET is 405. It is the `foxden` gateway's backend, not a server anyone connects to:
 * the only credential is the gateway's per-call token (Admin's `/api/suite/mcp`), acting as one Cape user with exactly
 * that user's role; each tool is the screen's own API route, called as that user (`lib/mcp/define.ts`). With
 * CODEFOX_AUTH_ISSUER unset every request is a 401.
 */
export function POST(req: Request): Promise<Response> {
  return serveMcpPost(req, { authenticate: authenticateMcp, dispatch: dispatchMcp });
}

export function GET(): Response {
  return mcpGetResponse();
}
