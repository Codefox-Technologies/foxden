/**
 * Which MCP revision a request is on. The 2026-07-28 revision is stateless: version and capabilities travel in
 * `params._meta`, results carry `resultType`, lists say how long they stay fresh, and `MCP-Protocol-Version`,
 * `Mcp-Method` and `Mcp-Name` must match the body.
 * Anything else is legacy and must be served as it always was: `initialize` answers, nothing gains a field, no
 * status changes. Dependency-free.
 */

/** The stateless revision: version and capabilities on every request. */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";
/** The handshake revisions this core has always spoken, newest first. `initialize` answers one of these. */
export const LEGACY_PROTOCOL_VERSIONS: readonly string[] = ["2025-06-18", "2025-03-26", "2024-11-05"];
/** Every version a suite server speaks, as `server/discover` and a version refusal list them. */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [MODERN_PROTOCOL_VERSION, ...LEGACY_PROTOCOL_VERSIONS];

export const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
export const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

/** The headers do not match the body, or one the revision requires is missing (HTTP 400). */
export const HEADER_MISMATCH = -32020;
/** The request names a version this server does not speak (HTTP 400); `data` lists the ones it does. */
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

/**
 * Always `private`: servers list differently by caller, and a shared cache must never hand one person's list to
 * another. A few minutes keeps a client current across a deploy or a role change.
 */
export const MCP_LIST_TTL_MS = 5 * 60_000;

export interface McpRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface McpImplementation {
  name: string;
  version: string;
  title?: string;
}

const objectOrEmpty = (value: unknown): Record<string, unknown> =>
  (typeof value === "object" && value !== null && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** Which era one request is on, or why it is malformed. */
export type Revision = { ok: true; modern: false } | { ok: true; modern: true; version: string } | { ok: false; error: McpRpcError };

/**
 * No version in `params._meta`, or an older one, is a legacy request. A modern one must also carry the client's
 * capabilities.
 */
export function requestRevision(params: unknown): Revision {
  const meta = objectOrEmpty(objectOrEmpty(params)._meta);
  const version = meta[META_PROTOCOL_VERSION];
  if (version === undefined) return { ok: true, modern: false };
  if (typeof version !== "string") {
    return { ok: false, error: { code: -32602, message: `params._meta["${META_PROTOCOL_VERSION}"] must be a string.` } };
  }
  if (LEGACY_PROTOCOL_VERSIONS.includes(version)) return { ok: true, modern: false };
  if (version !== MODERN_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: {
        code: UNSUPPORTED_PROTOCOL_VERSION,
        message: "Unsupported protocol version",
        data: { supported: [...SUPPORTED_PROTOCOL_VERSIONS], requested: version.slice(0, 64) },
      },
    };
  }
  const capabilities = meta[META_CLIENT_CAPABILITIES];
  if (typeof capabilities !== "object" || capabilities === null || Array.isArray(capabilities)) {
    return {
      ok: false,
      error: { code: -32602, message: `params._meta["${META_CLIENT_CAPABILITIES}"] is required on every ${version} request.` },
    };
  }
  return { ok: true, modern: true, version };
}

/**
 * A modern request gets `resultType: "complete"`, the server's identity in `_meta` and, for a list or discovery,
 * how long it stays fresh. A legacy one gets the result untouched.
 */
export function modernResult(
  result: Record<string, unknown>,
  serverInfo: McpImplementation,
  cacheable = false,
): Record<string, unknown> {
  return {
    ...result,
    resultType: "complete",
    _meta: { ...objectOrEmpty(result._meta), [META_SERVER_INFO]: serverInfo },
    ...(cacheable ? { ttlMs: MCP_LIST_TTL_MS, cacheScope: "private" } : {}),
  };
}

export function discoverResult(o: {
  serverInfo: McpImplementation;
  capabilities: Record<string, unknown>;
  instructions?: string;
}): Record<string, unknown> {
  return modernResult(
    {
      supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      capabilities: o.capabilities,
      ...(o.instructions !== undefined ? { instructions: o.instructions } : {}),
    },
    o.serverInfo,
    true,
  );
}

/** The body field each named method mirrors into `Mcp-Name`. */
const NAME_FIELD: Record<string, string> = { "tools/call": "name", "prompts/get": "name", "resources/read": "uri" };

const SENTINEL = /^=\?base64\?(.*)\?=$/;

function decodeHeaderValue(value: string): string {
  const encoded = SENTINEL.exec(value);
  return encoded ? Buffer.from(encoded[1]!, "base64").toString("utf8") : value;
}

/**
 * What a modern request must pass before anything reads it: a gateway may route on a header, so one that disagrees
 * with the body is refused, and so is a header naming 2026-07-28 on a body that does not. Answer the refusal with
 * HTTP 400. Legacy requests and notifications pass untouched.
 */
export function mcpHeaderRefusal(
  headers: { get(name: string): string | null },
  body: unknown,
): { jsonrpc: "2.0"; id: string | number; error: McpRpcError } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const msg = body as { id?: unknown; method?: unknown; params?: unknown };
  if (typeof msg.id !== "string" && typeof msg.id !== "number") return null;
  const refuse = (message: string) => ({ jsonrpc: "2.0" as const, id: msg.id as string | number, error: { code: HEADER_MISMATCH, message } });
  const header = headers.get("mcp-protocol-version");
  const revision = requestRevision(msg.params);
  if (!revision.ok) return null; // the core answers it: a version refusal lists what this server speaks.
  if (!revision.modern) {
    return header === MODERN_PROTOCOL_VERSION
      ? refuse(`Header mismatch: MCP-Protocol-Version is ${MODERN_PROTOCOL_VERSION} but params._meta names no protocol version.`)
      : null;
  }
  if (header !== revision.version) {
    return refuse(
      header === null
        ? "Header mismatch: MCP-Protocol-Version is required."
        : `Header mismatch: MCP-Protocol-Version '${header.slice(0, 32)}' does not match params._meta '${revision.version}'.`,
    );
  }
  const method = typeof msg.method === "string" ? msg.method : "";
  const sentMethod = headers.get("mcp-method");
  if (sentMethod !== method) {
    return refuse(
      sentMethod === null
        ? "Header mismatch: Mcp-Method is required."
        : `Header mismatch: Mcp-Method '${sentMethod.slice(0, 64)}' does not match body value '${method.slice(0, 64)}'.`,
    );
  }
  const field = NAME_FIELD[method];
  if (field) {
    const value = objectOrEmpty(msg.params)[field];
    const named = typeof value === "string" ? value : "";
    const sentName = headers.get("mcp-name");
    if (sentName === null) return refuse("Header mismatch: Mcp-Name is required.");
    if (decodeHeaderValue(sentName) !== named) {
      return refuse(`Header mismatch: Mcp-Name '${sentName.slice(0, 64)}' does not match body value '${named.slice(0, 64)}'.`);
    }
  }
  return null;
}

/**
 * A legacy request keeps its 200. A modern one gets 400 for a malformed or wrongly versioned request and a header
 * mismatch, and 404 for an unknown method; everything else (an unknown tool too) is 200.
 */
export function mcpHttpStatus(body: unknown, response: { error?: { code: number } }): number {
  const code = response.error?.code;
  if (code === undefined) return 200;
  if (code === HEADER_MISMATCH || code === UNSUPPORTED_PROTOCOL_VERSION) return 400;
  const revision = requestRevision(objectOrEmpty(body).params);
  if (!revision.ok) return 400;
  if (!revision.modern) return 200;
  return code === -32601 ? 404 : 200;
}
