/**
 * Reads `Authorization: Bearer <token>`, or `x-api-key` / `x-auth-token`, which claude.ai accepts as static
 * headers. Authorization wins when present, even if it fails later: a request never gets a second chance with a
 * different header. Query-string tokens are never read: the MCP spec forbids them, and URLs end up in logs.
 */

/** Header names, lower-case, in the order they are consulted. */
export const MCP_CREDENTIAL_HEADERS = ["authorization", "x-api-key", "x-auth-token"] as const;

/** The credential a request carries, or null. `get` reads a header by (case-insensitive) name. */
export function readMcpCredential(get: (name: string) => string | null | undefined): string | null {
  const auth = get("authorization");
  if (auth != null && auth.trim() !== "") {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    return m ? m[1]!.trim() : null;
  }
  for (const name of MCP_CREDENTIAL_HEADERS.slice(1)) {
    const v = get(name)?.trim();
    if (v) return v.replace(/^Bearer\s+/i, "").trim() || null;
  }
  return null;
}
