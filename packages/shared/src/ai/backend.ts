/**
 * LLM backends as values. A backend never owns credentials — it is handed a key
 * or a signer, so credential rotation stays in the product.
 */

import {
  AI_CLASSIFY_CONTRACT_VERSION,
  AI_GATEWAY_CONTRACT_VERSION,
  AI_GATEWAY_TOOLS_CONTRACT_VERSION,
  AiError,
  type AiErrorKind,
  aiErrorKindForStatus,
  aiRetryDelayMs,
  type AiRetryPolicy,
  extractJsonObject,
  jsonSchemaInstruction,
  safeErrorCode,
  unwrapSchemaEnvelope,
  type AdminClassifyRequest,
  type AdminGatewayRequest,
  type ClassifyAnswer,
  type ClassifyQuestion,
  type ChatBlock,
  type ChatMessage,
  type ClassifyRequest,
  type ClassifyResult,
  type AdminGatewayResponse,
  type CompletionRequest,
  type DetailedCompletion,
  type ModelTier,
  type StopReason,
} from "./core.ts";

export interface LlmBackend {
  readonly name: string;
  /** False → the client wraps it in prompt + extract. */
  readonly nativeJsonSchema: boolean;
  complete(request: CompletionRequest): Promise<string>;
  completeDetailed?(request: CompletionRequest): Promise<DetailedCompletion>;
}

type FetchLike = typeof fetch;

const DEFAULT_TIMEOUT_MS = 60_000;

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** A non-2xx answer as the suite's error: the code-shaped message `safeErrorCode` allows, and the kind its status means. */
function httpError(name: string, status: number, raw: string): AiError {
  const message = safeErrorCode(name, status, raw);
  // Admin answers a model's refusal 422 `anthropic_refusal`: still a refusal, from whichever side it arrives.
  const kind = /_refusal$/.test(message) ? "refusal" : aiErrorKindForStatus(status);
  return new AiError(name, kind, message, status);
}

/** A wait the call's deadline (or the caller) can cut short: it rejects with the signal's reason, like `fetch` does. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * One POST to a provider, the same way for every backend: the call's deadline, a deadline that fired told apart from
 * the caller's own abort (which rethrows exactly as it came), a non-2xx turned into an {@link AiError}, and, under a
 * {@link AiRetryPolicy}, the same body sent again for a busy provider, every attempt inside the one deadline. The body
 * is resent byte for byte, so a gateway's idempotency key (`requestId`) stays one call's. Exported for the embedding
 * backends (`./embed.ts`), which keep the same rules.
 */
export async function postJson(
  name: string,
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: string,
  request: Pick<CompletionRequest, "timeoutMs" | "signal">,
  defaultTimeoutMs: number,
  retry?: AiRetryPolicy,
): Promise<{ payload: unknown; latencyMs: number }> {
  const deadline = AbortSignal.timeout(request.timeoutMs ?? defaultTimeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline;
  const attempts = Math.max(1, retry?.attempts ?? 1);
  try {
    for (let attempt = 1; ; attempt++) {
      const startedAt = Date.now();
      const resp = await fetchImpl(url, { method: "POST", headers, body, signal });
      const raw = await resp.text();
      const latencyMs = Date.now() - startedAt;
      if (resp.ok) {
        try {
          return { payload: JSON.parse(raw) as unknown, latencyMs };
        } catch {
          // `JSON.parse` quotes the start of the body in its message, so it never reaches the caller.
          throw new AiError(name, "upstream", `${name}_unparseable_response`, resp.status);
        }
      }
      const error = httpError(name, resp.status, raw);
      const wait = retry && attempt < attempts && retry.retryOn.includes(error.kind)
        ? aiRetryDelayMs(retry, attempt - 1, resp.headers.get("retry-after"))
        : null;
      if (wait === null) throw error;
      await sleep(wait, signal);
    }
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (deadline.aborted && !request.signal?.aborted) throw new AiError(name, "timeout", `${name}_timeout`);
    throw err;
  }
}

/** What every dialect's 2xx comes down to, before the contract's rules are applied. */
interface Answer {
  text: string | undefined;
  refused: boolean;
  truncated: boolean;
  /** What the provider said the 2xx cost: carried on any error the contract throws for it, since it was billed. */
  usage?: DetailedCompletion["usage"];
}

/** A 2xx the contract refuses, with what it cost (`${name}_${kind}`, the code every backend has always thrown). */
function refusedAnswer(name: string, kind: AiErrorKind, answer: Answer): AiError {
  return new AiError(name, kind, `${name}_${kind}`, undefined, answer.usage);
}

/**
 * The completion contract's one ending, for every backend: a refusal, an empty answer, and (schema mode only) a
 * truncated or unparseable answer each throw their own {@link AiError}, carrying the answer's usage. In schema mode the
 * text returned is the JSON object alone; `instructed` says the schema travelled as {@link jsonSchemaInstruction},
 * whose wording can wrap the object in a `{"<name>": …}` envelope that is stripped here.
 */
function finishText(name: string, request: CompletionRequest, answer: Answer, instructed: boolean): string {
  if (answer.refused) throw refusedAnswer(name, "refusal", answer);
  const text = answer.text;
  if (!text || !text.trim()) throw refusedAnswer(name, "empty_response", answer);
  if (!request.schema) return text;
  // The lost tail is the closing brace: name the cause rather than reporting a parse failure.
  if (answer.truncated) throw refusedAnswer(name, "output_truncated", answer);
  // Throw rather than return half-parsed JSON, so callers keep their fallbacks.
  const json = extractJsonObject(text);
  if (!json) throw refusedAnswer(name, "schema_parse_failed", answer);
  return instructed ? unwrapSchemaEnvelope(json, request.schema.name, request.schema.schema) : json;
}

/** Tools and a structured-output schema do not travel together: refused before anything is sent. */
function assertToolsAllowed(name: string, request: CompletionRequest): void {
  if (request.tools?.length && request.schema) throw new AiError(name, "bad_request", `${name}_tools_and_schema`);
}

/** A tool call's arguments as the object they must be: anything else is no arguments rather than a crash. */
function toolInput(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}

function firstText(content: ChatBlock[]): string | undefined {
  const block = content.find((b): b is Extract<ChatBlock, { type: "text" }> => b.type === "text");
  return block?.text;
}

/**
 * The ending of a turn that was offered tools. A refusal still throws. A turn that only calls tools has no text, which
 * is its normal shape, so an empty answer is an error only when there were no calls either. A turn cut off by the token
 * ceiling is returned (`stopReason: "max_tokens"`) for the caller to decide, never parsed.
 */
function finishTurn(name: string, request: CompletionRequest, answer: Answer, content: ChatBlock[]): string {
  if (answer.refused) throw refusedAnswer(name, "refusal", answer);
  const called = content.some((b) => b.type === "tool_use");
  if (!called && !answer.truncated && !(answer.text && answer.text.trim())) {
    throw refusedAnswer(name, "empty_response", answer);
  }
  return answer.text ?? "";
}

interface MessagesBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

interface MessagesPayload {
  model?: string;
  stop_reason?: string;
  content?: MessagesBlock[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

const EPHEMERAL = { type: "ephemeral" } as const;

/** A history block in the Messages wire shape; `cache` marks it as the end of the cached prefix. */
function messagesBlock(block: ChatBlock, cache: boolean): Record<string, unknown> {
  const mark = cache ? { cache_control: EPHEMERAL } : {};
  if (block.type === "text") return { type: "text", text: block.text, ...mark };
  if (block.type === "tool_use") return { type: "tool_use", id: block.id, name: block.name, input: block.input, ...mark };
  return {
    type: "tool_result",
    tool_use_id: block.toolUseId,
    content: block.content,
    ...(block.isError ? { is_error: true } : {}),
    ...mark,
  };
}

/** The conversation as Messages turns. With `cache`, the last block of the last turn ends the cached prefix. */
function messagesTurns(request: CompletionRequest) {
  const history: ChatMessage[] = request.messages ?? [{ role: "user", content: request.user }];
  return history.map((message, i) => {
    const last = request.cache === true && i === history.length - 1;
    if (typeof message.content === "string") {
      return { role: message.role, content: last ? [{ type: "text", text: message.content, cache_control: EPHEMERAL }] : message.content };
    }
    return {
      role: message.role,
      content: message.content.map((block, j) => messagesBlock(block, last && j === message.content.length - 1)),
    };
  });
}

function messagesToolChoice(choice: NonNullable<CompletionRequest["toolChoice"]>) {
  return choice.type === "tool" ? { type: "tool", name: choice.name } : { type: choice.type };
}

function messagesBody(request: CompletionRequest, model: string) {
  // The schema format and the thinking effort share the one `output_config` object.
  const outputConfig = {
    ...(request.schema
      ? {
          // No `name`: the Messages API rejects it as an extra input.
          format: {
            type: "json_schema",
            schema: request.schema.schema,
          },
        }
      : {}),
    ...(request.effort ? { effort: request.effort } : {}),
  };
  const tools = request.tools?.length
    ? request.tools.map((tool, i) => ({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        input_schema: tool.inputSchema,
        // One breakpoint covers the system prompt and every tool before it.
        ...(request.cache === true && i === request.tools!.length - 1 ? { cache_control: EPHEMERAL } : {}),
      }))
    : undefined;
  return {
    model,
    max_tokens: request.maxTokens,
    system: request.cache === true ? [{ type: "text", text: request.system, cache_control: EPHEMERAL }] : request.system,
    messages: messagesTurns(request),
    ...(tools ? { tools } : {}),
    ...(tools && request.toolChoice ? { tool_choice: messagesToolChoice(request.toolChoice) } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
  };
}

function stopReasonOf(reason: string | null | undefined): StopReason {
  if (reason === "end_turn" || reason === "stop_sequence" || reason === "stop") return "end_turn";
  if (reason === "tool_use" || reason === "tool_calls") return "tool_use";
  if (reason === "max_tokens" || reason === "length") return "max_tokens";
  return "other";
}

/** A Messages-dialect call, start to finish. Anthropic and OpenRouter's Anthropic-compatible endpoint differ only in where and how they authenticate. */
async function messagesCompletion(
  name: string,
  call: { fetchImpl: FetchLike; url: string; headers: Record<string, string>; body: object; timeoutMs: number; retry?: AiRetryPolicy },
  request: CompletionRequest,
): Promise<DetailedCompletion> {
  assertToolsAllowed(name, request);
  const { payload, latencyMs } = await postJson(name, call.fetchImpl, call.url, call.headers, JSON.stringify(call.body), request, call.timeoutMs, call.retry);
  const p = (payload ?? {}) as MessagesPayload;
  const truncated = p.stop_reason === "max_tokens";
  const blocks = Array.isArray(p.content) ? p.content : [];
  const content: ChatBlock[] = [];
  for (const block of blocks) {
    if (block?.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
      content.push({ type: "tool_use", id: block.id, name: block.name, input: toolInput(block.input) });
    } else if (typeof block?.text === "string") {
      content.push({ type: "text", text: block.text });
    }
  }
  const asked = Boolean(request.tools?.length);
  const usage = {
    inputTokens: p.usage?.input_tokens ?? 0,
    outputTokens: p.usage?.output_tokens ?? 0,
    cacheWriteTokens: p.usage?.cache_creation_input_tokens ?? 0,
    cacheReadTokens: p.usage?.cache_read_input_tokens ?? 0,
  };
  const text = asked
    ? finishTurn(name, request, { text: firstText(content), refused: p.stop_reason === "refusal", truncated, usage }, content)
    : finishText(name, request, { text: blocks.find((b) => typeof b?.text === "string")?.text, refused: p.stop_reason === "refusal", truncated, usage }, false);
  return {
    text,
    provider: name,
    model: p.model ?? "",
    latencyMs,
    usage,
    // The caller decides what a cut-off answer means; it was billed either way.
    truncated,
    ...(asked ? { content, stopReason: stopReasonOf(p.stop_reason) } : {}),
  };
}

function detailedBackend(name: string, nativeJsonSchema: boolean, completeDetailed: (r: CompletionRequest) => Promise<DetailedCompletion>): LlmBackend {
  return {
    name,
    nativeJsonSchema,
    async complete(request) {
      return (await completeDetailed(request)).text;
    },
    completeDetailed,
  };
}

export interface AnthropicBackendOptions {
  apiKey: string;
  model?: string;
  models?: Partial<Record<ModelTier, string>>;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  /** Off unless given; `chatBackendFor` passes {@link AI_RETRY_POLICY}. */
  retry?: AiRetryPolicy;
}

export function anthropicBackend(options: AnthropicBackendOptions): LlmBackend {
  const {
    apiKey,
    model = "claude-sonnet-5",
    models,
    baseUrl = "https://api.anthropic.com",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = fetch,
    retry,
  } = options;

  return detailedBackend("anthropic", true, (request) =>
    messagesCompletion(
      "anthropic",
      {
        fetchImpl,
        url: `${baseUrl.replace(/\/+$/, "")}/v1/messages`,
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: messagesBody(request, models?.[request.tier] ?? model),
        timeoutMs,
        retry,
      },
      request,
    ),
  );
}

/**
 * `claude-opus-4-8` → `anthropic/claude-opus-4.8`; namespaced ids pass through.
 * Throws on unknown ids (a wrong slug is a 404 at call time). Must agree with
 * AcmeCRM's `to_openrouter_slug`.
 */
const CLAUDE_FAMILIES = new Set(["opus", "sonnet", "haiku", "fable", "mythos"]);
// OpenRouter exposes only the undated slug.
const DATE_SUFFIX = /-\d{8}$/;
const CLAUDE_ID = /^claude-(?<family>[a-z]+)-(?<version>\d+(?:-\d+)*)$/;

export function toOpenRouterSlug(model: string): string {
  const trimmed = model?.trim();
  if (!trimmed) throw new Error("openrouter_empty_model");
  if (trimmed.includes("/")) return trimmed;

  const groups = CLAUDE_ID.exec(trimmed.replace(DATE_SUFFIX, ""))?.groups;
  const family = groups?.family;
  const version = groups?.version;
  if (!family || !version || !CLAUDE_FAMILIES.has(family)) {
    throw new Error(
      `openrouter_unmappable_model: cannot map "${model}" — pass a namespaced slug (e.g. "anthropic/claude-opus-5") instead`
    );
  }
  return `anthropic/claude-${family}-${version.replace(/-/g, ".")}`;
}

export interface OpenRouterRouting {
  /** Privacy gate: ZDR plus `data_collection: "deny"`; no eligible endpoint fails the request. */
  zdr?: boolean;
  order?: string[];
  allowFallbacks?: boolean;
}

export interface OpenRouterBackendOptions {
  apiKey: string;
  model?: string;
  models?: Partial<Record<ModelTier, string>>;
  routing?: OpenRouterRouting;
  appTitle?: string;
  appUrl?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  retry?: AiRetryPolicy;
}

/** OpenRouter's Anthropic-compatible endpoint: same Messages JSON, different host and auth. */
export function openRouterBackend(options: OpenRouterBackendOptions): LlmBackend {
  const {
    apiKey,
    model = "claude-sonnet-5",
    models,
    routing,
    appTitle = "Arctic",
    appUrl = "https://codefox.ai",
    baseUrl = "https://openrouter.ai/api/v1",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = fetch,
    retry,
  } = options;

  const provider: Record<string, unknown> = {};
  if (routing?.zdr) {
    provider.zdr = true;
    provider.data_collection = "deny";
  }
  if (routing?.order?.length) provider.order = routing.order;
  if (routing?.allowFallbacks !== undefined) provider.allow_fallbacks = routing.allowFallbacks;

  return detailedBackend("openrouter", true, (request) =>
    messagesCompletion(
      "openrouter",
      {
        fetchImpl,
        url: `${baseUrl.replace(/\/+$/, "")}/messages`,
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "http-referer": appUrl,
          "x-openrouter-title": appTitle,
        },
        body: {
          ...messagesBody(request, toOpenRouterSlug(models?.[request.tier] ?? model)),
          ...(Object.keys(provider).length ? { provider } : {}),
        },
        timeoutMs,
        retry,
      },
      request,
    ),
  );
}

/**
 * How a `/chat/completions` endpoint takes the request's thinking depth:
 *  - `reasoning_effort`: OpenAI's and Gemini's own field (`"low" | "medium" | "high"`).
 *  - `reasoning`: OpenRouter's normalized `{ reasoning: { effort } }`.
 *  - `none`: an endpoint whose support is unknown (any compatible base URL), so the hint is dropped rather than risk
 *    a 400 on a field it does not take.
 */
export type ChatEffortParam = "reasoning_effort" | "reasoning" | "none";

export interface OpenAiChatBackendOptions {
  apiKey: string;
  /** The API root without `/chat/completions`, e.g. `https://api.openai.com/v1`. */
  baseUrl: string;
  /** The model for each tier the caller uses. There is no default: a tier without one refuses before any call. */
  models: Partial<Record<ModelTier, string>>;
  /** The provider's name in error codes and in {@link DetailedCompletion.provider}. Default `openai`. */
  name?: string;
  /**
   * Send the schema as `response_format: { type: "json_schema" }`. Off, the schema travels as
   * {@link jsonSchemaInstruction} and the answer is extracted, for endpoints where structured output is not certain.
   */
  structuredOutput?: boolean;
  effortParam?: ChatEffortParam;
  /** OpenAI's reasoning models refuse `max_tokens` and want `max_completion_tokens`; most compatible servers take the former. */
  maxTokensParam?: "max_tokens" | "max_completion_tokens";
  /** Extra request headers, such as OpenRouter's attribution pair. */
  headers?: Record<string, string>;
  /**
   * Also send the key as `api-key`, the header Azure OpenAI reads, to the same host. For an endpoint whose auth
   * header is unknown (`openai-compatible`); the key goes nowhere it was not already going.
   */
  apiKeyHeader?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  retry?: AiRetryPolicy;
}

type ChatContent = string | null | { type?: string; text?: string }[];

interface ChatToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface ChatPayload {
  model?: string;
  choices?: {
    message?: { content?: ChatContent; refusal?: string | null; tool_calls?: ChatToolCall[] | null };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
    /** DeepSeek's flat spelling of the same. */
    prompt_cache_hit_tokens?: number;
  };
}

/** OpenAI's rule for a `json_schema` name: letters, digits, `_` and `-`, at most 64. */
function chatSchemaName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "response";
}

/** The conversation as chat-completions messages: tool calls ride on the assistant turn, each result is its own `tool` message. */
function chatTurns(request: CompletionRequest, system: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [{ role: "system", content: system }];
  for (const message of request.messages ?? [{ role: "user", content: request.user } as ChatMessage]) {
    if (typeof message.content === "string") {
      out.push({ role: message.role, content: message.content });
      continue;
    }
    const text = message.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
    if (message.role === "assistant") {
      const calls = message.content.filter((b) => b.type === "tool_use") as Extract<ChatBlock, { type: "tool_use" }>[];
      out.push({
        role: "assistant",
        content: text || null,
        ...(calls.length
          ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) } })) }
          : {}),
      });
      continue;
    }
    for (const block of message.content) {
      if (block.type === "tool_result") out.push({ role: "tool", tool_call_id: block.toolUseId, content: block.content });
    }
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

function chatTools(request: CompletionRequest) {
  if (!request.tools?.length) return {};
  const choice = request.toolChoice;
  return {
    tools: request.tools.map((t) => ({
      type: "function",
      function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.inputSchema },
    })),
    ...(choice
      ? { tool_choice: choice.type === "auto" ? "auto" : choice.type === "any" ? "required" : { type: "function", function: { name: choice.name } } }
      : {}),
  };
}

function chatContent(content: ChatContent | undefined): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content.filter((p) => typeof p?.text === "string").map((p) => p.text);
    return parts.length ? parts.join("") : undefined;
  }
  return undefined;
}

/**
 * Any provider speaking OpenAI's `/chat/completions`: OpenAI itself, Gemini's OpenAI-compatible endpoint, OpenRouter,
 * and every compatible server (Mistral, Groq, Together, Azure OpenAI's v1 surface, a local Ollama or vLLM). One
 * backend, never one per vendor: they differ in host, model ids and three optional fields, which are options here.
 *
 * Usage is normalized onto the four classes the suite prices: cached input is a subset of `prompt_tokens` for every
 * vendor here, so it is taken out of `inputTokens` and reported as `cacheReadTokens`; none of them bills a cache write.
 */
export function openAiChatBackend(options: OpenAiChatBackendOptions): LlmBackend {
  const {
    apiKey,
    baseUrl,
    models,
    name = "openai",
    structuredOutput = false,
    effortParam = "none",
    maxTokensParam = "max_tokens",
    headers = {},
    apiKeyHeader = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = fetch,
    retry,
  } = options;

  const completeDetailed = async (request: CompletionRequest): Promise<DetailedCompletion> => {
    const model = models[request.tier];
    if (!model) throw new Error(`${name}_no_model_for_tier:${request.tier}`);
    assertToolsAllowed(name, request);
    const instructed = Boolean(request.schema) && !structuredOutput;
    const system = instructed && request.schema
      ? request.system + jsonSchemaInstruction(request.schema.name, request.schema.schema)
      : request.system;
    const effort = request.effort && effortParam !== "none"
      ? effortParam === "reasoning" ? { reasoning: { effort: request.effort } } : { reasoning_effort: request.effort }
      : {};
    const body = {
      model,
      [maxTokensParam]: request.maxTokens,
      messages: chatTurns(request, system),
      ...chatTools(request),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.schema && structuredOutput
        ? { response_format: { type: "json_schema", json_schema: { name: chatSchemaName(request.schema.name), schema: request.schema.schema } } }
        : {}),
      ...effort,
    };

    const { payload, latencyMs } = await postJson(
      name,
      fetchImpl,
      `${baseUrl.replace(/\/+$/, "")}/chat/completions`,
      { ...headers, authorization: `Bearer ${apiKey}`, ...(apiKeyHeader ? { "api-key": apiKey } : {}), "content-type": "application/json" },
      JSON.stringify(body),
      request,
      timeoutMs,
      retry,
    );
    const p = (payload ?? {}) as ChatPayload;
    const choice = Array.isArray(p.choices) ? p.choices[0] : undefined;
    const truncated = choice?.finish_reason === "length";
    const asked = Boolean(request.tools?.length);
    const refused = Boolean(choice?.message?.refusal) || choice?.finish_reason === "content_filter";
    const prompt = p.usage?.prompt_tokens ?? 0;
    const cacheRead = p.usage?.prompt_cache_hit_tokens ?? p.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const usage = {
      inputTokens: Math.max(0, prompt - cacheRead),
      outputTokens: p.usage?.completion_tokens ?? 0,
      cacheWriteTokens: 0,
      cacheReadTokens: cacheRead,
    };
    const content: ChatBlock[] = [];
    if (asked) {
      const said = chatContent(choice?.message?.content);
      if (said) content.push({ type: "text", text: said });
      for (const call of choice?.message?.tool_calls ?? []) {
        if (typeof call?.id !== "string" || typeof call.function?.name !== "string") continue;
        let input: unknown = {};
        try {
          input = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          // The model's arguments were not JSON: say so in the suite's words, never quote them.
          throw new AiError(name, "schema_parse_failed", `${name}_tool_arguments_unparseable`, undefined, usage);
        }
        content.push({ type: "tool_use", id: call.id, name: call.function.name, input: toolInput(input) });
      }
    }
    const text = asked
      ? finishTurn(name, request, { text: chatContent(choice?.message?.content), refused, truncated, usage }, content)
      : finishText(
          name,
          request,
          {
            text: chatContent(choice?.message?.content),
            // A refusal is the model declining, in either of the dialect's two spellings.
            refused,
            truncated,
            usage,
          },
          instructed,
        );
    return {
      text,
      provider: name,
      model: p.model ?? "",
      latencyMs,
      usage,
      truncated,
      ...(asked ? { content, stopReason: stopReasonOf(choice?.finish_reason) } : {}),
    };
  };

  // True whichever way the schema travels: this backend inlines and extracts it itself when the endpoint has no
  // structured output, so the client must not inline it a second time.
  return detailedBackend(name, true, completeDetailed);
}

export interface AdminGatewayBackendOptions {
  baseUrl: string;
  /** App id as admin's `feedSecretFor()` recognizes it. */
  app: string;
  /**
   * Returns `X-Codefox-Signature`. Build the payload with `signedGatewayPayload`,
   * never `signedBodyPayload` (no domain separation from `/api/apps/link`).
   */
  signRequest: (timestamp: string, app: string, path: string, rawBody: string) => string;
  path?: string;
  name?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  /**
   * Off unless given (see the PR's decisions): Admin answers its own limits with 429s (`daily_call_limit_exceeded`)
   * that a retry cannot mend. A retry resends the same `requestId`, so it is never metered twice.
   */
  retry?: AiRetryPolicy;
}

export function adminGatewayBackend(options: AdminGatewayBackendOptions): LlmBackend {
  const {
    baseUrl,
    app,
    signRequest,
    path = "/api/llm/complete",
    name = "admin",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = fetch,
    retry,
  } = options;

  const completeDetailed = async (request: CompletionRequest): Promise<DetailedCompletion> => {
    assertToolsAllowed(name, request);
    const asked = Boolean(request.tools?.length);
    // A tool-use turn (a history, or tools) goes as v3; an Admin that predates it refuses it rather than dropping the
    // tools and answering a different question. A plain completion is the v2 body it always was.
    const turn = asked || request.messages !== undefined;
    // No `model`: admin's `llm_routing_policy` routes spend, never the client.
    const body: AdminGatewayRequest = {
      v: turn ? AI_GATEWAY_TOOLS_CONTRACT_VERSION : AI_GATEWAY_CONTRACT_VERSION,
      system: request.system,
      user: turn ? "" : request.user,
      maxTokens: request.maxTokens,
      tier: request.tier,
      schema: request.schema,
      temperature: request.temperature,
      effort: request.effort,
      requestId: crypto.randomUUID(),
      // Attribution only: admin meters the call on this person's org.
      ...(request.externalUserId ? { externalUserId: request.externalUserId } : {}),
      ...(turn ? { messages: request.messages ?? [{ role: "user", content: request.user }] } : {}),
      ...(asked ? { tools: request.tools, ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}) } : {}),
      ...(turn && request.cache ? { cache: true } : {}),
    };
    const rawBody = JSON.stringify(body);
    const timestamp = Math.floor(Date.now() / 1000).toString();

    const { payload: answer } = await postJson(
      name,
      fetchImpl,
      `${baseUrl.replace(/\/+$/, "")}${path}`,
      {
        "content-type": "application/json",
        "x-codefox-app": app,
        "x-codefox-timestamp": timestamp,
        "x-codefox-signature": signRequest(timestamp, app, path, rawBody),
      },
      rawBody,
      request,
      timeoutMs,
      retry,
    );
    const payload = (answer ?? {}) as AdminGatewayResponse;
    const said = { text: payload.text, refused: false, truncated: Boolean(payload.truncated), usage: payload.usage };
    // A turn offered tools ends as the same blocks every backend answers; an Admin that sent none answered text only.
    const content: ChatBlock[] = Array.isArray(payload.content) ? payload.content : payload.text ? [{ type: "text", text: payload.text }] : [];
    // The gateway inlines the schema into the prompt upstream, so its answer is extracted (and unwrapped) here.
    const text = asked ? finishTurn(name, request, said, content) : finishText(name, request, said, true);

    return {
      text,
      provider: payload.provider,
      model: payload.model,
      latencyMs: payload.latencyMs,
      usage: payload.usage,
      truncated: payload.truncated,
      // Passed on only when Admin said it: an absent answer must stay absent, never become a guess.
      ...(typeof payload.evaluated === "boolean" ? { evaluated: payload.evaluated } : {}),
      ...(asked ? { content, stopReason: payload.stopReason ?? (payload.truncated ? "max_tokens" : "end_turn") } : {}),
    };
  };

  return {
    name,
    // Not native upstream: the gateway inlines the schema into the prompt and we
    // extract above. True so the client doesn't inline the schema a second time.
    nativeJsonSchema: true,
    async complete(request) {
      return (await completeDetailed(request)).text;
    },
    completeDetailed,
  };
}

export interface AdminGatewayClassifier {
  classify(request: ClassifyRequest): Promise<ClassifyResult>;
}

/** Realtime callers: the gateway's own upstream budget is 5s, plus transport. */
const DEFAULT_CLASSIFY_TIMEOUT_MS = 8_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const isProbabilityMap = (value: unknown): value is Record<string, number> =>
  isRecord(value) && Object.values(value).every(isFiniteNumber);

/** One answer, narrowed to the contract's fields (vendor extras like `legend` are dropped), or `null`. */
function parseClassifyAnswer(expected: ClassifyQuestion["type"], raw: unknown): ClassifyAnswer | null {
  if (!isRecord(raw) || raw.type !== expected) return null;
  switch (expected) {
    case "noul":
      return isFiniteNumber(raw.noul) ? { type: "noul", noul: raw.noul } : null;
    case "choice":
      return typeof raw.choice === "string" && isProbabilityMap(raw.probabilities) && isFiniteNumber(raw.confidence)
        ? { type: "choice", choice: raw.choice, probabilities: raw.probabilities, confidence: raw.confidence }
        : null;
    case "score":
      return isFiniteNumber(raw.score) && isProbabilityMap(raw.probabilities) && isFiniteNumber(raw.confidence)
        ? { type: "score", score: raw.score, probabilities: raw.probabilities, confidence: raw.confidence }
        : null;
    default:
      return null;
  }
}

/**
 * Answers keyed by exactly the requested ids, each of its question's type, or
 * `null`. Exported so admin's gateway validates the vendor's reply with the
 * same rule the client applies to the gateway's.
 */
export function parseClassifyAnswers(
  questions: Record<string, ClassifyQuestion>,
  raw: unknown,
): Record<string, ClassifyAnswer> | null {
  if (!isRecord(raw)) return null;
  const ids = Object.keys(questions);
  if (Object.keys(raw).length !== ids.length) return null;
  const answers: Record<string, ClassifyAnswer> = {};
  for (const id of ids) {
    const question = questions[id];
    if (!question || !Object.hasOwn(raw, id)) return null;
    const answer = parseClassifyAnswer(question.type, raw[id]);
    if (!answer) return null;
    answers[id] = answer;
  }
  return answers;
}

/**
 * Admin's classify endpoint (TypeSafe's Jev behind it). Same options, signing
 * and error shape as {@link adminGatewayBackend}; a non-2xx throws
 * `<name>_<status>[:<code>]`, a reply that does not answer exactly what was
 * asked throws `<name>_classify_malformed`. Never retries: callers are realtime.
 */
export function adminGatewayClassifier(options: AdminGatewayBackendOptions): AdminGatewayClassifier {
  const {
    baseUrl,
    app,
    signRequest,
    path = "/api/llm/classify",
    name = "admin",
    timeoutMs = DEFAULT_CLASSIFY_TIMEOUT_MS,
    fetchImpl = fetch,
  } = options;
  const malformed = () => new Error(`${name}_classify_malformed`);

  return {
    async classify(request) {
      const body: AdminClassifyRequest = {
        v: AI_CLASSIFY_CONTRACT_VERSION,
        state: request.state,
        questions: request.questions,
        tier: request.tier,
        requestId: crypto.randomUUID(),
        // Attribution only: admin meters the call on this person.
        ...(request.externalUserId ? { externalUserId: request.externalUserId } : {}),
      };
      const rawBody = JSON.stringify(body);
      const timestamp = Math.floor(Date.now() / 1000).toString();

      const resp = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-codefox-app": app,
          "x-codefox-timestamp": timestamp,
          "x-codefox-signature": signRequest(timestamp, app, path, rawBody),
        },
        body: rawBody,
        signal: withTimeout(request.signal, request.timeoutMs ?? timeoutMs),
      });

      const raw = await resp.text();
      if (!resp.ok) throw new Error(safeErrorCode(name, resp.status, raw));

      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw malformed();
      }
      if (!isRecord(payload)) throw malformed();
      const answers = parseClassifyAnswers(request.questions, payload.answers);
      const usage = payload.usage;
      if (
        !answers ||
        typeof payload.model !== "string" ||
        typeof payload.provider !== "string" ||
        !isFiniteNumber(payload.latencyMs) ||
        !isRecord(usage) ||
        !isFiniteNumber(usage.inputTokens)
      ) {
        throw malformed();
      }

      return {
        answers,
        model: payload.model,
        provider: payload.provider,
        latencyMs: payload.latencyMs,
        usage: { inputTokens: usage.inputTokens },
      };
    },
  };
}
