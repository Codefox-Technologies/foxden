/**
 * One `{ method, params }` body per POST to `/api/suite/tools`, as the gateway sends them, over Library's
 * own route handler in this process or a running server's address. Both drivers count through the same
 * meter, so a scripted run and a model's run are counted alike.
 */

export type Post = (body: unknown, headers: Record<string, string>) => Promise<Response>;

/**
 * A fixed string, or a function minting one per call: the gateway signs a fresh single-use token for every
 * call, the only credential /api/suite/tools accepts.
 */
export type Credential = string | (() => Promise<string>);

/** Library's route, in this process. Imported late: the route reads the environment when it first runs. */
export async function routePost(base: string): Promise<Post> {
  const route = await import("@/app/api/suite/tools/route");
  return (body, headers) => route.POST(new Request(`${base}/api/suite/tools`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
}

export interface ToolResult {
  isError: boolean;
  data: Record<string, any>;
  text: string;
  code: string | null;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface CallRecord {
  tool: string;
  args: Record<string, unknown>;
  refused: boolean;
  code: string | null;
  deadEnd: string | null;
}

/**
 * Refusals that need a person, a setting or a tool Library does not have. Every other refusal tells the
 * agent what to send instead, so it is not a dead end.
 */
const DEAD_END_CODES: ReadonlySet<string> = new Set([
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
  readonly missing: string[] = [];

  record(tool: string, args: Record<string, unknown>, result: ToolResult): void {
    const deadEnd = result.isError && result.code && DEAD_END_CODES.has(result.code) ? `refused ${result.code}` : null;
    this.calls.push({ tool, args, refused: result.isError, code: result.code, deadEnd });
  }

  unusable(why: string): void {
    const last = this.calls.at(-1);
    if (last && !last.deadEnd) last.deadEnd = why;
  }

  get refusals(): number {
    return this.calls.filter((c) => c.refused).length;
  }

  get deadEnds(): string[] {
    return [...this.calls.filter((c) => c.deadEnd).map((c) => `${c.tool}: ${c.deadEnd}`), ...this.missing.map((m) => `no tool: ${m}`)];
  }
}

function toResult(answer: { result?: any; error?: { code: string | number; message: string } }): ToolResult {
  if (answer.error) return { isError: true, data: {}, text: answer.error.message, code: `error:${answer.error.code}` };
  const text = (answer.result?.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("\n");
  const data = (answer.result?.structuredContent ?? {}) as Record<string, any>;
  const isError = answer.result?.isError === true;
  return { isError, data, text, code: isError ? (typeof data.error === "string" ? data.error : "error") : null };
}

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

export class McpClient {
  /** The session the gateway would send for this client (`x-foxden-session`): one per client, so its writes revert as one. */
  private readonly sessionId = `eval-${crypto.randomUUID()}`;

  constructor(
    private readonly post: Post,
    private readonly credential: Credential,
  ) {}

  private async headers(): Promise<Record<string, string>> {
    const bearer = typeof this.credential === "string" ? this.credential : await this.credential();
    return { authorization: `Bearer ${bearer}`, "x-foxden-session": this.sessionId };
  }

  private async rpc(method: string, params: Record<string, unknown> = {}): Promise<{ result?: any; error?: { code: string; message: string } }> {
    const res = await this.post({ method, params }, await this.headers());
    if (res.status === 429) throw new Error(`rate limited on ${method}: the evaluation makes more calls a minute than one person may`);
    if (!res.ok) throw new Error(`${method} answered HTTP ${res.status}`);
    return (await res.json()) as { result?: any; error?: { code: string; message: string } };
  }

  async guide(): Promise<{ instructions: string }> {
    const r = await this.rpc("guide");
    if (r.error) throw new Error(`guide: ${r.error.message}`);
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
