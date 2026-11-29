/**
 * MCP protocol revisions: which ones the suite's servers speak, and how one request says which it is on.
 *
 * The 2026-07-28 revision (https://modelcontextprotocol.io/specification/2026-07-28/changelog) made MCP
 * stateless. There is no `initialize` handshake and no `Mcp-Session-Id`: every request carries its
 * protocol version and the client's capabilities in `params._meta`, every result carries a
 * `resultType`, lists say how long they stay fresh (`ttlMs`, `cacheScope`), and `server/discover` is
 * how a client learns the server's versions, capabilities and instructions up front. On Streamable
 * HTTP the version travels again in `MCP-Protocol-Version`, and the method and tool name in `Mcp-Method`
 * and `Mcp-Name`, which must match the body.
 *
 * The spec calls a server that speaks both eras "dual-era", and every suite server is one:
 *
 * - **Modern:** a request whose `_meta` names 2026-07-28 is served statelessly by that revision.
 * - **Legacy:** anything else (no `_meta` version, or an older one) is served exactly as before:
 *   `initialize` still answers, nothing gains a field, no status changes. Older clients never notice.
 *
 * Pure and dependency-free, like `server.ts`: the shared core and Admin's `codefox` gateway (a server to
 * its clients and a client of every product) read the same rules from here.
 */

/** The stateless revision: version and capabilities on every request. */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";
/** The handshake revisions this core has always spoken, newest first. `initialize` answers one of these. */
export const LEGACY_PROTOCOL_VERSIONS: readonly string[] = ["2025-06-18", "2025-03-26", "2024-11-05"];
/** Every version a suite server speaks, as `server/discover` and a version refusal list them. */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [MODERN_PROTOCOL_VERSION, ...LEGACY_PROTOCOL_VERSIONS];

export const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
export const META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
export const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

/** The headers do not match the body, or one the revision requires is missing (HTTP 400). */
export const HEADER_MISMATCH = -32020;
/** The request names a version this server does not speak (HTTP 400); `data` lists the ones it does. */
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

/**
 * How long a client may treat `tools/list`, `prompts/list` or `server/discover` as fresh. A deploy is
 * what changes a server's tools, and a role change what changes who sees which, so a few minutes keeps a
 * client current without it asking on every turn. Always `private`: several servers list differently by
 * caller (Admin by role, the gateway by person), and a shared cache must never hand one person's list to
 * another.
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
 * A request's revision, read from its `params._meta`. No version there is a legacy request (every
 * client before 2026-07-28 sends none), and so is an older version named there. A modern request must
 * also carry the client's capabilities; a version this server does not speak is refused with the list
 * it does.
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
 * A result as a modern request gets it: `resultType: "complete"`, the server's identity in `_meta`,
 * and, for a list or discovery, how long it stays fresh. A legacy request gets the result untouched.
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

/** `server/discover`'s answer: every version this server speaks, its capabilities, identity and instructions. */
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
const HEADER_SAFE = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;

/** A header value as the spec encodes it: as-is when it is plain ASCII, else the `=?base64?…?=` sentinel. */
export function encodeMcpHeaderValue(value: string): string {
  return HEADER_SAFE.test(value) && !SENTINEL.test(value) ? value : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function decodeHeaderValue(value: string): string {
  const encoded = SENTINEL.exec(value);
  return encoded ? Buffer.from(encoded[1]!, "base64").toString("utf8") : value;
}

/**
 * The HTTP check a modern request must pass before anything reads it: `MCP-Protocol-Version` equal to
 * the version in `_meta`, `Mcp-Method` equal to the method, and `Mcp-Name` equal to the tool, prompt or
 * resource it names (the spec's server validation: a gateway may route on a header, so a header that
 * says one thing while the body does another is refused). A header naming 2026-07-28 on a body that
 * does not is refused too. Answer the refusal with HTTP 400. Legacy requests and notifications pass
 * untouched, so nothing an older client sends is newly refused.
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
 * The HTTP status for one answer. A legacy request keeps the 200 it always had; a modern one gets the
 * statuses 2026-07-28 names: 400 for a malformed or wrongly versioned request and a header mismatch,
 * 404 for a method this server does not have. Everything else (a tool's answer, an unknown tool) is 200.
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

/** `params._meta` for a modern request from `clientInfo`, which asks for no optional client capability. */
export function modernRequestMeta(clientInfo: McpImplementation): Record<string, unknown> {
  return { [META_PROTOCOL_VERSION]: MODERN_PROTOCOL_VERSION, [META_CLIENT_CAPABILITIES]: {}, [META_CLIENT_INFO]: clientInfo };
}

/** The headers a modern Streamable HTTP request carries for `method` (and the tool or prompt it names). */
export function modernRequestHeaders(method: string, params: Record<string, unknown> = {}): Record<string, string> {
  const field = NAME_FIELD[method];
  const named = field ? params[field] : undefined;
  return {
    "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
    "mcp-method": method,
    ...(typeof named === "string" ? { "mcp-name": encodeMcpHeaderValue(named) } : {}),
  };
}

/**
 * Whether a 4xx answer to a modern request came from a modern server, which a dual-era client corrects
 * for rather than falling back to `initialize` (spec: basic/transports/streamable-http, Backward
 * Compatibility): a version refusal, a header mismatch, or a 404 that is a JSON-RPC "method not found".
 * Anything else (an older server refusing the header, an empty body) means the server is legacy.
 */
export function isModernRefusal(status: number, error: { code: number } | undefined): boolean {
  if (!error) return false;
  if (error.code <= -32020 && error.code >= -32099) return true;
  return status === 404 && error.code === -32601;
}
