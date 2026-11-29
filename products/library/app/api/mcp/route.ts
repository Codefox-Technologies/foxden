import { mcpGetResponse, serveMcpPost } from "@codefox/shared/mcp/server.ts";
import { recordNamedSession } from "@/lib/ai-sessions/register";
import { getDb } from "@/lib/db/client";
import { newId } from "@/lib/ids";
import { authenticateMcp, SESSION_HEADER } from "@/lib/mcp/auth";
import { libraryMcpHooks } from "@/lib/mcp/directives";
import { handleMcpMessage } from "@/lib/mcp/server";
import { libraryToolset } from "@/lib/mcp/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/mcp: the suite's stateless Streamable HTTP transport (`serveMcpPost`), one JSON-RPC
 * message per POST, answered with one JSON body. It is the `foxden` gateway's backend (Foxden Admin's
 * `/api/suite/mcp`), never a server a client connects to itself: the one credential is the gateway's
 * per-call token (lib/mcp/auth.ts), and a refusal is a bare 401 `Bearer` challenge, with nothing to
 * discover. Each person has a budget of calls a minute (`MCP_LIMIT`): past it a 429, and every answer
 * carries the RateLimit-* headers.
 *
 * `initialize` names an MCP session (`Mcp-Session-Id`), which a client sends back on every later
 * call; an AI write records it, so an AI session can be reverted as one (§6.4). The session is recorded
 * with its person, credential and client (`ai_sessions`), so a later call counts as in it only from the
 * same credential (lib/ai-sessions/register.ts); nothing else is kept, and any replica answers any call.
 * A client on MCP 2026-07-28 has neither `initialize` nor the header: it names a session per task with
 * `start_ai_session` and passes it to each write as `session_id` (lib/mcp/session.ts).
 */
export async function POST(req: Request): Promise<Response> {
  let named: string | null = null;
  return serveMcpPost(req, {
    authenticate: authenticateMcp,
    dispatch: async (body, { ctx, credential }) => {
      if ((body as { method?: unknown } | null)?.method === "initialize") {
        named = newId("mcs");
        await recordNamedSession(getDb(), named, credential);
      }
      return handleMcpMessage(body, named ? { ...ctx, sessionId: named } : ctx, libraryToolset, libraryMcpHooks());
    },
    responseHeaders: ({ headers }) => (named ? { ...headers, [SESSION_HEADER]: named } : headers),
  });
}

export function GET(): Response {
  return mcpGetResponse();
}
