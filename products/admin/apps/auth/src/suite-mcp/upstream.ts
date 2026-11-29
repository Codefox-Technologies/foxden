/**
 * One JSON-RPC request to a product's own MCP server, as the person.
 *
 * Every suite server is stateless and POST-only (Streamable HTTP without
 * sessions), so the gateway sends `tools/list` and `tools/call` directly, with
 * no `initialize` first. A call carries the gateway client's own session as
 * `Mcp-Session-Id` when it has one (Library keeps AI sessions by it; every
 * other server ignores it). The two SDK servers (Fennec, Pulse)
 * refuse a POST whose `Accept` does not name both JSON and SSE, so both are
 * sent; they answer plain JSON (`enableJsonResponse`), but an SSE body is read
 * too in case one ever streams.
 *
 * **Both eras** (`@codefox/shared/mcp/revision.ts`). A request goes out on the
 * 2026-07-28 revision first: its `_meta` and its three headers. A product that
 * does not speak it (an SDK server on 2025-11-25 refuses the header with a 400
 * that is not a modern error) is asked again the old way, with no `_meta` and
 * no protocol header, and remembered as legacy for a while (`EraMemo`), so it
 * costs one extra request per product every few minutes, never one per call.
 * A suite token is single-use and the product read it before refusing, so the
 * second request carries a token of its own (`mint`).
 *
 * Returns a closed outcome, never throws: a refusal, a timeout and a bad body
 * each become a sentence the gateway puts in a tool result.
 */

import { isModernRefusal, modernRequestHeaders, modernRequestMeta, type McpImplementation } from "@codefox/shared/mcp/revision.ts";

export interface RpcMessage {
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export type RpcOutcome =
  | { kind: "ok"; message: RpcMessage }
  /** `message` is a JSON-RPC error the server put in a 4xx body, when it did. */
  | { kind: "http"; status: number; message?: RpcMessage["error"]; retryAfterSec?: number }
  | { kind: "timeout" }
  | { kind: "network" }
  | { kind: "bad_response" };

const REQUEST_ID = 1;

export type Era = "modern" | "legacy";

/** What the gateway last learned of one product's era; null when it has not asked lately. */
export interface EraMemo {
  get(): Era | null;
  set(era: Era): void;
}

/** The statuses at which a refusal of a modern request, without a modern error, means an older product. */
const FALLBACK_STATUSES = new Set([400, 404, 405]);

export interface RpcOptions {
  url: string;
  token: string;
  method: string;
  params?: Record<string, unknown>;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  /** The product's era as last learned; without one, every request tries the new revision first. */
  era?: EraMemo;
  /** A fresh token for the second, legacy request (the first one's is spent); without one, no second request. */
  mint?: () => Promise<string | null>;
  /** The gateway client's session, sent as `Mcp-Session-Id` (`GatewayDeps.session`); a product that keeps none ignores it. */
  session?: string;
}

/** Who the gateway says it is on a modern request (the legacy `initialize` for guides names the same). */
export const GATEWAY_CLIENT: McpImplementation = { name: "foxden-gateway", version: "1.0.0" };

export async function rpc(opts: RpcOptions): Promise<RpcOutcome> {
  if (opts.era?.get() === "legacy") return send(opts, opts.token, "legacy");
  const first = await send(opts, opts.token, "modern");
  if (first.kind === "http" && FALLBACK_STATUSES.has(first.status) && !isModernRefusal(first.status, first.message)) {
    opts.era?.set("legacy");
    const token = opts.mint ? await opts.mint().catch(() => null) : null;
    return token ? send(opts, token, "legacy") : first;
  }
  if (first.kind === "ok") opts.era?.set("modern");
  return first;
}

async function send(opts: RpcOptions, token: string, era: Era): Promise<RpcOutcome> {
  const params = era === "modern" ? { ...opts.params, _meta: modernRequestMeta(GATEWAY_CLIENT) } : opts.params;
  let res: Response;
  try {
    res = await opts.fetchImpl(opts.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(opts.session ? { "mcp-session-id": opts.session } : {}),
        ...(era === "modern" ? modernRequestHeaders(opts.method, opts.params) : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: REQUEST_ID,
        method: opts.method,
        ...(params ? { params } : {}),
      }),
      signal: AbortSignal.timeout(opts.timeoutMs),
      redirect: "error",
    });
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return name === "TimeoutError" || name === "AbortError" ? { kind: "timeout" } : { kind: "network" };
  }

  if (!res.ok) {
    if (res.status === 429) {
      await res.body?.cancel().catch(() => {});
      const header = Number(res.headers.get("retry-after"));
      return {
        kind: "http",
        status: 429,
        ...(Number.isFinite(header) && header > 0 ? { retryAfterSec: Math.ceil(header) } : {}),
      };
    }
    // A 4xx from an SDK server often carries the JSON-RPC error that says what
    // was wrong with the request (bad arguments); read it so the model can fix
    // its call. Anything else is drained unread so the connection is reusable.
    if (res.status >= 400 && res.status < 500) {
      const body = await res.text().catch(() => "");
      const error = parseMessage(body.slice(0, 64_000))?.error;
      return error ? { kind: "http", status: res.status, message: error } : { kind: "http", status: res.status };
    }
    await res.body?.cancel().catch(() => {});
    return { kind: "http", status: res.status };
  }

  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return name === "TimeoutError" || name === "AbortError" ? { kind: "timeout" } : { kind: "network" };
  }

  const message = (res.headers.get("content-type") ?? "").includes("text/event-stream")
    ? fromEventStream(text)
    : parseMessage(text);
  return message ? { kind: "ok", message } : { kind: "bad_response" };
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
  const error = msg.error as { code?: unknown; message?: unknown; data?: unknown } | undefined;
  if (error && typeof error.code === "number" && typeof error.message === "string") {
    return { error: { code: error.code, message: error.message, ...("data" in error ? { data: error.data } : {}) } };
  }
  return null;
}

/** The response to our request among an SSE body's `data:` events. */
function fromEventStream(text: string): RpcMessage | null {
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const parsed = JSON.parse(data) as { id?: unknown };
      if (parsed.id !== REQUEST_ID) continue;
    } catch {
      continue;
    }
    const message = parseMessage(data);
    if (message) return message;
  }
  return null;
}
