import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as backends from "../src/ai/backend.ts";
import { adminGatewayBackend, openRouterBackend, type LlmBackend } from "../src/ai/backend.ts";
import {
  AI_RETRY_POLICY,
  AiError,
  aiRetryDelayMs,
  type AiRetryPolicy,
  type ChatMessage,
  type CompletionRequest,
  type DetailedCompletion,
  type ToolSpec,
} from "../src/ai/core.ts";
import * as embedders from "../src/ai/embed.ts";
import { adminGatewayEmbedBackend, embedBackendFor, type EmbedBackend, type EmbedRequest } from "../src/ai/embed.ts";
import { AI_PROVIDER_IDS, aiProviderOffers, type AiProviderId } from "../src/ai/providers.ts";
import { chatBackendFor } from "../src/ai/vendor.ts";

/** The providers that chat: every one but the embeddings-only (Voyage, Cohere, Mistral). */
const CHAT_PROVIDER_IDS = AI_PROVIDER_IDS.filter((id) => aiProviderOffers(id, "chat"));

/**
 * "They should all act the same" (product owner): an operator may give any supported provider's key, and
 * every product must behave identically whichever provider is behind it. This suite is what holds the backends to
 * that. Each backend runs against a fake HTTP server speaking its provider's real wire dialect (Anthropic's Messages
 * API, OpenAI's `/chat/completions`, Admin's gateway), and every backend must meet the SAME expectations:
 *
 *  - the system prompt, the user turn, the tier's model, the token ceiling and the temperature arrive where the
 *    provider reads them, and the thinking effort arrives where the provider takes it (or nowhere, for an endpoint
 *    whose support is unknown);
 *  - a schema goes as the provider's native structured output where it has one, otherwise as the instruction, and
 *    either way the caller gets the bare JSON object back;
 *  - usage arrives as the same four numbers, whatever the provider called them;
 *  - truncation is reported for text and is an error for a schema;
 *  - a tool-use turn (tools offered, a call answered, the call's result sent back) means the same thing on every
 *    provider that serves it: the tool definitions and the history land in the provider's own shape, the call comes
 *    back as the same blocks with the same stop reason, and a request the provider cannot serve is refused with the
 *    same `AiError` before anything is sent;
 *  - auth failure, rate limit, overload, timeout, refusal, an empty answer and an unparseable schema answer are each
 *    one `AiError` kind, the same for every provider, with a code-shaped message that never carries the key or the
 *    vendor's free text; a caller's own abort is not a timeout.
 *
 * A backend added to `../src/ai/backend.ts`, or a provider added to `AI_PROVIDERS`, fails the coverage test at the
 * bottom until it is listed here and meets all of the above. No real key is used: every server is local.
 */

const KEY = "test-key-not-a-real-key";
const LEAK = "the client said their budget is 40k";
const MODELS = { fast: "vendor/model-fast", best: "vendor/model-best" } as const;
const SCHEMA = {
  name: "verdict",
  schema: { type: "object", properties: { ok: { type: "boolean" }, n: { type: "number" } }, required: ["ok", "n"] },
};
const ANSWER = { ok: true, n: 1 };

type Dialect = "messages" | "chat" | "admin";

/** What the fake answers next. `json` answers in whichever way the request asked for a schema. */
type Scenario =
  | "text"
  | "json"
  | "refusal"
  | "truncated"
  | "empty"
  | "no_json"
  | "auth"
  | "rate_limit"
  | "overloaded"
  | "rate_limit_long"
  | "slow"
  | "tool_call";

interface Seen {
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

interface Fake {
  base: string;
  seen: Seen[];
  scenario: Scenario;
  /** Answered first, one per request, before `scenario` takes over: how a provider is busy once and then answers. */
  queue: Scenario[];
  server: Server;
}

/** The usage every fake reports, in its own dialect's names, so that every backend must normalize to {@link USAGE}. */
const USAGE = { inputTokens: 10, outputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 4 };

/** Whether the request carried the schema as an instruction in its system prompt (rather than natively). */
function instructed(dialect: Dialect, body: Record<string, unknown>): boolean {
  const system =
    dialect === "chat"
      ? String((body.messages as { role: string; content: string }[])[0]?.content ?? "")
      : String(body.system ?? "");
  return system.includes("Respond with ONLY a single JSON object");
}

function nativeSchema(dialect: Dialect, body: Record<string, unknown>): boolean {
  if (dialect === "messages") return Boolean((body.output_config as { format?: unknown } | undefined)?.format);
  if (dialect === "chat") return Boolean(body.response_format);
  return false;
}

/** The answer text a model gives: bare JSON when asked natively, prose around an envelope when instructed. */
function modelText(dialect: Dialect, scenario: Scenario, body: Record<string, unknown>): string {
  if (scenario === "empty") return "";
  if (scenario === "no_json") return "I could not decide, sorry.";
  if (scenario === "truncated") return '{"ok": tr';
  if (scenario !== "json") return "Hello there.";
  // Admin's gateway always inlines the schema upstream, so its answer is shaped like an instructed one.
  if (dialect === "admin" || instructed(dialect, body)) return `Sure:\n\`\`\`json\n${JSON.stringify({ [SCHEMA.name]: ANSWER })}\n\`\`\``;
  if (nativeSchema(dialect, body)) return JSON.stringify(ANSWER);
  return "There was no schema in that request.";
}

/** Each dialect's error body for a status: a code the backend may surface, and free text it must never pass on. */
function errorBody(dialect: Dialect, code: string): string {
  if (dialect === "messages") return JSON.stringify({ type: "error", error: { type: code, message: `${LEAK} (${KEY})` } });
  if (dialect === "chat") return JSON.stringify({ error: { message: `${LEAK} (${KEY})`, type: "error", code } });
  return JSON.stringify({ error: code });
}

const ERRORS: Partial<Record<Scenario, { messages: number; chat: number; admin: number; code: string }>> = {
  auth: { messages: 401, chat: 401, admin: 401, code: "invalid_api_key" },
  rate_limit: { messages: 429, chat: 429, admin: 429, code: "rate_limit_exceeded" },
  // Anthropic says overloaded with its own 529; OpenAI-dialect vendors and Admin with a 503.
  overloaded: { messages: 529, chat: 503, admin: 503, code: "overloaded" },
};

function respond(dialect: Dialect, scenario: Scenario, body: Record<string, unknown>): { status: number; body: string } {
  if (scenario === "rate_limit_long") return { status: 429, body: errorBody(dialect, "rate_limit_exceeded") };
  const failure = ERRORS[scenario];
  if (failure) return { status: failure[dialect], body: errorBody(dialect, failure.code) };
  if (dialect === "admin" && scenario === "refusal") return { status: 422, body: JSON.stringify({ error: "anthropic_refusal" }) };

  const text = scenario === "refusal" ? "" : modelText(dialect, scenario, body);
  if (scenario === "tool_call" && dialect === "messages") {
    return {
      status: 200,
      body: JSON.stringify({
        model: body.model,
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } }],
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 4 },
      }),
    };
  }
  if (scenario === "tool_call" && dialect === "chat") {
    return {
      status: 200,
      body: JSON.stringify({
        model: body.model,
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup", arguments: '{"q":"x"}' } }],
            },
            finish_reason: "tool_calls",
          },
        ],
        usage: { prompt_tokens: 14, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 } },
      }),
    };
  }
  if (dialect === "messages") {
    return {
      status: 200,
      body: JSON.stringify({
        model: body.model,
        stop_reason: scenario === "refusal" ? "refusal" : scenario === "truncated" ? "max_tokens" : "end_turn",
        content: scenario === "refusal" ? [] : [{ type: "text", text }],
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 4 },
      }),
    };
  }
  if (dialect === "chat") {
    return {
      status: 200,
      body: JSON.stringify({
        model: body.model,
        choices: [
          {
            message: { role: "assistant", content: scenario === "refusal" ? null : text, refusal: scenario === "refusal" ? "I can't help with that." : null },
            finish_reason: scenario === "truncated" ? "length" : "stop",
          },
        ],
        // Cached input is part of prompt_tokens in this dialect: 14 in, 4 of them cached, is the 10 + 4 above.
        usage: { prompt_tokens: 14, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 } },
      }),
    };
  }
  if (scenario === "tool_call") {
    // Admin answers a v3 turn in the suite's own blocks, whichever vendor it routed to.
    return {
      status: 200,
      body: JSON.stringify({
        v: 2,
        text: "",
        provider: "admin-upstream",
        model: "routed-model",
        usage: USAGE,
        latencyMs: 7,
        content: [{ type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } }],
        stopReason: "tool_use",
      }),
    };
  }
  const offered = Array.isArray(body.tools);
  return {
    status: 200,
    body: JSON.stringify({
      ...(offered ? { content: text ? [{ type: "text", text }] : [], stopReason: scenario === "truncated" ? "max_tokens" : "end_turn" } : {}),
      v: 2,
      text,
      provider: "admin-upstream",
      model: "routed-model",
      usage: USAGE,
      latencyMs: 7,
      truncated: scenario === "truncated",
    }),
  };
}

async function startFake(dialect: Dialect, pathPrefix: string): Promise<Fake> {
  const fake = { seen: [] as Seen[], scenario: "text" as Scenario, queue: [] as Scenario[] } as Fake;
  fake.server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      fake.seen.push({ path: req.url ?? "", headers: req.headers, body });
      const scenario = fake.queue.shift() ?? fake.scenario;
      const answer = respond(dialect, scenario, body);
      const send = () => {
        if (res.destroyed) return;
        res.writeHead(answer.status, {
          "content-type": "application/json",
          // A provider asking for a wait far beyond any caller's patience.
          ...(scenario === "rate_limit_long" ? { "retry-after": "3600" } : {}),
        });
        res.end(answer.body);
      };
      if (scenario === "slow") setTimeout(send, 1_000);
      else send();
    });
  });
  await new Promise<void>((resolve) => fake.server.listen(0, "127.0.0.1", resolve));
  fake.base = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}${pathPrefix}`;
  return fake;
}

async function stopFake(fake: Fake): Promise<void> {
  fake.server.closeAllConnections();
  await new Promise<void>((resolve) => fake.server.close(() => resolve()));
}

interface Subject {
  /** The backend's name, which is also its error prefix and its `provider` on a completion. */
  name: string;
  dialect: Dialect;
  /** The fake's path prefix, so the backend's own path is exercised. */
  prefix: string;
  /** The path the backend must call. */
  path: string;
  make(base: string, retry?: AiRetryPolicy): LlmBackend;
  /** Where this provider is sent the schema: natively, or as the instruction. */
  schemaNative: boolean;
  modelAt?(body: Record<string, unknown>): unknown;
  maxTokensAt(body: Record<string, unknown>): unknown;
  /** Where the effort lands, or undefined when this provider is deliberately not sent it. */
  effortAt(body: Record<string, unknown>): unknown;
  sendsEffort: boolean;
  /** The provider's name on a completion (Admin says which vendor it routed to). */
  provider: string;
  authorized(headers: IncomingMessage["headers"]): boolean;
}

const systemOf = (dialect: Dialect, body: Record<string, unknown>): string =>
  dialect === "chat" ? String((body.messages as { content: string }[])[0]!.content) : String(body.system);
const userOf = (dialect: Dialect, body: Record<string, unknown>): string =>
  dialect === "chat"
    ? String((body.messages as { role: string; content: string }[])[1]!.content)
    : dialect === "messages"
      ? String((body.messages as { content: string }[])[0]!.content)
      : String(body.user);

const bearer = (h: IncomingMessage["headers"]) => h.authorization === `Bearer ${KEY}`;
const chatSubject = (id: Exclude<AiProviderId, "anthropic">, over: Partial<Subject>): Subject => ({
  name: id,
  dialect: "chat",
  prefix: "/v1",
  path: "/v1/chat/completions",
  make: (base, retry) => chatBackendFor(id, { apiKey: KEY, models: MODELS, baseUrl: base, retry }),
  schemaNative: false,
  modelAt: (b) => b.model,
  maxTokensAt: (b) => b.max_tokens,
  effortAt: () => undefined,
  sendsEffort: false,
  provider: id,
  authorized: bearer,
  ...over,
});

const SUBJECTS: Subject[] = [
  {
    name: "anthropic",
    dialect: "messages",
    prefix: "",
    path: "/v1/messages",
    make: (base, retry) => chatBackendFor("anthropic", { apiKey: KEY, models: MODELS, baseUrl: base, retry }),
    schemaNative: true,
    modelAt: (b) => b.model,
    maxTokensAt: (b) => b.max_tokens,
    effortAt: (b) => (b.output_config as { effort?: unknown } | undefined)?.effort,
    sendsEffort: true,
    provider: "anthropic",
    authorized: (h) => h["x-api-key"] === KEY,
  },
  chatSubject("openai", {
    schemaNative: true,
    // OpenAI's reasoning models refuse `max_tokens`.
    maxTokensAt: (b) => b.max_completion_tokens,
    effortAt: (b) => b.reasoning_effort,
    sendsEffort: true,
  }),
  chatSubject("google", { schemaNative: true, effortAt: (b) => b.reasoning_effort, sendsEffort: true }),
  chatSubject("openrouter", { effortAt: (b) => (b.reasoning as { effort?: unknown } | undefined)?.effort, sendsEffort: true }),
  chatSubject("groq", {}),
  chatSubject("xai", {}),
  // Azure OpenAI reads `api-key`; the key is sent there too, to the same host and nowhere else.
  chatSubject("openai-compatible", { authorized: (h) => bearer(h) && h["api-key"] === KEY }),
  {
    // The Messages-dialect OpenRouter backend Arctic-era code built on; held to the same contract.
    name: "openrouter-messages",
    dialect: "messages",
    prefix: "/api/v1",
    path: "/api/v1/messages",
    make: (base, retry) => openRouterBackend({ apiKey: KEY, models: MODELS, baseUrl: base, retry }),
    schemaNative: true,
    modelAt: (b) => b.model,
    maxTokensAt: (b) => b.max_tokens,
    effortAt: (b) => (b.output_config as { effort?: unknown } | undefined)?.effort,
    sendsEffort: true,
    provider: "openrouter",
    authorized: bearer,
  },
  {
    name: "admin",
    dialect: "admin",
    prefix: "",
    path: "/api/llm/complete",
    make: (base, retry) => adminGatewayBackend({ baseUrl: base, app: "fennec", signRequest: () => "sig", retry }),
    // Admin is sent the schema as a field and inlines it upstream; the backend extracts the answer.
    schemaNative: false,
    maxTokensAt: (b) => b.maxTokens,
    effortAt: (b) => b.effort,
    sendsEffort: true,
    provider: "admin-upstream",
    authorized: (h) => h["x-codefox-app"] === "fennec" && h["x-codefox-signature"] === "sig",
  },
];

/** The name each error and completion carries: OpenRouter's two dialects are one provider. */
const errorName = (s: Subject) => (s.name === "openrouter-messages" ? "openrouter" : s.name);

/** The suite's retry policy with waits short enough for a test; the rules are the same as {@link AI_RETRY_POLICY}'s. */
const QUICK_RETRY: AiRetryPolicy = { attempts: 3, baseDelayMs: 1, maxDelayMs: 50, retryOn: ["rate_limit", "overloaded"] };

const BASE: CompletionRequest = { system: "You are terse.", user: "Say hello.", maxTokens: 321, tier: "fast", temperature: 0.2 };

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected the call to fail");
}

describe.each(SUBJECTS)("backend conformance: $name", (subject) => {
  let fake: Fake;
  let backend: LlmBackend;
  const name = errorName(subject);

  let retrying: LlmBackend;

  beforeAll(async () => {
    fake = await startFake(subject.dialect, subject.prefix);
    // Without retries, so each failure below is one request; the retry rules have their own tests at the end.
    backend = subject.make(fake.base, { ...QUICK_RETRY, attempts: 1 });
    retrying = subject.make(fake.base, QUICK_RETRY);
  });
  afterAll(async () => stopFake(fake));
  beforeEach(() => {
    fake.seen.length = 0;
    fake.queue.length = 0;
    fake.scenario = "text";
  });

  const last = () => fake.seen.at(-1)!;

  it("delivers the system prompt, the user turn, the tier's model, the ceiling and the temperature, authenticated", async () => {
    await backend.complete({ ...BASE, tier: "best" });
    const { path, headers, body } = last();
    expect(path).toBe(subject.path);
    expect(subject.authorized(headers)).toBe(true);
    expect(systemOf(subject.dialect, body)).toBe(BASE.system);
    expect(userOf(subject.dialect, body)).toBe(BASE.user);
    expect(subject.maxTokensAt(body)).toBe(321);
    expect(body.temperature).toBe(0.2);
    if (subject.modelAt) expect(subject.modelAt(body)).toBe(MODELS.best);
    // Admin is told the tier and never a model: it routes spend itself.
    else expect(body).toMatchObject({ tier: "best" }), expect(body).not.toHaveProperty("model");
  });

  it("sends no temperature or effort that the caller did not set", async () => {
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast" });
    const { body } = last();
    expect(body.temperature).toBeUndefined();
    expect(subject.effortAt(body)).toBeUndefined();
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body).not.toHaveProperty("reasoning");
  });

  it(`puts the effort where the provider takes it${subject.sendsEffort ? "" : " (nowhere: support is unknown)"}`, async () => {
    await backend.complete({ ...BASE, effort: "high" });
    expect(subject.effortAt(last().body)).toBe(subject.sendsEffort ? "high" : undefined);
    if (!subject.sendsEffort) expect(JSON.stringify(last().body)).not.toContain('"high"');
  });

  it("answers text with the same completion shape and the same four usage numbers", async () => {
    const out: DetailedCompletion = await backend.completeDetailed!(BASE);
    expect(out).toMatchObject({ text: "Hello there.", provider: subject.provider, usage: USAGE, truncated: false });
    expect(typeof out.latencyMs).toBe("number");
    expect(out.model).toBe(subject.modelAt ? MODELS.fast : "routed-model");
    expect(await backend.complete(BASE)).toBe("Hello there.");
  });

  it(`sends the schema ${subject.schemaNative ? "natively" : "as the instruction"} and returns the bare JSON object`, async () => {
    fake.scenario = "json";
    const text = await backend.complete({ ...BASE, schema: SCHEMA });
    expect(JSON.parse(text)).toEqual(ANSWER);
    const { body } = last();
    if (subject.dialect === "admin") {
      expect(body.schema).toEqual(SCHEMA);
      expect(String(body.system)).toBe(BASE.system);
    } else {
      expect(nativeSchema(subject.dialect, body)).toBe(subject.schemaNative);
      expect(instructed(subject.dialect, body)).toBe(!subject.schemaNative);
    }
    // completeDetailed answers the same text: no caller has to know which way the schema went.
    expect(JSON.parse((await backend.completeDetailed!({ ...BASE, schema: SCHEMA })).text)).toEqual(ANSWER);
  });

  const TOOLS: ToolSpec[] = [
    { name: "lookup", description: "Find a thing", inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } },
    { name: "other", inputSchema: { type: "object", properties: {} } },
  ];
  const HISTORY: ChatMessage[] = [
    { role: "user", content: "find x" },
    { role: "assistant", content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "call_1", content: "found it" }] },
  ];
  const TURN: CompletionRequest = { ...BASE, user: "", messages: HISTORY, tools: TOOLS };

  if (subject.dialect === "admin") {
    // Admin's gateway serves tool use (contract v3): it forwards the suite's blocks and answers in them, so the
    // vendor's own dialect is the gateway's business, tested in Admin against these same backends.
    it("sends a tool-use turn as v3, with the history, the tools and the choice in the suite's blocks", async () => {
      await backend.completeDetailed!({ ...TURN, toolChoice: { type: "any" }, cache: true });
      const { body } = last();
      expect(body).toMatchObject({ v: 3, user: "", messages: HISTORY, tools: TOOLS, toolChoice: { type: "any" }, cache: true });
    });

    it("answers a call as the same blocks and stop reason as every other backend", async () => {
      fake.scenario = "tool_call";
      const out = await backend.completeDetailed!(TURN);
      expect(out).toMatchObject({ text: "", stopReason: "tool_use", usage: USAGE });
      expect(out.content).toEqual([{ type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } }]);
    });

    it("ends a plain answer to a tool-offering turn as end_turn, with its text as a block", async () => {
      const out = await backend.completeDetailed!(TURN);
      expect(out).toMatchObject({ text: "Hello there.", stopReason: "end_turn" });
      expect(out.content).toEqual([{ type: "text", text: "Hello there." }]);
    });

    it("reports a turn cut off by the ceiling as max_tokens, not as an error", async () => {
      fake.scenario = "truncated";
      const out = await backend.completeDetailed!(TURN);
      expect(out.stopReason).toBe("max_tokens");
      expect(out.truncated).toBe(true);
    });

    it("keeps a plain completion on v2, with no tool fields: an older Admin still answers it", async () => {
      await backend.completeDetailed!(BASE);
      const { body } = last();
      expect(body.v).toBe(2);
      expect(body.user).toBe(BASE.user);
      for (const key of ["messages", "tools", "toolChoice", "cache"]) expect(body).not.toHaveProperty(key);
    });

    it("refuses tools together with a schema before sending anything, as every backend does", async () => {
      const err = await failure(backend.completeDetailed!({ ...TURN, schema: SCHEMA }));
      expect(err).toMatchObject({ kind: "bad_request", message: `${name}_tools_and_schema` });
      expect(fake.seen).toHaveLength(0);
    });
  } else {
    it("offers tools in the provider's shape and answers a call as the same blocks and stop reason", async () => {
      fake.scenario = "tool_call";
      const out = await backend.completeDetailed!({ ...TURN, messages: [HISTORY[0]!] });
      const { body } = last();
      if (subject.dialect === "messages") {
        expect(body.tools).toEqual([
          { name: "lookup", description: "Find a thing", input_schema: TOOLS[0]!.inputSchema },
          { name: "other", input_schema: TOOLS[1]!.inputSchema },
        ]);
      } else {
        expect(body.tools).toEqual([
          { type: "function", function: { name: "lookup", description: "Find a thing", parameters: TOOLS[0]!.inputSchema } },
          { type: "function", function: { name: "other", parameters: TOOLS[1]!.inputSchema } },
        ]);
      }
      expect(out).toMatchObject({ text: "", stopReason: "tool_use", usage: USAGE });
      expect(out.content).toEqual([{ type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } }]);
    });

    it("sends the history, the call and its result, in the provider's own turn shape", async () => {
      await backend.completeDetailed!(TURN);
      const sent = last().body.messages as Record<string, unknown>[];
      if (subject.dialect === "messages") {
        expect(sent).toEqual([
          { role: "user", content: "find x" },
          { role: "assistant", content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "found it" }] },
        ]);
      } else {
        expect(sent.slice(1)).toEqual([
          { role: "user", content: "find x" },
          {
            role: "assistant",
            content: "Looking.",
            tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup", arguments: '{"q":"x"}' } }],
          },
          { role: "tool", tool_call_id: "call_1", content: "found it" },
        ]);
      }
    });

    it("marks a failed tool result as an error where the provider has the notion", async () => {
      await backend.completeDetailed!({
        ...TURN,
        messages: [HISTORY[0]!, HISTORY[1]!, { role: "user", content: [{ type: "tool_result", toolUseId: "call_1", content: "no such thing", isError: true }] }],
      });
      const result = (last().body.messages as { content: unknown }[]).at(-1)!;
      if (subject.dialect === "messages") expect(result.content).toEqual([{ type: "tool_result", tool_use_id: "call_1", content: "no such thing", is_error: true }]);
      else expect(result).toMatchObject({ role: "tool", content: "no such thing" });
    });

    it("ends a plain answer to a tool-offering turn as end_turn, with its text as a block", async () => {
      const out = await backend.completeDetailed!(TURN);
      expect(out).toMatchObject({ text: "Hello there.", stopReason: "end_turn" });
      expect(out.content).toEqual([{ type: "text", text: "Hello there." }]);
    });

    it("reports a turn cut off by the ceiling as max_tokens, not as an error", async () => {
      fake.scenario = "truncated";
      const out = await backend.completeDetailed!(TURN);
      expect(out.stopReason).toBe("max_tokens");
      expect(out.truncated).toBe(true);
    });

    it.each([
      [{ type: "auto" } as const, { messages: { type: "auto" }, chat: "auto" }],
      [{ type: "any" } as const, { messages: { type: "any" }, chat: "required" }],
      [{ type: "tool", name: "lookup" } as const, { messages: { type: "tool", name: "lookup" }, chat: { type: "function", function: { name: "lookup" } } }],
    ])("passes the tool choice %j where the provider reads it", async (choice, wire) => {
      await backend.completeDetailed!({ ...TURN, toolChoice: choice });
      expect(last().body.tool_choice).toEqual(wire[subject.dialect as "messages" | "chat"]);
    });

    it("sends no tool_choice, tools or cache marks that the caller did not ask for", async () => {
      await backend.completeDetailed!(BASE);
      const { body } = last();
      expect(body).not.toHaveProperty("tools");
      expect(body).not.toHaveProperty("tool_choice");
      expect(JSON.stringify(body)).not.toContain("cache_control");
    });

    it(
      subject.dialect === "messages"
        ? "marks the cached prefix: the system prompt, the last tool and the last block of the last turn"
        : "ignores the cache request: this provider caches a prefix on its own",
      async () => {
        await backend.completeDetailed!({ ...TURN, cache: true });
        const { body } = last();
        if (subject.dialect === "messages") {
          const cc = { cache_control: { type: "ephemeral" } };
          expect(body.system).toEqual([{ type: "text", text: BASE.system, ...cc }]);
          expect((body.tools as object[]).map((t) => "cache_control" in t)).toEqual([false, true]);
          const turns = body.messages as { content: Record<string, unknown>[] | string }[];
          expect(turns[2]!.content).toEqual([{ type: "tool_result", tool_use_id: "call_1", content: "found it", ...cc }]);
          expect(JSON.stringify(turns.slice(0, 2))).not.toContain("cache_control");
          // A plain string turn becomes a text block so it can carry the mark.
          await backend.completeDetailed!({ ...BASE, cache: true });
          expect((last().body.messages as { content: unknown }[])[0]!.content).toEqual([{ type: "text", text: BASE.user, ...cc }]);
        } else {
          expect(JSON.stringify(body)).not.toContain("cache_control");
          expect(systemOf(subject.dialect, body)).toBe(BASE.system);
        }
      },
    );

    it("refuses tools together with a schema before sending anything", async () => {
      const err = await failure(backend.completeDetailed!({ ...TURN, schema: SCHEMA }));
      expect(err).toMatchObject({ kind: "bad_request", message: `${name}_tools_and_schema` });
      expect(fake.seen).toHaveLength(0);
    });
  }

  it("reports truncation on text, and refuses it in schema mode, where the lost tail is the closing brace", async () => {
    fake.scenario = "truncated";
    expect(await backend.completeDetailed!(BASE)).toMatchObject({ text: '{"ok": tr', truncated: true });
    const e = await failure(backend.complete({ ...BASE, schema: SCHEMA }));
    expect(e).toBeInstanceOf(AiError);
    expect(e).toMatchObject({ kind: "output_truncated", provider: name, message: `${name}_output_truncated` });
  });

  it("an answer with no JSON in schema mode is schema_parse_failed, never half-parsed text", async () => {
    fake.scenario = "no_json";
    expect(await failure(backend.complete({ ...BASE, schema: SCHEMA }))).toMatchObject({
      kind: "schema_parse_failed",
      message: `${name}_schema_parse_failed`,
    });
  });

  it("an empty answer is empty_response", async () => {
    fake.scenario = "empty";
    expect(await failure(backend.complete(BASE))).toMatchObject({ kind: "empty_response", message: `${name}_empty_response` });
  });

  it("a 2xx the contract refuses carries what the provider said it cost: it was billed either way", async () => {
    fake.scenario = "truncated";
    expect(await failure(backend.complete({ ...BASE, schema: SCHEMA }))).toMatchObject({ kind: "output_truncated", usage: USAGE });
    fake.scenario = "no_json";
    expect(await failure(backend.complete({ ...BASE, schema: SCHEMA }))).toMatchObject({ kind: "schema_parse_failed", usage: USAGE });
    fake.scenario = "empty";
    expect(await failure(backend.complete(BASE))).toMatchObject({ kind: "empty_response", usage: USAGE });
    // A non-2xx reports no usage, and says none.
    fake.scenario = "auth";
    expect(((await failure(backend.complete(BASE))) as AiError).usage).toBeUndefined();
  });

  it("a refusal is refusal", async () => {
    fake.scenario = "refusal";
    const e = await failure(backend.complete(BASE));
    expect(e).toBeInstanceOf(AiError);
    expect((e as AiError).kind).toBe("refusal");
    expect((e as AiError).message).toMatch(/_refusal$/);
  });

  it.each([
    ["auth", "auth"],
    ["rate_limit", "rate_limit"],
    ["overloaded", "overloaded"],
  ] as const)("a provider's %s answer is the %s kind, with a code and never the key or the vendor's words", async (scenario, kind) => {
    fake.scenario = scenario;
    const e = await failure(backend.complete(BASE));
    expect(e).toBeInstanceOf(AiError);
    const err = e as AiError;
    expect(err.kind).toBe(kind);
    expect(err.provider).toBe(name);
    expect(err.status).toBe(ERRORS[scenario]![subject.dialect]);
    expect(err.message).toMatch(new RegExp(`^${name}_${err.status}(:[\\w.-]+)*$`));
    // Attack: a vendor's error body echoing the caller's prompt, or the key, into a log line.
    expect(err.message).not.toContain(LEAK);
    expect(err.message).not.toContain(KEY);
  });

  it("no answer inside the deadline is timeout", async () => {
    fake.scenario = "slow";
    const e = await failure(backend.complete({ ...BASE, timeoutMs: 50 }));
    expect(e).toMatchObject({ kind: "timeout", provider: name, message: `${name}_timeout` });
  });

  it("retries a rate limit and an overload, sending the same body again, and answers once the provider does", async () => {
    fake.queue.push("rate_limit", "overloaded");
    expect(await retrying.complete(BASE)).toBe("Hello there.");
    expect(fake.seen).toHaveLength(3);
    expect(fake.seen[0]!.body).toEqual(fake.seen[2]!.body);
  });

  it("gives up after the policy's attempts with the provider's own error kind", async () => {
    fake.scenario = "overloaded";
    expect(await failure(retrying.complete(BASE))).toMatchObject({ kind: "overloaded" });
    expect(fake.seen).toHaveLength(QUICK_RETRY.attempts);
  });

  it.each(["auth", "refusal", "empty"] as const)("never retries %s: another call would not mend it", async (scenario) => {
    fake.scenario = scenario;
    await failure(retrying.complete(BASE));
    expect(fake.seen).toHaveLength(1);
  });

  it("stops at once when the provider asks for a wait beyond the policy's longest", async () => {
    fake.scenario = "rate_limit_long";
    expect(await failure(retrying.complete(BASE))).toMatchObject({ kind: "rate_limit" });
    expect(fake.seen).toHaveLength(1);
  });

  it("keeps every retry inside the call's one deadline", async () => {
    fake.scenario = "overloaded";
    const patient = subject.make(fake.base, { ...QUICK_RETRY, attempts: 50, baseDelayMs: 40, maxDelayMs: 40 });
    const started = Date.now();
    expect(await failure(patient.complete({ ...BASE, timeoutMs: 150 }))).toMatchObject({ kind: "timeout", message: `${name}_timeout` });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("the caller's own abort is not a timeout: it rethrows as it came", async () => {
    fake.scenario = "slow";
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    const e = await failure(backend.complete({ ...BASE, signal: controller.signal, timeoutMs: 5_000 }));
    expect(e).not.toBeInstanceOf(AiError);
    expect((e as Error).name).toBe("AbortError");
  });
});

describe("coverage", () => {
  it("every backend factory the package exports is held to the contract above", () => {
    const factories = Object.keys(backends).filter((k) => /Backend$/.test(k) && typeof (backends as Record<string, unknown>)[k] === "function");
    // openAiChatBackend is reached through chatBackendFor for each of its four providers.
    const covered = new Set(["anthropicBackend", "openAiChatBackend", "openRouterBackend", "adminGatewayBackend"]);
    expect(factories.filter((f) => !covered.has(f))).toEqual([]);
  });

  it("every provider an operator can name for chat is a subject", () => {
    expect(CHAT_PROVIDER_IDS.filter((id) => !SUBJECTS.some((s) => s.name === id))).toEqual([]);
  });

  it("the suite's retry policy is the default for every vendor backend", () => {
    expect(AI_RETRY_POLICY).toEqual({ attempts: 3, baseDelayMs: 500, maxDelayMs: 8_000, retryOn: ["rate_limit", "overloaded"] });
  });
});

describe("aiRetryDelayMs", () => {
  it("doubles from the base with half the wait random, never past the longest", () => {
    expect(aiRetryDelayMs(AI_RETRY_POLICY, 0, null, 0, () => 0)).toBe(250);
    expect(aiRetryDelayMs(AI_RETRY_POLICY, 0, null, 0, () => 1)).toBe(500);
    expect(aiRetryDelayMs(AI_RETRY_POLICY, 1, null, 0, () => 1)).toBe(1_000);
    expect(aiRetryDelayMs(AI_RETRY_POLICY, 10, null, 0, () => 1)).toBe(8_000);
  });
  it("honours Retry-After in seconds or as a date while it fits, and stops when it does not", () => {
    expect(aiRetryDelayMs(AI_RETRY_POLICY, 0, "2")).toBe(2_000);
    expect(aiRetryDelayMs(AI_RETRY_POLICY, 0, new Date(10_000).toUTCString(), 7_000)).toBe(3_000);
    expect(aiRetryDelayMs(AI_RETRY_POLICY, 0, "60")).toBeNull();
  });
});

/**
 * Every embedding backend (`../src/ai/embed.ts`) against a fake speaking its provider's dialect, held to one contract:
 * the texts, the model and the input type arrive where the provider reads them (and the model nowhere, for Admin's
 * gateway); a vector length is sent only to a provider that shortens on request; vectors come back one per text in
 * the texts' order whatever order the provider listed them in; usage is input tokens; a short or ragged answer is an
 * error, never stored; and failures are the chat backends' `AiError` kinds, with no key and no vendor words.
 */

type EmbedDialect = "openai" | "voyage" | "cohere" | "admin";
type EmbedScenario = "ok" | "short" | "ragged" | "auth" | "rate_limit" | "overloaded" | "slow";

interface EmbedFake {
  base: string;
  seen: Seen[];
  scenario: EmbedScenario;
  queue: EmbedScenario[];
  server: Server;
}

/** The fake's vector for a text: its length, its first char code, 1, as many dimensions as asked (default 3). */
const fakeVector = (text: string, dims = 3) => Array.from({ length: dims }, (_, i) => (i === 0 ? text.length : i === 1 ? text.charCodeAt(0) : 1));

function embedAnswer(dialect: EmbedDialect, scenario: EmbedScenario, body: Record<string, unknown>): { status: number; body: string } {
  const failure = ERRORS[scenario as Scenario];
  if (failure) return { status: failure[dialect === "admin" ? "admin" : "chat"], body: errorBody(dialect === "admin" ? "admin" : "chat", failure.code) };
  const texts = ((dialect === "cohere" ? body.texts : body.input) ?? []) as string[];
  const dims = Number(body.dimensions ?? body.output_dimension ?? 3);
  let vectors = texts.map((t) => fakeVector(t, dims));
  if (scenario === "short") vectors = vectors.slice(1);
  if (scenario === "ragged") vectors = vectors.map((v, i) => (i === 0 ? v.slice(1) : v));
  if (dialect === "cohere") return { status: 200, body: JSON.stringify({ id: "e1", embeddings: { float: vectors }, meta: { billed_units: { input_tokens: 7 } } }) };
  if (dialect === "admin") return { status: 200, body: JSON.stringify({ v: 1, vectors, model: "routed-embed-model", provider: "admin-upstream", usage: { inputTokens: 7 }, latencyMs: 3 }) };
  // OpenAI's and Voyage's `data`, listed backwards on purpose: the index, not the order, says whose vector is whose.
  const data = vectors.map((embedding, index) => ({ object: "embedding", index, embedding })).reverse();
  const usage = dialect === "voyage" ? { total_tokens: 7 } : { prompt_tokens: 7, total_tokens: 7 };
  return { status: 200, body: JSON.stringify({ object: "list", data, model: "served-model", usage }) };
}

async function startEmbedFake(dialect: EmbedDialect): Promise<EmbedFake> {
  const fake = { seen: [] as Seen[], scenario: "ok" as EmbedScenario, queue: [] as EmbedScenario[] } as EmbedFake;
  fake.server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      fake.seen.push({ path: req.url ?? "", headers: req.headers, body });
      const scenario = fake.queue.shift() ?? fake.scenario;
      const answer = embedAnswer(dialect, scenario, body);
      const send = () => {
        if (res.destroyed) return;
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(answer.body);
      };
      if (scenario === "slow") setTimeout(send, 1_000);
      else send();
    });
  });
  await new Promise<void>((resolve) => fake.server.listen(0, "127.0.0.1", resolve));
  fake.base = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  return fake;
}

async function stopEmbedFake(fake: EmbedFake): Promise<void> {
  fake.server.closeAllConnections();
  await new Promise<void>((resolve) => fake.server.close(() => resolve()));
}

interface EmbedSubject {
  name: string;
  dialect: EmbedDialect;
  /** The fake's path prefix (the provider's root), and the path the backend must call under it. */
  prefix: string;
  path: string;
  make(base: string, retry?: AiRetryPolicy): EmbedBackend;
  textsAt(body: Record<string, unknown>): unknown;
  /** The model the request named, or undefined where none may be sent (Admin). */
  modelAt(body: Record<string, unknown>): unknown;
  /** Where the input type lands, as the provider spells it, or undefined where it is not sent. */
  inputTypeAt(body: Record<string, unknown>): unknown;
  inputTypeWords?: { document: string; query: string };
  /** Where a vector length lands, or undefined for a provider that is never sent one. */
  dimensionsAt(body: Record<string, unknown>): unknown;
  sendsDimensions: boolean;
  /** The model the answer is reported as. */
  answeredModel: string;
  authorized(headers: IncomingMessage["headers"]): boolean;
}

const EMBED_MODEL = "vendor/embed-model";
const keyedEmbedSubject = (id: AiProviderId, over: Partial<EmbedSubject>): EmbedSubject => ({
  name: id,
  dialect: "openai",
  prefix: "/v1",
  path: "/v1/embeddings",
  make: (base, retry) => embedBackendFor(id, { apiKey: KEY, model: EMBED_MODEL, baseUrl: base, retry }),
  textsAt: (b) => b.input,
  modelAt: (b) => b.model,
  inputTypeAt: () => undefined,
  dimensionsAt: () => undefined,
  sendsDimensions: false,
  answeredModel: "served-model",
  authorized: bearer,
  ...over,
});

const EMBED_SUBJECTS: EmbedSubject[] = [
  keyedEmbedSubject("openai", { dimensionsAt: (b) => b.dimensions, sendsDimensions: true }),
  keyedEmbedSubject("mistral", { dimensionsAt: (b) => b.output_dimension, sendsDimensions: true }),
  // Whether a local server shortens vectors is unknown, and some refuse the field: it is never sent one.
  keyedEmbedSubject("openai-compatible", { authorized: (h) => bearer(h) && h["api-key"] === KEY }),
  keyedEmbedSubject("voyage", {
    dialect: "voyage",
    inputTypeAt: (b) => b.input_type,
    inputTypeWords: { document: "document", query: "query" },
    dimensionsAt: (b) => b.output_dimension,
    sendsDimensions: true,
  }),
  keyedEmbedSubject("cohere", {
    dialect: "cohere",
    prefix: "/v2",
    path: "/v2/embed",
    textsAt: (b) => b.texts,
    inputTypeAt: (b) => b.input_type,
    inputTypeWords: { document: "search_document", query: "search_query" },
    dimensionsAt: (b) => b.output_dimension,
    sendsDimensions: true,
    // Cohere's answer names no model: the one asked for is the one that answered.
    answeredModel: EMBED_MODEL,
  }),
  {
    name: "admin",
    dialect: "admin",
    prefix: "",
    path: "/api/llm/embed",
    make: (base, retry) => adminGatewayEmbedBackend({ baseUrl: base, app: "library", signRequest: () => "sig-not-real", retry }),
    textsAt: (b) => b.input,
    modelAt: (b) => b.model,
    inputTypeAt: (b) => b.inputType,
    inputTypeWords: { document: "document", query: "query" },
    dimensionsAt: (b) => b.dimensions,
    sendsDimensions: true,
    answeredModel: "routed-embed-model",
    authorized: (h) => h["x-codefox-app"] === "library" && h["x-codefox-signature"] === "sig-not-real" && /^\d+$/.test(String(h["x-codefox-timestamp"])) && !h.authorization,
  },
];

const TEXTS = ["alpha", "bravo charlie", "d"];
const EMBED_BASE: EmbedRequest = { input: TEXTS, inputType: "document", dimensions: 4 };

describe.each(EMBED_SUBJECTS.map((s) => [s.name, s] as const))("the %s embedder honours the embedding contract", (name, subject) => {
  let fake: EmbedFake;
  let backend: EmbedBackend;
  let retrying: EmbedBackend;
  beforeAll(async () => {
    fake = await startEmbedFake(subject.dialect);
    backend = subject.make(fake.base + subject.prefix);
    retrying = subject.make(fake.base + subject.prefix, QUICK_RETRY);
  });
  afterAll(() => stopEmbedFake(fake));
  beforeEach(() => {
    fake.seen.length = 0;
    fake.queue.length = 0;
    fake.scenario = "ok";
  });

  it("sends the texts, the model and the input type where the provider reads them, on its own path and key", async () => {
    await backend.embed(EMBED_BASE);
    const seen = fake.seen[0]!;
    expect(seen.path).toBe(subject.path);
    expect(subject.authorized(seen.headers)).toBe(true);
    expect(subject.textsAt(seen.body)).toEqual(TEXTS);
    // Admin routes the model; a product never sends one there.
    expect(subject.modelAt(seen.body)).toBe(subject.dialect === "admin" ? undefined : EMBED_MODEL);
    expect(subject.inputTypeAt(seen.body)).toBe(subject.inputTypeWords?.document);
    await backend.embed({ ...EMBED_BASE, inputType: "query" });
    expect(subject.inputTypeAt(fake.seen[1]!.body)).toBe(subject.inputTypeWords?.query);
  });

  it("sends a vector length only to a provider that shortens on request", async () => {
    await backend.embed(EMBED_BASE);
    expect(subject.dimensionsAt(fake.seen[0]!.body)).toBe(subject.sendsDimensions ? 4 : undefined);
    if (!subject.sendsDimensions) expect(JSON.stringify(fake.seen[0]!.body)).not.toMatch(/dimension/);
  });

  it("answers one vector per text, in the texts' order, with the model and input tokens", async () => {
    const out = await backend.embed(EMBED_BASE);
    const dims = subject.sendsDimensions ? 4 : 3;
    expect(out.vectors).toEqual(TEXTS.map((t) => fakeVector(t, dims)));
    expect(out.model).toBe(subject.answeredModel);
    expect(out.usage).toEqual({ inputTokens: 7 });
  });

  it.each(["short", "ragged"] as const)("a %s answer is an error, never vectors filed under the wrong text", async (scenario) => {
    fake.scenario = scenario;
    expect(await failure(backend.embed(EMBED_BASE))).toMatchObject({ kind: "upstream", message: `${name}_bad_vectors` });
  });

  it("refuses no texts before any call", async () => {
    expect(await failure(backend.embed({ ...EMBED_BASE, input: [] }))).toMatchObject({ kind: "bad_request", message: `${name}_no_input` });
    expect(fake.seen).toHaveLength(0);
  });

  it.each([
    ["auth", "auth"],
    ["rate_limit", "rate_limit"],
    ["overloaded", "overloaded"],
  ] as const)("a provider's %s answer is the %s kind, with a code and never the key or the vendor's words", async (scenario, kind) => {
    fake.scenario = scenario;
    const e = await failure(backend.embed(EMBED_BASE));
    expect(e).toBeInstanceOf(AiError);
    expect(e).toMatchObject({ kind, provider: name });
    expect((e as AiError).message).toMatch(new RegExp(`^${name}_\\d{3}(:[\\w.-]+)*$`));
    expect((e as AiError).message).not.toContain(LEAK);
    expect((e as AiError).message).not.toContain(KEY);
  });

  it("no answer inside the deadline is timeout", async () => {
    fake.scenario = "slow";
    expect(await failure(backend.embed({ ...EMBED_BASE, timeoutMs: 50 }))).toMatchObject({ kind: "timeout", message: `${name}_timeout` });
  });

  it("retries an overload with the same body, and answers once the provider does", async () => {
    fake.queue.push("overloaded");
    expect((await retrying.embed(EMBED_BASE)).vectors).toHaveLength(TEXTS.length);
    expect(fake.seen).toHaveLength(2);
    expect(fake.seen[0]!.body).toEqual(fake.seen[1]!.body);
  });
});

describe("embedding coverage", () => {
  it("every embedding backend factory the package exports is held to the contract above", () => {
    const factories = Object.keys(embedders).filter((k) => /EmbedBackend$/.test(k) && typeof (embedders as Record<string, unknown>)[k] === "function");
    // openAiEmbedBackend is reached through embedBackendFor for OpenAI, Mistral and OpenAI-compatible servers.
    const covered = new Set(["openAiEmbedBackend", "voyageEmbedBackend", "cohereEmbedBackend", "adminGatewayEmbedBackend"]);
    expect(factories.filter((f) => !covered.has(f))).toEqual([]);
  });

  it("every provider that embeds is a subject", () => {
    expect(AI_PROVIDER_IDS.filter((id) => aiProviderOffers(id, "embed") && !EMBED_SUBJECTS.some((s) => s.name === id))).toEqual([]);
  });
});
