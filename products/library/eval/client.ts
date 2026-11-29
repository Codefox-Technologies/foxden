/**
 * The evaluation's MCP client: one JSON-RPC message per POST to `/api/mcp`, as every connected client sends them, and
 * a meter on the transport that sees every `tools/call`. The transport is either Library's own route handler, called in this process
 * with a real `Request` (auth, rate limit, session and audit rail included: nothing is stood in for), or a running
 * server's address. Both drivers count through the same meter, so a scripted run and a model's run are counted alike.
 */

/** What a transport does: POST one body, answer the response. */
export type Post = (body: unknown, headers: Record<string, string>) => Promise<Response>;

/**
 * The bearer each call sends: a fixed string, or a function minting one per call, as the `foxden` gateway signs a
 * fresh single-use token for every call (the only credential /api/mcp accepts).
 */
export type Credential = string | (() => Promise<string>);

/** Library's route, in this process. Imported late: the route reads the environment when it first runs. */
export async function routePost(base: string): Promise<Post> {
  const route = await import("@/app/api/mcp/route");
  return (body, headers) => route.POST(new Request(`${base}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
}

export interface ToolResult {
  /** The tool's refusal, or a JSON-RPC error (an unknown tool, a malformed call). */
  isError: boolean;
  /** `structuredContent`, or `{}`. */
  data: Record<string, any>;
  /** The text block, as a model reads it. */
  text: string;
  /** The refusal's code (`proposals-only`, `invalid-argument`, ...), when there is one. */
  code: string | null;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** One `tools/call`, as the meter saw it. */
export interface CallRecord {
  tool: string;
  args: Record<string, unknown>;
  refused: boolean;
  code: string | null;
  /** Why the result could not be used, when it could not. */
  deadEnd: string | null;
}

/**
 * The refusals an agent cannot get past on its own: they need a person, a setting or a tool Library does not have.
 * Every other refusal (a bad argument, a stale base, a reused key, a quote found twice, an id it mistyped) tells the
 * agent what to send instead, so it is counted as a refusal but not as a dead end.
 */
export const DEAD_END_CODES: ReadonlySet<string> = new Set([
  "proposals-only",
  "forbidden",
  "mirrored",
  "credential-flagged",
  "refused",
  "too-large",
  "over-quota",
  "too-many",
  "purged",
  "not-offered",
  "flagged",
]);

export class Meter {
  readonly calls: CallRecord[] = [];
  /** Steps a task needs that no tool offers: each is a dead end with no call behind it. */
  readonly missing: string[] = [];

  record(tool: string, args: Record<string, unknown>, result: ToolResult): void {
    const deadEnd = result.isError && result.code && DEAD_END_CODES.has(result.code) ? `refused ${result.code}` : null;
    this.calls.push({ tool, args, refused: result.isError, code: result.code, deadEnd });
  }

  /** Marks the latest call's result as one the agent could not use. */
  unusable(why: string): void {
    const last = this.calls.at(-1);
    if (last && !last.deadEnd) last.deadEnd = why;
  }

  get refusals(): number {
    return this.calls.filter((c) => c.refused).length;
  }

  /** Unusable calls and missing tools; an unfinished task adds one more in the score. */
  get deadEnds(): string[] {
    return [...this.calls.filter((c) => c.deadEnd).map((c) => `${c.tool}: ${c.deadEnd}`), ...this.missing.map((m) => `no tool: ${m}`)];
  }
}

/** A JSON-RPC answer to `tools/call`, as the caller reads it. */
export function toResult(answer: { result?: any; error?: { code: number; message: string } }): ToolResult {
  if (answer.error) return { isError: true, data: {}, text: answer.error.message, code: `jsonrpc:${answer.error.code}` };
  const text = (answer.result?.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("\n");
  const data = (answer.result?.structuredContent ?? {}) as Record<string, any>;
  const isError = answer.result?.isError === true;
  return { isError, data, text, code: isError ? (typeof data.error === "string" ? data.error : "error") : null };
}

/**
 * The transport, counted: every `tools/call` that passes through it is recorded with its answer, whoever makes it (a
 * script, the model loop, or a client like Claude Code through the bridge).
 */
export function metered(post: Post, meter: Meter): Post {
  return async (body, headers) => {
    const res = await post(body, headers);
    const msg = body as { method?: string; params?: { name?: string; arguments?: Record<string, unknown> } } | null;
    if (msg?.method === "tools/call") {
      const answer = res.ok ? await res.clone().json() : { error: { code: res.status, message: `HTTP ${res.status}` } };
      meter.record(String(msg.params?.name), msg.params?.arguments ?? {}, toResult(answer));
    }
    return res;
  };
}

const PROTOCOL_VERSION = "2025-06-18";

export class McpClient {
  private sessionId: string | null = null;
  private nextId = 1;

  constructor(
    private readonly post: Post,
    private readonly credential: Credential,
  ) {}

  private async headers(): Promise<Record<string, string>> {
    const bearer = typeof this.credential === "string" ? this.credential : await this.credential();
    return { authorization: `Bearer ${bearer}`, ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}) };
  }

  private async rpc(method: string, params: Record<string, unknown> = {}): Promise<{ result?: any; error?: { code: number; message: string } }> {
    const res = await this.post({ jsonrpc: "2.0", id: this.nextId++, method, params }, await this.headers());
    const session = res.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    if (res.status === 429) throw new Error(`rate limited on ${method}: the evaluation makes more calls a minute than one person may`);
    if (!res.ok) throw new Error(`${method} answered HTTP ${res.status}`);
    return (await res.json()) as { result?: any; error?: { code: number; message: string } };
  }

  /** `initialize`, as a client opens a session: answers the server's instructions. */
  async initialize(): Promise<{ instructions: string }> {
    const r = await this.rpc("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "library-eval", version: "1" } });
    if (r.error) throw new Error(`initialize: ${r.error.message}`);
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }, await this.headers());
    return { instructions: String(r.result?.instructions ?? "") };
  }

  async listTools(): Promise<McpTool[]> {
    const r = await this.rpc("tools/list");
    if (r.error) throw new Error(`tools/list: ${r.error.message}`);
    return r.result.tools as McpTool[];
  }

  async call(tool: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    return toResult(await this.rpc("tools/call", { name: tool, arguments: args }));
  }
}
