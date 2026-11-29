import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { buildServer, type AuditContext, type CrmReadLayer, type CrmWriteLayer } from "./server";

/**
 * Fennec MCP over **Streamable HTTP**: the backend the `codefox` suite gateway
 * forwards `fennec_<tool>` calls to. Same `buildServer(crm, write)` as before;
 * the surface is HTTP framing + bearer auth (the gateway's per-call token).
 *
 * Auth is **per-user**: the presented bearer token is resolved to the user it
 * belongs to (`authenticate`), and that user's write layer (`writeFor(userId)`)
 * is what the request gets — so every write is attributed to the real caller, not
 * a shared identity. Reads use the shared read layer.
 *
 * Stateless: a fresh MCP server + transport per request
 * (`sessionIdGenerator: undefined`) so concurrent clients never collide on
 * JSON-RPC request ids; `enableJsonResponse` returns a plain JSON body. The
 * factory takes its dependencies as functions so it is unit-testable with fakes
 * and no DB, mirroring `buildServer`.
 */
export interface AuthenticatedCaller {
  userId: string;
  role: string;
  /** Used as `keyRef` in the fleet-wide MCP audit rail: `codefox_gateway`
   *  for every call (`SUITE_GATEWAY_KEY_ID`). */
  keyId: string;
}

interface McpHttpOptions {
  crm: CrmReadLayer;
  /** Resolve a presented bearer token to the user it authenticates, or null. */
  authenticate: (token: string) => Promise<AuthenticatedCaller | null>;
  /**
   * The `codefox` gateway's address (Admin `/api/suite/mcp`), named in every
   * 401 so a client still holding an old `fmk_` key or Fennec OAuth token
   * learns where to reconnect instead of reading a bare "Unauthorized"
   * (Bastian's agents). Unset (no Admin issuer): the bare 401.
   */
  gatewayUrl?: string;
  /** Build the write/actor layer for an authenticated caller (writes attributed
   *  to them; the caller's role gates admin-only tools). */
  writeFor: (caller: AuthenticatedCaller) => CrmWriteLayer;
  /** Optional: build the per-request MCP audit context — one call, one row in
   *  the outbox. Omit to disable the fleet-wide audit rail (unit-test path). */
  auditFor?: (caller: AuthenticatedCaller) => AuditContext;
  /**
   * Optional modules this instance has switched on. Their tools are registered;
   * a switched-off module's are not, so `tools/list` describes the instance a
   * key is actually talking to. `undefined` still means all of them — the
   * unit-test path.
   *
   * REQUIRED rather than optional, and `| undefined` rather than `?`, so that a
   * caller has to DECIDE. The whole module gate on this transport was one
   * optional argument: delete the line in `http.ts` that fills it and every
   * switched-off module's tools come back, with nothing anywhere going red. A
   * required field is checked by the compiler, which beats a test that
   * remembers to look.
   */
  enabledModules: readonly string[] | undefined;
  /**
   * Integrations this instance has credentials for. Their tools are registered;
   * an unconfigured integration's are not, for the same reason as
   * `enabledModules` — an agent's tool list should describe the instance, and
   * six Lusha tools that can only answer "no API key" describe nothing.
   *
   * Required for the same reason, and `undefined` means all of them.
   */
  enabledIntegrations: readonly string[] | undefined;
  /** Path the MCP endpoint is mounted at (default "/mcp"). */
  path?: string;
  /**
   * Hosts allowed in the Host header. When set, DNS-rebinding protection is
   * enabled. Leave undefined locally; set it to the public hostname in prod.
   */
  allowedHosts?: string[];
}

/**
 * The credential this request carries: `Authorization: Bearer`, or claude.ai's
 * static "Request headers" names (`x-api-key`, `x-auth-token`). One reader for
 * the suite (`@codefox/shared/mcp/credential.ts`) — Authorization, when
 * present, decides alone, so a bad one never falls through to another header.
 */
function extractCredential(req: IncomingMessage): string | null {
  return readMcpCredential((name) => {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  });
}

// MCP JSON-RPC payloads are tiny; cap the in-memory body so a huge POST can't OOM
// the process. Defense in depth behind nginx's own client_max_body_size — this is
// the only limit on any path that doesn't front the server with nginx (local dev).
const MAX_BODY_BYTES = 1_000_000;

/**
 * The tools that may carry a file. A client's document arrives as
 * `fileBase64` inside the JSON-RPC body, and a 25 MB file is about 35 MB of
 * base64, so these two, and only these two, are read up to
 * `LARGE_BODY_MAX_BYTES`. Every other call keeps the 1 MB cap: the body is read
 * to the larger ceiling, then refused with 413 unless it is a single
 * `tools/call` naming one of these. Admin's suite gateway forwards them as
 * `fennec_add_document` and `fennec_add_document_version` and holds the same
 * list (`products/admin/apps/auth/src/suite-mcp/body.ts`); nginx's `/mcp`
 * location sits above the ceiling so this answer, not nginx's page, is what a
 * client reads.
 */
export const LARGE_BODY_TOOLS: ReadonlySet<string> = new Set(["add_document", "add_document_version"]);

/** 36 MiB: a 25 MiB file as base64 (34.95 MB) and its other arguments. */
export const LARGE_BODY_MAX_BYTES = 36 * 1024 * 1024;

class BodyTooLargeError extends Error {}

/** Whether a parsed body is one `tools/call` to a tool allowed a large body. */
function allowsLargeBody(body: unknown): boolean {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const msg = body as { method?: unknown; params?: { name?: unknown } | null };
  return msg.method === "tools/call" && typeof msg.params?.name === "string" && LARGE_BODY_TOOLS.has(msg.params.name);
}

/**
 * `largeBodies`: whether this instance has the documents module on, which is
 * the only thing a large body is for (the risk review). Off, the
 * ceiling is the ordinary cap and nothing past it is read.
 */
async function readJsonBody(req: IncomingMessage, largeBodies: boolean): Promise<unknown> {
  const ceiling = largeBodies ? LARGE_BODY_MAX_BYTES : MAX_BODY_BYTES;
  // A declared length over the ceiling is refused before a byte is read.
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > ceiling) throw new BodyTooLargeError();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const buf = c as Buffer;
    size += buf.length;
    // Stop buffering once over the cap (backpressure bounds the socket buffer);
    // let the handler send 413 rather than destroying the socket mid-request.
    if (size > ceiling) throw new BodyTooLargeError();
    chunks.push(buf);
  }
  if (chunks.length === 0) return undefined;
  const raw = Buffer.concat(chunks).toString("utf8");
  if (size <= MAX_BODY_BYTES) return raw ? JSON.parse(raw) : undefined; // throws on bad JSON -> caught by caller
  // Over the ordinary cap: only a document upload may be this large, and a body
  // that does not even parse is simply too large.
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new BodyTooLargeError();
  }
  if (!allowsLargeBody(body)) throw new BodyTooLargeError();
  return body;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const rpcError = (code: number, message: string) => ({
  jsonrpc: "2.0" as const,
  error: { code, message },
  id: null,
});

export function createMcpHttpServer(opts: McpHttpOptions): Server {
  const path = opts.path ?? "/mcp";
  const dnsProtection = Boolean(opts.allowedHosts?.length);
  const largeBodies = opts.enabledModules === undefined || opts.enabledModules.includes("documents");

  return createServer(async (req, res) => {
    try {
      const url = (req.url ?? "").split("?", 1)[0];

      // Unauthenticated liveness probe — for the load balancer / compose healthcheck.
      if (req.method === "GET" && url === "/health") {
        return sendJson(res, 200, { ok: true });
      }

      if (url !== path) {
        return sendJson(res, 404, rpcError(-32601, "Not found"));
      }

      // Authenticate BEFORE reading the body, so an unauthorized request never
      // reaches the MCP machinery. Resolve the token to its user.
      const token = extractCredential(req);
      const auth = token ? await opts.authenticate(token) : null;
      if (!auth) {
        if (!opts.gatewayUrl) {
          res.setHeader("WWW-Authenticate", 'Bearer realm="fennec-mcp"');
          return sendJson(res, 401, rpcError(-32001, "Unauthorized"));
        }
        const why = `Fennec's MCP is reached only through the codefox gateway: connect ${opts.gatewayUrl} instead`;
        res.setHeader("WWW-Authenticate", `Bearer realm="fennec-mcp", error="invalid_token", error_description="${why}"`);
        return sendJson(res, 401, rpcError(-32001, `Unauthorized. ${why}.`));
      }

      let body: unknown;
      try {
        body = await readJsonBody(req, largeBodies);
      } catch (e) {
        if (e instanceof BodyTooLargeError) {
          // The client may still be sending the oversized body; close the socket
          // after responding so the half-drained connection doesn't linger.
          if (!res.headersSent) {
            res.writeHead(413, { "content-type": "application/json", connection: "close" });
            res.end(
              JSON.stringify(
                rpcError(
                  -32600,
                  largeBodies
                    ? "Payload too large: a request is at most 1 MB, except a single add_document or add_document_version call, which may be up to 36 MiB."
                    : "Payload too large: a request is at most 1 MB.",
                ),
              ),
            );
          }
          return;
        }
        return sendJson(res, 400, rpcError(-32700, "Parse error"));
      }

      // Which app a key connects from, so a report like "my tool can read but
      // not write" (Bastian) can be traced to the client that said it.
      for (const m of Array.isArray(body) ? body : [body]) {
        const msg = m as { method?: unknown; params?: { clientInfo?: { name?: unknown; version?: unknown } } } | null;
        if (msg?.method === "initialize") {
          const safe = (v: unknown) => String(v ?? "?").replace(/[^\x20-\x7e]/g, "?").slice(0, 80);
          console.error(
            `[mcp-http] ${auth.keyId} (${auth.userId}) connected from ${safe(msg.params?.clientInfo?.name)} ${safe(msg.params?.clientInfo?.version)}`,
          );
        }
      }

      // Writes are attributed to the authenticated user (per-caller identity);
      // the caller (with role) also gates admin-only tools inside buildServer.
      const server = buildServer(
        opts.crm,
        opts.writeFor(auth),
        auth,
        opts.auditFor ? opts.auditFor(auth) : undefined,
        opts.enabledModules,
        opts.enabledIntegrations,
      );
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        enableDnsRebindingProtection: dnsProtection,
        allowedHosts: opts.allowedHosts,
      });
      // Tear the per-request server + transport down when the response closes,
      // so nothing (and no DB handle via the shared client) is held open.
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      console.error("[mcp-http] request error:", err);
      if (!res.headersSent) sendJson(res, 500, rpcError(-32603, "Internal error"));
    }
  });
}
