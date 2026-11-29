import { NextResponse } from "next/server";
import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { mcpBearerChallenge } from "@codefox/shared/mcp/oauth.ts";
import { mcpHeaderRefusal, mcpHttpStatus } from "@codefox/shared/mcp/revision.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { authenticateSuiteKey } from "@/modules/mcp-keys/service";
import { SUITE_MCP_PATH } from "@/modules/mcp-oauth/service";
import { randomUUID } from "node:crypto";
import { clientSession, handleSuiteMessage, namesSession, SESSION_HEADER, ToolCache } from "@/suite-mcp/gateway";
import { FILE_BODY_TOOLS, LARGE_BODY_TOOLS, readSuiteBody } from "@/suite-mcp/body";
import { suiteGatewayDeps } from "@/suite-mcp/deps";
import { parseListingMode, parseToolFilter } from "@/suite-mcp/toolsets";

/**
 * `POST /api/suite/mcp` — the `foxden` MCP: one server, one sign-in, every
 * product the person holds. Streamable HTTP, stateless, POST-only, like each
 * product's own server; the protocol core is `src/suite-mcp/gateway.ts`.
 *
 * **Authentication is a `cfs_` key** (`authenticateSuiteKey`), minted by the
 * OAuth token endpoint after the person consented to scope `suite`. A `cfa_`
 * console key is refused here, and a `cfs_` key is refused on `/api/mcp` — the
 * prefix and the key row's `resource` both say which door it opens.
 *
 * **The gateway holds no powers.** Per upstream request it mints a 60-second
 * `foxden-mcp+jwt` token for that one product (`createSuiteMinter`), and the
 * product resolves the person by `app_user_id` and applies their own role.
 * Which products appear is read from the database on every request: live
 * grant + linked account + known origin (`resolveReach`). Admin's console
 * tools are served in-process, as the caller, only to a `management` holder,
 * through the same hooks `/api/mcp` uses.
 *
 * **Invariant 1 still holds.** No product calls this service during one of its
 * requests; this is a person's client calling in, like a browser, and the
 * products are called *by* it with a token they verify offline against the
 * JWKS they already cache.
 */
export const dynamic = "force-dynamic";

/** Process-wide: upstream tool lists per identity and product, ~60 s. */
const toolCache = new ToolCache();

function unauthorized(): NextResponse {
  const challenge = `${mcpBearerChallenge(
    appUrl(`/.well-known/oauth-protected-resource${SUITE_MCP_PATH}`),
    "foxden",
  )}, scope="suite"`;
  return NextResponse.json(
    { error: "unauthorized" },
    { status: 401, headers: { "WWW-Authenticate": challenge, "cache-control": "no-store" } },
  );
}

export async function POST(request: Request) {
  if (env().MCP_DISABLED) {
    return NextResponse.json({ error: "mcp_disabled" }, { status: 503 });
  }

  // `Authorization: Bearer`, else `x-api-key`, else `x-auth-token` — the shared
  // reader, as on every suite server. A present Authorization header wins even
  // when it is bad: a request never gets a second try with another header.
  const token = readMcpCredential((name) => request.headers.get(name));
  if (!token) return unauthorized();

  // Authenticate BEFORE reading the body.
  const caller = await authenticateSuiteKey(db, token);
  if (!caller) return unauthorized();

  // At most 1 MB, except a single call to one of LARGE_BODY_TOOLS or FILE_BODY_TOOLS (`suite-mcp/body.ts`).
  const read = await readSuiteBody(request);
  if (!read.ok) {
    return read.status === 413
      ? NextResponse.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: `Payload too large: a request is at most 1 MB, except a single call to one of ${[...LARGE_BODY_TOOLS].join(", ")}, which may be up to 36 MiB, and one of ${[...FILE_BODY_TOOLS].join(", ")}, up to 14 MiB (a larger file goes up by foxden_upload_file's upload_url).`,
            },
          },
          { status: 413, headers: { connection: "close" } },
        )
      : NextResponse.json(
          { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
          { status: 400 },
        );
  }

  // `?apps=fennec,corsac` / `?toolset=sales` / `?readonly=true` narrow what this connection lists and routes.
  // `?mode=compact` lists only the gateway's own tools and reaches the rest through its tool index.
  const params = new URL(request.url).searchParams;
  const parsed = parseToolFilter(params);
  const mode = parseListingMode(params);
  if (!parsed.ok || !mode.ok) {
    const message = !parsed.ok ? parsed.message : !mode.ok ? mode.message : "";
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32602, message } }, { status: 400 });
  }

  // A 2026-07-28 request's headers must match its body; an older one has none to check.
  const refused = mcpHeaderRefusal(request.headers, read.body);
  if (refused) return NextResponse.json(refused, { status: 400, headers: { "cache-control": "no-store" } });

  const session = clientSession(request.headers.get(SESSION_HEADER));
  const response = await handleSuiteMessage(
    read.body,
    suiteGatewayDeps(caller, { cache: toolCache, schedules: true, filter: parsed.filter, compact: mode.compact, session }),
  );
  if (!response) return new NextResponse(null, { status: 202 });
  // A handshake names the client's session, which it sends back on every request and the gateway passes
  // on to each product call (`GatewayDeps.session`). Nothing keeps it: it is a random id, not state.
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (namesSession(read.body, response)) headers[SESSION_HEADER] = randomUUID();
  return NextResponse.json(response, { status: mcpHttpStatus(read.body, response), headers });
}

export async function GET() {
  return NextResponse.json(
    { error: "method_not_allowed", message: "POST JSON-RPC messages to this endpoint." },
    { status: 405, headers: { allow: "POST" } },
  );
}
