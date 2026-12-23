/** A backend never owns credentials: it is handed a key or a signer. */

import {
  AI_GATEWAY_CONTRACT_VERSION,
  AI_GATEWAY_TOOLS_CONTRACT_VERSION,
  AiError,
  type AiErrorKind,
  aiErrorKindForStatus,
  GATEWAY_IN_PROGRESS,
  GATEWAY_IN_PROGRESS_RETRY_AFTER_SECONDS,
  answeredCostMicroUsd,
  aiRetryDelayMs,
  aiRetryWait,
  type AiRetryPolicy,
  extractJsonObject,
  jsonSchemaInstruction,
  safeErrorCode,
  unwrapSchemaEnvelope,
  type AdminGatewayRequest,
  type ChatBlock,
  type ChatMessage,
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

function httpError(name: string, status: number, raw: string): AiError {
  const message = safeErrorCode(name, status, raw);
  // Admin answers a model's refusal 422 `anthropic_refusal`: still a refusal, from whichever side it arrives.
  const kind = /_refusal$/.test(message) ? "refusal" : aiErrorKindForStatus(status);
  return new AiError(name, kind, message, status);
}

/** The shortest wait between two asks after Admin's `in_progress`, so a `Retry-After: 0` never spins. */
const IN_PROGRESS_MIN_WAIT_MS = 100;

/** How long to wait after Admin's 409 `in_progress`: its `Retry-After` in seconds, or the gateway's own default. */
function inProgressWaitMs(retryAfter: string | null): number {
  const seconds = retryAfter ? Number(retryAfter) : Number.NaN;
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.max(IN_PROGRESS_MIN_WAIT_MS, seconds * 1000)
    : GATEWAY_IN_PROGRESS_RETRY_AFTER_SECONDS * 1000;
}

/**
 * One POST with the call's deadline over every attempt. The caller's own abort rethrows as it came; a non-2xx
 * becomes an {@link AiError}.
 * The body is resent byte for byte, so a gateway's `requestId` stays one call's. `headers` may be a function,
 * called per attempt: Admin's gateway needs a fresh timestamp or a long wait outlives its replay window.
 * `waitWhileInProgress` waits out Admin's 409 `in_progress` inside the same deadline and spends no retry.
 */
export async function postJson(
  name: string,
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string> | (() => Record<string, string>),
  body: string,
  request: Pick<CompletionRequest, "timeoutMs" | "signal">,
  defaultTimeoutMs: number,
  retry?: AiRetryPolicy,
  waitWhileInProgress = false,
): Promise<{ payload: unknown; latencyMs: number }> {
  const deadline = AbortSignal.timeout(request.timeoutMs ?? defaultTimeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline;
  const attempts = Math.max(1, retry?.attempts ?? 1);
  try {
    let attempt = 1;
    for (;;) {
      const startedAt = Date.now();
      const resp = await fetchImpl(url, { method: "POST", headers: typeof headers === "function" ? headers() : headers, body, signal });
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
      if (waitWhileInProgress && error.message === `${name}_409:${GATEWAY_IN_PROGRESS}`) {
        await aiRetryWait(inProgressWaitMs(resp.headers.get("retry-after")), signal);
        continue;
      }
      const wait = retry && attempt < attempts && retry.retryOn.includes(error.kind)
        ? aiRetryDelayMs(retry, attempt - 1, resp.headers.get("retry-after"))
        : null;
      if (wait === null) throw error;
      await aiRetryWait(wait, signal);
      attempt++;
    }
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (deadline.aborted && !request.signal?.aborted) throw new AiError(name, "timeout", `${name}_timeout`);
    throw err;
  }
}

interface Answer {
  text: string | undefined;
  refused: boolean;
  truncated: boolean;
  /** What the provider said the 2xx cost: carried on any error the contract throws for it, since it was billed. */
  usage?: DetailedCompletion["usage"];
}

/** A 2xx the contract refuses, with what it cost. */
function refusedAnswer(name: string, kind: AiErrorKind, answer: Answer): AiError {
  return new AiError(name, kind, `${name}_${kind}`, undefined, answer.usage);
}

/**
 * A refusal, an empty answer and (schema mode only) a truncated or unparseable one each throw an {@link AiError}
 * carrying the usage. `instructed`: the schema travelled as {@link jsonSchemaInstruction}, whose wording can wrap
 * the object in a `{"<name>": …}` envelope, stripped here.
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
 * A turn that only calls tools has no text, so empty is an error only without calls. A turn cut off by the token
 * ceiling is returned (`stopReason: "max_tokens"`), never parsed.
 */
function finishTurn(name: string, answer: Answer, content: ChatBlock[]): string {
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

/** With `cache`, the last block of the last turn ends the cached prefix. */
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

/** Anthropic and OpenRouter's Anthropic-compatible endpoint differ only in where and how they authenticate. */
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
    ? finishTurn(name, { text: firstText(content), refused: p.stop_reason === "refusal", truncated, usage }, content)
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
 * How a `/chat/completions` endpoint takes the thinking depth: `reasoning_effort` (OpenAI, Gemini), `reasoning`
 * (OpenRouter), or `none` where support is unknown, dropping the hint rather than risking a 400.
 */
export type ChatEffortParam = "reasoning_effort" | "reasoning" | "none";

export interface OpenAiChatBackendOptions {
  apiKey: string;
  /** The API root without `/chat/completions`, e.g. `https://api.openai.com/v1`. */
  baseUrl: string;
  /** There is no default: a tier without a model refuses before any call. */
  models: Partial<Record<ModelTier, string>>;
  /** The provider's name in error codes and in {@link DetailedCompletion.provider}. Default `openai`. */
  name?: string;
  /**
   * Send the schema as `response_format`. Off, it travels as {@link jsonSchemaInstruction}, for endpoints where
   * structured output is not certain.
   */
  structuredOutput?: boolean;
  effortParam?: ChatEffortParam;
  /** OpenAI's reasoning models refuse `max_tokens` and want `max_completion_tokens`; most compatible servers take the former. */
  maxTokensParam?: "max_tokens" | "max_completion_tokens";
  /** Extra request headers, such as OpenRouter's attribution pair. */
  headers?: Record<string, string>;
  /** Also send the key as `api-key`, the header Azure OpenAI reads. Same host, so the key goes nowhere new. */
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
 * Any provider speaking OpenAI's `/chat/completions`. Every vendor here counts cached input inside
 * `prompt_tokens`, so it is taken out of `inputTokens` and reported as `cacheReadTokens`; none bills a cache
 * write.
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
      ? finishTurn(name, { text: chatContent(choice?.message?.content), refused, truncated, usage }, content)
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

  // True whichever way the schema travels: this backend inlines it itself, so the client must not do it a second
  // time.
  return detailedBackend(name, true, completeDetailed);
}

export interface AdminGatewayBackendOptions {
  baseUrl: string;
  /** App id as admin's `feedSecretFor()` recognizes it. */
  app: string;
  /**
   * Returns `X-Codefox-Signature`. Build the payload with `signedGatewayPayload`, never `signedBodyPayload` (no
   * domain separation from `/api/apps/link`).
   */
  signRequest: (timestamp: string, app: string, path: string, rawBody: string) => string;
  path?: string;
  name?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  /**
   * Off unless given: Admin's own limits answer 429s a retry cannot mend. A retry resends the same `requestId`, so
   * it is never metered twice.
   */
  retry?: AiRetryPolicy;
}

/**
 * A fresh timestamp for each attempt, or a call that waited is refused as stale. The body and its request id stay
 * the same.
 */
export function adminGatewayHeaders(
  app: string,
  path: string,
  rawBody: string,
  signRequest: (timestamp: string, app: string, path: string, rawBody: string) => string,
): () => Record<string, string> {
  return () => {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    return {
      "content-type": "application/json",
      "x-codefox-app": app,
      "x-codefox-timestamp": timestamp,
      "x-codefox-signature": signRequest(timestamp, app, path, rawBody),
    };
  };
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
    // A tool-use turn goes as v3: an older Admin refuses it rather than dropping the tools and answering a different
    // question.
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
      // The caller's own id when it gives one, so asking again for the same draft is answered from what Admin did.
      requestId: request.requestId ?? crypto.randomUUID(),
      // How long this call waits, so Admin never finishes (and bills) a vendor call after it has stopped waiting.
      deadlineMs: request.timeoutMs ?? timeoutMs,
      // Only a caller that will ask again for the same work, under its own id, asks Admin to keep the answer.
      ...(request.keepForRepeat && request.requestId ? { keepForRepeat: true } : {}),
      // Attribution only: admin meters the call on this person's org.
      ...(request.externalUserId ? { externalUserId: request.externalUserId } : {}),
      ...(turn ? { messages: request.messages ?? [{ role: "user", content: request.user }] } : {}),
      ...(asked ? { tools: request.tools, ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}) } : {}),
      ...(turn && request.cache ? { cache: true } : {}),
    };
    const rawBody = JSON.stringify(body);

    const { payload: answer } = await postJson(
      name,
      fetchImpl,
      `${baseUrl.replace(/\/+$/, "")}${path}`,
      adminGatewayHeaders(app, path, rawBody, signRequest),
      rawBody,
      request,
      timeoutMs,
      retry,
      true,
    );
    const payload = (answer ?? {}) as AdminGatewayResponse;
    const said = { text: payload.text, refused: false, truncated: Boolean(payload.truncated), usage: payload.usage };
    // A turn offered tools ends as the same blocks every backend answers; an Admin that sent none answered text only.
    const content: ChatBlock[] = Array.isArray(payload.content) ? payload.content : payload.text ? [{ type: "text", text: payload.text }] : [];
    // The gateway inlines the schema into the prompt upstream, so its answer is extracted (and unwrapped) here.
    const text = asked ? finishTurn(name, said, content) : finishText(name, request, said, true);
    const cost = answeredCostMicroUsd(payload.cost_micro_usd);

    return {
      text,
      provider: payload.provider,
      model: payload.model,
      latencyMs: payload.latencyMs,
      usage: payload.usage,
      truncated: payload.truncated,
      // Passed on only when Admin said it: an absent answer must stay absent, never become a guess.
      ...(typeof payload.evaluated === "boolean" ? { evaluated: payload.evaluated } : {}),
      // The same for the cost: a missing or malformed figure is "not known", never zero.
      ...(cost !== undefined ? { costMicroUsd: cost } : {}),
      ...(asked ? { content, stopReason: payload.stopReason ?? (payload.truncated ? "max_tokens" : "end_turn") } : {}),
    };
  };

  return {
    name,
    // Not native upstream: the gateway inlines the schema. True so the client doesn't inline it a second time.
    nativeJsonSchema: true,
    async complete(request) {
      return (await completeDetailed(request)).text;
    },
    completeDetailed,
  };
}
