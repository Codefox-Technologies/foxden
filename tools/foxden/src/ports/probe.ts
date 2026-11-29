/**
 * The one network call `foxden mcp` makes itself: a JSON-RPC `initialize`
 * POST to an MCP server, to say whether the address Claude was just handed
 * actually answers as one. Every suite server is Streamable HTTP and
 * stateless, so one POST is the
 * whole handshake: no session, no SSE stream to hold open.
 * A port, not a bare `fetch`, so the suite can assert the four verdicts with
 * no network. It sends no credential: the `codefox` gateway signs in through
 * the browser, so a 401 before sign-in is the expected answer.
 */
import { computeVersion } from "../version.ts";

/**
 *   reachable   : answered a JSON-RPC document (2xx, `jsonrpc: "2.0"`)
 *   unauthorised: 401/403, the server is there and wants a sign-in
 *   not-mcp     : something answered, but not as an MCP server (a 404 page,
 *                  an HTML login, a proxy's 502)
 *   unreachable : nothing answered: DNS, TLS, a refused connection, timeout
 */
export type ProbeOutcome = "reachable" | "unauthorised" | "not-mcp" | "unreachable";

export interface ProbePort {
  probe(url: string, timeoutMs: number): Promise<ProbeOutcome>;
}

export const PROBE_TIMEOUT_MS = 5000;

/** `fetch`-backed. Bun ships fetch, so this is dependency-free. */
export class FetchProbe implements ProbePort {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async probe(url: string, timeoutMs: number): Promise<ProbeOutcome> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      // Streamable HTTP servers may insist the client accepts both.
      accept: "application/json, text/event-stream",
    };
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "foxden", version: computeVersion() },
      },
    });
    try {
      const res = await this.fetchImpl(url, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 401 || res.status === 403) return "unauthorised";
      if (!res.ok) return "not-mcp";
      return isJsonRpc(await res.text()) ? "reachable" : "not-mcp";
    } catch {
      return "unreachable";
    }
  }
}

/** A JSON-RPC 2.0 document: as a plain body, or as the `data:` line of an
 * SSE frame, which is the other body shape the transport allows. */
export function isJsonRpc(text: string): boolean {
  const candidates = [text.trim()];
  for (const line of text.split("\n")) {
    if (line.startsWith("data:")) candidates.push(line.slice("data:".length).trim());
  }
  return candidates.some((c) => {
    try {
      const doc = JSON.parse(c) as { jsonrpc?: unknown };
      return doc !== null && typeof doc === "object" && doc.jsonrpc === "2.0";
    } catch {
      return false;
    }
  });
}
