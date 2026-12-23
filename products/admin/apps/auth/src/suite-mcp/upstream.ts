/**
 * A product speaks no MCP: its tools sit behind `POST /api/suite/tools` (`serveToolEndpoint` in
 * `@codefox/shared/mcp/server.ts`), one JSON body signed with a 60-second token minted for that one product.
 * Returns a closed outcome, never throws.
 */

import { TOOL_SESSION_HEADER } from "@codefox/shared/mcp/server.ts";

interface RpcMessage {
  result?: unknown;
  error?: { code: string | number; message: string };
}

export type RpcOutcome =
  | { kind: "ok"; message: RpcMessage }
  | { kind: "http"; status: number; message?: RpcMessage["error"]; retryAfterSec?: number }
  | { kind: "timeout" }
  /** `sent`: the connection was lost after it was made, so the request may have arrived. */
  | { kind: "network"; sent: boolean }
  | { kind: "bad_response" };

interface RpcOptions {
  url: string;
  token: string;
  method: string;
  params?: Record<string, unknown>;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  /** A product that keeps no sessions ignores it. */
  session?: string;
}

export async function rpc(opts: RpcOptions): Promise<RpcOutcome> {
  let res: Response;
  try {
    res = await opts.fetchImpl(opts.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${opts.token}`,
        "content-type": "application/json",
        accept: "application/json",
        ...(opts.session ? { [TOOL_SESSION_HEADER]: opts.session } : {}),
      },
      body: JSON.stringify({ method: opts.method, ...(opts.params ? { params: opts.params } : {}) }),
      signal: AbortSignal.timeout(opts.timeoutMs),
      redirect: "error",
    });
  } catch (e) {
    return failed(e);
  }

  if (res.status === 429) {
    await res.body?.cancel().catch(() => {});
    const header = Number(res.headers.get("retry-after"));
    return { kind: "http", status: 429, ...(Number.isFinite(header) && header > 0 ? { retryAfterSec: Math.ceil(header) } : {}) };
  }
  if (res.status >= 500) {
    await res.body?.cancel().catch(() => {});
    return { kind: "http", status: res.status };
  }

  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    return failed(e);
  }
  const message = parseMessage(text.slice(0, res.ok ? Infinity : 64_000));
  // A 400 with the product's error is an answer: the request reached the tools and was refused there.
  if (res.status === 400 && message?.error) return { kind: "ok", message };
  if (!res.ok) return message?.error ? { kind: "http", status: res.status, message: message.error } : { kind: "http", status: res.status };
  return message ? { kind: "ok", message } : { kind: "bad_response" };
}

/** The failures of a connection that was never made: nothing was sent. Any other may have come after the request. */
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

function failed(e: unknown): RpcOutcome {
  const { name, cause } = (e ?? {}) as { name?: unknown; cause?: { code?: unknown } };
  if (name === "TimeoutError" || name === "AbortError") return { kind: "timeout" };
  return { kind: "network", sent: !NEVER_CONNECTED.has(String(cause?.code)) };
}

function parseMessage(text: string): RpcMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const msg = parsed as { result?: unknown; error?: unknown };
  if ("result" in msg) return { result: msg.result };
  const error = msg.error as { code?: unknown; message?: unknown } | undefined;
  if (error && (typeof error.code === "string" || typeof error.code === "number") && typeof error.message === "string") {
    return { error: { code: error.code, message: error.message } };
  }
  return null;
}
