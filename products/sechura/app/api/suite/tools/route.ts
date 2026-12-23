import { serveToolEndpoint } from "@codefox/shared/mcp/server.ts";
import { authenticateMcp, MAX_BODY_BYTES } from "@/lib/api/gate";
import { sechuraMcpHooks } from "@/lib/mcp/directives";
import { handleMcpMessage } from "@/lib/mcp/server";
import { TOOLS } from "@/lib/mcp/tools";

export const dynamic = "force-dynamic";

/** Admin signs a separate, single-use token for each call. */
export function POST(req: Request): Promise<Response> {
  return serveToolEndpoint(req, {
    authenticate: authenticateMcp,
    maxBytes: MAX_BODY_BYTES,
    dispatch: (body, gate) => handleMcpMessage(body, { actor: gate.actor }, TOOLS, sechuraMcpHooks()),
    responseHeaders: (gate) => gate.headers,
  });
}
