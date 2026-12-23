import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { serveToolEndpoint, type ToolResponse } from "@codefox/shared/mcp/server.ts";
import type { AuthenticatedCaller } from "./suite-auth";
import type { FennecTools } from "./server";

/**
 * `POST /api/suite/tools`: a plain JSON endpoint the gateway calls, not an MCP server. Auth is **per
 * user**: the gateway's 60-second suite token (`suite-auth.ts`) names the user every write is attributed
 * to, and whose role gates the admin-only tools. Anything else is the bare 401.
 */

export const MAX_BODY_BYTES = 1_000_000;

/**
 * The only tools that may exceed `MAX_BODY_BYTES`: a client's document arrives as base64 inside the body.
 * Must match Admin's list (`products/admin/apps/auth/src/suite-mcp/body.ts`); nginx's `/api/suite/tools`
 * limit sits above the ceiling, so the gateway reads this answer, not nginx's page.
 */
export const LARGE_BODY_TOOLS: ReadonlySet<string> = new Set(["add_document", "add_document_version"]);

/** 36 MiB: a 25 MiB file as base64 (34.95 MB) and its other arguments. */
export const LARGE_BODY_MAX_BYTES = 36 * 1024 * 1024;

/** One `tools/call` to a tool allowed a large body. */
function allowsLargeBody(body: unknown): boolean {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const msg = body as { method?: unknown; params?: { name?: unknown } | null };
  return msg.method === "tools/call" && typeof msg.params?.name === "string" && LARGE_BODY_TOOLS.has(msg.params.name);
}

export interface ToolEndpointDeps {
  /** The user a presented bearer token authenticates, or null. */
  authenticate: (token: string) => Promise<AuthenticatedCaller | null>;
  /** Writes attributed to the caller, their role gating admin-only tools. */
  toolsFor: (caller: AuthenticatedCaller) => FennecTools;
  /**
   * Whether the documents module is on, the only thing a large body is for. Off, nothing past the ordinary
   * cap is read. Asked per request: the module is a Workspace setting.
   */
  largeBodies: () => boolean;
  /** The business clock's settings row. */
  beforeRequest?: () => Promise<void>;
}

export function createToolEndpoint(deps: ToolEndpointDeps): (req: Request) => Promise<Response> {
  return (req) =>
    serveToolEndpoint<AuthenticatedCaller>(req, {
      maxBytes: deps.largeBodies() ? LARGE_BODY_MAX_BYTES : MAX_BODY_BYTES,
      async authenticate(r) {
        const token = readMcpCredential((name) => r.headers.get(name));
        const caller = token ? await deps.authenticate(token) : null;
        return (
          caller ??
          new Response(JSON.stringify({ error: { code: "unauthorized", message: "Unauthorized" } }), {
            status: 401,
            headers: { "content-type": "application/json", "www-authenticate": 'Bearer realm="fennec-tools"' },
          })
        );
      },
      async dispatch(body, caller, r): Promise<ToolResponse> {
        // A declared length over the ordinary cap is refused unless it is one of the two document tools.
        const declared = Number(r.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > MAX_BODY_BYTES && !allowsLargeBody(body)) {
          return {
            error: {
              code: "bad_request",
              message: "Payload too large: a request is at most 1 MB, except a single add_document or add_document_version call, which may be up to 36 MiB.",
            },
          };
        }
        await deps.beforeRequest?.();
        return deps.toolsFor(caller).handle(body);
      },
    });
}
