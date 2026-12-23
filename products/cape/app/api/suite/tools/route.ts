import { serveToolEndpoint } from "@codefox/shared/mcp/server.ts";
import { authenticateMcp, dispatchMcp } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";

/**
 * The `foxden` gateway's backend and nothing else. The only credential is the gateway's per-call token, acting as one Cape
 * user with exactly that user's role. With CODEFOX_AUTH_ISSUER unset every request is a 401.
 */
export function POST(req: Request): Promise<Response> {
  return serveToolEndpoint(req, { authenticate: authenticateMcp, dispatch: dispatchMcp });
}
