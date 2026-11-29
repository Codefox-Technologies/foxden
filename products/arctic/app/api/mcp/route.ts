import { NextResponse } from "next/server";
import { mcpGetResponse, serveMcpPost } from "@codefox/shared/mcp/server.ts";
import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { looksLikeSuiteToken, validateSuiteToken, type McpAuthCtx } from "@/lib/mcp-suite-token";
import { handleMcpMessage } from "@/lib/mcp-server";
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
 * The MCP endpoint: Streamable HTTP transport, stateless flavor, served by
 * the suite's shared transport (`@codefox/shared/mcp/server.ts`).
 *
 * it is the `foxden` gateway's backend and nothing else:
 * people connect to the one suite server in Admin (`/api/suite/mcp`), which
 * forwards each `arctic_<tool>` call here with a 60-second suite token
 * (lib/mcp-suite-token). That token is the only bearer accepted. Arctic's own
 * MCP OAuth server and its `rcl_at_` grants are gone, so with
 * `CODEFOX_AUTH_ISSUER` unset every call is refused with a bare 401.
 *
 * The token is read by the shared `readMcpCredential` (`Authorization: Bearer`,
 * else `x-api-key` / `x-auth-token`). Each request is answered with a single
 * JSON body (no SSE, so GET answers 405).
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
  return serveMcpPost(req, { authenticate, dispatch });
}

function dispatch(body: unknown, ctx: McpAuthCtx) {
  return handleMcpMessage(body, ctx, recallToolset, {
    // Fleet-wide MCP audit rail (products/arctic/lib/mcp-directives.ts). All
    // three hooks are cheap no-ops when the console isn't wired (missing
    // CODEFOX_AUTH_ORIGIN / CODEFOX_AUTH_FEED_SECRET), and none is allowed to
    // fail the request path — the shared core swallows a throwing audit or
    // maintenance hook, and a throwing refusal read fails CLOSED (the call is
    // refused as `directive_unavailable`, where it used to escape as a 500).
    maintenance: () => runMcpMaintenanceIfStale(),
    checkRefusal: async ({ ctx: c, tool }) => {
      const decision = await shouldRefuseArcticMcpCall({
        keyRef: c.tokenId,
        identityRef: c.userId,
        tool,
      });
      return decision.refuse ? decision.code : null;
    },
    // The shared core's `safeAudit` catches a synchronous throw only; the
    // outbox insert is async, so its rejection is caught here or it becomes
    // an unhandled rejection on every call made while the database is down.
    audit: (event) =>
      void enqueueMcpCallOut({
        v: MCP_EVENT_VERSION,
        app: "recall",
        // Per-app unique. crypto.randomBytes is cheap and collision-free at
        // any conceivable Arctic throughput; the outbox is drained fast enough
        // that we do not need to tie the id back to a meeting.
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

export function GET() {
  return mcpGetResponse();
}
