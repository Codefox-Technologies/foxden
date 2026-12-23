/**
 * A real agent loop over Anthropic's Messages API, with `fetch` (no SDK dependency) and
 * `ANTHROPIC_API_KEY`. The model is the newest the key serves in a family (`--model`, default "opus"),
 * read live, never pinned. Library's own server instructions are its system prompt. The cost is an
 * estimate from list prices, never a bill.
 */
import { McpClient, type Credential, type McpTool, type Post } from "./client";

export interface ModelUsage {
  model: string;
  turns: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  /** Estimated from the tokens at list prices; null for a model with no price below. */
  cost_usd: number | null;
  stopped: string | null;
}

export interface ModelRun {
  label: string;
  recordInfo(): Record<string, unknown>;
  run(prompt: string, post: Post, credential: Credential): Promise<{ answer: string; usage: ModelUsage }>;
}

const SYSTEM =
  "You are an agent working in an organisation's Library (its wiki and company brain), connected to Library's MCP server. " +
  "Do the task you are given with the tools. Nobody will answer questions while you work, so act on what the tools tell you, and stop when the task is done or cannot be done. " +
  "End with a short reply: for a question, the answer itself; otherwise what you did, and anything you could not do.";

const API = "https://api.anthropic.com";
const VERSION = "2026-10-21";

/** List prices in US dollars per million tokens: an estimate for the report, never billing. */
const PRICES_AS_OF = "2026-10-06";
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

function costOf(model: string, u: Pick<ModelUsage, "input_tokens" | "output_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens">): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return (u.input_tokens * p.input + u.output_tokens * p.output + u.cache_read_input_tokens * p.cacheRead + u.cache_creation_input_tokens * p.cacheWrite) / 1_000_000;
}

async function newestModel(apiKey: string, want: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const served: Array<{ id: string; created_at: string }> = [];
  let after: string | null = null;
  do {
    const res = await fetchImpl(`${API}/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`, { headers: { "x-api-key": apiKey, "anthropic-version": VERSION } });
    if (!res.ok) throw new Error(`/v1/models answered HTTP ${res.status}`);
    const page = (await res.json()) as { data: Array<{ id: string; created_at: string }>; has_more: boolean; last_id: string | null };
    served.push(...page.data);
    after = page.has_more ? page.last_id : null;
  } while (after);
  if (served.some((m) => m.id === want)) return want;
  const family = served.filter((m) => m.id.includes(want)).sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (!family.length) throw new Error(`the key serves no model matching "${want}" (it serves ${served.map((m) => m.id).join(", ")})`);
  return family[0]!.id;
}

interface Block {
  type: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  text?: string;
}

/**
 * The whole of each answer is kept in the conversation (thinking included), so the history only ever grows
 * at its end.
 */
async function messagesLoop(opts: {
  apiKey: string;
  model: string;
  effort: string;
  system: string;
  tools: McpTool[];
  prompt: string;
  client: Pick<McpClient, "call">;
  maxTokens: number;
  maxTurns: number;
  fetchImpl?: typeof fetch;
}): Promise<{ answer: string; usage: ModelUsage }> {
  const f = opts.fetchImpl ?? fetch;
  const tools = opts.tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema }));
  const messages: Array<{ role: "user" | "assistant"; content: unknown }> = [{ role: "user", content: opts.prompt }];
  const usage: ModelUsage = { model: opts.model, turns: 0, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cost_usd: null, stopped: null };
  const spent = () => usage.input_tokens + usage.output_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens;
  let answer = "";
  for (;;) {
    if (usage.turns >= opts.maxTurns) {
      usage.stopped = `turn cap (${opts.maxTurns})`;
      break;
    }
    if (spent() >= opts.maxTokens) {
      usage.stopped = `token cap (${opts.maxTokens})`;
      break;
    }
    const body = JSON.stringify({ model: opts.model, max_tokens: 16_000, system: opts.system, tools, messages, output_config: { effort: opts.effort }, cache_control: { type: "ephemeral" } });
    let res: Response | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await f(`${API}/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": opts.apiKey, "anthropic-version": VERSION }, body });
      if (res.status !== 429 && res.status < 500) break;
      const wait = Number(res.headers.get("retry-after")) || 2 ** attempt * 5;
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
    if (!res!.ok) throw new Error(`/v1/messages answered HTTP ${res!.status}: ${(await res!.text()).slice(0, 300)}`);
    const msg = (await res!.json()) as { content: Block[]; stop_reason: string; model?: string; usage: Record<string, number | undefined> };
    usage.turns++;
    usage.input_tokens += msg.usage.input_tokens ?? 0;
    usage.output_tokens += msg.usage.output_tokens ?? 0;
    usage.cache_read_input_tokens += msg.usage.cache_read_input_tokens ?? 0;
    usage.cache_creation_input_tokens += msg.usage.cache_creation_input_tokens ?? 0;
    if (msg.model) usage.model = msg.model;
    messages.push({ role: "assistant", content: msg.content });
    const text = msg.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n").trim();
    if (text) answer = text;
    const calls = msg.content.filter((b) => b.type === "tool_use");
    if (msg.stop_reason === "refusal") {
      usage.stopped = "the model refused";
      break;
    }
    if (msg.stop_reason !== "tool_use" || !calls.length) break;
    // Every result of one turn goes back in one message.
    const results = [];
    for (const call of calls) {
      try {
        const r = await opts.client.call(call.name!, call.input ?? {});
        results.push({ type: "tool_result", tool_use_id: call.id, content: r.text || JSON.stringify(r.data), ...(r.isError ? { is_error: true } : {}) });
      } catch (e) {
        results.push({ type: "tool_result", tool_use_id: call.id, content: e instanceof Error ? e.message : String(e), is_error: true });
      }
    }
    messages.push({ role: "user", content: results });
  }
  usage.cost_usd = costOf(usage.model, usage);
  return { answer, usage };
}

export async function modelRunner(opts: { model?: string; maxTokens?: string; maxTurns?: string; effort?: string }): Promise<ModelRun> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new Error("the model driver needs ANTHROPIC_API_KEY: an Anthropic API key (in CI, the repository secret LIBRARY_EVAL_ANTHROPIC_API_KEY)");
  const maxTokens = Number(opts.maxTokens ?? 600_000);
  const maxTurns = Number(opts.maxTurns ?? 40);
  const want = opts.model ?? "opus";
  const effort = opts.effort ?? "medium";
  const model = await newestModel(apiKey, want);
  return {
    label: `the Messages API, ${model} (newest "${want}" served), effort ${effort}, at most ${maxTokens} tokens and ${maxTurns} turns a task, cost estimated at list prices of ${PRICES_AS_OF}`,
    recordInfo: () => ({ model, effort, token_cap: maxTokens, turn_cap: maxTurns, prices_as_of: PRICES_AS_OF }),
    async run(prompt, post, credential) {
      const client = new McpClient(post, credential);
      const { instructions } = await client.guide();
      const tools = await client.listTools();
      return messagesLoop({ apiKey, model, effort, system: `${SYSTEM}\n\nLibrary's instructions for agents:\n\n${instructions}`, tools, prompt, client, maxTokens, maxTurns });
    },
  };
}
