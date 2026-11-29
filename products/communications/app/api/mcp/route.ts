import { mcpHeaderRefusal } from "@codefox/shared/mcp/revision.ts";
import { MCP_MAX_BODY_BYTES } from "@codefox/shared/mcp/server.ts";
import { getDatabase } from "@/lib/db/client";
import { requireGatewayActor } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { errorResponse } from "@/lib/http/response";
import { handleMcpRequest } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";

/**
 * Culpeo's MCP endpoint, reached only through the `foxden` gateway in Codefox Admin (`/api/suite/mcp`), which
 * forwards each `communications_<tool>` call here with its per-call suite token (`lib/mcp/suite-auth.ts`). There is
 * no key and no OAuth sign-in of Culpeo's own: with `CODEFOX_AUTH_ISSUER` unset every request is refused.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const db = getDatabase();
    const actor = await requireGatewayActor(request, db);
    // The shared core's own ceiling rather than the 64 KiB a browser's JSON gets: the gateway hands tools files as
    // base64 (a knowledge document, a reply's images), and only a verified gateway call reaches this read.
    const body = await readJson(request, MCP_MAX_BODY_BYTES);
    // A 2026-07-28 request's headers must match its body; an older one has none to check.
    const refused = mcpHeaderRefusal(request.headers, body);
    if (refused) return Response.json(refused, { status: 400, headers: { "cache-control": "no-store" } });
    const response = await handleMcpRequest(body, db, actor);
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    return withChallenge(errorResponse(error));
  }
}

/** A 401 carries a bare `Bearer` challenge: there is no authorization server here to point a client at. */
function withChallenge(response: Response): Response {
  if (response.status !== 401) return response;
  const headers = new Headers(response.headers);
  headers.set("www-authenticate", "Bearer");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function GET(): Promise<Response> {
  return Response.json({ error: { code: "method_not_allowed", message: "Use POST for MCP requests." } }, {
    status: 405,
    headers: { allow: "POST", "cache-control": "no-store" },
  });
}
