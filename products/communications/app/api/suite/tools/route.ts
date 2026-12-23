import { serveToolEndpoint } from "@codefox/shared/mcp/server.ts";
import { getDatabase } from "@/lib/db/client";
import { requireGatewayActor } from "@/lib/http/auth";
import { errorResponse } from "@/lib/http/response";
import { handleToolEndpointRequest } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";

/** Reached only through Admin's `foxden` gateway, with a suite token per call. */
export async function POST(request: Request): Promise<Response> {
  const db = getDatabase();
  try {
    return await serveToolEndpoint(request, {
      authenticate: async (req) => {
        try {
          return await requireGatewayActor(req, db);
        } catch (error) {
          return withChallenge(errorResponse(error));
        }
      },
      dispatch: (body, actor) => handleToolEndpointRequest(body, db, actor),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

/** A 401 carries a bare `Bearer` challenge: there is no authorization server here to point a client at. */
function withChallenge(response: Response): Response {
  if (response.status !== 401) return response;
  const headers = new Headers(response.headers);
  headers.set("www-authenticate", "Bearer");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
