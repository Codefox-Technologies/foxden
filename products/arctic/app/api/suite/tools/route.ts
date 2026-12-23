import { NextResponse } from "next/server";
import { serveToolEndpoint } from "@codefox/shared/mcp/server.ts";
import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { looksLikeSuiteToken, validateSuiteToken, type McpAuthCtx } from "@/lib/mcp-suite-token";
import { handleToolRequest } from "@/lib/mcp-server";
import { recallToolset } from "@/lib/mcp-tools";
import {
  enqueueMcpCallOut,
  runMcpMaintenanceIfStale,
  shouldRefuseArcticMcpCall,
} from "@/lib/mcp-directives";
import { randomBytes } from "node:crypto";
import { MCP_EVENT_VERSION } from "@codefox/shared/contracts/mcp-events-client.ts";

export const dynamic = "force-dynamic";

/**
 * The `foxden` gateway's backend and nothing else; it speaks no MCP. The gateway's 60-second suite token is
 * the only bearer accepted, and with `CODEFOX_AUTH_ISSUER` unset every call gets a bare 401.
 */

const unauthorized = () =>
  NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

async function authenticate(req: Request): Promise<McpAuthCtx | Response> {
  const token = readMcpCredential((name) => req.headers.get(name));
  if (!token || !looksLikeSuiteToken(token)) return unauthorized();

  let ctx: McpAuthCtx | null;
  try {
    ctx = await validateSuiteToken(token);
  } catch {
    // DATABASE_URL unset: the feature is off, not misconfigured auth.
    return NextResponse.json({ error: "MCP is not enabled on this deployment" }, { status: 501 });
  }
  return ctx ?? unauthorized();
}

export function POST(req: Request) {
  return serveToolEndpoint(req, { authenticate, dispatch });
}

function dispatch(body: unknown, ctx: McpAuthCtx) {
  return handleToolRequest(body, ctx, recallToolset, {
    // None of the three hooks may fail the request: the shared core swallows a throwing audit or maintenance hook,
    // and a throwing refusal read fails closed (`directive_unavailable`).
    maintenance: () => runMcpMaintenanceIfStale(),
    checkRefusal: async ({ ctx: c, tool }) => {
      const decision = await shouldRefuseArcticMcpCall({
        keyRef: c.tokenId,
        identityRef: c.userId,
        tool,
      });
      return decision.refuse ? decision.code : null;
    },
    // The shared core's `safeAudit` catches a synchronous throw only; the outbox insert is async, so an uncaught
    // rejection would come from every call made while the database is down.
    audit: (event) =>
      void enqueueMcpCallOut({
        v: MCP_EVENT_VERSION,
        app: "recall",
        requestId: `arc_${randomBytes(12).toString("hex")}`,
        keyRef: event.ctx.tokenId,
        identityRef: event.ctx.userId,
        tool: event.tool,
        status: event.status,
        errorCode: event.errorCode,
        bytesIn: event.bytesIn,
        bytesOut: event.bytesOut,
        startedAt: event.startedAt.toISOString(),
        finishedAt: event.finishedAt.toISOString(),
      }).catch((err) => console.warn("[mcp] audit outbox insert failed:", err)),
  });
}
